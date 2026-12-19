import { createHash } from 'node:crypto'
import { own, refuse } from './mek-safe.js'

// Tool arguments are lossless JSON. Sort object keys, preserving step and
// criterion order. Keep a digest rather than another copy of the instructions.
export function planFingerprint(spec) {
  const json = JSON.stringify(spec, (_, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)
  return createHash('sha256').update(json).digest('hex')
}

// Include old attempts: a correction does not make a previous implementer
// independent. Follow parent links rather than excluding the entire team.
export function installDeliverySafety(rt, { all, get, workOf }) {
  const work = id => own(rt.state.mekTasks?.works, id)
  const reviewFor = source => all().find(item => item.reviewOf === source.id)
  function participants(source) {
    const members = new Set([source.worker])
    const ids = new Set(source.attempts)
    if (source.workId) ids.add(source.workId)
    for (const item of Object.values(rt.state.mekTasks?.works ?? {})) {
      if (item.rootId !== get(source.rootId).executionId) continue
      const seen = new Set()
      for (let current = item; current && !seen.has(current.id); current = work(current.parent)) {
        if (ids.has(current.id)) {
          if (item.to) members.add(item.to)
          break
        }
        seen.add(current.id)
      }
    }
    return members
  }
  function independent(check) {
    if (!check?.reviewOf) return
    const source = get(check.reviewOf)
    if (check.rootId !== source.rootId || participants(source).has(check.worker)
      || (workOf(check) && workOf(check).to !== check.worker)) {
      refuse('Independent review cannot be performed by an implementation participant. Choose another reviewer.')
    }
  }
  rt.mekCheckTodoDelegate = ({ parent, to }) => {
    if (!parent || !to) return
    const seen = new Set()
    for (let current = work(parent); current && !seen.has(current.id); current = work(current.parent)) {
      seen.add(current.id)
      const source = all().find(item => item.managedPlan && item.workId === current.id)
      if (!source) continue
      if (source.reviewOf) refuse('Independent reviewers cannot delegate implementation.')
      if (reviewFor(source)?.worker === to) refuse('This member is reserved for independent review. Choose another implementer.')
      break
    }
  }
  return { independent, reviewFor }
}
