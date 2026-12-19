// Read only the owner's assignments in this conversation and project.
// Derive experience from durable outcomes, never from untrusted report prose.
import { own, refuse } from './mek-safe.js'

const mixed = Symbol('mixed projects')
export function planningScope(rt, self, sessionId, roomId, projectId, taskId, { optional = false } = {}) {
  const { state } = rt
  const roots = state.mekTasks?.roots
  const projects = new Map()
  const titles = new Map()
  const register = (id, project) => {
    if (!id || !project) return
    projects.set(id, projects.has(id) && projects.get(id) !== project ? mixed : project)
  }
  for (const [id, root] of Object.entries(roots ?? {})) register(id, root.projectId)
  const todos = state.mekTodos?.tasks
  for (const todo of Object.values(todos ?? {})) {
    const id = todo.executionId ?? own(todos, todo.rootId)?.executionId
    register(id, todo.projectId ?? todo.boardLink?.projectId)
    if (todo.workId) titles.set(todo.workId, todo.title)
  }
  const mine = root => root?.owner === self && root.originSessionId === sessionId
  const current = taskId ? own(roots, taskId) : roots && rt.mekTaskForSession?.(sessionId)
  const root = mine(current) ? current : undefined
  if (taskId && !root) {
    if (optional) return
    refuse('Choose a task owned in this conversation.')
  }
  const rootId = taskId ?? root?.id
  const bound = projects.get(rootId)
  if (bound && projectId && bound !== projectId) {
    if (optional) return
    refuse('The task and project scopes do not match.')
  }
  const project = projectId ?? bound
  const includes = item => project !== mixed && mine(own(roots, item.rootId)) && projects.get(item.rootId) === project
  return { self, roomId, rootId, includes, titles }
}

const tokens = value => Number.isSafeInteger(value) && value >= 0
export function metered(record) {
  return record?.usageComplete === true && Number.isSafeInteger(record.usage?.calls)
    && record.usage.calls > 0 && tokens(record.usage.total)
}

export function planningBudget(rt, scope) {
  const policy = scope.rootId && own(rt.state.mekPolicy?.tasks, scope.rootId)
  const { maxTokens = null, deadlineAt = null } = { ...rt.config?.taskPolicy, ...policy?.limits }
  const known = metered(policy)
  const remainingTokens = maxTokens !== null && known ? Math.max(0, maxTokens - policy.usage.total) : null
  const status = deadlineAt !== null && deadlineAt <= Date.now() ? 'deadline_reached'
    : remainingTokens === 0 ? 'exhausted'
      : maxTokens !== null && policy?.usageComplete === false ? 'usage_incomplete'
        : 'check_before_dispatch'
  return { maxTokens, remainingTokens, deadlineAt, status }
}

// Only identical objectives after whitespace/punctuation cleanup. Never fold
// case in paths, discard versions or learn a global rule from a local failure.
const key = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().replace(/[。！？!?]+$/u, '') : ''
export function median(values) {
  if (!values.length) return null
  values.sort((a, b) => a - b)
  const middle = Math.floor(values.length / 2)
  return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2
}

export function pastOutcomes(state, scope, objective, candidates) {
  const wanted = key(objective)
  const byWorker = new Map()
  if (wanted.length < 3) return byWorker
  const roots = state.mekTasks?.roots
  const workers = new Map()
  for (const work of Object.values(state.mekTasks?.works ?? {})) {
    if (work.rootId === scope.rootId || !scope.includes(work)) continue
    // An entire root's tracked usage is comparable only for single-executor
    // tasks. Include all attempts and branches in this check.
    if (!workers.has(work.rootId)) workers.set(work.rootId, new Set())
    workers.get(work.rootId).add(work.to)
    if (!candidates.has(work.to) || work.room !== scope.roomId || work.from !== scope.self) continue
    if (!['completed', 'failed', 'blocked', 'unknown'].includes(work.status)) continue
    const root = own(roots, work.rootId)
    const title = scope.titles.get(work.id)
    const matches = title ? [title] : [root.goal, root.title, work.instruction]
    if (!matches.some(value => key(value) === wanted)) continue
    if (!byWorker.has(work.to)) byWorker.set(work.to, [])
    byWorker.get(work.to).push(work)
  }
  const results = new Map()
  for (const [id, matches] of byWorker) {
    const sample = matches.sort((a, b) => (b.resultAt ?? b.createdAt) - (a.resultAt ?? a.createdAt)).slice(0, 12)
    const durations = [], totals = new Map()
    let accepted = 0, revised = 0, failed = 0, blocked = 0, unknown = 0
    for (const work of sample) {
      if (work.status === 'unknown') { unknown++; continue }
      if (work.status === 'blocked') { blocked++; continue }
      if (work.status === 'failed') { failed++; continue }
      accepted++
      if (work.previous || work.attempt > 1) revised++
      if (tokens(work.createdAt) && tokens(work.resultAt) && work.resultAt > work.createdAt) durations.push(work.resultAt - work.createdAt)
      const meter = own(state.mekPolicy?.tasks, work.rootId)
      if (workers.get(work.rootId).size === 1 && own(roots, work.rootId)?.status === 'completed' && metered(meter)) {
        totals.set(work.rootId, meter.usage.total)
      }
    }
    results.set(id, {
      samples: sample.length, accepted, revised, failed, blocked, unknown,
      timed: durations.length, medianReturnMs: median(durations),
      measuredRoots: totals.size, medianRootTokens: median([...totals.values()]),
    })
  }
  return results
}

export function lessons(history) {
  if (!history) return ''
  const steps = []
  if (history.unknown) steps.push('Reconcile prior receipts before repeating any external action.')
  if (history.failed || history.blocked) steps.push('Check prerequisites and environment first. If still blocked, report the missing requirement before retrying.')
  if (history.revised) steps.push('Check each criterion against fresh evidence before returning the result.')
  if (!steps.length) return ''
  return `Same conversation and objective, ${history.samples} prior assignments: ${history.failed} failed, ${history.blocked} blocked, ${history.unknown} uncertain, ${history.revised} accepted after revision. ${steps.join(' ')}`
}
