import { openFeed as connectFeed } from '../bot-view/feed-transport.js'
import { roomChatTopic } from '../../shared/room-chat-events.js'

// Native notices and the mounted Bot pane share one stream. Hidden tabs
// release scarce HTTP sockets.
const listeners = new Map()
const roomListeners = new Set()
let connection = null
let latestNotices, latestTeam
let shared
const wantsState = () => [...listeners.values()].includes(true)
const teamEvent = event => event === 'team-state' || event === 'team-patch'

function transport(emit) {
  let stop, state
  return {
    update(next) {
      if (stop && state === next) return
      if (stop) { stop(); emit('lost', {}) }
      state = next
      stop = connectFeed(emit, { state })
    },
    close() { stop?.(); stop = undefined },
  }
}

// DSH also keeps a live connection. Sharing only within a document still leaves
// several visible windows able to fill the HTTP/1.1 connection pool.
function connectVisible(emit) {
  let channel
  try {
    const path = new URL('api/bot/feed', globalThis.document.baseURI).href
    channel = new BroadcastChannel(`dsh-mek-bot:feed:v2:${path}`)
  } catch {
    const local = transport(emit)
    return { update: () => local.update(wantsState()), close: local.close }
  }
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  const peers = new Map()
  let leader = null, pending = null, closed = false
  const post = value => channel.postMessage({ ...value, from: id })
  const present = type => {
    const state = wantsState()
    peers.set(id, { at: Date.now(), state })
    post({ type, state })
  }
  const relay = transport((event, data) => {
    if (closed || leader !== id) return
    emit(event, data)
    post({ type: 'event', event, data })
  })
  const elect = () => {
    pending = null
    for (const [peer, { at }] of peers) if (peer !== id && Date.now() - at > 10_000) peers.delete(peer)
    const next = [...peers.keys()].sort()[0]
    if (next !== leader) {
      relay.close()
      leader = next
      if (leader !== id) {
        emit('hello', {})
        post({ type: 'sync', to: leader })
      }
    }
    if (leader === id) relay.update([...peers.values()].some(peer => peer.state))
  }
  const schedule = () => { clearTimeout(pending); pending = setTimeout(elect, 100) }
  channel.onmessage = ({ data }) => {
    if (closed || !data || typeof data.from !== 'string' || data.from === id) return
    if (data.type === 'join' || data.type === 'presence') {
      peers.set(data.from, { at: Date.now(), state: data.state === true })
      if (data.type === 'join') present('presence')
      schedule()
    } else if (data.type === 'leave') {
      peers.delete(data.from); schedule()
    } else if (data.type === 'sync' && data.to === id && leader === id) {
      if (latestNotices !== undefined) post({ type: 'event', event: 'notices', data: latestNotices, to: data.from })
      if (latestTeam !== undefined) post({ type: 'event', event: 'team-state', data: latestTeam, to: data.from })
    } else if (data.type === 'event' && data.from === leader && (!data.to || data.to === id) && typeof data.event === 'string') emit(data.event, data.data)
  }
  present('join'); schedule()
  const heartbeat = setInterval(() => { present('presence'); elect() }, 3000)
  return {
    update() {
      if (peers.get(id).state === wantsState()) return
      present('presence')
      if (leader && leader !== id && wantsState()) post({ type: 'sync', to: leader })
      schedule()
    },
    close() {
      closed = true; clearTimeout(pending); clearInterval(heartbeat)
      relay.close(); post({ type: 'leave' }); channel.close()
    },
  }
}

function notify(listener, event, data) {
  try { listener(event, data) } catch (error) { console.warn('[dsh-mek-bot] feed listener', error) }
}

function connectShared(events, emit) {
  const stopEvents = events.subscribe('bot.events', emit)
  let stopTeam
  return {
    update() {
      if (wantsState()) stopTeam ??= events.subscribe('bot.team', emit)
      else if (stopTeam) {
        stopTeam()
        stopTeam = undefined
        latestTeam = undefined
      }
    },
    close() { stopTeam?.(); stopEvents() },
  }
}

function publish(event, data) {
  if (event === 'hello') { latestNotices = data.notices; latestTeam = undefined }
  else if (event === 'notices') latestNotices = data
  else if (event === 'lost') latestNotices = latestTeam = undefined
  else if (event === 'team-state') latestTeam = data
  else if (event === 'team-patch' && latestTeam) latestTeam = { ...latestTeam, ...data }
  for (const [listener, state] of [...listeners]) if (state || !teamEvent(event)) notify(listener, event, data)
}

function followVisibility() {
  if (listeners.size > 0 && !globalThis.document.hidden) {
    connection ??= shared ? connectShared(shared, publish) : connectVisible(publish)
    connection.update()
  } else {
    connection?.close()
    connection = null
    latestNotices = latestTeam = undefined
  }
}

export function configureFeed(ctx) {
  const select = value => {
    if (shared === value) return
    connection?.close()
    connection = null
    shared = value
    publish('lost', {})
    followVisibility()
    for (const update of roomListeners) update()
  }
  const initial = ctx.get?.('mekEvents')
  select(initial?.version === 1 ? initial : undefined)
  ctx.inject?.(['mekEvents'], scope => {
    const events = scope.get('mekEvents')
    if (events?.version !== 1) return
    scope.effect(() => {
      select(events)
      return () => select(undefined)
    }, 'ds-bot: shared MEK events')
  })
}

export function openFeed(onEvent, { state = false } = {}) {
  // Keep subscriptions independent even when two consumers pass the same function.
  let receivedHello = false
  const listener = (event, data) => {
    if (event === 'hello' || event === 'team-state') receivedHello = true
    onEvent(event, data)
  }
  const alreadyConnected = connection !== null
  const first = listeners.size === 0
  listeners.set(listener, state)
  if (first) globalThis.document.addEventListener('visibilitychange', followVisibility)
  followVisibility()
  // A late subscriber needs the same catch-up signal a fresh connection receives.
  if (alreadyConnected) queueMicrotask(() => {
    if (!listeners.has(listener) || receivedHello) return
    notify(listener, 'hello', { notices: latestNotices })
    if (state && latestTeam) notify(listener, 'team-state', latestTeam)
  })
  return () => {
    if (!listeners.delete(listener)) return
    followVisibility()
    if (listeners.size === 0) globalThis.document.removeEventListener('visibilitychange', followVisibility)
  }
}

export function openRoomFeed(roomId, listener) {
  const topic = roomChatTopic(roomId)
  let stop, mode
  const update = () => {
    const next = globalThis.document.hidden ? undefined : topic && shared?.topicFamilies ? shared : 'compatibility'
    if (next === mode) return
    stop?.()
    if (mode) listener('lost', {})
    mode = next
    if (mode === 'compatibility') stop = openFeed((event, data) => {
      if (event === 'hello' || event === 'lost' || (event === 'room-chat-change' && data.roomId === roomId)) listener(event, data)
    })
    else stop = mode?.subscribe(topic, listener)
  }
  roomListeners.add(update)
  globalThis.document.addEventListener('visibilitychange', update)
  update()
  return () => {
    roomListeners.delete(update)
    globalThis.document.removeEventListener('visibilitychange', update)
    stop?.()
  }
}
