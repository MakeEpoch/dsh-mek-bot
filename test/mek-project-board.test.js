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

test('an explicit project owns the card even when the execution session is elsewhere', async () => {
  const { board, source, todos } = setup()
  Object.assign(todos, {
    remote: { id: 'remote', title: 'Chosen project', originSessionId: 'old-chat', projectId: 'beta', status: 'pending', createdAt: 100 },
    linked: { id: 'linked', title: 'Board link', originSessionId: 'old-chat', boardLink: { projectId: 'beta', cardId: 'card', sessionId: 'old-chat' }, status: 'pending', createdAt: 110 },
    invalid: { id: 'invalid', title: 'Unknown project', originSessionId: 'old-chat', projectId: 'missing', status: 'pending', createdAt: 120 },
  })
  const ids = async projectId => (await board.listCards(source(projectId))).map(card => card.id)
  const alpha = await ids('alpha')
  const beta = await ids('beta')
  assert.equal(alpha.includes('prior'), true)
  assert.deepEqual(alpha.filter(id => ['remote', 'linked', 'invalid'].includes(id)), [])
  assert.deepEqual(beta.filter(id => ['remote', 'linked', 'invalid', 'prior'].includes(id)).sort(), ['linked', 'remote'])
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

function tally(cards) {
  return cards.reduce((counts, card) => {
    if (!card?.archivedAt && card.column === 'review') counts.review++
    else if (!card?.archivedAt && card.column === 'todo') counts.todo++
    return counts
  }, { review: 0, todo: 0 })
}

test('one placement scan matches listCards for two and five projects', async () => {
  const { board, rt, projects, todos, source } = setup()
  let refreshes = 0
  rt.refresh = async () => { refreshes++ }
  Object.assign(todos, {
    remote: { id: 'remote', title: 'Chosen project', originSessionId: 'old-chat', projectId: 'beta', status: 'review', createdAt: 100 },
    invalid: { id: 'invalid', title: 'Unknown project', originSessionId: 'old-chat', projectId: 'missing', status: 'pending', createdAt: 120 },
    doing: { id: 'doing', title: 'Busy', originSessionId: 'old-chat', status: 'running', createdAt: 130 },
  })
  rt.state.mekTasks = { roots: {
    legacy: { id: 'legacy', owner: 'helper', originSessionId: 'old-chat', createdAt: 10, status: 'pending' },
    archived: { id: 'archived', owner: 'helper', originSessionId: 'old-chat', createdAt: 11, status: 'archived' },
  } }
  rt.mekTaskView = id => rt.state.mekTasks.roots[id]
  for (const id of ['gamma', 'delta', 'epsilon']) {
    projects.set(id, { path: `/${id}`, sessionIds: [`${id}-chat`] })
    todos[id] = { id, title: id, originSessionId: `${id}-chat`, status: 'pending', createdAt: 140 }
  }
  const two = [source('alpha'), source('beta')]
  const placed = await board.listPlacements(two)
  assert.equal(refreshes, 1)
  assert.deepEqual(placed.map(item => item.projectId), ['alpha', 'beta'])
  for (const item of placed) {
    assert.deepEqual(Object.keys(item).sort(), ['cards', 'projectId'])
    for (const card of item.cards) assert.deepEqual(Object.keys(card).sort(), ['column', 'id'])
    assert.deepEqual(tally(item.cards), tally(await board.listCards(two.find(entry => entry.projectId === item.projectId))))
  }
  const before = refreshes
  const five = await board.listPlacements(['alpha', 'beta', 'gamma', 'delta', 'epsilon'].map(id => source(id)))
  assert.equal(refreshes, before + 1)
  assert.deepEqual(five.map(item => item.projectId), ['alpha', 'beta', 'gamma', 'delta', 'epsilon'])
  assert.equal(five.find(item => item.projectId === 'alpha').cards.some(card => card.id === 'remote'), false)
  assert.equal(five.find(item => item.projectId === 'beta').cards.some(card => card.id === 'remote'), true)
  assert.equal(five.some(item => item.cards.some(card => card.id === 'invalid' || card.id === 'doing' || card.id === 'archived')), false)
  assert.deepEqual(five.find(item => item.projectId === 'gamma').cards, [{ id: 'gamma', column: 'todo' }])
  assert.equal(five.find(item => item.projectId === 'alpha').cards.some(card => card.id === 'legacy'), true)
})

test('a placement scan keeps session membership and rejects an unknown project', async () => {
  const { board } = setup()
  assert.deepEqual(await board.listPlacements([{ projectId: 'alpha', sessionIds: ['new-chat', 'unregistered'] }]), [{ projectId: 'alpha', cards: [] }])
  assert.deepEqual(await board.listPlacements([]), [])
  await assert.rejects(board.listPlacements([{ projectId: 'missing', sessionIds: ['old-chat'] }]), /unavailable/)
  await assert.rejects(board.listPlacements({ projectId: 'alpha' }), /projects/)
})

test('Bot dispatch defaults blank instructions to the card title and preserves the original request ID', async () => {
  const { board, source, rt, todos } = setup()
  const plans = []
  rt.mekTodoAction = async (endpoint, body, _actor, _part, _scheduled, link) => {
    if (endpoint === 'mek-todo-plan') {
      plans.push(body)
      todos.job = { id: 'job', boardLink: link, botId: body.target, originSessionId: 'new-chat', revision: 1 }
    } else todos.job.startRequested = true
    return todos.job
  }
  const card = { id: 'card', title: 'Check release', instruction: '', bot: { target: 'helper' } }
  const request = { ...source('beta'), card, operationId: 'retry' }
  await board.dispatch(request)
  await board.dispatch(request)
  assert.equal(plans.length, 1)
  assert.equal(plans[0].instruction, card.title)
  assert.equal(plans[0].requestId, 'project-board:beta:card')
})

test('formal tasks and planned cards both flag handoffs for the owner', async () => {
  const { board, rt, todos, source } = setup()
  const root = { id: 'formal', owner: 'helper', originSessionId: 'old-chat', createdAt: 10 }
  rt.state.mekTasks = { roots: { formal: root } }
  rt.mekTaskView = () => root
  for (const state of ['waiting_approval', 'waiting_browser', 'waiting_secret', 'review', 'running']) {
    root.status = todos.prior.status = state
    const cards = await board.listCards(source('alpha'))
    assert.equal(cards.length, 2)
    for (const card of cards) assert.equal(card.needsAttention, state !== 'running', state)
  }
})
