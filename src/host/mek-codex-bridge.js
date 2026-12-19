import { createHash } from 'node:crypto'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { registerTeamTool } from './team-registration.js'
import { output } from './tools.js'
import { createCodexFollowers } from './mek-codex-follow.js'

const text = (description, required = true) => ({ type: 'string', description, ...(required ? { required: true } : {}) })
const chat = { thread_id: text('Exact threadId from list_codex_chats.') }
const turn = { ...chat, turn_id: text('Exact Codex turnId returned by the bridge.') }
const target = args => ({ threadId: args.thread_id, turnId: args.turn_id })
const instruction = (args, exec) => ({
  threadId: args.thread_id,
  requestId: createHash('sha256').update(JSON.stringify([exec.agent.id, exec.callId, args.thread_id])).digest('hex'),
  text: args.instructions,
})

export function install(rt) {
  let bridge, agents, disconnect
  const followers = createCodexFollowers(rt)
  function reconnect() {
    disconnect?.()
    const service = agents ? {
      follow({ threadId }, listener) {
        return agents.follow({ agentId: engineOf(threadId), threadId }, listener)
      },
      attach({ threadId }) {
        return agents.attach({ agentId: engineOf(threadId), threadId })
      },
    } : bridge
    disconnect = typeof service?.follow === 'function' ? followers.connect(service) : undefined
    rt.syncScopedTools?.()
  }
  function engineOf(threadId) {
    return /^mek:([a-z][a-z0-9-]*):/.exec(threadId)?.[1] ?? 'codex'
  }
  for (const key of ['mekCodexBridge', 'mekAgentBridge']) {
    rt.ctx.inject?.([key], scope => {
      const service = scope.get(key)
      if (service?.version !== 1) return
      scope.effect(() => {
        if (key === 'mekCodexBridge') bridge = service
        else agents = service
        reconnect()
        return () => {
          if (bridge === service) bridge = undefined
          if (agents === service) agents = undefined
          reconnect()
        }
      }, 'mek-bot: ' + key)
    })
  }

  function isPrivateMain(sessionId) {
    const botId = rt.chatOwners.get(sessionId)
    return Boolean(botId && rt.isMain(botId) && rt.chatOf(botId) === sessionId)
  }

  function register(name, methods, description, parameters, run) {
    const current = () => name.includes('_codex_') ? bridge : agents
    const available = service => methods.every(method => typeof service?.[method] === 'function')
    registerTeamTool(rt, defineTool({ name, description, parameters, output, async execute(args, exec) {
      await rt.load()
      const service = current()
      if (!isPrivateMain(exec.agent?.id) || rt.readOnly() !== undefined) {
        throw new Error('Codex tools are available only in the current private chat of a Main Bot.')
      }
      if (!available(service)) throw new Error('This operation requires a compatible MEK Codex plugin on the same DSH profile.')
      exec.signal.throwIfAborted()
      return JSON.stringify(await run(service, args, exec))
    } }), { when: ({ agent }) => available(current()) && isPrivateMain(agent.id) })
  }

  const engine = { agent_id: text('Agent id from list_mek_agents.') }
  const session = { ...engine, thread_id: text('Exact threadId returned by the selected Agent.') }
  const ref = args => ({ agentId: args.agent_id, threadId: args.thread_id })
  register('list_mek_agents', ['catalog'], 'List MEK coding agents and detected capabilities. Do not substitute a different engine.', {},
    service => service.catalog())
  register('list_agent_chats', ['list'], 'Find chats for the selected agent.', { ...engine, search: text('Title', false), cursor: text('Next cursor', false) },
    (service, args) => service.list({ agentId: args.agent_id, searchTerm: args.search, cursor: args.cursor }))
  register('create_agent_chat', ['create'], 'Create a coding session in the absolute working directory the user selected.', { ...engine, cwd: text('Absolute path.') },
    (service, args) => service.create({ agentId: args.agent_id, cwd: args.cwd }))
  register('send_agent_work', ['send'], 'Assign work to one agent. Retain request and turn IDs. Never resend an uncertain request. Use follow_agent_chat for proactive updates.', {
    ...session, instructions: text('Assignment and constraints.'),
  }, (service, args, exec) => service.send({ ...ref(args), ...instruction(args, exec) }))
  register('read_agent_work', ['status', 'readTurn', 'history'], 'Inspect status or request receipt, exact turn result, or recent history. Verify completion before reporting.', {
    ...session, request_id: text('Request id', false), turn_id: text('Turn id', false), history: { type: 'boolean', description: 'Return recent turns.' },
  }, (service, args) => args.turn_id ? service.readTurn({ ...ref(args), turnId: args.turn_id })
    : args.history ? service.history(ref(args)) : service.status({ ...ref(args), requestId: args.request_id }))
  register('stop_agent_work', ['interrupt'], 'Request interruption of this exact running turn only.', { ...session, turn_id: turn.turn_id },
    (service, args) => service.interrupt({ ...ref(args), turnId: args.turn_id }))
  for (const [name, method] of [['follow_agent_chat', 'takeOver'], ['release_agent_chat', 'release']]) {
    register(name, ['follow'], method === 'release' ? 'Stop reporting progress, without interrupting the agent.' : 'Follow agent progress, approvals and results in this private chat.', session,
      (_service, args, exec) => {
        if (engineOf(args.thread_id) !== args.agent_id) throw new Error('Wrong agent for this chat.')
        return followers[method]({ threadId: args.thread_id, botId: rt.chatOwners.get(exec.agent.id), signal: exec.signal })
      })
  }

  register('list_codex_chats', ['list'], 'Find existing MEK Codex conversations. Select the conversation the user indicated and use its exact threadId for follow-up work.', {
    search: text('Search by title or content.', false), cursor: text('Pagination cursor returned by the previous result.', false)
  }, (service, args) => service.list({ searchTerm: args.search, cursor: args.cursor }))
  register('create_codex_chat', ['create'], 'Create a persistent MEK Codex conversation in the working directory selected by the user.', {
    cwd: text('Absolute path of the selected working directory.')
  }, (service, { cwd }) => service.create({ cwd }))
  register('read_codex_history', ['history'], 'Read recent responses and turn IDs from a MEK Codex conversation.', {
    ...chat, cursor: text('Pagination cursor returned by the previous result.', false)
  }, (service, args) => service.history({ threadId: args.thread_id, cursor: args.cursor }))
  register('read_codex_work', ['status', 'readTurn'], 'Read a Codex conversation status and request receipt, or the result of an exact turn. Check the result before reporting completion.', {
    ...chat, request_id: text('Request receipt ID from send_codex_work.', false), turn_id: text('Exact turn ID when reading a result.', false)
  }, (service, args) => args.turn_id ? service.readTurn(target(args)) : service.status({ threadId: args.thread_id, requestId: args.request_id }))
  register('send_codex_work', ['send'], 'Send a concrete assignment to an existing MEK Codex conversation. Keep the request and turn IDs to check later. An accepted submission is still running; do not repeat an unknown submission.', {
    ...chat, instructions: text('The task, constraints, expected result and verification needed.')
  }, (service, args, exec) => service.send(instruction(args, exec)))
  register('queue_codex_work', ['queue'], 'Queue separate follow-up work in an attached MEK Codex conversation. A queued item has no turn ID until Codex starts it.', {
    ...chat, instructions: text('The follow-up task to run after current work.')
  }, (service, args, exec) => service.queue(instruction(args, exec)))
  register('steer_codex_work', ['steer'], 'Append an instruction to the exact running Codex turn selected by the user. A finished or replaced turn is refused.', {
    ...turn, instructions: text('The instruction to append to this running turn.')
  }, (service, args) => service.steer({ ...target(args), text: args.instructions }))
  register('stop_codex_work', ['interrupt'], 'Stop the exact running Codex turn selected by the user. Report a stop request separately from its final status.', turn,
    (service, args) => service.interrupt(target(args)))
  register('take_over_codex_chat', ['follow'], 'Use when the user asks you to actively take over and follow a specific Codex conversation. Follow stage changes until released. When another client still owns the conversation, report observation access and wait for it to release before sending instructions.', chat,
    (_service, args, exec) => followers.takeOver({ threadId: args.thread_id, botId: rt.chatOwners.get(exec.agent.id), signal: exec.signal }))
  register('release_codex_chat', ['follow'], 'Release proactive follow for the selected Codex conversation. The active Codex turn continues. Stop sending proactive updates for this conversation.', chat,
    (_service, args, exec) => followers.release({ threadId: args.thread_id, botId: rt.chatOwners.get(exec.agent.id) }))
}
