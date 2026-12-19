// Run against an isolated DSH Web with Board, Bot, Events and a local MEK_MOCK_TODOS=1 model.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'

const [directory, port] = process.argv.slice(2)
assert.ok(directory && basename(directory).startsWith('.dsh-test-') && /^\d+$/.test(port) && port !== '3080')
const base = `http://127.0.0.1:${port}`
const launch = readFileSync(join(resolve(directory), 'web.log'), 'utf8').split(/\s+/).find(word => word.startsWith(`${base}/?token=`))
assert.ok(launch, 'The isolated DSH startup URL is available')
const browser = await chromium.launch({ executablePath: process.env.DSH_TEST_CHROME || '/opt/google/chrome/chrome', args: ['--no-sandbox'] })
try {
  const context = await browser.newContext({ viewport: { width: 1360, height: 950 }, locale: 'en-US' })
  const streams = []
  const errors = []
  async function openDrawer() {
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/mek/events' && request.method() === 'GET') streams.push(page)
    })
    await page.goto(launch, { waitUntil: 'domcontentloaded' })
    const bot = page.getByRole('button', { name: 'Bot', exact: true })
    const welcome = page.getByRole('button', { name: 'Continue', exact: true })
    await Promise.race([bot.click({ trial: true }), welcome.waitFor().then(() => welcome.click())])
    const scene = page.locator('.mek-bot-scene')
    if (!await scene.isVisible()) await bot.click()
    const header = scene.locator('.mek-team-tools')
    await header.getByRole('button', { name: 'More' }).click()
    await scene.getByRole('menuitem', { name: 'Project board' }).click()
    const drawer = page.getByRole('dialog', { name: 'Project board drawer' })
    await drawer.locator('[data-board-column="todo"]').waitFor()
    return { page, drawer }
  }
  async function call(path, endpoint, payload = {}) {
    const response = await context.request.post(base + path, { data: { endpoint, payload } })
    const result = await response.json()
    assert.ok(result.ok, `${endpoint}: ${result.error?.message}`)
    return result.value
  }
  const one = await openDrawer()
  const two = await openDrawer()
  async function selected(drawer) {
    await drawer.locator('.mek-board-project-trigger').click()
    const project = await drawer.locator('[role=option][aria-selected=true]').getAttribute('data-project-id')
    await drawer.locator('[role=option][aria-selected=true]').click()
    return project
  }
  const projectId = await selected(one.drawer)
  assert.ok(projectId)
  assert.equal(await selected(two.drawer),projectId)
  const board = (endpoint, body = {}) => call('/api/mek/board', endpoint, { projectId, ...body })
  const roster = await call('/api/bot', 'state')
  const workers = (await board('read')).botTargets
  const target = workers.find(entry => roster.bots.some(bot => bot.id === entry.id))
  assert.ok(target, 'Open the board from a Bot in a registered workspace')
  await call('/api/bot', 'update-bot', { id: target.id, model: roster.defaultModel })
  const requestId = randomUUID()
  const title = `Check dispatch ${requestId.slice(0, 8)}`
  const data = await board('create', { title, requestId, bot: { target: target.id }, instruction: 'MEK_BOARD_FIXTURE_DELIVERY', criteria: ['Return evidence', 'Check delivery'] })
  const card = data.cards.find(item => item.title === title)
  assert.ok(card)
  await Promise.all([one, two].map(({ drawer }) => drawer.getByRole('button', { name: title, exact: true }).waitFor()))
  assert.equal(streams.length, 1)
  const remaining = streams[0] === one.page ? two : one
  await streams[0].close()
  await board('start', { id: card.id, revision: card.revision })
  let work
  for (let i = 0; i < 100; i++) {
    work = (await board('read')).cards.find(item => item.id === card.id)
    if (work.column === 'review') break
    await delay(200)
  }
  assert.equal(work.column, 'review')
  assert.ok(work.report.evidence)
  await remaining.drawer.locator('[data-board-column="review"]').getByRole('button', { name: title, exact: true }).click()
  const modal = remaining.drawer.locator('.mek-board-review')
  const accept = modal.locator('[data-review-action="accept"]')
  const revise = modal.locator('[data-review-action="return"]')
  assert.equal(await modal.locator('textarea,input').count(), 0)
  await revise.click()
  const reason = 'Please check the remaining issue. MEK_BOARD_FIXTURE_REWORK'
  await modal.locator('textarea').fill('  ')
  assert.ok(await revise.isDisabled())
  await modal.locator('textarea').fill(reason)
  await remaining.page.keyboard.press('Escape')
  await modal.waitFor({ state: 'hidden' })
  assert.ok(await remaining.drawer.isVisible())
  const reviewCard = remaining.drawer.getByRole('button', { name: title, exact: true })
  assert.ok(await reviewCard.evaluate(node => node === document.activeElement))
  await reviewCard.click()
  if (await accept.isVisible()) await revise.click()
  assert.equal(await modal.locator('textarea').inputValue(), reason)
  await revise.click()
  await modal.waitFor({ state: 'hidden' })
  for (let i = 0; i < 100; i++) {
    const revised = (await board('read')).cards.find(item => item.id === card.id)
    if (revised.column === 'review' && revised.report?.summary.includes('Revised board fixture')) {
      assert.equal(revised.bot.id, work.bot.id)
      break
    }
    await delay(200)
  }
  await remaining.drawer.locator('[data-board-column="review"]').getByRole('button', { name: title, exact: true }).click()
  await modal.getByText('Revised board fixture returned.', { exact: true }).waitFor()
  assert.equal(await modal.locator('textarea,input').count(), 0)
  await accept.click()
  await modal.waitFor({ state: 'hidden' })
  const accepted = (await board('read')).cards.find(item => item.id === card.id)
  assert.equal(accepted.column, 'done')
  assert.equal(accepted.report.summary, 'Revised board fixture returned.')
  assert.ok(!accepted.checks?.length)
  await remaining.drawer.locator('[data-board-column="done"]').getByRole('button', { name: title, exact: true }).waitFor()
  assert.equal(streams.length, 2)
  assert.deepEqual(errors, [])
  console.log('Project board: two Bot drawers, one shared stream, takeover, dispatch, send back, same-task rework, and one-click approval passed.')
} catch (error) {
  console.error(String(error.stack ?? error).replace(/token=[^\s"']+/g, 'token=[redacted]'))
  process.exitCode = 1
} finally { await browser.close() }
