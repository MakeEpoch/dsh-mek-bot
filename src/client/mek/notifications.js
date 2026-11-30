import { noticeApprovals } from '../approval-notices.js'
import { call } from '../api.js'
import { createSource, EMPTY_ROSTER, indexRoster } from '../sources.js'
import { copy } from './copy.js'
import { openFeed } from './feed.js'

const FEED_GRACE_MS = 1500
const FALLBACK_MS = 60_000

function receiveNotices(update) {
  const controller = new AbortController()
  const { signal } = controller
  let timer, pending, connected = false
  const schedule = () => {
    if (!connected && !pending && timer === undefined) timer = setTimeout(read, FEED_GRACE_MS)
  }
  async function read() {
    timer = undefined
    pending = call('mek-notices', null, signal)
    try {
      const value = await pending
      if (!signal.aborted && !connected) update(value)
    } catch { /* The stream can recover while the fallback request is unavailable. */ }
    finally {
      pending = undefined
      if (!signal.aborted && !connected && timer === undefined) timer = setTimeout(read, FALLBACK_MS)
    }
  }

  const setDisconnected = () => { connected = false; schedule() }
  const close = openFeed((event, data) => {
    const snapshot = event === 'notices' ? data : event === 'hello' ? data.notices : undefined
    if (snapshot) {
      connected = true
      clearTimeout(timer); timer = undefined
      update(snapshot)
    } else if (event === 'hello' || event === 'lost') setDisconnected()
  })
  const visibility = () => {
    if (document.hidden) setDisconnected()
    else if (!connected) {
      clearTimeout(timer); timer = undefined
      schedule()
    }
  }
  document.addEventListener('visibilitychange', visibility)
  schedule()
  return () => {
    controller.abort()
    clearTimeout(timer)
    document.removeEventListener('visibilitychange', visibility)
    close()
  }
}

export function followNativeNotices(options) {
  const roster = createSource(EMPTY_ROSTER)
  const work = createSource({ approvals: [] })
  const stopWatch = watchNativeNotices({ roster, work }, options)
  let stopFeed, permission, stopped = false
  const sync = () => {
    if (globalThis.Notification?.permission === 'granted') {
      stopFeed ??= receiveNotices(({ approvals, ...value }) => {
        roster.set(indexRoster(value))
        work.set({ approvals })
      })
    } else if (stopFeed) {
      stopFeed()
      stopFeed = undefined
    }
  }
  sync()
  window.addEventListener('focus', sync)
  document.addEventListener('visibilitychange', sync)
  void globalThis.navigator?.permissions?.query({ name: 'notifications' }).then(status => {
    if (stopped) return
    permission = status
    permission.addEventListener('change', sync)
    sync()
  }).catch(() => {})
  return () => {
    stopped = true
    stopWatch()
    stopFeed?.()
    permission?.removeEventListener('change', sync)
    document.removeEventListener('visibilitychange', sync)
    window.removeEventListener('focus', sync)
  }
}

export function watchNativeNotices(team, { notifyClass = globalThis.Notification, storage = globalThis.sessionStorage, since = Date.now(), shownSession = () => team.shown.getSnapshot(), show = id => team.actions.openSession(id) } = {}) {
  const stopApprovals = noticeApprovals({ work: team.work, roster: team.roster, shownSession, openSession: show, since })
  const key = 'mek-bot:noticed-events'
  let told
  try { told = new Set(JSON.parse(storage?.getItem(key) ?? '[]')) } catch { told = new Set() }
  const notes = new Set()
  const sync = () => {
    const view = team.roster.getSnapshot().mekTeam
    if (!view?.config?.notifications || notifyClass?.permission !== 'granted') return
    for (const event of view.events ?? []) {
      if (!event.attention || event.readAt || event.at < since || told.has(event.id)) continue
      told.add(event.id)
      try { storage?.setItem(key, JSON.stringify([...told].slice(-500))) } catch { /* Notifications still deduplicate during this pane's lifetime. */ }
      const note = new notifyClass(copy('Team update needs attention', '团队有事项需要处理'), { body: `${event.botName ?? 'Bot'}: ${event.summary}`, tag: `mek-team-${event.id}` })
      notes.add(note)
      note.onclick = () => { window.focus(); show(view.config.supervisorBotId ?? event.botId); note.close() }
      note.onclose = () => notes.delete(note)
    }
  }
  const stop = team.roster.subscribe(sync); sync()
  return () => { stop(); stopApprovals(); for (const note of notes) note.close() }
}
