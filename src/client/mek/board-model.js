const waitingForUser = new Set(['needs_user', 'waiting_approval', 'waiting_secret'])
const closed = new Set(['cancelled', 'archived', 'ended', 'retired'])

export const boardColumns = [
  { id: 'todo', title: ['To do', '待办'] },
  { id: 'doing', title: ['In progress', '进行中'] },
  { id: 'review', title: ['Review', '待验收'] },
  { id: 'done', title: ['Done', '已完成'] },
]

function taskColumn(entry, children) {
  const { record, kind } = entry
  if (closed.has(record.status ?? record.state)) return 'closed'
  if (record.status === 'completed') return 'done'
  if (kind === 'schedule' || record.status === 'needs_start' || (kind === 'todo' && !record.startRequested)) return 'todo'
  if (record.status === 'review') return 'review'
  if (kind === 'todo' && !record.paused && record.startRequested && children.length > 0 && children.every(item => item.status === 'completed')) return 'review'
  return 'doing'
}

function recent(a, b) {
  const an = a.record.updatedAt ?? a.record.createdAt ?? 0
  const bn = b.record.updatedAt ?? b.record.createdAt ?? 0
  return bn - an || a.key.localeCompare(b.key)
}

function order(a, b) {
  const an = a.record.boardOrder ?? Number.MAX_SAFE_INTEGER
  const bn = b.record.boardOrder ?? Number.MAX_SAFE_INTEGER
  return an - bn || (a.record.createdAt ?? 0) - (b.record.createdAt ?? 0) || a.key.localeCompare(b.key)
}

export function projectBoard(view, historical, browserSessions, group) {
  const onBoard = record => group ? record.roomId === view.target : !record.roomId && record.botId === view.target
  const existing = [...view.plans, ...view.tasks].filter(entry => {
    if (entry.kind === 'todo') return onBoard(entry.record)
    if (entry.kind === 'legacy' && !group) {
      return !entry.originGroup && (!entry.record.roomIds?.length || browserSessions.includes(entry.record.originSessionId))
    }
    return true
  })
  const visible = new Set(existing.map(entry => entry.record.id))
  const independent = view.todos.filter(task => onBoard(task) && !visible.has(task.id) && task.parentId && (task.boardCard || (task.worker && task.criteria?.length)))
  const childrenByParent = new Map()
  for (const task of view.todos) if (task.parentId) {
    if (!childrenByParent.has(task.parentId)) childrenByParent.set(task.parentId, [])
    childrenByParent.get(task.parentId).push(task)
  }
  const timelineRefs = new Map()
  for (const { record } of existing) {
    const ref = record.groupTimeline ?? record.groupTimelines?.[view.target]
    if (ref && browserSessions.includes(ref.sessionId)) {
      if (!timelineRefs.has(ref.sessionId)) timelineRefs.set(ref.sessionId, new Set())
      timelineRefs.get(ref.sessionId).add(ref.treeId)
    }
  }
  const entries = [
    ...existing,
    ...independent.map(record => ({
      key: `${view.target}:work:${record.id}`, record, target: view.target, kind: 'todo', bucket: record.startRequested ? 'tasks' : 'todos',
    })),
    ...historical.filter(card => !timelineRefs.get(card.sessionId)?.has(card.treeId))
      .map(record => ({ key: `timeline:${record.sessionId}:${record.treeId}`, kind: 'timeline', record })),
  ]
  const byColumn = { todo: [], doing: [], review: [], done: [], closed: [] }
  for (const entry of entries) {
    const children = childrenByParent.get(entry.record.id) ?? []
    const column = entry.kind === 'timeline' && !closed.has(entry.record.status) ? entry.record.column : taskColumn(entry, children)
    const needsMe = waitingForUser.has(entry.record.status) || Boolean(entry.record.waitForUser) ||
      (column === 'review' && (entry.record.reviewer === 'user' || (entry.record.reviewer !== 'coordinator' && entry.kind === 'todo' && !entry.record.roomId)))
    byColumn[column].push({ ...entry, column, needsMe })
  }
  byColumn.todo.sort(order)
  for (const column of ['doing', 'review', 'done', 'closed']) byColumn[column].sort(recent)
  return byColumn
}
