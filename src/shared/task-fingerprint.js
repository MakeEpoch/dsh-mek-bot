// A poll, a tool heartbeat or queued→running is not a new item for the reader.
export function taskFingerprint(entry) {
  const r = entry.record
  if (entry.kind === 'legacy' && r.inboxFingerprint !== undefined) return r.inboxFingerprint
  const status = value => ['queued', 'running'].includes(value) ? 'active' : value
  const shape = entry.kind === 'schedule' ? [r.title, r.instruction, r.action, r.when, r.enabled, r.state]
    : [r.title ?? r.summary, r.instruction, r.criteria, status(r.status), r.worker, r.dependencies, r.resultVersion, r.attempts?.length,
      (r.work ?? []).map(work => [work.id, status(work.status), work.report, work.resultAt]), r.assignment?.report,
      (r.decisions ?? []).filter(decision => decision.status === 'open').map(decision => [decision.id, decision.question]),
      (entry.related ?? []).map(child => [child.id, child.title, status(child.status), child.worker, child.dependencies, child.resultVersion, child.attempts?.length, child.assignment?.report])]
  let hash = 2166136261
  for (const c of JSON.stringify(shape)) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619)
  return (hash >>> 0).toString(36)
}
