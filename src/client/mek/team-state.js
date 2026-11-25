import { call } from '../api.js'
import { createSource, EMPTY_ROSTER, indexRoster } from '../sources.js'
import { openFeed } from './feed.js'

const NO_WORK = { bots: {}, approvals: [] }
const setChanged = (source, value) => {
  if (JSON.stringify(source.getSnapshot()) !== JSON.stringify(value)) source.set(value)
}

// The pane and desktop notices share one roster and one conditional state read.
export function createTeamState(locale) {
  const roster = createSource(EMPTY_ROSTER)
  const activity = createSource({})
  const work = createSource(NO_WORK)
  const memoryNews = createSource({})
  const error = createSource(null)
  let liveKey, newsKey, controller, pending, queued

  async function load(signal) {
    const current = roster.getSnapshot()
    const value = await call('state', { since: current.revision, models: current.modelsKey ?? '', locale, live: liveKey, taskSummary: true }, signal)
    if (signal.aborted) return
    liveKey = value.liveKey
    error.set(null)
    if (!value.unchanged) {
      roster.set(indexRoster(value))
    } else {
      const changed = {}
      if (value.connectors !== undefined && JSON.stringify(value.connectors) !== JSON.stringify(current.connectors ?? [])) changed.connectors = value.connectors
      if (value.capabilityStatuses !== undefined && JSON.stringify(value.capabilityStatuses) !== JSON.stringify(current.capabilityStatuses ?? {})) changed.capabilityStatuses = value.capabilityStatuses
      if (Object.keys(changed).length) roster.set({ ...current, ...changed })
    }
    if (value.activity !== undefined) setChanged(activity, value.activity)
    if (value.work !== undefined) setChanged(work, value.work)
    if (value.memoryNews !== undefined) {
      const key = JSON.stringify(value.memoryNews)
      if (key !== newsKey) {
        const opening = newsKey === undefined
        newsKey = key
        memoryNews.set(state => Object.fromEntries(Object.entries(value.memoryNews).map(([id, entry]) => [id,
          state[id]?.at === entry.at ? state[id] : { ...entry, seen: opening ? 0 : Date.now() }])))
      }
    }
  }

  function refresh() {
    if (!controller) return Promise.resolve()
    if (pending) {
      // A mutation or event can arrive after the running request took its snapshot.
      queued ??= pending.catch(() => {}).then(() => { queued = null; return refresh() })
      return queued
    }
    const { signal } = controller
    pending = load(signal).catch(failure => { if (!signal.aborted) error.set(failure); throw failure })
      .finally(() => { pending = null })
    return pending
  }

  function start() {
    controller = new AbortController()
    const read = () => void refresh().catch(() => {})
    const stopFeed = openFeed(event => { if (['hello', 'revision', 'live'].includes(event)) read() })
    const timer = setInterval(read, 15_000)
    read()
    return () => { controller.abort(); controller = null; stopFeed(); clearInterval(timer) }
  }

  return { roster, activity, work, memoryNews, error, refresh, start }
}
