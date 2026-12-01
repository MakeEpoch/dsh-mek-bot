// Run against an isolated DSH with the three packages and the local OneBot fixture.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'

const [folder, port, fixturePort] = process.argv.slice(2)
const home = resolve(folder)
assert.ok(home.split('/').at(-1).startsWith('.dsh-test-') && port !== '3080')
const base = `http://127.0.0.1:${port}`
const launch = readFileSync(join(home, 'web.log'), 'utf8').split(/\s+/).find(value => value.startsWith(`${base}/?token=`))
assert.ok(launch, 'isolated DSH startup URL is available')
const browser = await chromium.launch({ executablePath: process.env.DSH_TEST_CHROME || '/opt/google/chrome/chrome', headless: true, args: ['--no-sandbox'] })
const traffic = [], errors = []
const pathOf = request => new URL(request.url()).pathname
const feeds = () => traffic.filter(row => row.path === '/api/mek/events' && row.method === 'GET')
const lists = () => traffic.filter(row => row.path === '/api/dsh-mek-im-base' && row.payload?.payload?.method === 'conversations.list')
const states = () => traffic.filter(row => row.path === '/api/bot' && row.payload?.endpoint === 'state')
const topicChanges = () => traffic.filter(row => row.path === '/api/mek/events' && row.method === 'POST')
const until = async (condition, message) => {
  for (let n = 0; n < 100; ++n) {
    if (await condition()) return
    await delay(150)
  }
  throw new Error(message)
}
const listen = (page, tab) => {
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    const path = pathOf(request)
    if (!['/api/mek/events', '/api/bot/feed', '/api/bot', '/api/dsh-mek-im-base'].includes(path)) return
    traffic.push({ tab, path, method: request.method(), payload: request.postDataJSON(),
      topics: new URL(request.url()).searchParams.getAll('topic'), request })
  })
}
const hasTopics = (...topics) => topicChanges().some(row => topics.every(topic => row.payload?.topics?.includes(topic)))

try {
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 }, reducedMotion: 'reduce', locale: 'zh-CN', permissions: ['notifications'] })
  const page = await context.newPage()
  listen(page, 1)
  await page.goto(launch)
  const welcome = page.getByRole('button', { name: /^(继续|Continue)$/ })
  const bot = page.getByRole('button', { name: 'Bot', exact: true })
  await Promise.race([welcome.waitFor().then(() => welcome.click()), bot.waitFor()])
  await until(() => feeds().length > 0, 'shared SSE did not start')
  assert.equal((await feeds()[0].request.response()).status(), 200)
  await until(() => feeds()[0].topics.includes('wechatpad.conversations') || hasTopics('wechatpad.conversations'), 'missing WechatPad topic')
  await until(() => feeds()[0].topics.includes('bot.events') || hasTopics('bot.events'), 'missing Bot notices topic')
  assert.ok(!feeds()[0].topics.includes('bot.team'))
  assert.ok(!hasTopics('bot.team'))
  await delay(21_000)
  assert.equal(feeds().length, 1)
  assert.equal(lists().length, 0)
  assert.equal(states().length, 0)
  console.log('ordinary sidebar 21s: 1 shared SSE, 0 WechatPad list POSTs, 0 Bot state POSTs')

  const inbound = await fetch(`http://127.0.0.1:${fixturePort}/fixture-inbound`, { method: 'POST' })
  assert.equal(inbound.status, 200)
  const group = page.locator('.wxp-peer-heading').filter({ hasText: 'fixture-peer-1' })
  await group.waitFor({ timeout: 20_000 })
  const renamed = '共享事件验收分组'
  const payload = { method: 'conversations.renameGroup', payload: { groupKey: JSON.stringify(['pad', 'fixture-peer-1']), name: renamed } }
  const rename = await page.request.post(`${base}/api/dsh-mek-im-base`, { data: {
    type: 'client-request', rpcId: 'shared-events-rename', method: 'dsh-mek-im-base', payload,
  } })
  assert.ok((await rename.json()).result.ok)
  await page.locator('.wxp-peer-heading').filter({ hasText: renamed }).waitFor()

  await bot.click()
  await page.locator('.mek-bot-scene').waitFor()
  await until(() => hasTopics('bot.team', 'wechatpad.conversations'), 'Bot did not join the existing stream')
  await delay(21_000)
  assert.equal(feeds().length, 1, 'Bot entered on the original SSE')
  assert.equal(lists().length, 0)
  assert.equal(states().length, 0)
  assert.equal(traffic.filter(row => row.path === '/api/bot/feed').length, 0)
  console.log('Bot panel 21s: same SSE, 0 WechatPad list POSTs, 0 Bot state POSTs')

  const second = await context.newPage()
  listen(second, 2)
  await second.goto(base)
  await second.locator('.wxp-peer-heading').filter({ hasText: renamed }).waitFor()
  const bothVisible = await page.evaluate(() => !document.hidden) && await second.evaluate(() => !document.hidden)
  assert.ok(bothVisible, 'both headless tabs must be visible for a cross-tab test')
  assert.equal(feeds().length, 1, 'late tab used the existing cached topics and stream')
  await page.close()
  await until(() => feeds().length === 2 && feeds()[1].tab === 2, 'second tab did not take over after owner close')
  assert.equal((await feeds()[1].request.response()).status(), 200)
  assert.ok(feeds()[1].topics.includes('wechatpad.conversations'))
  assert.ok(!feeds()[1].topics.includes('bot.team'))
  await second.locator('.wxp-peer-heading').filter({ hasText: renamed }).waitFor()
  assert.equal(lists().length, 0)
  assert.deepEqual(errors, [])
  console.log('new and renamed groups reach the sidebar; second visible tab shares the stream then takes over')
} catch (error) {
  console.error(JSON.stringify({ feeds: feeds().map(({ tab, topics }) => ({ tab, topics })), topicChanges: topicChanges().map(({ payload }) => payload?.topics), lists: lists().length, states: states().length, errors }))
  // Playwright diagnostics may contain the isolated login URL.
  throw new Error(String(error.message).replace(/\?token=[^\s'"\x60]+/g, '?token=[redacted]'))
} finally {
  await browser.close()
}
