// MakeEpoch's coexistence entry. The upstream host stays independently mergeable.
import { join } from 'node:path'
import { createRuntime, inject } from './index.js'
import { install as installCoordination } from './src/host/mek-coordination.js'
import { install as installPolicy } from './src/host/mek-policy.js'
import { install as installKnowledge } from './src/host/mek-knowledge.js'
import { install as installWorkflows } from './src/host/mek-workflows.js'
import { install as installTeam } from './src/host/mek-team.js'
import { install as installAdvisor } from './src/host/mek-advisor.js'
import { install as installTodos } from './src/host/mek-todos.js'
import { install as installTodoSchedules } from './src/host/mek-todo-schedules.js'
import { install as installWechatBridge } from './src/host/mek-wechat-bridge.js'
import { install as installCodexBridge } from './src/host/mek-codex-bridge.js'
import { install as installProjectBoard } from './src/host/mek-project-board.js'
import { dshHomeOf } from './src/host/folders.js'

export { inject }
export const name = 'dsh-mek-bot'
export function apply(ctx, config = {}) {
  createRuntime(ctx, {
    ...config,
    home: config.home ?? join(dshHomeOf(process.env.DSH_HOME), 'mek-bot'),
    isolateTools: true,
    coordinateTasks: true,
    autoGreet: false,
    updateCheck: false,
  }, rt => {
    installCoordination(rt)
    installPolicy(rt)
    installKnowledge(rt)
    installWorkflows(rt)
    installTeam(rt)
    installTodos(rt)
    installAdvisor(rt)
    installTodoSchedules(rt)
    installWechatBridge(rt)
    installCodexBridge(rt)
    installProjectBoard(rt)
  })
}
