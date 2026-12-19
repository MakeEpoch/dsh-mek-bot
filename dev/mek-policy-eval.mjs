// Deterministic policy scenarios. Intent is supplied by the fixture, not inferred.
// node --import ./test/harness-resolve.mjs --test --test-isolation=none dev/mek-policy-eval.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { todoHost } from '../test/todo-host.js'
import { install as advisor } from '../src/host/mek-advisor.js'
import { install as knowledge } from '../src/host/mek-knowledge.js'

const examples = [
  ['answer', ['导出格式有哪些', '谁在负责验收', '还有哪些阻塞', '上次用了多少 Token', '在哪里看项目记录']],
  ['plan', ['先给出导出修复方案', '只规划回归范围', '列出依赖等我确认', '比较迁移风险', '先看排期不要派工']],
  ['dependency', ['导出再核验', '编译再检查', '起草再审校', '归类再统计', '修复再回归']],
  ['decision', ['选择验证环境', '确定交付格式', '确认统计口径', '选择语言', '确认样本范围']],
  ['rework', ['缺少运行环境', '导出校验失败', '基线不可用', '缺少原始数据', '缺少签收凭证']],
  ['conflict', ['项目版本', '工作目录', '接口协议', '验收人', '目标时区']],
]

async function run(t, kind, title, n) {
  const h = await todoHost(t, { policy(rt) { advisor(rt); knowledge(rt) } })
  if (['answer', 'plan'].includes(kind)) {
    const before = structuredClone(h.rt.state)
    const advice = JSON.parse(await h.tool(n % 2 ? 'ga' : 'a', 'advise_bot_plan', {
      intent: kind, objective: title, ...(n < 4 && { worker: ['Coder', 'Tester', 'Other', 'Chief'][n] }), independent_review: true,
    }))
    assert.equal(advice.intent, kind)
    assert.equal(advice.worker, undefined)
    assert.deepEqual(h.rt.state, before)
    return
  }
  if (kind === 'conflict') {
    const project = await h.rt.mekKnowledgeAction('mek-knowledge-project', { name: title, owner: 'a', members: ['b'] })
    const args = { projectId: project.id, key: title }
    for (const i of [0, 1]) await h.tool('a', 'propose_project_fact', { ...args, value: 'V' + i, expectedVersion: i, source: 'record-' + i })
    await assert.rejects(h.tool('c', 'read_project_facts', args), /not a member/)
    const facts = JSON.parse(await h.tool('b', 'read_project_facts', args))
    assert.deepEqual(facts.map(f => f.status), ['conflict', 'conflict'])
    return
  }
  const worker = n % 2 ? 'c' : 'b'
  const session = 'g' + worker
  if (kind === 'dependency') {
    const root = await h.create({ target: 'r', title })
    const first = await h.create({ parentId: root.id, title: '第一步', worker })
    const second = await h.create({ parentId: root.id, title: '第二步', worker: worker === 'b' ? 'c' : 'b', dependencies: [first.id] })
    await h.action('start', root)
    await h.settle()
    await h.finish(first)
    assert.equal(h.get(second.id).status, 'waiting')
    await h.action('accept', first, { summary: title, evidence: 'fixture-' + n })
    await h.settle()
    const id = h.get(second.id).assignment.id
    await h.rt.mekRecoverTasks()
    await h.settle()
    assert.equal(h.get(second.id).assignment.id, id)
    assert.equal(h.get(second.id).attempts.length, 1)
    return
  }
  const card = await h.create({ target: 'r', title, worker, boardCard: kind === 'decision' })
  await h.action('start', card)
  await h.settle()
  if (kind === 'decision') {
    const id = h.get(card.id).assignment.id
    const message = h.agent(session).calls.find(call => call.source.exchangeId === id)
    h.emit(session, 'turn/start', { turn: 1 })
    h.emit(session, 'user/message', { content: message.content, source: message.source })
    await h.tool(session, 'ask_user', { question: title, options: [{ label: 'A' }, { label: 'B' }] })
    h.emit(session, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
    await h.settle()
    const paused = h.get(card.id)
    assert.equal(paused.waitForUser, title)
    await assert.rejects(h.tool('ga', 'answer_bot_question', { question_id: paused.decision.id, answer: 'A' }), /user.s answer/)
    await h.action('answer', card, { decisionId: paused.decision.id, answer: n % 2 ? 'A' : 'B' })
    assert.equal(h.get(card.id).assignment.id, id)
    assert.equal(h.get(card.id).decision, undefined)
    return
  }
  const report = { status: n % 2 ? 'failed' : 'blocked', evidence: title }
  const feedback = '重新检查' + title
  await h.finish(card, report)
  await h.action('revise', card, { feedback }, 'a')
  await h.settle()
  await h.finish(card, report)
  await assert.rejects(h.action('revise', card, { feedback: feedback + '。' }, 'a'), /unchanged evidence/)
  assert.equal(h.get(card.id).attempts.length, 2)
}

for (let trial = 1; trial <= 3; trial++) {
  for (const [kind, titles] of examples) {
    test([trial, kind].join(' '), { concurrency: 5 }, async t => {
      await Promise.all(titles.map((title, n) => t.test(title, sub => run(sub, kind, title, n))))
    })
  }
}
