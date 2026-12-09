import { projectBoard } from './board-model.js'
import { currentPart } from '../text.js'
import { conversationTasks, indexTaskInputs, taskFingerprint } from './task-views.js'

const KEY = 'mek-bot:task-inbox:v1'
export function createTaskInbox(storage, events = globalThis.window) {
  if (storage === undefined) { try { storage = globalThis.localStorage } catch { /* Browser privacy settings can deny storage entirely. */ } }
  let broken = false
  const listeners = new Set()
  const read = () => { if (broken) return null; try { const v = JSON.parse(storage?.getItem(KEY)); return v?.version === 1 && v.seen && typeof v.seen === 'object' && !Array.isArray(v.seen) ? v : null } catch { return null } }
  let saved = read(), byTarget = new Map(), fingerprints = new WeakMap(), version = 0
  const publish = () => { version++; for (const listener of listeners) listener() }
  const persist = () => { try { storage?.setItem(KEY, JSON.stringify(saved)) } catch { broken = true } }
  const fingerprintFor = entry => {
    if (!fingerprints.has(entry)) fingerprints.set(entry, taskFingerprint(entry))
    return fingerprints.get(entry)
  }
  const update = roster => {
    if (!roster.ready) return
    byTarget = new Map()
    fingerprints = new WeakMap()
    const inputs = indexTaskInputs(roster)
    for (const subject of [...roster.bots, ...roster.rooms]) {
      const view = conversationTasks(roster, subject.id, inputs)
      const group = Boolean(roster.roomsById[subject.id])
      const parts = (group ? subject.ownParts : subject.parts) ?? []
      const board = projectBoard(view, [], [currentPart(subject), ...parts], group)
      byTarget.set(subject.id, Object.values(board).flat())
    }
    if (!saved) {
      // An upgrade is not a stream of new tasks. Baseline only this first view;
      // records arriving later remain unread across refreshes.
      saved = { version: 1, seen: Object.fromEntries([...byTarget.values()].flat().map(entry => [entry.key, fingerprintFor(entry)])) }
      persist()
    }
    publish()
  }
  const unread = entry => !!saved && saved.seen[entry.key] !== fingerprintFor(entry)
  const acknowledge = entry => {
    if (!saved) return
    const fingerprint = taskFingerprint(entry)
    if (saved.seen[entry.key] === fingerprint) return
    // Merge another tab's acknowledgements before writing; only this exact
    // rendered version is acknowledged, never a newer arrival with the same id.
    const latest = read()
    if (latest) saved.seen = { ...saved.seen, ...latest.seen }
    saved.seen[entry.key] = fingerprint
    persist(); publish()
  }
  const onStorage = event => { if (event.key === KEY) { saved = read() ?? saved; publish() } }
  return {
    update, unread, acknowledge,
    has: (target, bucket) => byTarget.get(target)?.some(entry => (!bucket || entry.bucket === bucket) && unread(entry)) ?? false,
    getSnapshot: () => version,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) },
    start: () => { events?.addEventListener('storage', onStorage); return () => { events?.removeEventListener('storage', onStorage); listeners.clear() } },
  }
}
