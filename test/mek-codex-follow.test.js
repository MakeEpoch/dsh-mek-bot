import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { createCodexFollowers, isCodexFollowNotice } from '../src/host/mek-codex-follow.js'

function fixture(t, { state = {}, attach, prompt, mockTimeouts = false } = {}) {
  const prompts = []
  const subscribers = new Map()
  const mainBots = new Set(['main', 'other'])
  const sessions = new Map([['main', 'main-private'], ['other', 'other-private']])
  const runtime = {
    state,
    chatOwners: new Map([['main-private', 'main'], ['other-private', 'other']]),
    chatOf: botId => sessions.get(botId),
    isMain: botId => mainBots.has(botId),
    readOnly: () => undefined,
    load: async () => {},
    save: async options => {
      assert.equal(options.required, true)
      runtime.stateSaved?.()
    },
    ctx: { sessionController: {
      prompt: async (args, signal) => {
        prompts.push({ ...args, signal })
        return prompt?.(args, signal)
      },
    } },
  }
  let time = 100_000
  if (mockTimeouts) t.mock.timers.enable({ apis: ['setTimeout'], now: time })
  const followers = createCodexFollowers(runtime, { now: () => time, retryDelay: 60_000 })
  const service = {
    attach: attach ?? (async ({ threadId }) => ({ threadId, owned: true })),
    follow({ threadId }, listener) {
      assert.equal(subscribers.has(threadId), false)
      subscribers.set(threadId, listener)
      return () => subscribers.delete(threadId)
    },
    interrupt() { assert.fail('release must never interrupt Codex') },
  }
  const disconnect = followers.connect(service)
  t.after(disconnect)
  const emit = async (state, { threadId = 'target', turnId = 'turn', ...fields } = {}) => {
    subscribers.get('target')?.({ threadId, turnId, state, ...fields })
    await settle()
  }
  return { runtime, prompts, subscribers, mainBots, sessions, followers, service, disconnect, emit, advance: amount => {
    time += amount
    if (mockTimeouts) t.mock.timers.tick(amount)
  } }
}

function payload(prompt) {
  const [label, data] = prompt.content[0].text.split('\n')
  assert.equal(label, '[MEK Codex follow update]')
  return JSON.parse(data)
}

test('follow skips a completed baseline, throttles progress and reports approval and terminal states', async t => {
  const f = fixture(t)
  const args = { threadId: 'target', botId: 'main' }
  assert.deepEqual(await f.followers.takeOver(args), { threadId: 'target', following: true, owned: true })
  await f.emit('completed', { turnId: 'old' })
  await f.emit('completed', { turnId: 'old' })
  assert.equal(f.prompts.length, 0)

  await f.emit('running', { progress: 'first raw progress detail' })
  await f.emit('running', { progress: 'second raw progress detail' })
  assert.equal(f.prompts.length, 1)
  f.advance(60_000)
  await f.emit('running', { progress: 'second raw progress detail' })
  assert.equal(f.prompts.length, 2)
  f.advance(60_000)
  await f.emit('running', { progress: 'second raw progress detail' })
  assert.equal(f.prompts.length, 2)
  await f.emit('waiting-approval', { command: 'raw approval arguments', progress: 'never embed this' })
  await f.emit('waiting-approval')
  await f.emit('completed')
  await f.emit('running')
  await f.emit('completed')

  assert.deepEqual(f.prompts.map(payload), [
    { state: 'running', kind: 'started', progressRevision: 1 }, { state: 'running', kind: 'progress', progressRevision: 2 },
    { state: 'waiting-approval', progressRevision: 3 }, { state: 'completed' },
  ].map(facts => ({ threadId: 'target', turnId: 'turn', ...facts })))
  assert.equal(new Set(f.prompts.map(prompt => prompt.requestId)).size, 4)
  for (const queued of f.prompts) {
    assert.match(queued.requestId, /^mek-codex-follow:[a-f0-9]{64}$/)
    assert.equal(isCodexFollowNotice(queued.requestId), true)
    assert.equal(queued.sessionId, 'main-private')
    assert.equal(queued.mode, 'queue')
    assert.doesNotMatch(queued.content[0].text, /raw approval arguments|raw progress detail|never embed/)
  }
  assert.doesNotMatch(JSON.stringify(f.runtime.state), /raw progress detail|never embed/)
  assert.equal(isCodexFollowNotice('mek-codex-follow:human'), false)
})

test('unchanged running snapshots stay quiet and changed progress coalesces within the notification window', async t => {
  const f = fixture(t, { mockTimeouts: true })
  await f.followers.takeOver({ threadId: 'target', botId: 'main' })
  await f.emit('running', { progress: 'First phase' })
  f.advance(61_000)
  await f.emit('unknown', { turnId: null })
  await f.emit('running')
  await f.emit('running', { progress: 'First\nphase ' })
  await f.emit('running', { progress: '   ' })
  assert.deepEqual(f.prompts.map(prompt => payload(prompt).kind), ['started'])

  await f.emit('running', { progress: 'Second phase' })
  await f.emit('running', { progress: 'Third phase' })
  await f.emit('running', { progress: 'Fourth phase' })
  f.advance(59_999)
  await settle()
  assert.equal(f.prompts.length, 2)
  f.advance(1)
  await settle()
  assert.deepEqual(f.prompts.map(prompt => payload(prompt).progressRevision), [1, 2, 3])
  assert.match(f.prompts[2].content[0].text, /Report only new material progress/)
  assert.doesNotMatch(f.prompts[2].content[0].text, /Fourth phase/)
  f.advance(120_000)
  await f.emit('running', { progress: 'Fourth phase' })
  assert.equal(f.prompts.length, 3)
  assert.doesNotMatch(JSON.stringify(f.runtime.state), /First phase|Second phase|Third phase|Fourth phase/)
})

test('approval and verified blockers report once, resume immediately, and retain terminal notices', async t => {
  const f = fixture(t, { mockTimeouts: true })
  await f.followers.takeOver({ threadId: 'target', botId: 'main' })
  await f.emit('running', { progress: 'Phase committed' })
  await f.emit('running', { progress: 'Deferred before approval' })
  await f.emit('waiting-approval', { progress: 'Phase committed' })
  await f.emit('waiting-approval')
  await f.emit('running')
  await f.emit('blocked', { reason: 'waiting-input' })
  await f.emit('blocked', { reason: 'waiting-input' })
  await f.emit('blocked')
  await f.emit('blocked', { reason: 'system-error' })
  await f.emit('running')
  await f.emit('running', { progress: 'Another phase' })
  await f.emit('completed')
  f.advance(120_000)
  await f.emit('running', { progress: 'Another phase' })
  assert.deepEqual(f.prompts.map(prompt => {
    const { state, kind, reason } = payload(prompt)
    return [state, kind, reason].filter(Boolean)
  }), [
    ['running', 'started'], ['waiting-approval'], ['running', 'resumed'], ['blocked', 'waiting-input'],
    ['blocked', 'system-error'], ['running', 'resumed'], ['completed'],
  ])
  assert.match(f.prompts[3].content[0].text, /waiting for their input/)
  assert.equal(payload(f.prompts[1]).progressRevision, 2)
  assert.equal(payload(f.prompts[2]).progressRevision, undefined)
  assert.equal(payload(f.prompts.at(-1)).progressRevision, 7)
  assert.match(f.prompts.at(-1).content[0].text, /confirmed new progress in the same message/)
  assert.doesNotMatch(f.prompts.at(-1).content[0].text, /Another phase/)
})

test('release discards coalesced progress and a fresh follow ignores the old timer', async t => {
  const f = fixture(t, { mockTimeouts: true })
  const args = { threadId: 'target', botId: 'main' }
  await f.followers.takeOver(args)
  await f.emit('running', { progress: 'First phase' })
  await f.emit('running', { progress: 'Old follow progress' })
  await f.followers.release(args)
  f.advance(60_000)
  await settle()
  assert.equal(f.prompts.length, 1)
  assert.equal(f.subscribers.size, 0)
  await f.followers.takeOver(args)
  await f.emit('running', { progress: 'Current phase' })
  f.advance(60_000)
  await settle()
  assert.deepEqual(f.prompts.map(prompt => payload(prompt).kind), ['started', 'started'])
})

test('active writer leaves the follow observing, and only the owning Main Bot can release it', async t => {
  const f = fixture(t, { attach: async () => { throw Object.assign(new Error('external writer'), { code: 'active-writer' }) } })
  const args = { threadId: 'target', botId: 'main' }
  assert.deepEqual(await f.followers.takeOver(args), { threadId: 'target', following: true, owned: false })
  await assert.rejects(f.followers.takeOver({ ...args, botId: 'other' }), /already followed/)
  await assert.rejects(f.followers.release({ ...args, botId: 'other' }), /Only the Main Bot following/)
  await assert.rejects(f.followers.release({ ...args, botId: 'worker' }), /current private chat/)
  await f.emit('completed', { threadId: 'unrelated' })
  assert.equal(f.prompts.length, 0)

  const listener = f.subscribers.get('target')
  assert.deepEqual(await f.followers.release(args), { threadId: 'target', following: false })
  assert.equal(f.subscribers.size, 0)
  listener({ threadId: 'target', turnId: 'late', state: 'completed' })
  await settle()
  assert.equal(f.prompts.length, 0)
  assert.deepEqual(f.runtime.state.codexFollows, {})
})

test('an additional account follows and restores the full thread ID after reconnect', async t => {
  const f = fixture(t)
  const threadId = 'cx:f92a5308-998f-494c-9ce4-40f58ad2df64:target'
  const args = { threadId, botId: 'main' }
  const received = []
  const service = {
    async attach(payload) { received.push(payload.threadId); return { owned: true } },
    async follow(payload, listener) { return f.service.follow(payload, listener) },
  }
  const disconnect = f.followers.connect(service)
  assert.deepEqual(await f.followers.takeOver(args), { threadId, following: true, owned: true })
  assert.deepEqual(received, [threadId])
  f.subscribers.get(threadId)({ threadId: 'target', turnId: 'turn', state: 'running' })
  await settle()
  assert.equal(f.prompts.length, 0)
  f.subscribers.get(threadId)({ threadId, turnId: 'turn', state: 'running' })
  await settle()
  assert.equal(payload(f.prompts[0]).threadId, threadId)

  disconnect()
  assert.equal(f.subscribers.size, 0)
  t.after(f.followers.connect(service))
  await settle()
  f.subscribers.get(threadId)({ threadId, turnId: 'turn', state: 'completed' })
  await settle()
  assert.deepEqual(f.prompts.map(notice => payload(notice).state), ['running', 'completed'])
  assert.equal(payload(f.prompts[1]).threadId, threadId)
  await f.followers.release(args)
  assert.equal(f.subscribers.size, 0)
})

test('an account subscription opened after disconnect is cleaned up', async t => {
  const f = fixture(t)
  const args = { threadId: 'cx:f92a5308-998f-494c-9ce4-40f58ad2df64:target', botId: 'main' }
  let resolveFollow
  const disconnect = f.followers.connect({ follow: () => new Promise(resolve => { resolveFollow = resolve }) })
  const pending = f.followers.takeOver(args)
  await settle()
  disconnect()
  let cleaned = false
  resolveFollow(() => { cleaned = true })
  await assert.rejects(pending, /connection changed/)
  assert.equal(cleaned, true)
  assert.deepEqual(f.runtime.state.codexFollows, {})
})

test('failed admission survives reconnect and retries with the same durable request identity', async t => {
  const first = fixture(t, { prompt: async () => { throw Object.assign(new Error('ambiguous delivery'), { code: 'delivery-timeout' }) } })
  await first.followers.takeOver({ threadId: 'target', botId: 'main' })
  await first.emit('running')
  assert.equal(first.prompts.length, 1)
  first.disconnect()
  assert.equal(first.prompts[0].signal.aborted, true)
  assert.equal(first.subscribers.size, 0)

  const next = fixture(t, { state: JSON.parse(JSON.stringify(first.runtime.state)) })
  await settle()
  assert.equal(next.subscribers.size, 1)
  assert.equal(next.prompts.length, 1)
  assert.equal(next.prompts[0].requestId, first.prompts[0].requestId)
  await next.emit('running')
  assert.equal(next.prompts.length, 1)
  await next.emit('failed')
  assert.deepEqual(next.prompts.map(prompt => payload(prompt).state), ['running', 'failed'])
})

test('persisted notices from the prior schema are delivered with their old request identity', async t => {
  const requestId = 'mek-codex-follow:' + 'a'.repeat(64)
  const f = fixture(t, { state: { codexFollows: { target: {
    id: 'watch', botId: 'main', initialized: true, turnId: 'turn', state: 'running', reportedAt: 100_000, sequence: 1,
    pending: [{ requestId, sessionId: 'main-private', turnId: 'turn', state: 'running' }],
  } } } })
  await settle()
  await f.emit('running')
  assert.equal(f.prompts.length, 1)
  assert.equal(f.prompts[0].requestId, requestId)
  assert.deepEqual(payload(f.prompts[0]), { threadId: 'target', turnId: 'turn', state: 'running' })
})

test('follow uses the latest private session and the host unsubscribes when its Bot is demoted', async t => {
  const f = fixture(t)
  await f.followers.takeOver({ threadId: 'target', botId: 'main' })
  await f.emit('idle', { turnId: null })
  f.sessions.set('main', 'current-private')
  f.runtime.chatOwners.delete('main-private')
  f.runtime.chatOwners.set('current-private', 'main')
  await f.emit('running')
  assert.equal(f.prompts[0].sessionId, 'current-private')
  f.mainBots.delete('main')
  f.runtime.stateSaved()
  await settle()
  assert.equal(f.subscribers.size, 0)
  assert.deepEqual(f.runtime.state.codexFollows, {})
  f.mainBots.add('main')
  f.runtime.stateSaved()
  await f.emit('completed')
  assert.equal(f.prompts.length, 1)
})

test('release between capability preparation and prompt admission cancels a queued notice', async t => {
  const f = fixture(t)
  const args = { threadId: 'target', botId: 'main' }
  let ready
  f.runtime.ensureCapabilities = () => new Promise(resolve => { ready = resolve })
  await f.followers.takeOver(args)
  await f.emit('running')
  assert.equal(typeof ready, 'function')
  assert.equal(f.prompts.length, 0)
  await f.followers.release(args)
  ready()
  await settle()
  assert.equal(f.prompts.length, 0)
})
