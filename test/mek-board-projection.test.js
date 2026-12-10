import { deepEqual, equal } from 'node:assert/strict'
import { test } from 'node:test'
import { projectBoard } from '../src/client/mek/board-model.js'

function card(id, fields = {}) {
  return { id, botId: 'bot', status: 'pending', ...fields }
}
function entry(record, kind = 'todo') {
  return { key: record.id, kind, record }
}

test('board keeps shared plans scoped to their owner and uses formal review state', () => {
  const pending = card('next')
  const waiting = card('pending-answer', { startRequested: true, status: 'waiting_decision', waitForUser: 'Approve the new scope?' })
  const accepted = card('accepted', { startRequested: true, status: 'completed' })
  const report = card('reported', { startRequested: true, status: 'review', reviewer: 'user' })
  const cancelled = card('cancelled', { status: 'cancelled' })
  const groupCard = card('group', { roomId: 'room', startRequested: true })
  const unassigned = card('unassigned', { status: 'needs_start' })
  const board = projectBoard({
    target: 'bot', plans: [entry(pending), entry(cancelled)], tasks: [...[waiting, accepted, report, groupCard].map(record => entry(record)), entry(unassigned, 'legacy')],
    todos: [pending, waiting, accepted, report, groupCard, cancelled],
  }, [], ['session'], false)
  deepEqual(board.todo.map(item => item.record.id).sort(), ['next', 'unassigned'])
  deepEqual(Object.values(board).slice(1).map(column => column.map(item => item.record.id)), [['pending-answer'], ['reported'], ['accepted'], ['cancelled']])
  equal(board.doing[0].needsMe, true)
  equal(board.review[0].needsMe, true)
})

test('board links a Timeline only with the exact Session and tree and retains old plan state', () => {
  const group = card('group-work', { roomId: 'room', startRequested: true, status: 'review', reviewer: 'coordinator', groupTimeline: { sessionId: 'group-current', treeId: 'linked' } })
  const board = projectBoard({ target: 'room', plans: [], tasks: [entry(group)], todos: [group] }, [
    { id: 'current-tree', sessionId: 'group-current', treeId: 'linked', column: 'done' },
    { id: 'old-tree', sessionId: 'group-old', treeId: 'linked', column: 'done' },
  ], ['group-current', 'group-old'], true)
  deepEqual(board.done.map(item => item.record.id), ['old-tree'])
  equal(board.review[0].needsMe, false)
})

test('independently assigned children have cards while progress-only children stay with their parent', () => {
  const root = card('root', { roomId: 'room', startRequested: true, status: 'running' })
  const assigned = card('child-work', { roomId: 'room', parentId: root.id, worker: 'helper', startRequested: true, status: 'review', criteria: ['Report is complete'] })
  const step = card('child-step', { roomId: 'room', parentId: root.id, status: 'completed' })
  const board = projectBoard({ target: 'room', plans: [], tasks: [entry(root)], todos: [root, assigned, step] }, [], ['group-current'], true)
  deepEqual(board.doing.map(item => item.record.id), ['root'])
  deepEqual(board.review.map(item => item.record.id), ['child-work'])
  deepEqual(board.done, [])
})
