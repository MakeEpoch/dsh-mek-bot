import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'

const compiled = await build({
  entryPoints: ['src/client/mek/overview.jsx'], bundle: true, write: false, format: 'cjs', platform: 'node',
  plugins: [{ name: 'settings-fixture', setup(api) {
    api.onResolve({ filter: /^(react|\.\.\/(api|i18n)\.js|\.\/(tasks|browser)\.jsx)$/ }, args => ({ path: args.path, namespace: 'fixture' }))
    api.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `
      export const language = () => 'zh', useState = value => [value], useEffect = () => {}, useRef = () => ({})
      export const call = () => {}, TaskProgress = () => {}, BrowserWorkspace = () => {}, taskStatus = value => value
      export default { createElement(type, props, ...children) { return { type, props: { ...props, children } } } }
    ` }))
  } }],
})
const module = { exports: {} }
new Function('module', 'exports', compiled.outputFiles[0].text)(module, module.exports)
const { policyRows, policyUsage } = module.exports

test('task limits join plan and ledger by execution, using human-readable labels even outside recent history', () => {
  const rows = policyRows({
    byId: { owner: { name: '主助理' }, worker: { name: '分析师' } },
    mekTeam: { policies: { tasks: ['a','b','c','d'].map(taskId => ({ taskId, owner: 'owner' })) } },
    tasks: [
      { id: 'b', title: ' ', goal: '交付报告', summary: '进度' },
      { id: 'a', title: '处理', status: 'running' },
      { id: 'c', title: 'c', summary: '摘要' },
    ],
    todos: [{ executionId: 'a', title: '汇总数据', projectTitle: '月报', worker: 'worker', status: 'review' }],
  })
  assert.deepEqual(rows.map(row => row.title), ['汇总数据', '交付报告', '摘要', '历史任务'])
  assert.equal(rows[0].person, '分析师')
  assert.equal(rows[0].project, '月报')
  assert.equal(rows[0].status, 'review')
  assert.equal(rows[3].person, '主助理')
})

test('task limits distinguish missing metering, known subtotals and a measured zero', () => {
  assert.equal(policyUsage({}), '用量未知')
  assert.equal(policyUsage({ usage: { calls: 0, total: 0 }, usageComplete: true }), '用量未知')
  assert.equal(policyUsage({ usage: { calls: 1, total: 0 }, usageComplete: false }), '用量未知')
  assert.equal(policyUsage({ usage: { calls: 1, total: 0 }, usageComplete: true }), '合计 0 tokens')
  assert.equal(policyUsage({ usage: { calls: 2, total: 27 }, usageComplete: false }), '已知小计 27 tokens')
  assert.equal(policyUsage({ usage: { calls: 1, total: 27 }, usageComplete: true }), '合计 27 tokens')
})
