import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { todoHost } from './todo-host.js'

const require = createRequire(new URL('../dev/harness/package.json', import.meta.url))
const { JSDOM } = require('jsdom')
const React = require('react')
const { act, createElement: h } = React
const source = await build({
  stdin: { contents: `export {TodoCard} from './src/client/mek/todos.jsx'
    export {ConversationTaskPanel} from './src/client/mek/task-panel.jsx'
    export {Delivery} from './src/client/mek/delivery.jsx'
    export {taskDraft, ReviewDialog} from './src/client/mek/tasks.jsx'
    export {TaskEditForm} from './src/client/mek/todo-schedules.jsx'`, resolveDir: process.cwd() },
  bundle: true, write: false, format: 'cjs', platform: 'node', external: ['react'],
  plugins: [{ name: 'task-ui-fixture', setup(api) {
    api.onResolve({ filter: /^\.\.?\/(api|i18n|mark|member-status|secret-card|icons|artifacts)\.jsx?$/ }, args => ({ path: args.path, namespace: 'fixture' }))
    api.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `
      export const language = () => 'zh-CN'
      export const BotMark = () => null, ChatsIcon = BotMark, ChevronLeftIcon = BotMark, ClockIcon = BotMark, CloseIcon = BotMark, DotsIcon = BotMark, PencilIcon = BotMark, ChevronDownIcon = BotMark
      export const call = (...args) => fixture.call(...args), SecretCard = null, ApprovalCard = null, Artifacts = null, ChevronRightIcon = null` }))
  } }],
})
const module = { exports: {} }, fixture = {}
new Function('module', 'exports', 'require', 'fixture', source.outputFiles[0].text)(module, module.exports, require, fixture)
const { TodoCard, ReviewDialog, TaskEditForm, taskDraft, ConversationTaskPanel, Delivery } = module.exports

function setup(t) {
  const { window } = new JSDOM('<body><main></main></body>', { pretendToBeVisual: true })
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
  window.HTMLDialogElement.prototype.close = function () { this.open = false }
  window.CSS = { escape: value => value }
  const originals = new Map()
  for (const key of ['window', 'document', 'HTMLElement', 'Node', 'Event', 'navigator', 'CSS', 'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT']) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { value: key === 'IS_REACT_ACT_ENVIRONMENT' ? true : window[key], configurable: true, writable: true })
  }
  const root = require('react-dom/client').createRoot(window.document.querySelector('main'))
  t.after(async () => {
    await act(async () => root.unmount())
    window.close()
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  const find = selector => window.document.querySelector(selector)
  const button = text => [...window.document.querySelectorAll('button')].find(item => item.textContent === text)
  const click = text => act(async () => button(text).click())
  const fill = (field, value) => act(async () => {
    const element = find(field)
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, value)
    element.dispatchEvent(new window.Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })
  const calls = [], roster = { byId: { a: { id: 'a', name: '负责人' } }, rooms: [], roomsById: {}, todos: [], tasks: [] }
  const team = {
    hooks: { useRoster: read => read(roster) },
    actions: { openReview: (...args) => { team.opened = args } },
    refresh: async () => {},
  }
  fixture.call = async (name, body, signal) => {
    calls.push([name, body])
    if (name === 'mek-task-detail') return team.load ? team.load(body, signal) : team.detail
  }
  const render = element => act(async () => root.render(element))
  const show = (task, ...children) => render(h(TodoCard, {
    team, key: task.id, task, tasks: [task, ...children], roster: { byId: {} }, initiallyOpen: true, onBoard: true,
    operation: async (...args) => { calls.push(args) },
  }))
  const review = (task, children = [], isTodo = true) => {
    roster[isTodo ? 'todos' : 'tasks'] = [task, ...children]
    return render(h(ReviewDialog, { team, task, isTodo, close: () => { team.closed = true } }))
  }
  const panel = (taskId, sessionId = 'a') => render(h(ConversationTaskPanel, {
    mode: 'source', taskId, sessionId, team, group: Boolean(roster.roomsById[sessionId]),
    owner: roster.roomsById[sessionId] ?? roster.byId[sessionId], navigation: { back() {}, close() {} },
  }))
  return { find, button, click, fill, show, render, calls, team, review, roster, panel }
}
const task = {
  id: 'first', revision: 4, status: 'review', title: '验收月报', startRequested: true, workId: 'work',
  criteria: ['校验总数', '检查附件'], assignment: { resultAt: 42, report: { summary: '月报已完成', evidence: '附件 1' } },
}

test('review opens a modal with read-only delivery and criteria, and approval is one guarded request', async t => {
  const { find, button, click, show, calls, review, team } = setup(t)
  await show(task)
  await click('验收')
  assert.deepEqual(team.opened, [task, true])
  await review(task)
  assert.match(find('dialog[open]').textContent, /月报已完成.*附件 1.*校验总数.*检查附件/)
  assert.equal(find('textarea,input,select'), null)
  await act(async () => {
    const submit = button('通过')
    submit.click()
    submit.click()
  })
  assert.deepEqual(calls, [['mek-todo-accept', { id: task.id, revision: 4, workId: 'work', resultAt: 42, humanApproval: true }]])
  assert.equal(team.closed, true)
})

test('send back requires only a reason and restores it only within the original task version', async t => {
  const { find, button, click, fill, render, review, calls } = setup(t)
  await review(task)
  await click('打回')
  assert.equal(find('select'), null)
  assert.equal(button('打回并继续修改').disabled, true)
  await fill('[name=feedback]', ' 修正表格 ')
  await click('返回')
  assert.equal(calls.length, 0)
  await render(null)
  await review({ ...task, revision: 5 })
  await click('打回')
  assert.equal(find('[name=feedback]').value, '')
  await render(null)
  await review(task)
  await click('打回')
  assert.equal(find('[name=feedback]').value, ' 修正表格 ')
  await click('打回并继续修改')
  assert.deepEqual(calls, [['mek-todo-revise', { id: task.id, revision: 4, workId: 'work', resultAt: 42, feedback: '修正表格' }]])
  await render(null)
  await review(task)
  await click('打回')
  assert.equal(find('[name=feedback]').value, '')
})

test('final approval snapshots completed children and blocks stale or read-only review', async t => {
  const { find, button, click, render, review, calls, roster } = setup(t)
  const parent = { id: 'main', title: '合并报表', revision: 3, status: 'review' }
  const child = { ...task, parentId: parent.id, status: 'completed' }
  await review(parent, [child])
  await review(parent, [{ ...child, revision: 5 }])
  assert.match(find('[role=alert]').textContent, /已更新/)
  assert.equal(button('通过').disabled, true)
  await render(null)
  roster.readOnly = true
  await review(parent, [child])
  assert.equal(button('通过').disabled, true)
  roster.readOnly = false
  await review(parent, [child])
  await click('通过')
  assert.deepEqual(calls, [['mek-todo-accept', { id: parent.id, revision: 3, humanApproval: true, childVersions: [{ id: task.id, revision: 4 }] }]])
})

test('multiple results require a target only when sending back, and revise the selected child', async t => {
  const { button, click, fill, review, calls } = setup(t)
  const parent = { id: 'main', title: '合并报表', revision: 3, status: 'review' }
  const child = { ...task, parentId: parent.id, status: 'completed' }
  await review(parent, [child, { ...child, id: 'other', title: '明细' }])
  await click('打回')
  await fill('[name=feedback]', '核对合计')
  assert.equal(button('打回并继续修改').disabled, true)
  await fill('[name=target]', 'other')
  await click('打回并继续修改')
  assert.deepEqual(calls, [['mek-todo-revise', { id: 'other', revision: 4, workId: 'work', resultAt: 42, feedback: '核对合计' }]])
})

test('legacy task approval uses a loaded delivery and revision uses the completed root assignment', async t => {
  const { find, click, fill, review, calls, render, team } = setup(t)
  const entry = { id: 'legacy', status: 'review', updatedAt: 123, inboxFingerprint: 'abc' }
  team.detail = { id: entry.id, status: 'review', updatedAt: 123, work: [
    { id: 'root', status: 'completed', resultAt: 90, report: { summary: '已交付' } },
    { id: 'part', parent: 'root', status: 'review', resultAt: 88 },
  ] }
  await review(entry, [], false)
  assert.match(find('dialog').textContent, /已交付/)
  await click('通过')
  assert.deepEqual(calls.at(-1), ['task-review', { taskId: entry.id, updatedAt: 123, action: 'accept', humanApproval: true }])
  await render(null)
  await review(team.detail, [], false)
  await click('打回')
  assert.equal(find('select'), null)
  await fill('[name=feedback]', '修正')
  await click('打回并继续修改')
  assert.deepEqual(calls.at(-1), ['task-review', { taskId: entry.id, updatedAt: 123, action: 'revise', feedback: '修正', workId: 'root', resultAt: 90 }])
})

test('cancelling a task requires a separate confirmation with current unfinished scope', async t => {
  const { find, click, button, show, calls } = setup(t)
  const child = { ...task, id: 'child', parentId: task.id, title: '小计', status: 'running' }
  await show(task, child, { ...child, id: 'done', status: 'completed' })
  await act(async () => find('.mek-task-options > summary').click())
  await click('取消整个任务')
  assert.match(find('.mek-cancel-confirm').textContent, /验收月报.*1 个未结束的子任务.*无法撤回/)
  await click('保留任务')
  assert.equal(calls.length, 0)
  await click('取消整个任务')
  await show(task, { ...child, revision: 5 })
  assert.equal(find('.mek-cancel-confirm'), null)
  await act(async () => find('.mek-task-options > summary').click())
  await click('取消整个任务')
  await act(async () => {
    const confirm = button('确认取消任务')
    confirm.click()
    confirm.click()
  })
  assert.deepEqual(calls, [[task, 'cancel', {}, true]])
})

test('task editor retains a scoped draft across unmounts and clears after saving', async t => {
  const { find, click, fill, render, team } = setup(t)
  const open = () => render(h(TaskEditForm, { draft: taskDraft(team, 'plan', 'a', task.id, task.revision), existing: task, save: async () => ({}), close() {} }))
  await open()
  await fill('[aria-label=卡片标题]', '草稿')
  await render(null)
  await open()
  assert.equal(find('[aria-label=卡片标题]').value, '草稿')
  await click('保存卡片')
  await render(null)
  await open()
  assert.equal(find('[aria-label=卡片标题]').value, task.title)
})

test('a completed task outside the inbox is read by ID only for its source, with no live actions', async t => {
  const { roster, team, panel, find, calls } = setup(t)
  roster.tasks = Array.from({ length: 40 }, (_, n) => ({ id: 'recent-' + n, status: 'completed', owner: 'a' }))
  team.detail = { id: 'old', owner: 'a', status: 'completed', title: '旧任务', summary: '交付 CSV', checks: [{ criterion: '检查文件', passed: true, evidence: '列名已对齐' }], projectTitle: '归档项目', workDir: '/tmp/project', criteria: ['检查文件'] }
  await panel('old')
  assert.deepEqual(calls, [['mek-task-detail', { taskId: 'old', target: 'a' }]])
  assert.equal(find('h2').textContent, '旧任务')
  assert.match(find('.mek-sheet-result').textContent, /交付结论.*交付 CSV/)
  assert.match(find('.mek-sheet-info li').textContent, /检查文件.*列名已对齐/)
  assert.match(find('.mek-sheet-meta').textContent, /归档项目/)
  assert.match(find('.mek-task-execution').textContent, /当前工作目录.*\/tmp\/project/)
  assert.equal(find('.mek-sheet-actions'), null)
  assert.equal(roster.tasks.length, 40)
  const group = { id: 'group', sessionId: 'now', parts: ['former'] }
  roster.rooms = [group]
  roster.roomsById = { group, now: group }
  team.detail = { ...team.detail, id: 'group-task', originSessionId: 'former' }
  await panel('group-task')
  assert.match(find('[role=status]').textContent, /不可用/)
  await panel('group-task', 'now')
  assert.equal(find('h2').textContent, '旧任务')
  assert.deepEqual(calls.at(-1)[1], { taskId: 'group-task', target: 'group' })
  team.detail = { ...team.detail, id: 'hidden-group', originSessionId: 'a', work: [{ fromRoom: 'group' }] }
  await panel('hidden-group')
  assert.equal(find('h2'), null)
})

test('history ignores late results, wrong IDs, active tasks and missing or unauthorized records', async t => {
  const { panel, roster, team, find, calls } = setup(t)
  let reply, signal
  team.load = (body, aborted) => new Promise(resolve => { signal = aborted; reply = resolve })
  await panel('first')
  assert.match(find('[role=status]').textContent, /加载/)
  team.load = null
  team.detail = { id: 'second', title: '当前', owner: 'a', status: 'completed' }
  await panel('second')
  assert.equal(signal.aborted, true)
  await act(async () => reply({ ...team.detail, id: 'first', title: '过期' }))
  assert.equal(find('h2').textContent, '当前')
  await panel('mismatch')
  assert.equal(find('h2'), null)
  team.detail = { id: 'live', title: '未同步', owner: 'a', status: 'running' }
  await panel('live')
  assert.equal(find('h2'), null)
  for (const code of ['bot/not-found', 'bot/refused']) {
    team.load = async () => { throw Object.assign(new Error('private data'), { code }) }
    await panel(code)
    assert.match(find('[role=status]').textContent, /不可用/)
    assert.doesNotMatch(find('main').textContent, /private data|重试/)
  }
  const count = calls.length
  roster.todos = [{ id: 'other', executionId: 'linked', botId: 'b' }]
  await panel('linked')
  await panel('other')
  assert.equal(calls.length, count)
})

test('a pending reply can be paused or cancelled without sending, and the same question keeps its draft', async t => {
  const { panel, roster, find, fill, click, button, calls } = setup(t)
  const q = { ...task, botId: 'a', status: 'waiting_decision', decision: { id: 'answer-1', question: '请核对' } }
  roster.todos = [q]
  await panel(q.id)
  await fill('textarea', '未发送的内容')
  await click('暂停')
  assert.deepEqual(calls, [['mek-todo-pause', { id: q.id, revision: q.revision }]])
  roster.todos = [{ ...q, paused: true, status: 'paused', revision: 5 }]
  await panel(q.id)
  assert.equal(button('发送回复'), undefined)
  await click('继续')
  roster.todos = [{ ...q, revision: 6 }]
  await panel(q.id)
  assert.equal(find('textarea').value, '未发送的内容')
  const menu = () => act(async () => find('[aria-label=更多操作]').click())
  await menu()
  await click('取消整个任务')
  await click('保留任务')
  assert.equal(calls.length, 2)
  await menu()
  await click('取消整个任务')
  await click('确认取消任务')
  assert.deepEqual(calls.slice(1), [
    ['mek-todo-resume', { id: q.id, revision: 5 }],
    ['mek-todo-cancel', { id: q.id, revision: 6 }],
  ])
})

test('a cancelled unstarted child can return to manual hold without implicitly dispatching', async t => {
  const { panel, roster, find, button, click, calls } = setup(t)
  const root = { id: 'parent', rootId: 'parent', botId: 'a', title: '核对报告', status: 'blocked', startRequested: true, cancelledChildren: 1 }
  const child = { id: 'step', parentId: root.id, rootId: root.id, botId: 'a', title: '补充截图', status: 'cancelled', canRestore: true, revision: 5 }
  roster.todos = [root, child]
  await panel(root.id)
  assert.match(find('.mek-sheet-next').textContent, /已取消 1 个子任务/)
  assert.equal(button('验收'), undefined)
  await click('恢复为待办')
  assert.deepEqual(calls, [['mek-todo-restore', { id: child.id, revision: 5 }]])
  roster.todos = [{ ...root, status: 'running', cancelledChildren: 0 }, { ...child, autoHold: true, status: 'pending', canRestore: false, revision: 6 }]
  await panel(root.id)
  assert.equal(find('.mek-todo-child').open, true)
  assert.equal(calls.length, 1)
  await click('开始')
  assert.deepEqual(calls[1], ['mek-todo-start', { id: child.id, revision: 6 }])
})

test('the open last child hands review to the parent while keeping the same goal', async t => {
  const { deliveries } = await import('../src/client/mek/delivery.js')
  const { render, roster, find, click } = setup(t)
  const root = { id: 'parent', rootId: 'parent', botId: 'a', title: '合并核对', status: 'review', phase: 'final_review' }
  const child = { ...task, parentId: root.id, rootId: root.id, status: 'completed' }
  roster.todos = [root, child]
  let selected
  await render(h(Delivery, { items: deliveries(roster), roster, sourceId: child.id, open: item => { selected = item.focus } }))
  assert.match(find('.mek-delivery-main').textContent, /主任务待总验收.*合并核对/)
  await click('验收')
  assert.equal(selected, root)
  roster.todos = []
  roster.tasks = [{ id: 'legacy', owner: 'a', title: '当前工作', criteriaCount: 2, projectTitle: '测试', status: 'running' }]
  await render(h(Delivery, { items: deliveries(roster), roster }))
  assert.match(find('.mek-delivery-caption').textContent, /测试.*2 项验收/)
})
test('moving a paused card back to the queue makes manual start available', async t => {
  const host = await todoHost(t)
  const { panel, roster, button } = setup(t)
  const first = await host.create({ title: 'first', target: 'a', boardCard: true })
  const second = await host.create({ title: 'second', target: 'a', boardCard: true })
  await host.action('start', first)
  await host.settle()
  await host.action('start', second)
  await host.settle()
  await host.action('pause', second)
  roster.todos = host.tasks()
  await panel(second.id)
  assert.ok(button('移回待办'))
  await host.action('unqueue', second)
  roster.todos = host.tasks()
  await panel(second.id)
  assert.equal(button('开始').disabled, false)
  assert.equal(host.get(second.id).autoHold, true)
})

test('a group plan already sent to the coordinator has no move to to-do action', async t => {
  const host = await todoHost(t)
  const { panel, roster, button } = setup(t)
  const plan = await host.create({ title: 'plan', target: 'r' })
  await host.action('start', plan)
  await host.settle()
  const group = { id: 'r', members: ['a', 'b', 'c'], admin: 'a' }
  roster.rooms = [group]
  roster.roomsById = { r: group }
  roster.todos = host.tasks()
  await panel(plan.id, 'r')
  assert.equal(button('移回待办'), undefined)
})

test('initial focus does not dismiss a task menu opened before the first paint', async t => {
  const { panel, roster, find, button } = setup(t)
  roster.todos = [{ ...task, botId: 'a', status: 'running' }]
  await panel(task.id)
  await act(async () => {
    find('[aria-label=更多操作]').click()
  })
  await act(() => new Promise(resolve => requestAnimationFrame(() => resolve())))
  assert.ok(button('取消整个任务'))
  assert.ok(find('[role=menu]').contains(document.activeElement))
})
