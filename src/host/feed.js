// The live feed: a Server-Sent Events stream of what changes, for a window that draws
// the team itself (the desktop app) instead of polling.
//   revision  the team was saved: ask for `state` again
//   live      work changed without a new revision: ask for `state` again
//   notices   native desktop notification data changed
//   message   a new entry of a Bot's own chat, as the `chat` endpoint returns it
//   stream    the reply a Bot is writing: a start, its text as it comes, an end
import { ROUTE } from './constants.js'
import { createStateFeed } from './state-feed.js'
import { createRoomFeed } from './mek-room-feed.js'
import { ROOM_CHAT_TOPIC, roomChatTopicId } from '../shared/room-chat-events.js'

export const FEED_ROUTE = `${ROUTE}/feed`
// A comment line now and then keeps an idle connection open.
const KEEPALIVE_MS = 20_000
// Status changes come in bursts (a turn starts several Sessions); one notice covers them.
const LIVE_DELAY_MS = 150
// A window that stops reading is dropped once this many events wait for it; it
// reconnects and catches up from `hello`.
const MAX_QUEUED = 512

export function install(rt) {
  const { ctx, state } = rt
  const encoder = new TextEncoder()
  const clients = new Set()
  const roomClients = new Set()
  const rooms = rt.config?.coordinateTasks ? createRoomFeed(rt, roomClients) : undefined
  rt.notifyRoomChatProgress = rooms?.progress
  const legacy = new Map()
  const send = (controller, chunk) => {
    if ((controller.desiredSize ?? 0) < -MAX_QUEUED) {
      legacy.get(controller)?.()
      return
    }
    try { controller.enqueue(chunk) } catch { legacy.get(controller)?.() }
  }
  const frame = (event, data) => encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  const publish = (event, data) => {
    for (const client of clients) client(event, data)
  }
  const team = createStateFeed(() => rt.readNativeTeam(), (client, event, value) => client(event, value),
    error => rt.warn('mek-bot: preparing feed state failed: %s', error))
  let lastNotices
  const publishNotices = () => {
    if (!rt.mekNoticeView || clients.size === 0) return
    const notices = rt.mekNoticeView()
    const json = JSON.stringify(notices)
    if (lastNotices === json) return
    lastNotices = json
    publish('notices', notices)
  }

  rt.stateSaved = () => {
    rooms?.stateChanged()
    if (clients.size > 0) publish('revision', { revision: state.revision })
    publishNotices()
    team.invalidate()
  }

  let liveTimer
  const live = () => {
    if (clients.size === 0 || liveTimer !== undefined) return
    liveTimer = setTimeout(() => {
      liveTimer = undefined
      publish('live', {})
      publishNotices()
      team.invalidate()
    }, LIVE_DELAY_MS)
  }
  rt.notifyWorkChanged = live
  ctx.on('agent/status', ({ agent }) => {
    if (rt.selfOf(agent.id) !== undefined) live()
  })

  ctx.on('session/event', (session, event) => {
    rooms?.event(session, event)
    if (clients.size === 0) return
    const botId = rt.chatOwners.get(session.id)
    if (botId === undefined) return
    for (const item of rt.displayItems(session.id, [event])) publish('message', { botId, sessionId: session.id, item })
    if (event.type === 'tool/call') live()
  })

  // Attempts being streamed, by id. A turn that answers another Bot is hidden from the
  // chat (turns.js marks it before the model is called), so its text is not streamed.
  const writing = new Map()
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    if (frame.type === 'start') {
      const botId = rt.chatOwners.get(agent.id)
      if (clients.size === 0 || botId === undefined || (state.exchangeTurns[agent.id] ?? []).includes(frame.turn)) return
      writing.set(frame.attemptId, { botId, sessionId: agent.id })
      publish('stream', { botId, sessionId: agent.id, attemptId: frame.attemptId, phase: 'start' })
      return
    }
    const target = writing.get(frame.attemptId)
    if (target === undefined) return
    if (frame.type === 'chunk' && frame.chunk?.type === 'text-delta') publish('stream', { ...target, attemptId: frame.attemptId, text: frame.chunk.text })
    else if (frame.type === 'end') {
      writing.delete(frame.attemptId)
      publish('stream', { ...target, attemptId: frame.attemptId, phase: 'end' })
    }
  })

  const openEvents = (client, roomChanges = false) => {
    const notices = rt.mekNoticeView?.()
    if (notices && clients.size === 0) lastNotices = JSON.stringify(notices)
    clients.add(client)
    if (roomChanges) roomClients.add(client)
    client('hello', { revision: state.revision, notices })
    return () => {
      clients.delete(client)
      roomClients.delete(client)
      if (clients.size === 0) writing.clear()
    }
  }

  if (rt.config?.coordinateTasks) ctx.inject?.(['mekEvents'], scope => {
    const events = scope.get('mekEvents')
    if (events?.version !== 1) return
    scope.effect(() => events.register('bot.events', async (output, { signal }) => {
      await rt.load()
      if (signal.aborted) return
      return openEvents((event, value) => {
        if (event === 'hello' || event === 'notices') output.snapshot(event, value)
        else output.emit(event, value)
      }, typeof events.registerFamily !== 'function')
    }), 'ds-bot: MEK event topic')
    scope.effect(() => events.register('bot.team', async (output, { locale, signal }) => {
      await rt.load()
      if (signal.aborted) return
      rt.setUiLocale(locale)
      const client = (event, value) => {
        if (event === 'team-state') output.snapshot(event, value)
        else output.patch('team-state', event, value)
      }
      team.add(client)
      return () => team.remove(client)
    }), 'ds-bot: MEK team topic')
    if (typeof events.registerFamily === 'function') scope.effect(() => events.registerFamily(ROOM_CHAT_TOPIC, async (output, { topic, signal }) => {
      const roomId = roomChatTopicId(topic)
      if (!roomId) return
      // The gateway authenticates this flow just as it does the room-chat RPC.
      await rt.load()
      return rooms.follow(roomId, output, signal)
    }), 'ds-bot: MEK group chat topics')
  })

  ctx.effect(() => ctx.connection.fetch.register({
    path: FEED_ROUTE,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => {
      if (rt.mekNoticeView) await rt.load()
      const query = new URL(request.url).searchParams
      const wantsTeam = rt.mekNoticeView && query.get('state') === '1'
      if (wantsTeam) rt.setUiLocale(query.get('locale'))
      let release
      const body = new ReadableStream({
        start(own) {
          const client = (event, value) => send(own, frame(event, value))
          const stopEvents = openEvents(client, Boolean(rooms))
          if (wantsTeam) team.add(client)
          release = () => {
            if (!legacy.delete(own)) return
            request.signal.removeEventListener('abort', release)
            stopEvents()
            team.remove(client)
            try { own.close() } catch { /* already closed or errored */ }
          }
          legacy.set(own, release)
        },
        cancel() { release() },
      })
      if (request.signal.aborted) release()
      else request.signal.addEventListener('abort', release, { once: true })
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' } })
    },
  }), 'ds-bot: live feed route')

  ctx.effect(() => {
    const keepalive = setInterval(() => {
      for (const controller of legacy.keys()) send(controller, encoder.encode(': keepalive\n\n'))
    }, KEEPALIVE_MS)
    keepalive.unref?.()
    return () => {
      clearInterval(keepalive)
      clearTimeout(liveTimer)
      rooms?.dispose()
      for (const release of legacy.values()) release()
    }
  }, 'ds-bot: live feed')
}
