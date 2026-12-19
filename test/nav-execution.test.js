import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { botExecuting, entryExecuting, roomExecuting } from '../src/client/execution.js'
import { DICTIONARY } from '../src/client/i18n.js'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

test('a lease wait is queued, not executing', () => {
  assert.equal(entryExecuting(null), false)
  assert.equal(entryExecuting({ tool: 'bash' }), true)
  assert.equal(entryExecuting({ tool: 'bash', resourceWait: true }), false)
})

test('approval and another room do not count as this room executing', () => {
  const approvals = [{ botId: 'writer', roomId: 'alpha' }]
  assert.equal(roomExecuting([{ id: 'writer', tool: 'bash' }], approvals, 'alpha'), false)
  assert.equal(roomExecuting([{ id: 'writer', tool: 'bash' }], approvals, 'beta'), true)
  assert.equal(roomExecuting([{ id: 'reader', resourceWait: true }], [], 'beta'), false)
  assert.equal(roomExecuting([{ id: 'reader', resourceWait: true }, { id: 'writer', tool: 'bash' }], [], 'beta'), true)
  assert.equal(roomExecuting([{ switching: true }], [], 'alpha'), true)
  assert.equal(roomExecuting([], [], 'alpha'), false)
})

test('a bot executes only its own turn or a group turn that is actually running', () => {
  assert.equal(botExecuting({ running: true, own: null, groups: [], approvals: [], botId: 'writer' }), true)
  assert.equal(botExecuting({ running: true, own: { resourceWait: true }, groups: [], approvals: [], botId: 'writer' }), false)
  assert.equal(botExecuting({ running: true, own: null, groups: [], approvals: [{ botId: 'writer' }], botId: 'writer' }), false)
  assert.equal(botExecuting({ running: true, own: null, groups: [], approvals: [{ botId: 'writer', roomId: 'alpha' }], botId: 'writer' }), true)
  assert.equal(botExecuting({ running: false, own: { roomId: 'alpha' }, groups: [{ id: 'alpha', tool: 'bash' }], approvals: [], botId: 'writer' }), true)
  assert.equal(botExecuting({ running: false, own: { roomId: 'alpha', resourceWait: true }, groups: [{ id: 'alpha', resourceWait: true }], approvals: [], botId: 'writer' }), false)
  assert.equal(botExecuting({ running: false, own: null, groups: [{ id: 'alpha', tool: 'bash' }], approvals: [{ botId: 'writer', roomId: 'alpha' }], botId: 'writer' }), false)
  assert.equal(botExecuting({ running: false, own: null, groups: [], approvals: [], botId: 'reader' }), false)
})

test('the header names execution and keeps a static mark when motion is reduced', () => {
  assert.equal(DICTIONARY.zh.Executing, '执行中')
  const css = readFileSync(join(root, 'src/client/mek/header.jsx'), 'utf8')
  assert.match(css, /@keyframes mek-nav-peek\{[\s\S]*rotate\(-6deg\)[\s\S]*rotate\(6deg\)/)
  assert.match(css, /animation:mek-nav-peek 3\.2s ease-in-out infinite/)
  assert.match(css, /body\[data-bt-motion=quiet\] \.mek-nav-peek\{animation:none\}/)
  assert.match(css, /body\[data-bt-motion=quiet\] \.mek-nav-avatar\[data-executing\]\{box-shadow:inset 0 0 0 1px var\(--bt-line-2\)/)
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\.mek-nav-peek\{animation:none\}/)
})
