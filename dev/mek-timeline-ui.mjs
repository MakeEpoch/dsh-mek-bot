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
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, locale: 'en-US', reducedMotion: 'reduce' })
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
  const drawer = page.getByRole('dialog', { name: 'Project board drawer' })
  async function openHistory(project, session) {
    await scene.getByRole('button', { name: 'Project board', exact: true }).click()
    await drawer.getByRole('combobox', { name: 'Project', exact: true }).selectOption(project)
    await drawer.getByText('Session task trees and reports', { exact: true }).click()
    await drawer.getByRole('combobox', { name: 'Source session', exact: true }).selectOption(session)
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
  const projects = await (await page.request.post(base + '/api/mek/board', { data: { endpoint: 'projects', payload: { sessionId: original } } })).json()
  const project = projects.value?.projectId
  assert.ok(project, 'The original Bot part belongs to a registered project')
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
  // Reopen the Bot scene after rotation, as a user returning to the older project would.
  await page.reload({ waitUntil: 'domcontentloaded' })
  await launcher.waitFor()
  if (!await scene.isVisible()) await launcher.click()
  await openHistory(project, original)
  const card = drawer.getByText('PRIVATE Timeline fixture', { exact: true })
  await card.click()
  const tree = drawer.locator('details[data-tree-id][open]')
  await tree.getByText('PRIVATE Timeline item', { exact: true }).waitFor()
  const treeId = await tree.getAttribute('data-tree-id')
  assert.ok(treeId, 'The detail has the saved tree ID')
  if (output) await tree.screenshot({ path: join(output, 'board-original-part.png') })
  await drawer.getByRole('button', { name: /^(Restore and open in Timeline|Open in Timeline)$/ }).click()
  await page.locator('.dsh-timeline').getByText('PRIVATE Timeline item', { exact: true }).waitFor()
  assert.deepEqual(errors, [])
  console.log('Project board opened the original Bot part’s exact tree in official Timeline after a folder change.')
} catch (error) {
  console.error(String(error.stack ?? error).replace(/token=[^\s"']+/g, 'token=[redacted]'))
  process.exitCode = 1
} finally {
  await browser.close()
}
