import assert from 'node:assert/strict'
import { test } from 'node:test'
import { install } from '../src/host/mek-advisor.js'
import { todoHost } from './todo-host.js'

async function setup(t) {
  const h = await todoHost(t, { policy: install })
  const state = h.rt.state
  const advise = async (args = {}, session = 'a') => JSON.parse(await h.tool(session, 'advise_bot_plan', { intent: 'execute', objective: '修复导出', ...args }))
  return { h, state, advise }
}

test('advice preserves user intent, has no side effects and stays in Bot sessions', async t => {
  const { h, state, advise } = await setup(t)
  const before = structuredClone(state)
  for (const intent of ['answer', 'record', 'plan']) {
    const result = await advise({ intent, worker: 'Coder' })
    assert.equal(result.intent, intent)
    assert.equal(result.worker, undefined)
    assert.equal(result.adviceOnly, true)
  }
  await assert.rejects(advise({ intent: 'other' }), /intent/)
  await assert.rejects(advise({}, 'ordinary'), /team Bot/)
  const section = h.ctx.sections.get('mek-advisor')
  assert.match(section.text({ agent: { id: 'a' } }), /advise_bot_plan/)
  assert.equal(section.text({ agent: { id: 'ordinary' } }), '')
  const { worker, reviewer, route } = await advise({ independent_review: true })
  assert.equal(route, 'delegate')
  assert.equal(worker.name, 'Coder')
  assert.equal(reviewer.name, 'Tester')
  assert.equal(h.agent('b').calls.length, 0)
  assert.deepEqual(state, before)
})

test('manual choices are preserved or surfaced, with room, privacy and policy constraints', async t => {
  const { h, state, advise } = await setup(t)
  assert.equal((await advise({ worker: 'Tester' })).worker.id, 'c')
  assert.equal((await advise({ worker: 'Chief' })).route, 'self')
  assert.equal((await advise({ worker: 'Other' }, 'ga')).route, 'requested_unavailable')
  assert.equal((await advise({}, 'gb')).route, 'coordinator')
  assert.equal((await advise({ objective: 'review the result', independent_review: true })).reviewer, null)
  state.bots.b.private = true
  assert.equal((await advise({ worker: 'Coder' })).route, 'requested_unavailable')
  assert.equal((await advise()).route, 'self')
  state.bots.b.private = false
  state.mekPolicy = { version: 1, bots: { c: { denyTools: ['edit'] } } }
  const pair = await advise({ required_tools: ['edit'], independent_review: true })
  assert.equal(pair.worker.id, 'b')
  assert.equal(pair.reviewer.id, 'c')
  state.mekPolicy.bots.b = { denyTools: ['edit'] }
  assert.equal((await advise({ worker: 'Coder', required_tools: ['edit'] })).route, 'requested_unavailable')
  assert.equal((await advise({ required_tools: ['edit'] })).route, 'self')
  h.rt.upstreamOf = () => new Set(['b'])
  assert.equal((await advise()).route, 'self')
  assert.equal((await advise({ objective: 'Specialized translation' })).route, 'self')
})

test('ranking respects visible acceptance, revision, current load and outstanding leases', async t => {
  const { state, advise } = await setup(t)
  state.bots.d.role = '开发'
  state.mekTasks = { version: 1, roots: { own: { owner: 'a', originSessionId: 'a' }, other: { owner: 'a', originSessionId: 'ga' } }, works: {} }
  const works = state.mekTasks.works
  const base = { from: 'a', to: 'd', rootId: 'own', status: 'completed' }
  works.d = base
  works.b = { ...base, to: 'b', previous: 'old', attempt: 2 }
  works.old = { ...base, to: 'b', status: 'superseded' }
  works.hidden = { ...base, rootId: 'other', status: 'running', instruction: 'not visible' }
  works.foreign = { ...base, from: 'c', status: 'running' }
  const winner = (await advise()).worker
  assert.equal(winner.id, 'd')
  assert.equal(winner.active, 0)
  assert.equal(winner.firstPass, 1)
  works.running = { ...base, status: 'running' }
  const alternative = (await advise()).worker
  assert.equal(alternative.id, 'b')
  assert.equal(alternative.completed, 1)
  assert.equal(alternative.revised, 1)
  assert.equal(alternative.firstPass, 0)
  delete works.running
  state.mekPolicy = { version: 1, leases: { held: { rootId: 'own', botId: 'd', status: 'held', key: 'sensitive' } } }
  assert.equal((await advise()).worker.id, 'b')
  assert.doesNotMatch(JSON.stringify(await advise({ worker: 'Other' })), /sensitive|not visible/)
  assert.equal((await advise({}, 'ga')).worker.completed, 0)
})

test('owner metrics count each latest assignment once without attributing root tokens to workers', async t => {
  const { h, state } = await setup(t)
  const read = h.rt.mekAdvisorView
  assert.deepEqual(read().usage, { tasks: 0, measured: 0, unknown: 0, knownTokens: 0, totalTokens: 0, calls: 0 })
  state.mekTasks = {
    version: 1, roots: { a: { id: 'a', goal: 'private objective' }, b: { id: 'b' }, c: { id: 'c' } },
    works: {
      old: { rootId: 'a', to: 'b', status: 'superseded' },
      fixed: { rootId: 'a', to: 'b', status: 'completed', previous: 'old' },
      checked: { rootId: 'a', to: 'c', status: 'completed' },
      pending: { rootId: 'b', to: 'b', status: 'waiting_decision' },
      unknown: { rootId: 'c', to: 'b', status: 'unknown' },
      cancelled: { rootId: 'b', to: 'b', status: 'cancelled' },
    },
  }
  state.mekPolicy = { version: 1, tasks: {
    a: { usage: { total: 105, calls: 3 }, usageComplete: true },
    b: { usage: { total: 35, calls: 1 }, usageComplete: false },
    c: { usage: { total: 0, calls: 0 }, usageComplete: true },
    obsolete: { usage: { total: 900, calls: 1 }, usageComplete: true },
  }, leases: {
    waiting: { botId: 'b', status: 'stale', key: 'sensitive' },
    working: { botId: 'b', status: 'held' },
    done: { botId: 'b', status: 'released' },
  } }
  const before = structuredClone(state)
  const metrics = read()
  assert.deepEqual(metrics.members.find(item => item.id === 'b'), {
    id: 'b', name: 'Coder', completed: 1, firstPass: 0, revised: 1, active: 1, blocked: 1, held: 1, stale: 1,
  })
  assert.equal(metrics.members.find(item => item.id === 'c').firstPass, 1)
  assert.deepEqual(metrics.usage, { tasks: 3, measured: 1, unknown: 2, knownTokens: 140, totalTokens: null, calls: 4 })
  assert.doesNotMatch(JSON.stringify(metrics), /sensitive|private objective/)
  assert.deepEqual(state, before)
  state.mekPolicy.tasks.b.usageComplete = true
  state.mekPolicy.tasks.c.usage.calls = 1
  assert.deepEqual(read().usage, { tasks: 3, measured: 3, unknown: 0, knownTokens: 140, totalTokens: 140, calls: 5 })
})

test('a live return only becomes a success on acceptance and rework keeps one assignment', async t => {
  const { h, advise } = await setup(t)
  const card = await h.create({ target: 'r', worker: 'b', title: 'Prepare changes', boardCard: true })
  const worker = async () => (await advise({}, 'ga')).worker
  await h.action('start', card); await h.settle()
  assert.equal((await worker()).active, 1)
  await h.finish(card)
  assert.equal((await worker()).completed, 0)
  await h.action('revise', card, { feedback: 'Add a regression check' }); await h.settle()
  await h.finish(card)
  await h.action('accept', card, { summary: 'Accepted', evidence: 'Regression test log checked' })
  const history = await worker()
  assert.equal(history.revised, 1)
  assert.equal(history.completed, 1)
  assert.equal(history.firstPass, 0)
  assert.equal((await advise()).worker.completed, 0, 'group history stays out of the private conversation')
  assert.equal(h.rt.mekAdvisorView().members.find(row => row.id === 'b').completed, 1)
})

test('an attached capability matters, a broken or unapproved capability does not grant access', async t => {
  const { h, state, advise } = await setup(t)
  state.capabilities.items = {
    'exports-kit': { kind: 'pack', items: ['ledger'] },
    ledger: { kind: 'skill', content: 'confidential implementation' },
    receipt: { kind: 'mcp', transport: 'stdio', approved: false },
  }
  state.bots.d.capabilities = ['exports-kit', 'receipt']
  const selected = await advise({ objective: 'Prepare ledger', required_capabilities: ['ledger'] })
  assert.equal(selected.worker.id, 'd')
  assert.equal(selected.worker.matchedCapabilities, 1)
  assert.equal(h.rt.mekWorkerAvailable('d', [], ['ledger']), true)
  assert.doesNotMatch(JSON.stringify(selected), /confidential|exports-kit/)
  assert.equal((await advise({ worker: 'd', required_capabilities: ['receipt'] })).route, 'requested_unavailable')
  h.rt.capabilityStatusesView = () => ({ d: { 'exports-kit': { state: 'error', error: 'internal mount details' } } })
  assert.equal(h.rt.mekWorkerAvailable('d', [], ['ledger']), false)
  state.mekPolicy = { version: 1, bots: { d: { denyTools: ['edit'] } } }
  assert.equal(h.rt.mekWorkerAvailable('d', ['edit']), false)
  const unavailable = await advise({ required_capabilities: ['ledger'] })
  assert.equal(unavailable.route, 'no_match')
  assert.doesNotMatch(JSON.stringify(unavailable), /internal mount details/)
})

test('execution lessons stay with the originating owner, project, member and exact objective', async t => {
  const { h, state, advise } = await setup(t)
  const objective = '核验 /repo/Makefile'
  const root = { owner: 'a', originSessionId: 'ga', title: objective }
  const failed = { from: 'a', to: 'b', room: 'r', status: 'failed', report: { evidence: 'hidden evidence' } }
  state.mekTasks = {
    version: 1,
    roots: {
      original: root, other: { ...root, projectId: 'other' }, private: { ...root, originSessionId: 'a' },
      revised: { ...root, projectId: 'blue' }, current: { ...root, projectId: 'blue' },
    },
    works: {
      failed: { ...failed, id: 'failed', rootId: 'original' },
      foreign: { ...failed, rootId: 'other' }, hidden: { ...failed, rootId: 'private' },
      checked: { ...failed, rootId: 'revised', previous: 'old', status: 'completed' },
      active: { ...failed, rootId: 'current' },
    },
  }
  // Older to-do roots carry their project on the plan, not on the execution.
  state.mekTodos = { version: 1, tasks: { original: { id: 'original', rootId: 'original', status: 'completed', dependencies: [], workId: 'failed', executionId: 'original', title: objective, projectId: 'blue' } } }
  const request = { owner: 'a', sessionId: 'ga', worker: 'b', objective, rootId: 'current', projectId: 'blue' }
  const before = structuredClone(state)
  const hint = h.rt.mekExecutionHint(request)
  assert.match(hint, /2 prior assignments: 1 failed/)
  assert.match(hint, /1 accepted after revision/)
  assert.doesNotMatch(hint, /hidden evidence|Makefile|blue/)
  for (const different of [{ owner: 'b' }, { sessionId: 'gb' }, { objective: objective.toLowerCase() }, { worker: 'c' }, { worker: 'd' }]) {
    assert.equal(h.rt.mekExecutionHint({ ...request, ...different }), '')
  }
  const advice = await advise({ objective, worker: 'b', project_id: 'blue', task_id: 'current' }, 'ga')
  assert.equal(advice.experience, hint)
  assert.equal(advice.worker.similar.samples, 2)
  await assert.rejects(advise({ task_id: 'private' }, 'ga'), /owned in this conversation/)
  await assert.rejects(advise({ task_id: 'current', project_id: 'other' }, 'ga'), /scopes do not match/)
  assert.deepEqual(state, before)
})

test('task-level budgets and elapsed time distinguish comparable assignments without splitting shared usage', async t => {
  const { h, state, advise } = await setup(t)
  state.bots.d.role = '开发'
  const roots = {}, works = {}, tasks = {}
  state.mekTasks = { version: 1, roots, works }
  state.mekPolicy = { version: 1, tasks }
  const objective = '修复导出'
  const root = { owner: 'a', originSessionId: 'a', title: objective, status: 'completed' }
  for (const worker of ['b', 'd']) {
    for (const i of [1, 2]) {
      const id = worker + i
      roots[id] = { ...root, id }
      works[id] = { id, rootId: id, from: 'a', to: worker, status: 'completed', createdAt: 1, resultAt: 60001 }
      tasks[id] = { usage: { calls: 1, total: worker === 'b' ? 400 : 100 }, usageComplete: true }
    }
  }
  roots.current = { ...root, status: 'running', id: 'current' }
  tasks.current = { usage: { calls: 1, total: 150 }, usageComplete: true, limits: { maxTokens: 200, deadlineAt: Date.now() + 30000 } }
  const pick = () => h.rt.mekPlanAdvice({ objective, task_id: 'current' }, 'a')
  const selected = pick()
  assert.equal(selected.worker.id, 'd')
  assert.equal(selected.worker.similar.medianRootTokens, 100)
  assert.equal(selected.worker.similar.medianReturnMs, 60000)
  assert.equal(selected.budget.remainingTokens, 50)
  assert.match(selected.budget.caution, /whole tasks/)
  assert.match(selected.budget.timeCaution, /prior dispatch/)
  assert.equal((await advise({ worker: 'b' })).worker.id, 'b')
  works.foreign = { ...works.d1, id: 'foreign', to: 'c' }
  tasks.d2.usageComplete = false
  const incomplete = await advise({ worker: 'd' })
  assert.equal(incomplete.worker.similar.measuredRoots, 0)
  assert.equal(incomplete.worker.similar.medianRootTokens, null)
  tasks.current.usageComplete = false
  assert.equal(pick().budget.remainingTokens, null)
  assert.equal(pick().budget.status, 'usage_incomplete')
  works.d1.resultAt = 1001
  works.d2.resultAt = 2001
  assert.equal(pick().worker.id, 'd')
  tasks.current.usageComplete = true
  tasks.current.limits.maxTokens = 150
  assert.equal(pick().budget.status, 'exhausted')
  tasks.current.limits.deadlineAt = Date.now() - 100
  assert.equal(pick().budget.status, 'deadline_reached')
})

test('complexity uses cached availability without switching models or leaking routes', async t => {
  const { h, state, advise } = await setup(t)
  state.bots.d.role = '开发'
  state.bots.d.model = 'private-provider/model'
  h.rt.cachedCatalog = () => [{ ref: state.bots.d.model }]
  h.rt.isUsable = ref => ref === state.bots.d.model
  const before = structuredClone(state)
  const simple = await advise({ complexity: 'simple' })
  assert.equal(simple.worker.id, 'd')
  assert.equal(simple.worker.modelReadiness, 'available')
  assert.equal(simple.reviewer, undefined)
  assert.doesNotMatch(JSON.stringify(simple), /private-provider/)
  const complex = await advise({ complexity: 'complex', worker: 'b' })
  assert.equal(complex.worker.modelReadiness, 'unknown')
  assert.equal(complex.reviewer.id, 'c')
  assert.equal((await advise({ complexity: 'complex', independent_review: false })).reviewer, undefined)
  h.rt.cachedCatalog = () => [{ ref: state.bots.d.model, needsKey: true }]
  assert.equal((await advise({ worker: 'd' })).route, 'requested_unavailable')
  assert.equal(h.rt.mekWorkerAvailable('d'), false)
  assert.equal((await advise()).worker.id, 'b')
  assert.deepEqual(state, before)
})

test('complexity trades off measured whole-task cost against first-pass history only with comparable samples', async t => {
  const { state, advise } = await setup(t)
  state.bots.d.role = '开发'
  const roots = {}, works = {}, tasks = {}
  state.mekTasks = { version: 1, roots, works }
  state.mekPolicy = { version: 1, tasks }
  for (const worker of ['b', 'd']) {
    for (let n = 1; n <= 4; n++) {
      const id = worker + n
      roots[id] = { id, owner: 'a', originSessionId: 'a', title: '修复导出', status: 'completed' }
      works[id] = { id, rootId: id, from: 'a', to: worker, status: 'completed', createdAt: 1,
        resultAt: worker === 'b' ? 1000 : 10000, attempt: worker === 'b' && n === 1 ? 2 : 1 }
      tasks[id] = { usage: { calls: 1, total: worker === 'b' ? 100 : 1000 }, usageComplete: true }
    }
  }
  assert.equal((await advise({ complexity: 'simple' })).worker.id, 'b')
  assert.equal((await advise({ complexity: 'complex' })).worker.id, 'd')
  assert.equal((await advise({ complexity: 'simple', worker: 'd' })).worker.id, 'd')
  for (const id of ['b1', 'b2', 'b3']) {
    tasks[id].usageComplete = false
    delete works[id].resultAt
  }
  assert.equal((await advise({ complexity: 'simple' })).worker.id, 'd')
})

test('owner delivery metrics count only accepted roots with actual measurements', async t => {
  const { h, state } = await setup(t)
  state.mekTasks = { version: 1, works: {}, roots: {
    first: { id: 'first', status: 'completed', createdAt: 100, acceptedAt: 800 },
    second: { id: 'second', status: 'archived', createdAt: 200, acceptedAt: 300 },
    cancelled: { id: 'cancelled', status: 'cancelled', createdAt: 100, updatedAt: 400 },
  } }
  state.mekPolicy = { version: 1, tasks: {
    first: { usageComplete: true, usage: { calls: 2, total: 500 } },
    second: { usageComplete: false, usage: { calls: 1, total: 40 } },
  } }
  assert.deepEqual(h.rt.mekAdvisorView().delivery, { accepted: 2, timed: 2, medianMs: 400, metered: 1, meanTokens: 500 })
})

test('group verification prefers a specialist and can use an independent peer without assigning invented expertise', async t => {
  const { h, state, advise } = await setup(t)
  const pick = () => advise({ worker: 'a', independent_review: true }, 'ga')
  const specialist = await pick()
  assert.equal(specialist.reviewer.id, 'c')
  assert.equal(specialist.reviewerReason, 'specialist')
  state.bots.b.name = '小码'
  state.bots.c.name = '小雨'
  const before = structuredClone(state)
  const peer = await pick()
  assert.equal(peer.reviewerReason, 'peer')
  assert.notEqual(peer.reviewer.id, 'a')
  assert.deepEqual(peer.reviewer.skills, [])
  assert.equal(h.rt.mekReviewerAvailable(peer.reviewer.id), true)
  assert.deepEqual(state, before)
  state.rooms.r.members = ['a']
  assert.equal((await pick()).reviewer, null)
})

test('a named reviewer is reserved for verification and cannot be replaced or review their own work', async t => {
  const { advise } = await setup(t)
  const choice = await advise({ worker: 'a', reviewer: 'Coder' }, 'ga')
  assert.equal(choice.reviewer.id, 'b')
  assert.equal(choice.reviewerReason, 'requested')
  const assigned = await advise({ reviewer: 'b' }, 'ga')
  assert.equal(assigned.route, 'self')
  assert.equal(assigned.reviewer.id, 'b')
  for (const reviewer of ['b', 'Other', 'missing']) {
    const invalid = await advise({ worker: 'b', reviewer }, 'ga')
    assert.equal(invalid.reviewer, null)
    assert.equal(invalid.reviewerReason, 'requested_unavailable')
    assert.equal(invalid.worker.id, 'b')
  }
})

test('reviewers must be able to inspect and report before planning and when rechecked', async t => {
  const { h, state, advise } = await setup(t)
  const pick = () => advise({ worker: 'b', independent_review: true }, 'ga')
  state.mekPolicy = { version: 1, bots: { c: { denyTools: [] } } }
  for (const denied of ['read', 'report_bot_task']) {
    state.mekPolicy.bots.c.denyTools = [denied]
    assert.equal(h.rt.mekReviewerAvailable('c'), false)
    const fallback = await pick()
    assert.equal(fallback.reviewer.id, 'a')
    assert.equal(fallback.reviewerReason, 'coordinator')
    assert.equal((await advise({ worker: 'b', reviewer: 'c' }, 'ga')).reviewer, null)
  }
  state.mekPolicy.bots.a = { denyTools: ['read'] }
  assert.equal((await pick()).reviewer, null)
  assert.equal((await advise({ worker: 'c' }, 'ga')).route, 'requested_unavailable')
  state.mekPolicy.bots.c.denyTools = []
  for (const field of ['private', 'blocked']) {
    state.bots.c[field] = true
    assert.equal(h.rt.mekReviewerAvailable('c'), false)
    assert.equal((await pick()).reviewer, null)
    delete state.bots.c[field]
  }
  state.bots.c.model = 'model'
  h.rt.cachedCatalog = () => [{ ref: 'model', needsKey: true }]
  assert.equal(h.rt.mekReviewerAvailable('c'), false)
  assert.equal((await pick()).reviewer, null)
  assert.equal(h.rt.mekReviewerAvailable('missing'), false)
})

test('registered session UUIDs with long digit sequences are exact references, while free text remains screened', async t => {
  const { state, advise } = await setup(t)
  const id = 'session-12345678-1234-4123-8111-123456789012'
  state.bots[id] = { id, name: 'Fourth member' }
  state.rooms.r.members.push(id)
  assert.equal((await advise({ worker: id }, 'ga')).worker.id, id)
  assert.equal((await advise({ worker: 'b', reviewer: id }, 'ga')).reviewer.id, id)
  state.rooms.r.members.pop()
  assert.equal((await advise({ worker: id }, 'ga')).route, 'requested_unavailable')
  await assert.rejects(advise({ worker: '1234567890123456' }, 'ga'), /credential/)
  await assert.rejects(advise({ reviewer: id + ' extra text' }, 'ga'), /credential/)
})
