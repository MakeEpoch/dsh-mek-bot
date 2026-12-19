// A reviewer may run in a different directory. Anchor relative paths in the
// delivery session once. Only DSH's successful read event proves observation,
// and only for the same filesystem target AND version as the source report.
import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { own, refuse } from './mek-safe.js'

function stamp(target, version) {
  if (!target?.targetKey || !version) return null
  return createHash('sha256').update(JSON.stringify([target.targetKey, version])).digest('hex')
}

async function identify(fs, reference, cwd) {
  const unresolved = { reference, version: null }
  if (!reference?.trim() || /^[a-z][\w+.-]*:\/\//i.test(reference) || !fs) return unresolved
  // Never interpret an unbound relative reference in the server's own cwd.
  if (!isAbsolute(reference) && !isAbsolute(cwd ?? '')) return unresolved
  try {
    const target = await fs.resolve(reference, { cwd })
    const info = await fs.stat(target)
    if (!isAbsolute(target.displayPath) || info?.type !== 'file') return unresolved
    return { reference: target.displayPath, version: stamp(target, info.version) }
  } catch {
    // Keep the reference visible, but never count an unavailable file as read.
    return unresolved
  }
}

export function reviewFiles(rt, { all, get, workOf }) {
  const observed = new WeakMap()
  // A blocked intermediate attempt (possibly with a diagnostic attachment)
  // cannot clear or replace the last successful delivery's checklist.
  function previous(work) {
    const seen = new Set()
    let id = work.previous
    while (id && !seen.has(id)) {
      seen.add(id)
      const prior = own(rt.state.mekTasks?.works, id)
      if (!prior || prior.rootId !== work.rootId) break
      if (prior.report?.status === 'completed' && prior.report.artifacts?.length) return prior.report.artifacts
      id = prior.previous
    }
  }
  const revision = work => work.report?.artifacts?.length ? work.report.artifacts : previous(work) ?? []
  const sourceOf = task => workOf(get(task.reviewOf))

  async function delivery(work, args, session) {
    const references = args.artifacts?.length ? args.artifacts : previous(work)
    if (!references?.length) return {}
    const cwd = rt.sessionFolder?.(session)
    const fs = rt.ctx.get?.('fs')
    const artifacts = [], artifactVersions = []
    for (const reference of references) {
      const item = await identify(fs, reference, cwd)
      artifacts.push(item.reference)
      artifactVersions.push(item.version)
    }
    return { artifacts, artifactVersions }
  }

  rt.ctx.on('fs/observed', (target, observation, actor) => {
    if (observation?.kind !== 'present' || actor?.name !== 'read' || !actor.agent?.id) return
    const id = rt.mekCurrentWorks?.(actor.agent.id)?.[0]
    if (!id) return
    const task = all().find(item => item.reviewOf && item.workId === id)
    if (!task) return
    const work = workOf(task), source = sourceOf(task)
    const version = stamp(target, observation.version)
    if (!work || !version || !source?.report?.artifactVersions?.includes(version)) return
    const seen = observed.get(work) ?? new Set()
    seen.add(version)
    observed.set(work, seen)
  })

  // Persist the source binding on the review report so acceptance can recheck
  // it after a restart. Unsaved observations never carry into a fresh attempt.
  async function verify(task, work, submitting = false) {
    const source = sourceOf(task)
    if (!source || !work) refuse('Review the current assignment before continuing.')
    const references = revision(source)
    if (!references.length) return {}
    const versions = source.report?.artifactVersions
    if (versions?.length !== references.length || versions.some(version => !version)) {
      refuse('An original artifact could not be identified. Ask for a fresh local delivery or mark the check unverified.')
    }
    if (submitting) {
      if (versions.some(version => !observed.get(work)?.has(version))) refuse('Read each original artifact in this assignment or mark the check unverified.')
    } else if (work.report?.observedSource !== source.id || work.report?.observedArtifacts !== references.length) {
      refuse('This verification is for an earlier delivery. Read and verify the current original artifacts.')
    }
    const fs = rt.ctx.get?.('fs')
    for (const [index, reference] of references.entries()) {
      const current = await identify(fs, reference)
      if (current.version !== versions[index]) refuse('An original artifact changed or is unavailable. Request a fresh delivery and verify it again.')
    }
    if (workOf(task) !== work || sourceOf(task) !== source) refuse('The assignment changed. Check the current delivery.')
    return { observedSource: source.id, observedArtifacts: references.length }
  }

  rt.mekVerifyReviewInputs = task => task.reviewOf ? verify(task, workOf(task)) : undefined
  return { delivery, verify }
}
