const ended = status => ['completed', 'cancelled', 'archived', 'ended'].includes(status)
export const isEnded = record => ended(record.status ?? record.state)
function append(map, key, value) {
  if (key === undefined || key === null) return
  if (!map.has(key)) map.set(key, [])
  map.get(key).push(value)
}

export function indexTaskInputs(roster) {
  const todos = new Map(), legacy = new Map(), rules = new Map(), groupBySession = new Map()
  const planned = new Set()
  for (const room of roster.rooms) {
    for (const id of [room.id, room.sessionId, ...(room.ownParts ?? []), ...Object.values(room.sessions ?? {}), ...(room.parts ?? [])]) {
      if (id) groupBySession.set(id, room.id)
    }
  }
  for (const task of roster.todos ?? []) {
    if (task.executionId) planned.add(task.executionId)
    const worker = roster.roomsById[task.worker] ? undefined : task.worker
    for (const target of new Set([task.roomId, task.botId, worker])) append(todos, target, task)
  }
  for (const task of roster.tasks ?? []) {
    if (planned.has(task.id)) continue
    const targets = new Set([task.owner, groupBySession.get(task.originSessionId), ...(task.roomIds ?? [])])
    for (const work of task.work ?? []) {
      targets.add(work.fromRoom)
      targets.add(work.room)
    }
    for (const target of targets) append(legacy, target, task)
  }
  for (const rule of roster.todoSchedules?.rules ?? []) append(rules, rule.target, rule)
  return { todos, legacy, rules, groupBySession }
}

export function conversationTasks(roster, sessionId, inputs = indexTaskInputs(roster)) {
  const room = roster.roomsById[sessionId]
  const target = room?.id ?? roster.byId[sessionId]?.id ?? sessionId
  const todos = inputs.todos.get(target) ?? []
  const ids = new Set(todos.map(task => task.id))
  const byRoot = new Map()
  for (const task of todos) if (task.rootId !== task.id) append(byRoot, task.rootId, task)
  const roots = todos.filter(task => !task.parentId || !ids.has(task.rootId))
  const plans = roots.filter(task => !task.startRequested)
  const active = roots.filter(task => task.startRequested)
  const legacy = inputs.legacy.get(target) ?? []
  const rules = inputs.rules.get(target) ?? []
  const entry = (kind, record, bucket) => ({ key: `${target}:${bucket}:${kind}:${record.id}`, kind, record, target, bucket, related: byRoot.get(record.id) ?? [], ...(kind === 'legacy' && { originGroup: inputs.groupBySession.get(record.originSessionId) }) })
  const attention = /review|needs_|blocked|failed|unknown|waiting_approval/
  const priority = item => attention.test(item.record.status) || item.related.some(child => attention.test(child.status)) ? 0 : /running|queued/.test(item.record.status ?? '') ? 1 : 2
  const sort = (a, b) => Number(isEnded(a.record)) - Number(isEnded(b.record)) || priority(a) - priority(b) || (b.record.createdAt ?? 0) - (a.record.createdAt ?? 0) || a.record.id.localeCompare(b.record.id)
  return { target, todos,
    plans: [...plans.map(task => entry('todo', task, 'todos')), ...rules.map(rule => entry('schedule', rule, 'todos'))].sort(sort),
    tasks: [...active.map(task => entry('todo', task, 'tasks')), ...legacy.map(task => entry('legacy', task, 'tasks'))].sort(sort) }
}

// A member may see a group assignment in their work list. Only its source
// conversation may display the full task, including when opened from history.
export function sourceTask(view, taskId, group) {
  return [...view.tasks, ...view.plans].find(entry => {
    if (entry.record.id !== taskId && !entry.related.some(task => task.id === taskId)) return false
    const task = entry.record
    if (entry.kind === 'todo') return group ? task.roomId === view.target : !task.roomId && task.botId === view.target
    if (entry.kind !== 'legacy') return false
    return group || (!entry.originGroup && !task.roomIds?.length && !task.work?.some(work => work.room || work.fromRoom))
  })
}

export { taskFingerprint } from '../../shared/task-fingerprint.js'
