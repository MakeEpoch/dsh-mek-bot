import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { install as policy } from '../src/host/mek-policy.js'
import { repeatedRounds } from '../src/host/mek-rework.js'
import { todoHost } from './todo-host.js'

const feedback = 'Check the missing Windows evidence.'
const unchanged = { status: 'blocked', evidence: 'No Windows runner' }

async function returned(t) {
  const h = await todoHost(t, { policy })
  const task = await h.create({ target: 'a', title: 'Verify exports', worker: 'b' }, 'a')
  await h.action('start', task, {}, 'a')
  await h.settle()
  await h.finish(task, unchanged)
  const original = h.get(task.id).workId
  assert.equal(h.rt.mekRepeatedOutcome(h.rt.state.mekTasks.works[original]), false)
  await h.action('revise', task, { feedback }, 'a')
  await h.settle()
  await h.finish(task, { ...unchanged, evidence: ' No   Windows\nrunner ' })
  const current = () => h.rt.state.mekTasks.works[h.get(task.id).workId]
  return { h, task, original, current }
}

test('a repeated correction is refused before a write, including after reload or forged tool options', async t => {
  const { h, task, original, current } = await returned(t)
  const work = current()
  const { id, rootId } = work
  const stored = JSON.parse(readFileSync(join(h.home, 'state.json'), 'utf8')).mekTasks.works
  assert.equal(repeatedRounds(stored[id], key => stored[key]), 2)
  assert.equal(h.rt.mekTaskView(rootId).work.find(item => item.id === id).repeatedOutcome, true)
  assert.match(h.agent('a').calls.at(-1).content[0].text, /Two attempts returned unchanged evidence/)
  const before = structuredClone(h.rt.state.mekTasks)
  const revision = h.get(task.id).revision
  await assert.rejects(h.tool('a', 'revise_bot_task', { task_id: id, feedback, humanReview: true, todoReview: true }), /different verification approach/)
  await assert.rejects(h.action('revise', task, { feedback: '  check  the missing windows evidence！' }, 'a'), /unchanged evidence/)
  await assert.rejects(h.tool('d', 'revise_bot_task', { task_id: id, feedback }), /delegating Bot/)
  await assert.rejects(h.tool('a', 'revise_bot_task', { task_id: original, feedback }), /delegating Bot/)
  assert.deepEqual(h.rt.state.mekTasks, before)
  assert.equal(h.get(task.id).revision, revision)
  assert.equal(h.agent('b').calls.length, 2)
  await h.action('revise', task, { feedback: 'Use retained CI logs' }, 'a')
  await h.settle()
  await h.finish(task, unchanged)
  await assert.rejects(h.action('revise', task, { feedback: 'Try one more time' }, 'a'), /Three attempts/)
  await h.action('revise', task, { feedback })
  await h.settle()
  assert.equal(h.agent('b').calls.length, 4)
  assert.equal(current().attempt, 4)
})

test('new evidence permits another check; policy limits and uncertainty also apply to humans', async t => {
  const { h, task, current } = await returned(t)
  const work = current()
  const receipt = h.rt.state.mekTasks.outbox[work.resultExchangeId]
  const delivered = receipt.status
  receipt.status = 'uncertain'
  await assert.rejects(h.action('revise', task, { feedback }), /Reconcile/)
  receipt.status = delivered
  const budget = maxRevisions => h.rt.mekPolicyAction('mek-policy-task', { taskId: work.rootId, limits: { maxRevisions } })
  await budget(1)
  await assert.rejects(h.action('revise', task, { feedback }), /revision budget/)
  assert.equal(h.agent('b').calls.length, 2)
  await budget(3)
  await h.action('revise', task, { feedback })
  await h.settle()
  await h.finish(task, { ...unchanged, evidence: 'CI run 42 failed step 6' })
  assert.equal(h.rt.mekRepeatedOutcome(current()), false)
  await h.action('revise', task, { feedback }, 'a')
  await h.settle()
  assert.equal(h.agent('b').calls.length, 4)
})

test('formal review retry requires a matching version and still records a single replacement', async t => {
  const h = await todoHost(t)
  const { taskId } = await h.rt.mekStartTask({ owner: 'a', worker: 'b', instruction: 'Verify the logs' })
  const finish = async () => {
    const msg = h.agent('b').calls.at(-1)
    h.emit('b', 'turn/start', { turn: 1 })
    h.emit('b', 'user/message', { content: msg.content, source: msg.source })
    await h.tool('b', 'report_bot_task', { status: 'completed', summary: 'Partial evidence', evidence: 'Run 5' })
    h.emit('b', 'assistant/message', { message: { content: [{ type: 'text', text: 'Partial' }] } })
    h.emit('b', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
    await h.settle()
    const view = h.rt.mekTaskView(taskId)
    const work = view.work.find(item => item.status === 'review')
    return { action: 'retry', taskId, updatedAt: view.updatedAt, workId: work.id, resultAt: work.resultAt, feedback }
  }
  const first = await finish()
  await assert.rejects(h.rt.mekTaskReviewAction(first), /blocked or failed/)
  await h.tool('a', 'revise_bot_task', { task_id: first.workId, feedback })
  const second = await finish()
  await assert.rejects(h.rt.mekTaskReviewAction({ ...second, updatedAt: first.updatedAt }), /task changed/)
  await assert.rejects(h.tool('a', 'revise_bot_task', { task_id: second.workId, feedback }), /unchanged evidence/)
  await h.rt.mekTaskReviewAction(second)
  await assert.rejects(h.rt.mekTaskReviewAction(second))
  assert.equal(h.agent('b').calls.length, 3)
})

test('artifact order is immaterial, new artifacts and different branches start a fresh comparison', () => {
  const old = { id: 'one', rootId: 'root', from: 'a', to: 'b', status: 'superseded', report: { status: 'blocked', evidence: 'Run 1', artifacts: ['one', 'two'] } }
  const next = { ...old, id: 'two', previous: old.id, status: 'blocked', report: { ...old.report, artifacts: ['two', 'one'] } }
  const rounds = patch => repeatedRounds({ ...next, ...patch }, () => old)
  assert.equal(rounds({}), 2)
  assert.equal(rounds({ report: { ...next.report, artifacts: ['one', 'two', 'new'] } }), 1)
  assert.equal(rounds({ rootId: 'different' }), 1)
  assert.equal(rounds({ parent: 'another-branch' }), 1)
  assert.equal(rounds({ room: 'another-room' }), 1)
  assert.equal(rounds({ to: 'different-worker' }), 1)
  assert.equal(rounds({ status: 'unknown' }), 1)
  assert.equal(rounds({ report: undefined, result: 'Only a text reply' }), 1)
})
