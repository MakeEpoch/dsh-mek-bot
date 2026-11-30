import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { createSource } from '../src/client/sources.js'

const { outputFiles } = await build({
  stdin: {
    contents: "export { createTeamState } from './team-state.js'; export { followNativeNotices } from './notifications.js'",
    resolveDir: fileURLToPath(new URL('../src/client/mek/', import.meta.url)),
  },
  bundle: true, write: false, format: 'cjs', platform: 'node',
  plugins: [{ name: 'feed-fixture', setup(builder) {
    builder.onLoad({ filter: /mek[\\/]feed\.js$/ }, () => ({
      contents: 'export const openFeed = listener => globalThis.feed.open(listener)',
    }))
  } }],
})

function client(t, permission = 'default') {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const listeners = new Set(), calls = [], shown = []
  const document = Object.assign(new EventTarget(), { hidden: false, visibilityState: 'visible' })
  const window = Object.assign(new EventTarget(), { focus() {} })
  const panel = createSource({ activePanelId: null })
  const roster = { revision: 1, bots: [], rooms: [], liveKey: 'v1' }
  const notices = { bots: [], rooms: [], approvals: [], mekTeam: { config: { notifications: true }, events: [] } }
  const module = { exports: {} }
  function Notification(title) { shown.push(title); this.close = () => {} }
  Notification.permission = permission
  runInNewContext(outputFiles[0].text, {
    module, exports: module.exports, setTimeout, clearTimeout, setInterval, clearInterval, Notification,
    document, window, AbortController,
    feed: { open(listener) { listeners.add(listener); return () => listeners.delete(listener) } },
    fetch: async (_path, { body, signal }) => {
      const { endpoint } = JSON.parse(body)
      calls.push({ endpoint, signal })
      return { ok: true, json: async () => ({ ok: true, value: endpoint === 'state' ? roster : notices }) }
    },
  })
  return {
    ...module.exports, calls, panel, shown, roster, notices, Notification, window, listeners,
    emit(event, data) { for (const listener of listeners) listener(event, data) },
    hide(hidden) {
      document.hidden = hidden
      document.visibilityState = hidden ? 'hidden' : 'visible'
      document.dispatchEvent(new Event('visibilitychange'))
    },
  }
}

const flush = () => new Promise(resolve => setImmediate(resolve))

test('team state applies SSE snapshots and patches without polling while connected', async t => {
  const view = client(t)
  const team = view.createTeamState('en')
  t.after(team.start(view.panel, 'mek-bot'))
  t.mock.timers.tick(60_000)
  assert.equal(view.calls.length, 0)
  view.panel.set({ activePanelId: 'mek-bot' })
  view.emit('hello', {})
  view.emit('team-state', view.roster)
  assert.equal(team.roster.getSnapshot().ready, true)
  view.emit('revision', {})
  view.emit('live', {})
  view.emit('team-patch', { revision: 2, bots: [{ id: 'worker', name: 'Writer' }], liveKey: 'v2' })
  assert.equal(team.roster.getSnapshot().byId.worker.name, 'Writer')
  t.mock.timers.tick(60_000)
  assert.equal(view.calls.length, 0)
  view.emit('lost', {})
  t.mock.timers.tick(1500)
  await flush()
  assert.equal(view.calls.length, 1)
  view.emit('team-state', view.roster)
  t.mock.timers.tick(60_000)
  assert.equal(view.calls.length, 1)
  view.emit('lost', {})
  view.panel.set({ activePanelId: 'plugins' })
  t.mock.timers.tick(60_000)
  assert.equal(view.calls.length, 1)
  assert.equal(view.calls[0].signal.aborted, true)
  view.panel.set({ activePanelId: 'mek-bot' })
  view.hide(true)
  t.mock.timers.tick(60_000)
  assert.equal(view.calls.length, 1)
  view.hide(false)
  t.mock.timers.tick(1500)
  await flush()
  assert.equal(view.calls.length, 2)
})

test('native notices use SSE when available and only read the compact fallback when disconnected', async t => {
  const view = client(t)
  t.after(view.followNativeNotices({ since: 100, shownSession: () => null, show() {} }))
  assert.equal(view.listeners.size, 0)
  view.Notification.permission = 'granted'
  view.window.dispatchEvent(new Event('focus'))
  view.emit('hello', { notices: view.notices })
  view.emit('notices', { ...view.notices, mekTeam: { ...view.notices.mekTeam, events: [{ id: 'blocked', at: 200, attention: true, summary: 'Needs input' }] } })
  t.mock.timers.tick(60_000)
  assert.equal(view.shown.length, 1)
  assert.equal(view.calls.length, 0)
  view.emit('lost', {})
  t.mock.timers.tick(1500)
  await flush()
  assert.deepEqual(view.calls.map(call => call.endpoint), ['mek-notices'])
  t.mock.timers.tick(59_999)
  assert.equal(view.calls.length, 1)
  t.mock.timers.tick(1)
  await flush()
  assert.deepEqual(view.calls.map(call => call.endpoint), ['mek-notices', 'mek-notices'])
  view.emit('hello', { notices: view.notices })
  t.mock.timers.tick(60_000)
  assert.equal(view.calls.length, 2)
})
