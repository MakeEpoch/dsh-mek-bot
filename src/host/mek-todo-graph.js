// One synchronous read pass. Never carry the index across an await or a mutation.
export function todoGraph(tasks, get) {
  const byParent = new Map()
  const memo = new Map()
  for (const task of tasks) {
    if (!task.parentId) continue
    if (!byParent.has(task.parentId)) byParent.set(task.parentId, [])
    byParent.get(task.parentId).push(task)
  }
  const children = task => byParent.get(task.id) ?? []
  const predecessors = task => [...new Set([...task.dependencies, ...(task.parentId ? get(task.rootId).dependencies : [])])].map(get)
  const ready = task => predecessors(task).every(accepted)
  const validInputs = task => predecessors(task).every(item => accepted(item) && (!task.inputVersions || task.inputVersions[item.id] === item.resultVersion))
  function accepted(task) {
    if (task.status !== 'completed') return false
    if (memo.has(task.id)) return memo.get(task.id)
    // Fail closed for malformed cycles in old data.
    memo.set(task.id, false)
    const value = validInputs(task) && children(task).every(accepted)
    memo.set(task.id, value)
    return value
  }
  return { children, predecessors, ready, validInputs, accepted }
}

// A ready prerequisite may move ahead of a recent peer, but never ahead
// of an explicit order or a job waiting more than 15 minutes longer.
export function dispatchOrder(tasks, wantsStart, index) {
  const dependents = new Map()
  for (const task of tasks) {
    if (!wantsStart(task)) continue
    for (const prior of index.predecessors(task)) {
      if ((task.roomId ?? task.botId) !== (prior.roomId ?? prior.botId)) continue
      dependents.set(prior.id, (dependents.get(prior.id) ?? 0) + 1)
    }
  }
  const effectiveTime = task => task.createdAt - Math.min(3, dependents.get(task.id) ?? 0) * 300_000
  return tasks.slice().sort((a, b) => Number(!a.startRequested) - Number(!b.startRequested)
    || (a.boardOrder ?? Infinity) - (b.boardOrder ?? Infinity)
    || effectiveTime(a) - effectiveTime(b) || a.createdAt - b.createdAt)
}
