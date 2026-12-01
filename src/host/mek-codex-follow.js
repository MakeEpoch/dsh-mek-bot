import { createHash, randomUUID } from 'node:crypto'

const terminal = new Set(['completed', 'failed', 'interrupted'])
const reportable = new Set(['running', 'waiting-approval', ...terminal])
const validId = value => typeof value === 'string' && /^[\w.-]{1,160}$/.test(value)
const digest = value => createHash('sha256').update(value).digest('hex')
const MAX_PENDING = 12

export const isCodexFollowNotice = requestId => typeof requestId === 'string' && /^mek-codex-follow:[a-f0-9]{64}$/.test(requestId)

export function createCodexFollowers(rt, { now = Date.now, progressInterval = 60_000, retryDelay = 15_000 } = {}) {
  const active = new Map()
  let bridge
  let writing = Promise.resolve()
  const watches = () => rt.state.codexFollows ?? {}
  const watchOf = threadId => Object.hasOwn(watches(), threadId) ? watches()[threadId] : undefined
  const warn = error => rt.warn?.('mek-bot: Codex follow failed: %s', error?.code ?? error?.name ?? 'unknown')

  function serialize(task) {
    const result = writing.then(task)
    writing = result.catch(() => {})
    return result
  }

  function privateSession(botId) {
    const sessionId = rt.isMain(botId) ? rt.chatOf(botId) : undefined
    return sessionId && rt.chatOwners.get(sessionId) === botId ? sessionId : undefined
  }

  async function saveWatch(threadId, watch) {
    const previous = rt.state.codexFollows
    const updated = { ...previous, [threadId]: watch }
    if (!watch) delete updated[threadId]
    rt.state.codexFollows = updated
    try {
      await rt.save({ required: true })
    } catch (error) {
      if (rt.state.codexFollows === updated) rt.state.codexFollows = previous
      throw error
    }
  }

  function stop(live) {
    if (active.get(live.threadId) !== live) return
    active.delete(live.threadId)
    live.controller.abort()
    clearTimeout(live.retry)
    try { live.unsubscribe?.() } catch (error) { warn(error) }
  }

  function latest(live) {
    if (active.get(live.threadId) !== live || rt.readOnly() !== undefined) return undefined
    const watch = watchOf(live.threadId)
    return watch?.id === live.watchId ? watch : undefined
  }

  async function clearNotice(live, requestId) {
    await serialize(async () => {
      const watch = latest(live)
      if (watch?.pending?.[0]?.requestId !== requestId) return
      await saveWatch(live.threadId, { ...watch, pending: watch.pending.slice(1) })
    })
  }

  async function deliver(live) {
    if (live.sending || live.retry) return
    live.sending = true
    try {
      for (;;) {
        const watch = latest(live)
        const notice = watch?.pending?.[0]
        if (!notice) return
        if (privateSession(watch.botId) === notice.sessionId) {
          const { turnId, state, requestId, sessionId } = notice
          await rt.ensureCapabilities?.(sessionId)
          if (!latest(live)) return
          if (privateSession(watch.botId) === sessionId) {
            const facts = JSON.stringify({ threadId: live.threadId, turnId, state })
            const instruction = state === 'waiting-approval'
              ? 'Tell the user that Codex is waiting for their approval. The user must decide in Codex.'
              : 'Briefly report this update to the user. Use read_codex_work with these exact IDs if you need evidence.'
            await rt.ctx.sessionController.prompt({
              sessionId, requestId, mode: 'queue',
              content: [{ type: 'text', text: `[MEK Codex follow update]\n${facts}\n${instruction} Do not start, change, stop, or approve work from an automatic update.` }],
            }, AbortSignal.any([live.controller.signal, AbortSignal.timeout(30_000)]))
          }
        }
        await clearNotice(live, notice.requestId)
      }
    } catch (error) {
      if (!latest(live)) return
      warn(error)
      live.retry = setTimeout(() => {
        live.retry = undefined
        void deliver(live)
      }, retryDelay)
      live.retry.unref?.()
    } finally {
      live.sending = false
    }
  }

  async function observe(live, update) {
    const watch = latest(live)
    if (!watch || update?.threadId !== live.threadId) return
    const sessionId = privateSession(watch.botId)
    if (!sessionId) {
      stop(live)
      await saveWatch(live.threadId, undefined)
      return
    }
    const { turnId, state, progress } = update
    if (!validId(turnId) || !reportable.has(state)) {
      if (!watch.initialized && state === 'idle') await saveWatch(live.threadId, { ...watch, initialized: true })
      return
    }
    if (watch.terminalTurns?.includes(turnId)) return
    const firstSnapshot = !watch.initialized
    const stateChanged = watch.turnId !== turnId || watch.state !== state
    const progressHash = typeof progress === 'string' && progress
      ? digest(progress.slice(-1200)) : undefined
    const timestamp = now()
    const progressChanged = state === 'running' && progressHash && watch.progressHash !== progressHash
      && timestamp - (watch.reportedAt ?? 0) >= progressInterval
    if (!stateChanged && !progressChanged) return
    const next = { ...watch, initialized: true, turnId, state, progressHash }
    if (terminal.has(state)) next.terminalTurns = [...(watch.terminalTurns ?? []).slice(-19), turnId]
    if (!firstSnapshot || !terminal.has(state)) {
      const sequence = (watch.sequence ?? 0) + 1
      const requestId = 'mek-codex-follow:' + digest(JSON.stringify([watch.id, turnId, sequence]))
      next.sequence = sequence
      next.reportedAt = timestamp
      next.pending = [...(watch.pending ?? []).slice(1 - MAX_PENDING), { requestId, sessionId, turnId, state }]
    }
    await saveWatch(live.threadId, next)
  }

  function subscribe(service, threadId, watch) {
    const live = { threadId, watchId: watch.id, controller: new AbortController() }
    active.set(threadId, live)
    try {
      live.unsubscribe = service.follow({ threadId }, update => {
        void serialize(() => observe(live, update)).catch(warn).then(() => deliver(live))
      })
    } catch (error) {
      stop(live)
      throw error
    }
    void deliver(live)
  }

  async function reconcile(connection) {
    if (connection !== bridge || rt.readOnly() !== undefined) return
    for (const live of active.values()) {
      const watch = watchOf(live.threadId)
      if (watch?.id !== live.watchId || !privateSession(watch.botId)) stop(live)
    }
    for (const [threadId, watch] of Object.entries(watches())) {
      if (connection !== bridge) return
      if (!validId(threadId) || !validId(watch?.id) || !privateSession(watch.botId)) {
        await saveWatch(threadId, undefined)
      } else if (!active.has(threadId)) {
        try { subscribe(connection.service, threadId, watch) } catch (error) { warn(error) }
      }
    }
  }

  function connect(service) {
    if (typeof service?.follow !== 'function') return () => {}
    bridge?.disconnect()
    const previousSaved = rt.stateSaved
    const connection = { service, disconnect }
    const stateSaved = () => {
      previousSaved?.()
      if (active.size) void serialize(() => reconcile(connection)).catch(warn)
    }
    function disconnect() {
      if (bridge !== connection) return
      if (rt.stateSaved === stateSaved) rt.stateSaved = previousSaved
      bridge = undefined
      for (const live of active.values()) stop(live)
    }
    bridge = connection
    rt.stateSaved = stateSaved
    void rt.load().then(() => serialize(() => reconcile(connection))).catch(warn)
    return disconnect
  }

  function check(threadId, botId) {
    if (!validId(threadId)) throw new Error('Choose an exact Codex conversation ID.')
    if (rt.readOnly() !== undefined || !privateSession(botId)) {
      throw new Error('Codex follow is available only in the current private chat of a Main Bot.')
    }
  }

  async function takeOver({ threadId, botId, signal }) {
    await rt.load()
    return serialize(async () => {
      check(threadId, botId)
      const connection = bridge
      const service = connection?.service
      if (!service) throw new Error('This operation requires a compatible MEK Codex plugin on the same DSH profile.')
      const previous = watchOf(threadId)
      if (previous && previous.botId !== botId && privateSession(previous.botId)) {
        throw new Error('This Codex conversation is already followed by another Main Bot.')
      }
      signal?.throwIfAborted()
      let owned = false
      if (typeof service.attach === 'function') {
        try {
          const result = await service.attach({ threadId })
          owned = result?.owned === true
        } catch (error) {
          if (error?.code !== 'active-writer') throw error
        }
      } else if (typeof service.status === 'function') {
        const result = await service.status({ threadId })
        owned = result?.owned === true
      }
      signal?.throwIfAborted()
      check(threadId, botId)
      if (connection !== bridge) throw new Error('The MEK Codex connection changed. Try again.')
      const watch = previous?.botId === botId ? previous : { id: randomUUID(), botId }
      if (watch !== previous) {
        await saveWatch(threadId, watch)
        const live = active.get(threadId)
        if (live) stop(live)
      }
      try {
        if (connection !== bridge) throw new Error('The MEK Codex connection changed. Try again.')
        if (!active.has(threadId)) subscribe(service, threadId, watch)
      } catch (error) {
        if (watch !== previous) await saveWatch(threadId, previous)
        throw error
      }
      return { threadId, following: true, owned }
    })
  }

  async function release({ threadId, botId }) {
    await rt.load()
    return serialize(async () => {
      check(threadId, botId)
      const watch = watchOf(threadId)
      if (!watch) return { threadId, following: false }
      if (watch.botId !== botId) throw new Error('Only the Main Bot following this conversation can release it.')
      await saveWatch(threadId, undefined)
      const live = active.get(threadId)
      if (live) stop(live)
      return { threadId, following: false }
    })
  }

  return { connect, takeOver, release }
}
