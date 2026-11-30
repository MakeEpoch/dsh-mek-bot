const BATCH_MS = 300
const RECONCILE_MS = 60_000

export function createStateFeed(read, send, warn) {
  const subscribers = new Map()
  let timer, reconcile, reading = false, dirty = false
  let previous = new Map()

  async function flush() {
    timer = undefined
    if (subscribers.size === 0) return
    dirty = false
    reading = true
    const clients = [...subscribers.keys()]
    try {
      const state = await read()
      const fields = new Map(Object.entries(state)
        .map(([key, value]) => [key, JSON.stringify(value)]).filter(([, json]) => json !== undefined))
      const removed = [...previous.keys()].some(key => !fields.has(key))
      const keys = [...fields.keys()].filter(key => key !== 'revision' && key !== 'liveKey' && fields.get(key) !== previous.get(key))
      const patch = keys.length ? {
        ...Object.fromEntries(keys.map(key => [key, state[key]])), revision: state.revision, liveKey: state.liveKey,
      } : null
      for (const client of clients) {
        const baseline = subscribers.get(client)
        if (baseline === undefined) continue
        if (!baseline || removed) send(client, 'team-state', state)
        else if (patch) send(client, 'team-patch', patch)
        if (subscribers.has(client)) subscribers.set(client, true)
      }
      previous = fields
    } catch (error) {
      warn(error)
    } finally {
      reading = false
      if (dirty) invalidate()
    }
  }

  function invalidate() {
    if (subscribers.size === 0) return
    dirty = true
    if (!reading && timer === undefined) timer = setTimeout(flush, BATCH_MS)
  }

  function add(client) {
    subscribers.set(client, false)
    if (reconcile === undefined) {
      reconcile = setInterval(invalidate, RECONCILE_MS)
      reconcile.unref?.()
    }
    invalidate()
  }

  function remove(client) {
    if (!subscribers.delete(client) || subscribers.size > 0) return
    clearTimeout(timer)
    clearInterval(reconcile)
    timer = reconcile = undefined
    previous.clear()
  }

  return { add, remove, invalidate }
}
