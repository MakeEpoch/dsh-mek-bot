import { indexTaskInputs, isEnded } from './task-views.js'

const actionStates = new Set(['needs_report', 'needs_user', 'review', 'blocked', 'failed', 'unknown', 'needs_decision', 'waiting_approval', 'waiting_secret', 'waiting_browser'])
const rank = item => item.waitForUser || item.decision ? 0 : actionStates.has(item.status) ? 1 : ['running', 'queued'].includes(item.status) ? 2 : 3
const compare = (a, b) => rank(a) - rank(b) || (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0) || a.id.localeCompare(b.id)

// One summary per goal. An execution tree already represented by a plan is
// excluded by indexTaskInputs. Group work belongs to the group, never a member's DM.
export function deliveries(roster) {
  const { legacy, groupBySession } = indexTaskInputs(roster)
  const roots = []
  const children = new Map()
  const seen = new Set()
  function add(record, target) {
    if (seen.has(record.id) || isEnded(record) || !(roster.byId[target] || roster.roomsById[target])) return
    seen.add(record.id)
    const steps = children.get(record.id) ?? []
    const focus = [record, ...steps.filter(item => !isEnded(item))].sort(compare)[0]
    roots.push({ record, target, focus, attention: rank(focus) < 2, total: steps.length, done: steps.filter(item => item.status === 'completed').length })
  }
  for (const task of roster.todos ?? []) {
    if (!task.parentId) continue
    if (!children.has(task.rootId)) children.set(task.rootId, [])
    children.get(task.rootId).push(task)
  }
  for (const task of roster.todos ?? []) if (!task.parentId) add(task, task.roomId ?? task.botId)
  for (const [target, tasks] of legacy) for (const task of tasks) {
    const origin = groupBySession.get(task.originSessionId) ?? task.roomIds?.[0] ?? task.work?.find(item => item.fromRoom)?.fromRoom ?? task.owner
    if (origin === target) add(task, target)
  }
  return roots.sort((a, b) => compare(a.focus, b.focus))
}

// When a source panel is open it owns selection, even if another result
// arrives first. Never show a different goal beside an ended or removed task.
export function currentDelivery(items, sourceId, todos = []) {
  if (!sourceId) return items[0]
  const source = todos.find(task => task.id === sourceId)
  const item = items.find(entry => entry.record.id === (source?.rootId ?? sourceId))
  // Keep the same goal when a selected step ends, but follow its next action
  // (in particular the parent's final review) instead of the finished step.
  if (!item || !source || source === item.focus || isEnded(source)) return item
  return { ...item, focus: source, attention: rank(source) < 2 }
}
