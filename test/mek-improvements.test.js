import assert from 'node:assert/strict'
import { test } from 'node:test'
import { todoHost } from './todo-host.js'
import { currentDelivery } from '../src/client/mek/delivery.js'
import { todoGraph } from '../src/host/mek-todo-graph.js'
import { ruleTime, occurrence } from '../src/client/mek/schedule-time.js'
import { install } from '../src/host/mek-project-board.js'

test('weekly wall time retains weekdays and zone, instants reflect DST and date changes', () => {
  const zone = 'America/New_York'
  const show = date => occurrence(date, zone, 'zh-CN', 'Asia/Shanghai')
  assert.match(ruleTime({ kind: 'weekly', weekdays: [3, 1], time: '09:00', timeZone: zone }, 'zh-CN'), /周一、周三 09:00 America\/New_York/)
  assert.match(show('2026-12-14T14:00Z'), /09:00.*22:00/)
  assert.match(show('2026-07-01T13:00Z'), /09:00.*21:00/)
  assert.match(show('2026-12-14T21:00Z'), /14.*16:00.*15.*05:00/)
  assert.equal(show('bad date'), '—')
})

test('shared prerequisites are read once per pass and revisions invalidate descendants', () => {
  const tasks = Array.from({ length: 50 }, (_, id) => ({ id: String(id), status: 'completed', dependencies: id > 1 ? [String(id - 1), String(id - 2)] : [], resultVersion: 1 }))
  let reads = 0
  const index = () => todoGraph(tasks, id => { reads++; return tasks[id] })
  const batch = index()
  assert.equal(tasks.every(batch.accepted), true)
  assert.ok(reads < 100)
  tasks[2].inputVersions = { 0: 1, 1: 1 }
  tasks[0].resultVersion++
  assert.equal(index().accepted(tasks[49]), false)
  tasks[0].resultVersion--
  tasks[0].dependencies = ['49']
  assert.equal(index().accepted(tasks[49]), false)
})

test('a multi-criterion result stays open until every current criterion has evidence', async t => {
  const h = await todoHost(t)
  const criteria = ['Linux', 'Windows']
  const card = await h.create({ target: 'a', boardCard: true, title: 'Check both', criteria })
  await h.action('start', card); await h.settle(); await h.finish(card)
  const report = { summary: 'Verified', evidence: 'Linux only' }
  const checks = criteria.map(criterion => ({ criterion, passed: true, evidence: criterion + ' test log' }))
  for (const values of [undefined, [checks[0]], [...checks].reverse(), [checks[0], { ...checks[1], passed: false }]]) {
    await assert.rejects(h.action('accept', card, { ...report, checks: values }), /criteri/)
  }
  assert.equal(h.get(card.id).status, 'review')
  await h.action('accept', card, { summary: 'Verified', evidence: 'Both runs', checks })
  const result = h.get(card.id)
  assert.deepEqual(result.acceptance.checks, checks)
  assert.deepEqual(h.rt.state.mekTasks.roots[result.executionId].checks, checks)
})

test('returned blockers and final review match board counts', async t => {
  const h = await todoHost(t)
  let board
  h.ctx.provide = (_, value) => { board = value }
  const source = { projectId: 'p', sessionIds: ['a', 'r'] }
  h.ctx.workspaceRegistry.get = () => source
  install(h.rt)
  const parent = await h.create({ title: 'Parent', target: 'r' })
  const child = await h.create({ title: 'Child', parentId: parent.id, worker: 'b' })
  await h.action('start', parent); await h.settle(); await h.finish(child)
  await h.action('accept', child, { summary: 'OK', evidence: 'Tests' })
  const task = await h.create({ target: 'a', title: 'Stopped', boardCard: true })
  await h.action('start', task); await h.settle(); await h.finish(task, { status: 'blocked' })
  const list = await board.listCards(source)
  const blocked = list.find(item => item.id === task.id)
  assert.equal(blocked.phase, 'blocked')
  assert.equal(blocked.needsAttention, true)
  assert.equal(blocked.column, 'doing')
  assert.equal(list.find(item => item.id === parent.id).phase, 'final_review')
  assert.deepEqual((await board.listPlacements([source]))[0].cards, [{ id: parent.id, column: 'review' }])
})

test('delivery summaries deduplicate executions, prioritize children and respect group boundaries', async () => {
  const { deliveries } = await import('../src/client/mek/delivery.js')
  const roster = { rooms: [{ id: 'room', parts: ['member-session'] }], roomsById: { room: {} }, byId: { a: {}, b: {} },
    todos: [
      { id: 'one', roomId: 'room', executionId: 'exec', status: 'running' },
      { id: 'child', roomId: 'room', worker: 'b', parentId: 'one', rootId: 'one', status: 'needs_report' },
      { id: 'done', parentId: 'one', rootId: 'one', status: 'completed' },
      { id: 'two', botId: 'a', status: 'queued' },
    ], tasks: [{ id: 'exec', owner: 'a', status: 'review' }, { id: 'legacy', owner: 'a', originSessionId: 'member-session', status: 'running' }] }
  const items = deliveries(roster)
  assert.equal(items.length, 3)
  assert.equal(items[0].focus.id, 'child')
  assert.equal(items[0].target, 'room')
  assert.equal(items[0].done, 1)
  assert.equal(items.find(item => item.record.id === 'legacy').target, 'room')
  roster.todos[1].status = 'completed'
  assert.equal(deliveries(roster).filter(item => item.attention).length, 0)
})

test('dispatch prioritizes an unlock without overriding user order or starving older requests', async () => {
  const { dispatchOrder } = await import('../src/host/mek-todo-graph.js')
  const tasks = [0, 1, 2].map(id => ({ id: String(id), botId: 'a', createdAt: id * 1000, dependencies: id === 2 ? ['1'] : [] }))
  const order = () => dispatchOrder(tasks, item => !item.autoHold, todoGraph(tasks, id => tasks[id])).map(item => item.id)
  assert.deepEqual(order(), ['1', '0', '2'])
  tasks[0].boardOrder = 0
  assert.deepEqual(order(), ['0', '1', '2'])
  delete tasks[0].boardOrder
  tasks[2].autoHold = true
  assert.deepEqual(order(), ['0', '1', '2'])
  tasks[2].autoHold = false
  tasks[0].createdAt -= 1_000_000
  assert.deepEqual(order(), ['0', '1', '2'])
})

test('the original assignee runs the prerequisite first and capacity explains a queued peer', async t => {
  const h = await todoHost(t)
  const create = (title, worker, dependencies = []) => h.create({ target: 'r', title, worker, dependencies, boardCard: true })
  const peer = await create('Other work', 'c')
  const prior = await create('Build', 'b')
  await create('Verify', 'c', [prior.id])
  await h.rt.mekBoardAction('mek-board-settings', { target: 'r', parallel: 1 })
  await h.settle()
  assert.equal(h.get(prior.id).assignment.status, 'queued')
  assert.equal(h.get(peer.id).queueReason, 'capacity')
  assert.equal(h.agent('gc').calls.length, 0)
})

test('the open task owns the summary even when other tasks take priority', () => {
  const root = { id: 'root', rootId: 'root', status: 'running' }
  const step = { id: 'step', rootId: 'root', status: 'review' }
  const next = { record: { id: 'other' } }
  const item = { record: root, focus: step, attention: true }
  const rows = [next, item]
  assert.equal(currentDelivery(rows), next)
  assert.equal(currentDelivery(rows, 'step', [root, step]), item)
  assert.deepEqual(currentDelivery(rows, 'root', [root, step]), { ...item, focus: root, attention: false })
  assert.equal(currentDelivery(rows, 'other'), next)
  assert.equal(currentDelivery([next], 'step', [root, step]), undefined)
  assert.equal(currentDelivery(rows, 'gone'), undefined)
})
