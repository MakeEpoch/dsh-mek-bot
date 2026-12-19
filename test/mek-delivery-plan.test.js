import assert from 'node:assert/strict'
import { test } from 'node:test'
import { todoHost } from './todo-host.js'
import { install as advisor } from '../src/host/mek-advisor.js'
import { install as policy } from '../src/host/mek-policy.js'

const host = t => todoHost(t, { policy(rt) { policy(rt); advisor(rt) } })
const spec = { intent: 'execute', request_id: 'export-1', title: 'Fix CSV export', instruction: 'Only change local files',
  steps: [{ title: 'Fix CSV columns', worker: 'b', criteria: ['Header matches'], allow_correction: true },
    { title: 'Update local documentation', after: [1], worker: 'b' }] }
const create = async (h, overrides = {}, session = 'ga') =>
  JSON.parse(await h.tool(session, 'plan_bot_delivery', { ...spec, ...overrides }))
const pass = { summary: 'CSV verified', evidence: 'Read sample.csv' }
const failed = { reads: ['sample.csv'], status: 'failed', correction: 'Check the missing column in the sample', verification: [{ result: 'failed', evidence: 'Only two columns' }] }
async function deliver(h, overrides) {
  const plan = await create(h, overrides)
  const [source, check] = plan.steps
  await h.action('start', plan, {}, 'a')
  await h.settle()
  await h.finish(source, { artifacts: ['sample.csv'] })
  await h.action('accept', source, pass, 'a')
  await h.settle()
  return { source, check, plan }
}

test('preview is inert, bad dependencies are atomic and a saved plan waits for explicit start', async t => {
  const h = await host(t)
  const preview = await create(h, { intent: 'plan' })
  assert.equal(preview.preview, true)
  assert.equal(h.tasks().length, 0)
  await assert.rejects(create(h, { steps: [spec.steps[0], { title: 'Invalid', after: [2] }] }), /earlier/)
  await assert.rejects(create(h, {}, 'gb'), /administrator/)
  assert.equal(h.tasks().length, 0)
  const root = await create(h)
  assert.equal((await create(h)).id, root.id)
  await h.settle()
  assert.equal(h.tasks().length, 4)
  assert.ok(h.tasks().every(item => !item.workId))
  assert.deepEqual(root.steps[2].dependencies, [root.steps[1].id])
  assert.equal(root.steps[1].worker, 'c')
})

test('independent review carries original artifacts and triggers at most one authorized correction before successors', async t => {
  const h = await host(t)
  const { source, check, plan } = await deliver(h)
  const works = h.rt.state.mekTasks.works
  const original = h.get(source.id).workId
  const first = h.get(check.id).workId
  assert.match(works[first].instruction, /sample.csv/)
  assert.match(works[first].instruction, /Only change local files/)
  await h.finish(check, failed)
  const revised = h.get(source.id).workId
  assert.equal(works[revised].previous, original)
  assert.equal(works[first].status, 'superseded')
  assert.equal(h.get(check.id).workId, undefined)
  await h.finish(source)
  await h.action('accept', source, pass, 'a')
  await h.settle()
  assert.notEqual(h.get(check.id).workId, first)
  await h.finish(check, { status: failed.status, verification: failed.verification })
  assert.equal(h.get(source.id).workId, revised)
  assert.equal(h.get(plan.steps[2].id).workId, undefined)
  await assert.rejects(h.action('accept', plan, pass, 'a'), /child/)
})

test('complex work automatically schedules a different verifier, and incomplete observations do not release successors', async t => {
  const h = await host(t)
  const { check, plan } = await deliver(h, { complexity: 'complex', steps: [{ title: 'Fix CSV columns', worker: 'b' }, spec.steps[1]] })
  assert.equal(check.worker, 'c')
  await assert.rejects(h.finish(check), /independent observation/)
  await assert.rejects(h.finish(check, { verification: [{ result: 'unverified', evidence: 'No sample' }] }), /status must match/)
  await h.finish(check, { status: 'blocked', verification: [{ result: 'unverified', evidence: 'No sample' }] })
  assert.equal(h.get(check.id).status, 'blocked')
  assert.equal(h.get(plan.steps[2].id).workId, undefined)
})

test('high impact and recorded plans never grant automatic correction; passing observations release subsequent work', async t => {
  const h = await host(t)
  const record = await create(h, { request_id: 'record-only', intent: 'record' })
  assert.ok(!record.steps[1].allowCorrection)
  const { check, plan } = await deliver(h, { high_impact: true })
  assert.ok(!check.allowCorrection)
  await assert.rejects(h.finish(check, { ...failed, reads: [] }), /No automatic correction/)
  const passed = { verification: [{ result: 'passed', evidence: 'Read all three headers' }] }
  await assert.rejects(h.finish(check, { ...passed, reads: ['different.csv'] }), /original artifact/)
  await h.finish(check, { ...passed, reads: ['sample.csv'] })
  await h.action('accept', check, pass, 'a')
  await h.settle()
  assert.ok(h.get(plan.steps[2].id).workId)
})

test('revision cap preserves the last accepted result without replaying a failed check', async t => {
  const h = await host(t)
  const { source, check, plan } = await deliver(h)
  const id = h.get(source.id).workId
  h.rt.state.mekPolicy.tasks[h.get(plan.id).executionId].limits.maxRevisions = 0
  await h.finish(check, failed)
  assert.match(h.get(check.id).reason, /budget/)
  assert.equal(h.get(source.id).workId, id)
  assert.equal(h.get(source.id).status, 'completed')
  assert.equal(h.get(check.id).status, 'failed')
})

test('an uncertain delivery blocks automatic rework and cannot silently release a successor', async t => {
  const h = await host(t)
  const { source, check, plan } = await deliver(h)
  const id = h.get(source.id).workId
  h.rt.state.mekTasks.outbox.uncertain = { rootId: h.get(plan.id).executionId, status: 'uncertain', id: 'uncertain' }
  await h.finish(check, failed)
  await h.settle()
  assert.equal(h.get(source.id).workId, id)
  assert.equal(h.get(check.id).status, 'failed')
  assert.equal(h.get(plan.steps[2].id).workId, undefined)
})

test('dispatch checks fresh tool restrictions and passes scoped lessons to the selected worker', async t => {
  const h = await host(t)
  const root = await create(h, { steps: [{ title: 'Export data', worker: 'b', required_tools: ['read'] }] })
  h.rt.state.mekPolicy ??= { version: 1, bots: {}, tasks: {}, leases: {}, bindings: [] }
  h.rt.state.mekPolicy.bots.b = { denyTools: ['read'] }
  await h.action('start', root, {}, 'a')
  await h.settle()
  const task = root.steps[0]
  assert.equal(h.get(task.id).status, 'blocked')
  assert.ok(!h.get(task.id).workId)
  h.rt.mekExecutionHint = args => args.sessionId === 'ga' && args.worker === 'b' ? 'Check before retrying' : ''
  h.rt.state.mekPolicy.bots.b.denyTools = []
  await h.settle()
  assert.match(h.rt.state.mekTasks.works[h.get(task.id).workId].instruction, /Check before retrying/)
})
