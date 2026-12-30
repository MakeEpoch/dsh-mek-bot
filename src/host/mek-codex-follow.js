import { createHash, randomUUID } from 'node:crypto'

const terminal = new Set(['completed', 'failed', 'interrupted'])
const reportable = new Set(['running', 'waiting-approval', 'blocked', ...terminal])
const blockerReasons = new Set(['waiting-input', 'system-error'])
const validId = value => typeof value === 'string' && /^[\w.-]{1,160}$/.test(value)
const validThread = id => typeof id === 'string' && (validId(id)
  || /^mek:[a-z][a-z0-9-]{0,39}:[a-f0-9-]{36}$/.test(id)
  || /^cx:[a-f0-9-]{36}:[\w.-]{1,160}$/.test(id))
const digest = value => createHash('sha256').update(value).digest('hex')
const MAX_PENDING = 12

export const isCodexFollowNotice = requestId => typeof requestId === 'string' && /^mek-codex-follow:[a-f0-9]{64}$/.test(requestId)

function fingerprint(progress) {
  const text = typeof progress === 'string' ? progress.slice(-1200).trim().replace(/\s+/g, ' ') : ''
  return text ? digest(text) : undefined
}

function stateInstruction({ state, kind, reason, progressRevision }) {
  if (kind === 'progress') return 'Use read_codex_work with these exact IDs. Report only new material progress that has not already been shared. If there is no new information, do not send a status message.'
  let status
  if (state === 'waiting-approval') status = 'Tell the user that Codex is waiting for their approval. The user must decide in Codex.'
  else if (state === 'blocked' && reason === 'waiting-input') status = 'Tell the user Codex is waiting for their input in the Codex conversation.'
  else if (state === 'blocked') status = 'Tell the user Codex is blocked.'
  else if (kind === 'resumed') status = 'Tell the user that Codex resumed this previously blocked turn.'
  else if (kind === 'started') status = 'Tell the user that this Codex turn is currently running.'
  else status = 'Briefly report this update to the user.'
  if (progressRevision !== undefined) return status + ' Read the exact turn with read_codex_work and include any confirmed new progress in the same message.'
  if (state === 'blocked' && reason !== 'waiting-input' || terminal.has(state) || !kind && state === 'running') {
    return status + ' Use read_codex_work with these exact IDs if you need evidence.'
  }
  return status
}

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

  function clearProgress(live) {
    clearTimeout(live.progressTimer)
    live.progressTimer = undefined
    live.deferredProgress = undefined
  }

  function stop(live) {
    if (active.get(live.threadId) !== live) return
    active.delete(live.threadId)
    live.controller.abort()
    clearTimeout(live.retry)
    clearProgress(live)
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
          const { turnId, state, requestId, sessionId, kind, reason, progressRevision } = notice
          await rt.ensureCapabilities?.(sessionId)
          if (!latest(live)) return
          if (privateSession(watch.botId) === sessionId) {
            const agentId = /^mek:([^:]+):/.exec(live.threadId)?.[1]
            const facts = JSON.stringify({ agentId, threadId: live.threadId, turnId, state, kind, reason, progressRevision })
            const instruction = agentId ? stateInstruction(notice).replaceAll('read_codex_work', 'read_agent_work').replaceAll('Codex', 'MEK Agents') : stateInstruction(notice)
            await rt.ctx.sessionController.prompt({
              sessionId, requestId, mode: 'queue',
              content: [{ type: 'text', text: `[MEK ${agentId || 'Codex'} follow update]\n${facts}\n${instruction} Do not start, change, stop, or approve work from an automatic update.` }],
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

  function deferProgress(live, turnId, progressHash, delay) {
    live.deferredProgress = { turnId, progressHash }
    if (live.progressTimer) return
    const timer = setTimeout(() => {
      void serialize(() => {
        if (live.progressTimer !== timer) return
        const progress = live.deferredProgress
        clearProgress(live)
        const watch = latest(live)
        if (watch?.turnId === progress.turnId && watch.state === 'running') {
          return observe(live, { threadId: live.threadId, turnId: progress.turnId, state: 'running' }, progress.progressHash)
        }
      }).catch(warn).then(() => deliver(live))
    }, delay)
    live.progressTimer = timer
    timer.unref?.()
  }

  async function observe(live, update, progressHash = fingerprint(update?.progress)) {
    const watch = latest(live)
    if (!watch || update?.threadId !== live.threadId) return
    const sessionId = privateSession(watch.botId)
    if (!sessionId) {
      stop(live)
      await saveWatch(live.threadId, undefined)
      return
    }
    const { turnId, state } = update
    if (!validId(turnId) || !reportable.has(state)) {
      if (!watch.initialized && state === 'idle') await saveWatch(live.threadId, { ...watch, initialized: true })
      return
    }
    if (watch.terminalTurns?.includes(turnId)) return
    const firstSnapshot = !watch.initialized
    const sameTurn = watch.turnId === turnId
    const observedReason = blockerReasons.has(update.reason) ? update.reason : undefined
    const reason = state === 'blocked' ? observedReason ?? (sameTurn ? watch.blockedReason : undefined) : undefined
    const stateChanged = !sameTurn || watch.state !== state || state === 'blocked' && watch.blockedReason !== reason
    const timestamp = now()
    const progressChanged = state === 'running' && progressHash && watch.progressHash !== progressHash
    if (!stateChanged && !progressChanged) return
    const delay = progressInterval - (timestamp - (watch.reportedAt ?? 0))
    if (!stateChanged && delay > 0) {
      deferProgress(live, turnId, progressHash, delay)
      return
    }
    const wasBlocked = sameTurn && (watch.state === 'waiting-approval' || watch.state === 'blocked')
    const kind = state === 'running' ? !stateChanged ? 'progress' : wasBlocked ? 'resumed' : 'started' : undefined
    const lastProgress = sameTurn ? watch.progressHash : undefined
    const deferredProgress = sameTurn ? live.deferredProgress?.progressHash : undefined
    const currentProgress = progressHash && progressHash !== lastProgress ? progressHash : deferredProgress ?? lastProgress
    const next = { ...watch, initialized: true, turnId, state, blockedReason: reason, progressHash: currentProgress }
    clearProgress(live)
    if (terminal.has(state)) next.terminalTurns = [...(watch.terminalTurns ?? []).slice(-19), turnId]
    if (!firstSnapshot || !terminal.has(state)) {
      const sequence = (watch.sequence ?? 0) + 1
      const requestId = 'mek-codex-follow:' + digest(JSON.stringify([watch.id, turnId, sequence]))
      next.sequence = sequence
      next.reportedAt = timestamp
      const progressRevision = currentProgress && currentProgress !== lastProgress ? sequence : undefined
      next.pending = [...(watch.pending ?? []).slice(1 - MAX_PENDING), { requestId, sessionId, turnId, state,
        ...(kind ? { kind } : {}), ...(reason ? { reason } : {}), ...(progressRevision ? { progressRevision } : {}) }]
    }
    await saveWatch(live.threadId, next)
  }

  async function subscribe(connection, threadId, watch) {
    const live = { threadId, watchId: watch.id, controller: new AbortController() }
    active.set(threadId, live)
    try {
      const unsubscribe = await connection.service.follow({ threadId }, update => {
        void serialize(() => observe(live, update)).catch(warn).then(() => deliver(live))
      })
      if (active.get(threadId) !== live) {
        unsubscribe?.()
        throw new Error('The MEK Codex connection changed. Try again.')
      }
      live.unsubscribe = unsubscribe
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
      if (!validThread(threadId) || !validId(watch?.id) || !privateSession(watch.botId)) {
        await saveWatch(threadId, undefined)
      } else if (!active.has(threadId)) {
        try { await subscribe(connection, threadId, watch) } catch (error) { warn(error) }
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
    if (!validThread(threadId)) throw new Error('Choose an exact Codex conversation ID.')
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
        if (!active.has(threadId)) await subscribe(connection, threadId, watch)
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
