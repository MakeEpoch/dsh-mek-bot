import { call } from '../api.js'
import { createSource, EMPTY_ROSTER, indexRoster } from '../sources.js'
import { openFeed } from './feed.js'

const NO_WORK = { bots: {}, approvals: [] }
const REFRESH_WINDOW_MS = 300
const CATCH_UP_MS = 60_000
const setChanged = (source, value) => {
  if (JSON.stringify(source.getSnapshot()) !== JSON.stringify(value)) source.set(value)
}

// Keep the snapshot across visits, and only synchronize it while the pane is visible.
export function createTeamState(locale) {
  const roster = createSource(EMPTY_ROSTER)
  const activity = createSource({})
  const work = createSource(NO_WORK)
  const memoryNews = createSource({})
  const error = createSource(null)
  let liveKey, newsKey, readActive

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

  function activate() {
    const controller = new AbortController()
    const { signal } = controller
    let pending, queued, scheduled
    function refresh() {
      if (signal.aborted) return Promise.resolve()
      if (pending) {
        // A mutation or event can arrive after the running request took its snapshot.
        queued ??= pending.catch(() => {}).then(() => { queued = null; return refresh() })
        return queued
      }
      pending = load(signal).catch(failure => { if (!signal.aborted) error.set(failure); throw failure })
        .finally(() => { pending = null })
      return pending
    }
    readActive = refresh
    const read = () => void refresh().catch(() => {})
    const stopFeed = openFeed(event => {
      if (event !== 'hello' && event !== 'revision' && event !== 'live') return
      scheduled ??= setTimeout(() => { scheduled = undefined; read() }, REFRESH_WINDOW_MS)
    })
    // The feed does not report all catalog, connector and capability changes.
    const timer = setInterval(read, CATCH_UP_MS)
    read()
    return () => {
      readActive = undefined
      controller.abort()
      stopFeed()
      clearTimeout(scheduled)
      clearInterval(timer)
    }
  }

  function start(panelInfo, panelId) {
    let stop
    const sync = () => {
      if (!document.hidden && (!panelInfo || panelInfo.getSnapshot().activePanelId === panelId)) {
        stop ??= activate()
      } else {
        stop?.()
        stop = undefined
      }
    }
    const unsubscribe = panelInfo?.subscribe(sync)
    document.addEventListener('visibilitychange', sync)
    sync()
    return () => {
      unsubscribe?.()
      document.removeEventListener('visibilitychange', sync)
      stop?.()
    }
  }

  return { roster, activity, work, memoryNews, error, refresh: () => readActive?.() ?? Promise.resolve(), start }
}
