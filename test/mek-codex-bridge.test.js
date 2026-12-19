import assert from 'node:assert/strict'
import { test } from 'node:test'
import { install } from '../src/host/mek-codex-bridge.js'

test('the Main Bot sees available Codex operations and calls them without a conversation grant', async () => {
  let stop, submitted
  const service = {
    version: 1,
    async send(args) { submitted = args; return { status: 'accepted', turnId: 'codex-turn' } },
    async status() { return { receipt: { turnId: 'codex-turn' } } },
    async readTurn({ turnId }) { return { turnId, status: 'completed', text: 'Expected result' } },
  }
  const rt = {
    ctx: {
      inject(names, cb) {
        if (names[0] === 'mekAgentBridge') return
        assert.deepEqual(names, ['mekCodexBridge'])
        cb({ get: () => service, effect(fn) { stop = fn() } })
      },
    },
    teamTools: [], chatOwners: new Map([['current', 'chief'], ['old', 'chief'], ['other', 'worker']]),
    botOf: id => ({ id }), isMain: id => id === 'chief', chatOf: id => id === 'chief' ? 'current' : 'other',
    load: async () => {}, save: async () => {}, readOnly: () => undefined, warn: () => {},
  }
  install(rt)
  const tool = name => rt.teamTools.find(tool => tool.name === name)
  const actor = { agent: { id: 'current' }, callId: 'call-1', signal: new AbortController().signal }
  const send = tool('send_codex_work')
  const args = { thread_id: 'codex-thread', instructions: 'Run and report the tests' }
  for (const id of ['old', 'other', 'room']) {
    assert.equal(rt.teamToolOptions.get(send.name).when({ agent: { id } }), false)
    await assert.rejects(send.execute(args, { ...actor, agent: { id } }), /current private chat/)
  }
  assert.equal(JSON.parse(await send.execute(args, actor)).turnId, 'codex-turn')
  assert.equal(Object.hasOwn(submitted, 'sessionId'), false)
  assert.equal(submitted.threadId, 'codex-thread')
  const result = JSON.parse(await tool('read_codex_work').execute({ thread_id: 'codex-thread', turn_id: 'codex-turn' }, actor))
  assert.deepEqual(result, { turnId: 'codex-turn', status: 'completed', text: 'Expected result' })
  assert.equal(rt.teamToolOptions.get('create_codex_chat').when({ agent: actor.agent }), false)
  stop()
  assert.equal(rt.teamToolOptions.get(send.name).when({ agent: actor.agent }), false)
})

test('multi-agent tools use the named engine and reject non-main sessions', async () => {
  let submitted, stop
  const service = { version: 1, async send(args) { submitted = args; return { turnId: 'run' } } }
  const rt = {
    ctx: { inject([key], cb) { if (key === 'mekAgentBridge') cb({ get: () => service, effect(fn) { stop = fn() } }) } },
    teamTools: [], chatOwners: new Map([['current', 'chief']]), isMain: () => true, chatOf: () => 'current',
    load: async () => {}, readOnly: () => undefined,
  }
  install(rt)
  const tool = rt.teamTools.find(t => t.name === 'send_agent_work')
  const exec = { agent: { id: 'current' }, signal: new AbortController().signal, callId: 'a' }
  const args = { agent_id: 'opencode', thread_id: 'x', instructions: 'test' }
  await assert.rejects(tool.execute(args, { ...exec, agent: { id: 'room' } }))
  await tool.execute(args, exec)
  assert.equal(submitted.agentId, 'opencode')
  assert.equal(submitted.threadId, 'x')
  stop()
  assert.equal(rt.teamToolOptions.get(tool.name).when(exec), false)
})
