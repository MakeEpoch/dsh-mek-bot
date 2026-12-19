// A turn that is only waiting for a workspace lease is queued, not executing.
export function entryExecuting(entry) {
  return Boolean(entry) && entry.resourceWait == null
}

export function heldForApproval(approvals, botId, roomId) {
  return (approvals ?? []).some(item => item.botId === botId && item.roomId === roomId)
}

// Members already belong to one group. Another group's work is not in this list.
export function roomExecuting(members, approvals, roomId) {
  return (members ?? []).some(entry => entryExecuting(entry) && !heldForApproval(approvals, entry.id, roomId))
}

// Own-chat running counts only when that turn is not queued and not paused for approval.
// A snapshot that belongs to a group is not this Bot's own chat. A group turn counts
// only for the Bot that is actually in it.
export function botExecuting({ running, own, groups, approvals, botId }) {
  const ownTurn = own?.roomId == null
  if (running && ownTurn && !own?.resourceWait && !heldForApproval(approvals, botId, undefined)) return true
  return (groups ?? []).some(entry => entryExecuting(entry) && !heldForApproval(approvals, botId, entry.id))
}
