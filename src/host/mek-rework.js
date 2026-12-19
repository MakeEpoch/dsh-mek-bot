// Compare only adjacent attempts in one durable work chain. The old status is
// superseded, but its reported outcome and evidence are retained across restarts.
const normalized = text => String(text ?? '').trim().replace(/\s+/g, ' ')
const feedbackKey = text => normalized(text).normalize('NFKC').toLowerCase().replace(/[.!?。！？]+$/u, '')
const outcome = work => work.report?.status ?? work.outcome ?? 'review'
const evidence = work => normalized(work.report?.evidence) || normalized(work.result)
const artifacts = work => new Set(Array.isArray(work.report?.artifacts) ? work.report.artifacts : [])

function unchanged(work, previous) {
  if (!previous || previous === work || previous.rootId !== work.rootId || previous.parent !== work.parent
    || previous.to !== work.to || previous.room !== work.room || previous.from !== work.from) return false
  if (outcome(work) !== outcome(previous) || !evidence(work) || evidence(work) !== evidence(previous)) return false
  const prior = artifacts(previous)
  for (const path of artifacts(work)) if (!prior.has(path)) return false
  return true
}

// Saturate at three: a fresh approach is still possible after the first repeat.
// These are derived values, never a second assignment state or a stored counter.
export function repeatedRounds(work, lookup) {
  if (!work?.previous || !['review', 'failed', 'blocked'].includes(work.status)) return 1
  const previous = lookup(work.previous)
  if (!unchanged(work, previous)) return 1
  return previous.previous && unchanged(previous, lookup(previous.previous)) ? 3 : 2
}

export function reworkAdvice(rounds) {
  return rounds >= 3
    ? 'Three attempts returned unchanged evidence. Stop automatic revisions. Review existing results, explain the blocker and request a human decision on this assignment before retrying.'
    : 'Two attempts returned unchanged evidence. Review existing results. Use a different verification approach or ask for a human decision. Do not repeat the same request or create a replacement assignment.'
}

export function repeatedRequest(rounds, work, feedback) {
  return rounds >= 3 || (rounds === 2 && feedbackKey(work.revisionFeedback) === feedbackKey(feedback))
}
