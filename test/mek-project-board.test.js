import assert from 'node:assert/strict'
import { test } from 'node:test'
import { install } from '../src/host/mek-project-board.js'

function setup() {
  const projects = new Map([
    ['alpha', { path: '/alpha', sessionIds: ['old-chat', 'current-group'] }],
    ['beta', { path: '/beta', sessionIds: ['new-chat'] }],
  ])
  const bots = {
    helper: { id: 'helper', name: 'Same name', sessionId: 'new-chat', segments: [{ sessionId: 'old-chat', endedAt: 200 }] },
    isolated: { id: 'isolated', name: 'Same name', sessionId: 'unregistered' },
    admin: { id: 'admin', name: 'Admin', sessionId: 'admin-chat' },
  }
  const rooms = { team: { id: 'team', name: 'Project group', admin: 'admin', members: ['admin', 'isolated'], sessionId: 'current-group' } }
  const todos = {
    prior: { id: 'prior', title: 'Old work', botId: 'helper', createdAt: 100, status: 'pending' },
    later: { id: 'later', title: 'New work', botId: 'helper', originSessionId: 'new-chat', createdAt: 300, status: 'pending' },
    solo: { id: 'solo', title: 'Unregistered', botId: 'isolated', createdAt: 100, status: 'pending' },
  }
  const state = { bots, rooms, mekTodos: { tasks: todos } }
  let board
  const rt = {
    ctx: { workspaceRegistry: { get: id => projects.get(id) }, provide: (_name, provider) => { board = provider } },
    state, refresh: async () => {}, warn: () => {},
    botOf: id => bots[id], roomOf: id => rooms[id], chatOf: id => bots[id]?.sessionId, sessionOfRoom: room => room?.sessionId,
    roomOwners: new Map([['current-group', 'team']]), groupOwners: new Map(), pastOwners: new Map(),
    teamFolder: () => '/alpha', workDirOf: ({ botId }) => botId === 'isolated' ? '/unregistered' : undefined,
    mekTodoView: id => todos[id],
  }
  install(rt)
  const source = projectId => ({ projectId, sessionIds: projects.get(projectId).sessionIds })
  return { projects, todos, rt, board, source }
}

test('project boards use stable session membership and keep old Bot cards with their creation part', async () => {
  const { board, source } = setup()
  assert.deepEqual((await board.listCards(source('alpha'))).map(card => [card.id, card.originSessionId]), [['prior', 'old-chat']])
  assert.deepEqual((await board.listCards(source('beta'))).map(card => [card.id, card.originSessionId]), [['later', 'new-chat']])
  assert.deepEqual((await board.listTargets(source('alpha'))).map(target => [target.id, target.workers?.map(item => item.id)]), [['team', ['admin']]])
  assert.deepEqual((await board.listTargets(source('beta'))).map(target => target.id), ['helper'])
  assert.deepEqual(await board.listCards({ projectId: 'alpha', sessionIds: ['new-chat', 'unregistered'] }), [])
})

test('project cards expose tree acceptance times for completed work, including legacy trees', async () => {
  const { board, rt, source } = setup()
  const tree = { owner: 'helper', originSessionId: 'old-chat', createdAt: 10, updatedAt: 90, status: 'completed' }
  const roots = Object.fromEntries(Object.entries({
    legacy: tree,
    renamed: { ...tree, acceptedAt: 70, updatedAt: 120 },
    active: { ...tree, status: 'running' },
    archived: { ...tree, status: 'archived' },
    undated: { ...tree, updatedAt: undefined },
  }).map(([id, item]) => [id, { id, ...item }]))
  rt.state.mekTasks = { roots }
  rt.mekTaskView = id => roots[id]
  const cards = (await board.listCards(source('alpha'))).filter(card => card.id in roots)
  assert.deepEqual(Object.fromEntries(cards.map(card => [card.id, card.acceptedAt])), {
    legacy: 90, renamed: 70, active: undefined, archived: undefined, undated: undefined,
  })
})

test('a linked dispatch admits one existing Bot card and a different board cannot operate on it', async () => {
  const { board, source, rt, todos } = setup()
  const operations = []
  rt.mekTodoAction = async (endpoint, body, _actor, _part, _scheduled, link) => {
    operations.push(endpoint)
    if (endpoint === 'mek-todo-plan') {
      todos.link = { id: 'link', boardLink: link, botId: body.target, originSessionId: 'new-chat', revision: 1, title: body.title }
    } else if (endpoint === 'mek-todo-start') {
      todos.link.startRequested = true
      todos.link.revision++
    }
    return todos.link
  }
  const card = { id: 'card', title: 'Check new project', bot: { target: 'helper' } }
  const call = { ...source('beta'), card, operationId: 'op' }
  assert.deepEqual(await board.dispatch(call), { id: 'link' })
  assert.deepEqual(await board.dispatch(call), { id: 'link' })
  assert.deepEqual(operations, ['mek-todo-plan', 'mek-todo-start'])
  assert.equal((await board.read({ ...call, id: 'link' })).column, 'doing')
  todos.link.status = 'completed'
  todos.link.updatedAt = 200
  todos.link.acceptance = { at: 100 }
  assert.equal((await board.read({ ...call, id: 'link' })).acceptedAt, 100)
  todos.link.status = 'cancelled'
  assert.equal((await board.read({ ...call, id: 'link' })).acceptedAt, undefined)
  await assert.rejects(board.read({ ...source('alpha'), card, id: 'link' }), /unavailable/)
  await assert.rejects(board.review({ ...call, id: 'link', card: { ...card, id: 'forged' }, action: 'accept' }), /unavailable/)
  await assert.rejects(board.dispatch({ ...source('alpha'), card, operationId: 'forked' }), /no longer in this project/)
})
