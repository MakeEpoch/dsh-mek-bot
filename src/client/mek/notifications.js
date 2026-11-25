import { noticeApprovals } from '../approval-notices.js'
import { copy } from './copy.js'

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
