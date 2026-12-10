import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'

const [folder, port, phase = 'exercise'] = process.argv.slice(2)
const home = resolve(folder)
assert.ok(basename(home).startsWith('.dsh-test-'), 'Use an isolated DSH profile')
assert.ok(/^\d+$/.test(port) && port !== '3080')
const origin = `http://127.0.0.1:${port}`
const launch = readFileSync(join(home, 'web.log'), 'utf8').split(/\s+/).find(url => url.startsWith(`${origin}/?token=`))
assert.ok(launch, 'Isolated DSH startup URL')
const record = join(home, 'board-fixture.json')
const browser = await chromium.launch({ executablePath: process.env.DSH_TEST_CHROME || '/opt/google/chrome/chrome', headless: true, args: ['--no-sandbox'] })
try {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1380, height: 950 } })
  const failures = []
  page.on('pageerror', error => failures.push(error.message))
  async function api(endpoint, payload = {}) {
    const response = await page.request.post(`${origin}/api/bot`, { data: { endpoint, payload } })
    const result = await response.json()
    assert.ok(result.ok, `${endpoint}: ${result.error?.message}`)
    return result.value
  }
  async function waitFor(read, predicate, description) {
    for (let index = 0; index < 180; index++) {
      const value = await read()
      if (predicate(value)) return value
      await delay(250)
    }
    throw new Error(`Timed out waiting for ${description}`)
  }
  const scene = page.locator('.mek-bot-scene')
  const launcher = page.getByRole('button', { name: 'Bot', exact: true })
  async function openBot() {
    const welcome = page.getByRole('button', { name: /^(Continue|继续)$/ })
    await Promise.race([welcome.waitFor({ timeout: 12000 }).then(() => welcome.click()), launcher.click({ trial: true, timeout: 12000 })])
    if (!await scene.isVisible()) await launcher.click()
  }
  async function openBoard() {
    const tab = scene.getByRole('tab', { name: /^(Task board|Board|任务看板|看板)$/ })
    if (!await tab.isVisible()) await scene.locator('.mek-team-tools').getByRole('button', { name: /^(Tasks|任务)$/ }).click()
    if (await tab.getAttribute('aria-selected') !== 'true') await tab.click()
    await scene.locator('[data-board-column="todo"]').waitFor()
    assert.equal(await scene.getByRole('tab', { name: /^(Timeline|时间线)$/ }).count(), 0)
  }
  const card = (id, column) => scene.locator(`[data-board-column="${column}"] [data-board-card="${id}"]`)
  const details = scene.locator('.mek-board-detail')
  const back = () => details.getByRole('button', { name: 'Back to board', exact: true }).click()
  async function accept(title, summary, evidence) {
    await scene.getByRole('button', { name: title, exact: true }).click()
    await details.getByRole('button', { name: 'Accept', exact: true }).click()
    const form = details.getByRole('form', { name: 'Accept', exact: true })
    await form.getByLabel('Outcome', { exact: true }).fill(summary)
    await form.getByLabel('Reviewed evidence', { exact: true }).fill(evidence)
    await form.getByRole('checkbox', { name: 'I checked the outcome and evidence' }).check()
    await form.getByRole('button', { name: 'Accept', exact: true }).click()
    await form.waitFor({ state: 'hidden' })
    await back()
  }
  const todo = async id => (await api('state')).todos.find(task => task.id === id)
  const inStatus = (id, status) => waitFor(() => todo(id), task => task?.status === status, `${id} in ${status}`)
  await page.goto(launch, { waitUntil: 'domcontentloaded' })
  await openBot()
  if (phase === 'exercise' || phase === 'board-only') {
    const state = await api('state')
    const chief = state.bots.find(bot => bot.id === state.mainBotId)
    await api('update-bot', { id: chief.id, model: state.defaultModel })
    const suffix = Date.now().toString(36)
    const coder = await api('create-bot', { name: `Board fixture ${suffix}`, role: 'Implementation', model: state.defaultModel })
    const room = await api('create-room', { name: `Board integration ${suffix}`, members: [chief.id, coder.id], admin: chief.id, greet: false })
    await openBoard()
    if (phase === 'exercise') {
      const tree = scene.locator('[data-board-kind="timeline"]').getByRole('button', { name: 'PRIVATE Timeline fixture', exact: true })
      await tree.click()
      await scene.getByText('PRIVATE Timeline item', { exact: true }).waitFor()
      await scene.getByRole('button', { name: /Back to board|返回看板/ }).click()
    }
    await scene.getByRole('button', { name: 'Expand board', exact: true }).click()
    const expanded = scene.getByRole('dialog', { name: 'Expanded task board' })
    assert.equal(await expanded.locator('[data-board-column]').count(), 4)
    const boxes = await Promise.all((await expanded.locator('[data-board-column]').all()).map(column => column.boundingBox()))
    assert.ok(boxes.every((box, index) => box && box.y === boxes[0].y && (index === 0 || box.x > boxes[index - 1].x)), 'Expanded layout renders four horizontal columns')
    await page.setViewportSize({ width: 390, height: 844 })
    const mobile = await expanded.locator('[data-board-column]').evaluateAll(columns => columns.map(column => {
      const { x, y, right } = column.getBoundingClientRect()
      return { x, y, right }
    }))
    assert.ok(mobile.every((box, index) => box.x === mobile[0].x && box.right <= 390 && (index === 0 || box.y > mobile[index - 1].y)), 'Expanded board stacks within the mobile viewport')
    const emptyLane = expanded.locator('[data-board-column][data-empty]').first()
    assert.ok((await emptyLane.boundingBox()).height < 45, 'Mobile empty lanes fit on one row')
    await page.setViewportSize({ width: 1380, height: 950 })
    const privateTitle = `Private board fixture ${suffix}`
    await expanded.getByRole('button', { name: 'Close expanded board' }).click()
    await scene.getByRole('button', { name: 'Add card', exact: true }).click()
    const plan = scene.locator('.mek-plan-form')
    await plan.getByRole('textbox', { name: 'Card title', exact: true }).fill(privateTitle)
    await plan.getByRole('textbox', { name: 'Instructions', exact: true }).fill('MEK_BOARD_FIXTURE_DELIVERY')
    await plan.getByRole('button', { name: 'Save card', exact: true }).click()
    const privateCard = await waitFor(async () => (await api('state')).todos.find(task => task.title === privateTitle), Boolean, 'new private card')
    await card(privateCard.id, 'todo').getByRole('button', { name: 'Start', exact: true }).click()
    const privateReport = await inStatus(privateCard.id, 'review')
    assert.equal(privateReport.assignment.report.summary, 'Original board fixture returned.')
    await card(privateCard.id, 'review').waitFor()
    await accept(privateTitle, 'Private fixture confirmed', 'Checked the isolated mock delivery.')
    await card(privateCard.id, 'done').waitFor()

    const groupCard = await api('mek-todo-plan', { target: room.id, boardCard: true, requestId: 'board-group', title: 'Group board fixture', instruction: 'MEK_BOARD_FIXTURE_DELIVERY', worker: coder.id })
    const dependent = await api('mek-todo-plan', { target: room.id, boardCard: true, requestId: 'board-dependent', title: 'Dependent board fixture', instruction: 'MEK_BOARD_FIXTURE_DELIVERY', worker: coder.id, dependencies: [groupCard.id] })
    assert.equal(await scene.getByText(groupCard.title, { exact: true }).count(), 0)
    await scene.locator('.mek-team-tools').getByRole('button', { name: /^(Bot list|Bot 列表)$/ }).click()
    await scene.getByRole('dialog').getByText(room.name, { exact: true }).click()
    await openBoard()
    await card(groupCard.id, 'todo').waitFor()
    await card(dependent.id, 'todo').getByRole('button', { name: 'Move earlier', exact: true }).click()
    await waitFor(() => todo(dependent.id), task => task?.boardOrder === 0, 'new board order')
    await scene.getByRole('button', { name: 'Board settings', exact: true }).click()
    const settings = scene.locator('.mek-board-settings')
    await settings.getByRole('checkbox', { name: 'Start ready cards automatically', exact: true }).check()
    await settings.getByRole('spinbutton', { name: 'Concurrent cards', exact: true }).fill('1')
    await settings.getByRole('button', { name: 'Save settings', exact: true }).click()
    const first = await inStatus(groupCard.id, 'review')
    await card(groupCard.id, 'review').waitFor()
    assert.equal((await todo(dependent.id)).status, 'waiting')
    await card(groupCard.id, 'review').getByRole('button', { name: groupCard.title, exact: true }).click()
    await details.getByRole('button', { name: 'Send back', exact: true }).click()
    const rework = details.getByRole('form', { name: 'Send back', exact: true })
    await rework.getByRole('textbox', { name: 'What should the assignee revise?', exact: true }).fill('MEK_BOARD_FIXTURE_REWORK')
    await rework.getByRole('button', { name: 'Send back', exact: true }).click()
    await rework.waitFor({ state: 'hidden' })
    await back()
    const second = await waitFor(() => todo(groupCard.id), task => task?.status === 'review' && task.assignment?.report?.summary === 'Revised board fixture returned.', 'revised report')
    assert.notEqual(first.assignment.id, second.assignment.id)
    assert.equal(second.worker, coder.id)
    await accept(groupCard.title, 'Group fixture confirmed', 'Checked the revised mock delivery.')
    await card(groupCard.id, 'done').waitFor()
    await inStatus(dependent.id, 'review')
    await card(dependent.id, 'review').waitFor()
    writeFileSync(record, JSON.stringify({ room: room.name, group: groupCard.id, private: privateCard.id }))
    console.log('PASS: browser controls for four columns, private card creation and start, backlog order, auto-run, same-card rework, acceptance and scope isolation.')
  } else {
    const saved = JSON.parse(readFileSync(record, 'utf8'))
    await openBoard()
    await card(saved.private, 'done').waitFor()
    await scene.locator('.mek-team-tools').getByRole('button', { name: /^(Bot list|Bot 列表)$/ }).click()
    await scene.getByRole('dialog').getByText(saved.room, { exact: true }).click()
    await openBoard()
    await card(saved.group, 'done').waitFor()
    console.log('PASS: original private and group card IDs stay completed after restart.')
  }
  assert.deepEqual(failures, [])
} catch (error) {
  console.error(String(error.stack ?? error).replace(/token=[^\s"']+/g, 'token=[redacted]'))
  process.exitCode = 1
} finally {
  await browser.close()
}
