import assert from 'node:assert/strict'
import { test } from 'node:test'
import { install } from '../src/host/mek-project-board.js'
import { todoHost } from './todo-host.js'

async function fixture(t, projectId = 'project') {
  const h = await todoHost(t)
  let provider
  const project = { id: projectId, sessionIds: ['a'], title: 'Export', path: '/tmp' }
  h.ctx.provide = (_, value) => { provider = value }
  h.ctx.workspaceRegistry.get = id => id === projectId ? project : undefined
  install(h.rt)
  const request = { projectId, sessionIds: project.sessionIds, operationId: 'start', card: {
    id: '389e094d-47db-4215-a22d-2ce690274818', title: 'Export', bot: { target: 'a' },
  } }
  return { h, provider, request }
}

test('rejected Board input can be corrected before a single dispatch', async t => {
  const { h, provider, request } = await fixture(t)
  request.card.instruction = 'Sample link https://example.invalid/tools?token=TEST'
  await assert.rejects(provider.dispatch(request), { code: 'bot/board-rejected' })
  assert.equal(h.tasks().length, 0)
  request.card.instruction = 'Export dates'
  await provider.dispatch(request)
  await h.settle()
  assert.equal(h.tasks().length, 1)
  assert.equal(h.tasks()[0].instruction, 'Export dates')
  assert.equal(h.tasks()[0].attempts.length, 1)
})

test('a long board workspace ID remains stable after a lost acknowledgement', async t => {
  const { h, provider, request } = await fixture(t, 'p'.repeat(120))
  const act = h.rt.mekTodoAction
  const ids = []
  h.rt.mekTodoAction = async (...args) => {
    if (args[0] === 'mek-todo-plan') {
      ids.push(args[1].requestId)
      if (ids.length === 1) throw new Error('storage unavailable')
      await act(...args)
      throw Object.assign(new Error('reply lost after write'), { code: 'bot/refused' })
    }
    return act(...args)
  }
  await assert.rejects(provider.dispatch(request), /storage unavailable/)
  await assert.rejects(provider.dispatch(request), { code: 'bot/refused' })
  assert.equal(ids[0], ids[1])
  assert.ok(ids[0].length <= 150)
  assert.equal(h.tasks().length, 1)
  assert.equal(h.tasks()[0].workId, undefined)
  const receipt = await provider.dispatch(request)
  assert.deepEqual(await provider.dispatch(request), receipt)
  await h.settle()
  assert.equal(h.tasks().length, 1)
  assert.equal(h.get(receipt.id).attempts.length, 1)
})

test('a colliding request ID cannot launch an unrelated to-do', async t => {
  const { h, provider, request } = await fixture(t)
  const task = await h.create({ target: 'a', title: 'Unrelated', boardCard: true,
    requestId: `project-board:${request.projectId}:${request.card.id}` })
  await assert.rejects(provider.dispatch(request), { code: 'bot/board-rejected' })
  await h.settle()
  assert.equal(h.get(task.id).workId, undefined)
})
