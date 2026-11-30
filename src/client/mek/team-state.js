import { call } from '../api.js'
import { createSource, EMPTY_ROSTER, indexRoster } from '../sources.js'
import { openFeed } from './feed.js'

const NO_WORK = { bots: {}, approvals: [] }
const FEED_GRACE_MS = 1500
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

  function apply(value, incremental = false) {
    const current = roster.getSnapshot()
    const { unchanged, liveKey: key, work: nextWork, activity: nextActivity, memoryNews: nextNews, ...fields } = value
    liveKey = key
    error.set(null)
    if (!incremental && !unchanged) {
      roster.set(indexRoster(fields))
    } else {
      const changes = Object.fromEntries(Object.entries(fields).filter(([name, entry]) =>
        name !== 'revision' && (incremental || JSON.stringify(entry) !== JSON.stringify(current[name]))))
      if (Object.keys(changes).length) {
        const next = { ...current, ...changes, revision: fields.revision ?? current.revision }
        roster.set('bots' in changes || 'rooms' in changes || 'agents' in changes ? indexRoster(next) : next)
      }
    }
    if (nextActivity !== undefined) setChanged(activity, nextActivity)
    if (nextWork !== undefined) setChanged(work, nextWork)
    if (nextNews !== undefined) {
      const nextKey = JSON.stringify(nextNews)
      if (nextKey !== newsKey) {
        const opening = newsKey === undefined
        newsKey = nextKey
        memoryNews.set(state => Object.fromEntries(Object.entries(nextNews).map(([id, entry]) => [id,
          state[id]?.at === entry.at ? state[id] : { ...entry, seen: opening ? 0 : Date.now() }])))
      }
    }
  }

  function activate() {
    const controller = new AbortController()
    const { signal } = controller
    let pending, queued, timer, pushVersion = 0, streaming = false
    async function load() {
      const version = pushVersion
      const current = roster.getSnapshot()
      try {
        const value = await call('state', { since: current.revision, models: current.modelsKey ?? '', locale, live: liveKey, taskSummary: true }, signal)
        if (!signal.aborted && version === pushVersion) apply(value)
      } catch (failure) {
        if (!signal.aborted && version === pushVersion) error.set(failure)
        throw failure
      }
    }
    function refresh() {
      if (signal.aborted) return Promise.resolve()
      if (pending) {
        // A mutation or event can arrive after the running request took its snapshot.
        queued ??= pending.catch(() => {}).then(() => { queued = null; return refresh() })
        return queued
      }
      pending = load().finally(() => { pending = null })
      return pending
    }
    readActive = refresh
    function fallback(delay) {
      if (!streaming && !signal.aborted && timer === undefined) timer = setTimeout(async () => {
        timer = undefined
        await refresh().catch(() => {})
        fallback(CATCH_UP_MS)
      }, delay)
    }
    const stopFeed = openFeed((event, data) => {
      if (event === 'lost' || event === 'hello') {
        streaming = false
        fallback(FEED_GRACE_MS)
      } else if (event === 'team-state' || (streaming && event === 'team-patch')) {
        streaming = true
        pushVersion++
        clearTimeout(timer)
        timer = undefined
        apply(data, event === 'team-patch')
      }
    }, { state: true })
    fallback(FEED_GRACE_MS)
    return () => {
      readActive = undefined
      controller.abort()
      stopFeed()
      clearTimeout(timer)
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
