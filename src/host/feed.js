// The live feed: a Server-Sent Events stream of what changes, for a window that draws
// the team itself (the desktop app) instead of polling.
//   revision  the team was saved: ask for `state` again
//   live      work changed without a new revision: ask for `state` again
//   notices   native desktop notification data changed
//   message   a new entry of a Bot's own chat, as the `chat` endpoint returns it
//   stream    the reply a Bot is writing: a start, its text as it comes, an end
import { ROUTE } from './constants.js'
import { createStateFeed } from './state-feed.js'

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
  /** @type {Set<ReadableStreamDefaultController<Uint8Array>>} */
  const clients = new Set()
  const send = (controller, chunk) => {
    if ((controller.desiredSize ?? 0) < -MAX_QUEUED) {
      leave(controller)
      return
    }
    try { controller.enqueue(chunk) } catch { leave(controller) }
  }
  const frame = (event, data) => encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  const publish = (event, data) => {
    const chunk = frame(event, data)
    for (const controller of clients) send(controller, chunk)
  }
  const team = createStateFeed(() => rt.readNativeTeam(), (controller, event, value) => send(controller, frame(event, value)),
    error => rt.warn('mek-bot: preparing feed state failed: %s', error))
  let lastNotices
  const publishNotices = () => {
    if (!rt.mekNoticeView || clients.size === 0) return
    const json = JSON.stringify(rt.mekNoticeView())
    if (lastNotices === json) return
    lastNotices = json
    const chunk = encoder.encode(`event: notices\ndata: ${json}\n\n`)
    for (const controller of clients) send(controller, chunk)
  }

  rt.stateSaved = () => {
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

  const leave = (controller) => {
    clients.delete(controller)
    team.remove(controller)
    if (clients.size === 0) writing.clear()
    try { controller.close() } catch { /* already closed or errored */ }
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: FEED_ROUTE,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => {
      if (rt.mekNoticeView) await rt.load()
      const query = new URL(request.url).searchParams
      const wantsTeam = rt.mekNoticeView && query.get('state') === '1'
      if (wantsTeam) rt.setUiLocale(query.get('locale'))
      let controller
      const body = new ReadableStream({
        start(own) {
          controller = own
          const notices = rt.mekNoticeView?.()
          if (notices && clients.size === 0) lastNotices = JSON.stringify(notices)
          clients.add(own)
          send(own, frame('hello', { revision: state.revision, notices }))
          if (wantsTeam) team.add(own)
        },
        cancel() { leave(controller) },
      })
      if (request.signal.aborted) leave(controller)
      else request.signal.addEventListener('abort', () => leave(controller), { once: true })
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' } })
    },
  }), 'ds-bot: live feed route')

  ctx.effect(() => {
    const keepalive = setInterval(() => {
      if (clients.size > 0) for (const controller of clients) send(controller, encoder.encode(': keepalive\n\n'))
    }, KEEPALIVE_MS)
    keepalive.unref?.()
    return () => {
      clearInterval(keepalive)
      clearTimeout(liveTimer)
      for (const controller of clients) leave(controller)
    }
  }, 'ds-bot: live feed')
}
