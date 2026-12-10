import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'

const [home, port, output] = process.argv.slice(2)
assert.ok(home && basename(home).startsWith('.dsh-test-') && /^\d+$/.test(port) && port !== '3080')
const base = `http://127.0.0.1:${port}`
const launch = readFileSync(join(home, 'web.log'), 'utf8').split(/\s+/).find(value => value.startsWith(`${base}/?token=`))
assert.ok(launch, 'Isolated DSH startup URL is available')
const browser = await chromium.launch({ executablePath: process.env.DSH_TEST_CHROME || '/opt/google/chrome/chrome', headless: true, args: ['--no-sandbox'] })
try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, locale: 'en-US' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(launch, { waitUntil: 'domcontentloaded' })
  const modules = await page.evaluate(() => window.__DSH_BOOT__.entries.map(({ id }) => id).filter(id => id.includes('timeline')))
  assert.deepEqual(modules, ['@deepseek-ai/dsh-timeline'])
  const launcher = page.getByRole('button', { name: 'Bot', exact: true })
  const welcome = page.getByRole('button', { name: /^(Continue|继续)$/ })
  await Promise.race([welcome.waitFor({ timeout: 12000 }).then(() => welcome.click()), launcher.click({ trial: true, timeout: 12000 })])
  const scene = page.locator('.mek-bot-scene')
  if (!await scene.isVisible()) await launcher.click()
  const api = async (endpoint, payload = {}) => {
    const response = await page.request.post(`${base}/api/bot`, { data: { endpoint, payload } })
    const result = await response.json()
    assert.ok(result.ok, result.error?.message)
    return result.value
  }
  const openTasks = async () => {
    const tab = scene.getByRole('tab', { name: /^(Tasks|任务)$/ })
    if (!await tab.isVisible()) await scene.locator('.mek-team-tools').getByRole('button', { name: /^(Tasks|任务)$/ }).click()
    if (await tab.getAttribute('aria-selected') !== 'true') await tab.click()
    await scene.getByRole('region', { name: 'Conversation tasks' }).waitFor()
    await scene.getByText('Saved task trees', { exact: true }).click()
  }

  const state = await api('state')
  const chief = state.bots.find(bot => bot.id === state.mainBotId)
  if (!chief.model) await api('update-bot', { id: chief.id, model: state.defaultModel })
  const chat = scene.locator('main')
  const input = chat.locator('textarea')
  await input.fill('TIMELINE_SMOKE_PRIVATE')
  await input.press('Enter')
  await chat.getByText('Timeline fixture saved', { exact: true }).waitFor({ timeout: 20000 })
  const original = chief.sessionId ?? chief.id
  const folder = mkdtempSync(join(tmpdir(), 'mek-board-second-part-'))
  await api('update-bot', { id: chief.id, workDir: folder })
  // The visible reply can arrive before the agent is idle. A follow-up also
  // exercises the normal next-turn folder switch in that case.
  await api('send', { sessionId: original, text: 'Continue in the new working folder.' })
  let current
  for (let attempt = 0; attempt < 150; attempt++) {
    current = (await api('state')).bots.find(bot => bot.id === chief.id)
    if (current.parts.includes(original) && current.sessionId !== original) break
    await delay(200)
  }
  assert.ok(current.parts.includes(original) && current.sessionId !== original, 'Bot created a new part')
  await openTasks()
  const card = scene.getByText('PRIVATE Timeline fixture', { exact: true })
  await card.click()
  const tree = scene.locator('.mek-board-timeline-history')
  await tree.getByText('PRIVATE Timeline item', { exact: true }).waitFor()
  const treeId = await tree.getAttribute('data-tree-id')
  assert.ok(treeId, 'The detail has the saved tree ID')
  if (output) await tree.screenshot({ path: join(output, 'board-original-part.png') })
  await scene.getByRole('button', { name: /^(Restore part and open Timeline in DSH|Open Timeline in DSH)/ }).click()
  await page.locator('.dsh-timeline').getByText('PRIVATE Timeline item', { exact: true }).waitFor()
  const worker = await api('create-bot', { name: 'Timeline board member', role: 'Fixture', model: state.defaultModel })
  const room = await api('create-room', { name: 'Timeline board group', admin: chief.id, members: [chief.id, worker.id], greet: false })
  await page.reload({ waitUntil: 'domcontentloaded' })
  if (!await scene.isVisible()) await launcher.click()
  await scene.locator('.mek-team-tools').getByRole('button', { name: 'Bot list', exact: true }).click()
  await scene.getByRole('dialog', { name: 'Bot list' }).getByText(room.name, { exact: true }).click()
  await openTasks()
  assert.equal(await card.count(), 0)
  assert.deepEqual(errors, [])
  console.log('Bot task history opened the original part’s exact tree, linked to official Timeline, and kept it private to that conversation.')
} catch (error) {
  console.error(String(error.stack ?? error).replace(/token=[^\s"']+/g, 'token=[redacted]'))
  process.exitCode = 1
} finally {
  await browser.close()
}
