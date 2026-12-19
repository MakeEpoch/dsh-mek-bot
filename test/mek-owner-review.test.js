import assert from 'node:assert/strict'
import { test } from 'node:test'
import { todoHost } from './todo-host.js'

const criteria = ['Windows', 'Linux', 'Result matches the brief']
const approve = task => ({ humanApproval: true, workId: task.workId, resultAt: task.assignment.resultAt })

test('only an owner can approve the saved report without entering checks, and only once', async t => {
  const h = await todoHost(t)
  const card = await h.create({ target: 'a', title: 'Compare two exports', criteria, boardCard: true })
  await h.action('start', card); await h.settle(); await h.finish(card)
  const task = h.get(card.id)
  const request = { ...approve(task), summary: 'ignored', evidence: 'ignored' }
  await assert.rejects(h.action('accept', card, request, 'a'), /user is the reviewer/)
  await assert.rejects(h.action('accept', card, { ...request, resultAt: 1 }), /assignment changed/)
  await assert.rejects(h.action('revise', card, { feedback: '  ' }), /Revision instructions/)
  const results = await Promise.allSettled([h.action('accept', card, request), h.action('accept', card, request)])
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1)
  const result = h.get(card.id)
  assert.equal(result.status, 'completed')
  assert.equal(result.acceptance.humanApproval, true)
  assert.equal(result.acceptance.by, 'user')
  assert.equal(result.acceptance.summary, task.assignment.report.summary)
  assert.equal(result.acceptance.evidence, task.assignment.report.evidence)
  assert.deepEqual(result.acceptance.checks, [])
  assert.deepEqual(h.rt.mekTaskView(result.executionId).blockers, [])
})

test('a final approval covers only the displayed child versions and cannot be forged by a tool', async t => {
  const h = await todoHost(t)
  const main = await h.create({ target: 'r', title: 'Produce the report', criteria }, 'a')
  const child = await h.create({ parentId: main.id, worker: 'b', title: 'Export', criteria }, 'a')
  await h.action('start', main, {}, 'a'); await h.settle(); await h.finish(child)
  await assert.rejects(h.action('accept', child, approve(h.get(child.id)), 'a'), /Only the user/)
  await h.action('accept', child, approve(h.get(child.id)))
  const request = () => ({ humanApproval: true, childVersions: [{ id: child.id, revision: h.get(child.id).revision }] })
  const old = request()
  await h.action('revise', child, { feedback: 'Add the new figures.' }); await h.settle()
  assert.match(h.agent('gb').calls.at(-1).content[0].text, /Add the new figures/)
  await h.finish(child)
  await h.action('accept', child, approve(h.get(child.id)))
  await assert.rejects(h.action('accept', main, old), /child results changed/)
  await h.action('accept', main, request())
  assert.equal(h.get(main.id).status, 'completed')
  assert.equal(h.get(main.id).acceptance.by, 'user')
})

test('formal tasks retain the assignee and task when sent back, and an old approval cannot close a new result', async t => {
  const h = await todoHost(t)
  const { taskId } = await h.rt.mekStartTask({ owner: 'a', worker: 'b', instruction: 'Verify the exports', acceptance: criteria })
  const review = body => h.rt.mekTaskReviewAction({ taskId, ...body })
  const finish = async summary => {
    const msg = h.agent('b').calls.at(-1)
    h.emit('b', 'turn/start', { turn: 1 })
    h.emit('b', 'user/message', { content: msg.content, source: msg.source })
    await h.tool('b', 'report_bot_task', { status: 'completed', summary, evidence: 'Run 5' })
    h.emit('b', 'assistant/message', { message: { content: [{ type: 'text', text: summary }] } })
    h.emit('b', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
    await h.settle()
    return h.rt.mekTaskView(taskId)
  }
  const first = await finish('First version')
  const work = first.work[0]
  const revise = { action: 'revise', updatedAt: first.updatedAt, workId: work.id, resultAt: work.resultAt }
  await assert.rejects(review({ ...revise, feedback: ' ' }), /required changes/)
  await review({ ...revise, feedback: 'Correct the dates.' })
  assert.match(h.agent('b').calls.at(-1).content[0].text, /Correct the dates/)
  const next = await finish('Corrected version')
  await assert.rejects(review({ action: 'accept', updatedAt: first.updatedAt, humanApproval: true }), /task changed/)
  await assert.rejects(h.tool('a', 'finish_bot_task', { task_id: taskId, summary: 'skip', humanApproval: true }), /criterion/)
  const done = await review({ action: 'accept', updatedAt: next.updatedAt, humanApproval: true })
  assert.equal(done.summary, 'Corrected version')
  assert.equal(done.status, 'completed')
  assert.deepEqual(done.checks, [])
})
