import assert from 'node:assert/strict'
import { test } from 'node:test'
import { todoHost } from './todo-host.js'
import { install as advisor } from '../src/host/mek-advisor.js'
import { install as policy } from '../src/host/mek-policy.js'

const host = t => todoHost(t, { policy(rt) { policy(rt); advisor(rt) } })
const plan = async (h, fields = {}) => JSON.parse(await h.tool('ga', 'plan_bot_delivery', {
  title: 'Export', request_id: 'export', intent: 'execute', high_impact: true, steps: [{ title: 'CSV', worker: 'b' }], ...fields,
}))
const action = async (h, operation, task, values = {}) => {
  await h.action(operation, task, values, 'a')
  await h.settle()
}
const accept = (h, task, evidence = 'Checked returned material') => action(h, 'accept', task, { summary: 'Approved', evidence })
const work = (h, task) => h.rt.state.mekTasks.works[h.get(task.id).workId]
const verified = { verification: [{ result: 'passed', evidence: 'Compared with specification' }] }

test('request identity includes intent, scope, reviewer and review requirements, but not object key order', async t => {
  const h = await host(t)
  const original = await plan(h)
  assert.equal((await plan(h, { steps: [{ worker: 'b', title: 'CSV' }] })).id, original.id)
  for (const fields of [{ intent: 'record' }, { reviewer: 'a' }, { high_impact: false }, { instruction: 'New goal' }]) {
    await assert.rejects(plan(h, fields), /new request id/)
  }
  assert.equal(h.tasks().length, 3)
  assert.ok(h.tasks().every(task => !task.workId))
})

for (const worker of ['a', 'b']) test('two-member independent review with author ' + worker, async t => {
  const h = await host(t)
  h.rt.roomOf('r').members = ['a', 'b']
  const root = await plan(h, { steps: [{ title: 'Export', worker }] })
  const [source, review] = root.steps
  assert.notEqual(review.worker, worker)
  await action(h, 'start', root)
  await h.finish(source)
  await accept(h, source)
  await h.finish(review, verified)
  await accept(h, review)
  await accept(h, root)
  assert.equal(h.get(root.id).status, 'completed')
})

test('a reserved reviewer cannot implement a delegated part, including through another worker', async t => {
  const h = await host(t)
  const root = await plan(h, { reviewer: 'c' })
  await action(h, 'start', root)
  const message = h.agent('gb').calls.at(-1)
  h.emit('gb', 'turn/start', { turn: 1 })
  h.emit('gb', 'user/message', message)
  await assert.rejects(h.tool('gb', 'message_bot', { to: 'Tester', message: 'Implement the CSV formatter' }), /reserved for independent review/)
  assert.equal(h.agent('gc').calls.length, 0)
  const source = work(h, root.steps[0])
  const works = h.rt.state.mekTasks.works
  // Simulate an implementation branch already saved by an older plugin.
  works.nested = { id: 'nested', parent: source.id, to: 'd', rootId: source.rootId, status: 'completed' }
  works.old = { id: 'old', parent: 'nested', to: 'c', rootId: source.rootId, status: 'superseded' }
  await h.finish(root.steps[0])
  await assert.rejects(accept(h, root.steps[0]), /implementation participant/)
  assert.equal(h.agent('gc').calls.length, 0)
})

test('preflight blocks implementation if the selected reviewer has lost reporting permission', async t => {
  const h = await host(t)
  const root = await plan(h, { reviewer: 'c' })
  h.rt.state.mekPolicy = { version: 1, bots: { c: { denyTools: ['report_bot_task'] } }, tasks: {}, leases: {}, bindings: [] }
  await action(h, 'start', root)
  assert.equal(h.get(root.steps[0].id).status, 'blocked')
  assert.equal(h.agent('gb').calls.length, 0)
  await assert.rejects(plan(h, { request_id: 'other', reviewer: 'c' }), /Independent review needs/)
})

test('dependent instructions carry original files alongside the independent review', async t => {
  const h = await host(t)
  const root = await plan(h, { high_impact: false, steps: [
    { title: 'Data', worker: 'b', independent_review: true }, { title: 'Docs', worker: 'a', after: [1] },
  ] })
  const [source, review, next] = root.steps
  await action(h, 'start', root)
  await h.finish(source, { artifacts: ['catalog.csv'] })
  await accept(h, source)
  await h.finish(review, { ...verified, reads: ['catalog.csv'], artifacts: ['qa.txt'] })
  await accept(h, review)
  const text = work(h, next).instruction
  assert.ok(text.includes('catalog.csv') && text.includes('qa.txt'))
})

async function ordinary(h) {
  const root = await h.create({ title: 'Export', target: 'r' })
  const source = await h.create({ title: 'Data', parentId: root.id, worker: 'b' })
  const next = await h.create({ title: 'Docs', parentId: root.id, worker: 'c', dependencies: [source.id] })
  await action(h, 'start', root)
  return { root, source, next }
}

test('cancelled children and uncertain receipts cannot release dependants', async t => {
  const h = await host(t)
  const { source, next } = await ordinary(h)
  await h.finish(source)
  const { id, rootId } = work(h, source)
  h.rt.state.mekTasks.outbox[id] = { id, rootId, status: 'uncertain' }
  await assert.rejects(accept(h, source), /uncertain/)
  h.rt.state.mekTasks.outbox[id].status = 'taken'
  await action(h, 'cancel', source)
  await assert.rejects(accept(h, source), /cancelled/)
  await assert.rejects(h.tool('ga', 'revise_bot_task', { task_id: id, feedback: 'Retry' }), /cancelled/i)
  assert.equal(h.get(source.id).status, 'cancelled')
  assert.equal(work(h, next), undefined)
})

for (const managed of [false, true]) test('fresh evidence on dependent revision, managed=' + managed, async t => {
  const h = await host(t)
  const fields = { high_impact: false, steps: [{ title: 'CSV', worker: 'b' }, { title: 'Docs', worker: 'c', after: [1] }] }
  const root = managed ? await plan(h, fields) : null
  const { source, next } = root ? { source: root.steps[0], next: root.steps[1] } : await ordinary(h)
  if (root) await action(h, 'start', root)
  await h.finish(source, { artifacts: ['v1.csv'] })
  await accept(h, source, 'first-batch-only')
  await h.finish(next)
  await accept(h, next)
  await action(h, 'revise', source, { feedback: 'Refresh export' })
  await h.finish(source, { artifacts: ['v2.csv'] })
  await accept(h, source, 'second-batch-only')
  assert.equal(h.get(next.id).status, 'blocked')
  await action(h, 'revise', next, { feedback: 'Update documentation' })
  const text = work(h, next).instruction
  assert.doesNotMatch(text, /first-batch-only|v1.csv/)
  assert.ok(text.includes('second-batch-only') && text.includes('v2.csv'))
  assert.equal(h.get(next.id).inputVersions[source.id], h.get(source.id).resultVersion)
  assert.equal(h.agent('gc').calls.at(-1).content[0].text.includes('v2.csv'), true)
})
