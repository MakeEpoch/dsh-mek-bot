import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { Context } from '@deepseek-ai/cordis'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import * as files from '@deepseek-ai/dsh-tool-fs'
import { join, resolve } from 'node:path'
import { todoHost } from './todo-host.js'
import { install as advisor } from '../src/host/mek-advisor.js'

const approval = { summary: 'Verified', evidence: 'Checked all export fields' }
const checked = { verification: [{ result: 'passed', evidence: 'Header matches the reference' }] }
const correction = { status: 'failed', correction: 'Fix the header', verification: [{ result: 'failed', evidence: 'Header mismatch' }] }
const current = (h, task) => h.rt.state.mekTasks.works[h.get(task.id).workId]
async function deliver(t, { services, files = ['export.csv'], prepare } = {}) {
  const h = await todoHost(t, { policy: advisor, services })
  h.rt.roomOf('r').memberDirs = { b: join(h.home, 'author'), c: join(h.home, 'reviewer') }
  prepare?.(h)
  const plan = JSON.parse(await h.tool('ga', 'plan_bot_delivery', {
    title: 'Export', request_id: 'csv', intent: 'execute', steps: [{ title: 'Prepare export', worker: 'b', allow_correction: true }],
  }))
  const [source, review] = plan.steps
  await h.action('start', plan, {}, 'a')
  await h.settle()
  await h.finish(source, { artifacts: files })
  await h.action('accept', source, approval, 'a')
  await h.settle()
  return { h, source, review, original: join(h.home, 'author', 'export.csv') }
}

test('a successful read in a different working directory cannot verify or auto-revise the same basename', async t => {
  const { h, source, review, original } = await deliver(t)
  assert.deepEqual(current(h, source).report.artifacts, [original])
  await assert.rejects(h.finish(review, { ...checked, reads: ['export.csv'] }), /original artifact/)
  await assert.rejects(h.finish(review, { ...correction, reads: ['export.csv'] }), /original artifact/)
  await h.finish(review, { ...checked, reads: [original] })
  await h.action('accept', review, approval, 'a')
  assert.equal(h.get(review.id).status, 'completed')
})

test('changes before and after a review require a fresh source delivery and verification', async t => {
  let version = 'v1', targetKey = 'file-1'
  const fs = {
    resolve(path, { cwd }) { return { targetKey, displayPath: resolve(cwd ?? '/', path) } },
    stat() { return { type: 'file', version } },
  }
  const { h, review, original } = await deliver(t, { services: { fs } })
  version = 'v2'
  await assert.rejects(h.finish(review, { ...checked, reads: [original] }), /original artifact/)
  version = 'v1'
  await h.finish(review, { ...checked, reads: [original] })
  targetKey = 'file-2'
  await assert.rejects(h.action('accept', review, approval, 'a'), /original artifact/)
  targetKey = 'file-1'
  version = 'v3'
  await assert.rejects(h.action('accept', review, approval, 'a'), /original artifact/)
  assert.equal(h.get(review.id).status, 'review')
})

test('missing, external and unversioned artifacts never count as independently verified', async t => {
  const { h, review } = await deliver(t, { files: ['https://example.invalid/report', 'export.csv'], services: { fs: undefined } })
  await assert.rejects(h.finish(review, checked), /original artifact/)
  await h.finish(review, { status: 'blocked', evidence: 'No files available' })
  assert.equal(h.get(review.id).status, 'blocked')
})

test('an omitted list on resubmission retains the original references but requires new reads', async t => {
  const { h, source, review, original } = await deliver(t)
  await h.finish(review, { ...correction, reads: [original] })
  assert.equal(h.get(source.id).attempts.length, 2)
  await h.finish(source, { artifacts: [] })
  assert.deepEqual(current(h, source).report.artifacts, [original])
  await h.action('accept', source, approval, 'a')
  await h.settle()
  await assert.rejects(h.finish(review, checked), /original artifact/)
  await h.finish(review, { ...checked, reads: [original] })
  await h.action('accept', review, approval, 'a')
  assert.equal(h.get(review.id).status, 'completed')
})

test('text-only work continues through independent review without artificial file checks', async t => {
  const { h, review } = await deliver(t, { files: [] })
  await h.finish(review, checked)
  await h.action('accept', review, approval, 'a')
  assert.equal(h.get(review.id).status, 'completed')
})

test('real DSH reads bind the submitted file and version through review and restart', async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(LocalFileSystem)
  const fs = ctx.get('fs')
  const { h, source, review, original } = await deliver(t, { services: { fs }, prepare(h) {
    for (const dir of ['author', 'reviewer']) {
      mkdirSync(join(h.home, dir))
      writeFileSync(join(h.home, dir, 'export.csv'), 'date,value\n')
    }
  } })
  const work = current(h, review), id = work.sessionId
  const message = h.agent(id).calls.find(call => call.source.exchangeId === work.id)
  h.emit(id, 'turn/start', { turn: 1 })
  h.emit(id, 'user/message', message)
  let read
  files.apply({
    fs, systemPrompt: { section() {}, getSectionOrder() {} },
    workingDirectory: { ensure: () => join(h.home, 'reviewer') },
    tools: { register: tool => { read = tool } },
    emit(name, ...args) { for (const fn of h.ctx.listeners.get(name) ?? []) fn(...args) },
  }, files.Config({ readImage: false, write: false, edit: false }))
  const inspect = file => read.execute({ file_path: file }, { name: 'read', agent: { id }, signal: new AbortController().signal })
  const report = () => h.tool(id, 'report_bot_task', { ...checked, ...approval, status: 'completed' })
  await inspect('export.csv')
  await assert.rejects(report(), /original artifact/)
  await inspect(original)
  await report()
  h.emit(id, 'assistant/message', { message: { content: [{ type: 'text', text: 'Verified' }] } })
  h.emit(id, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await h.settle()
  assert.equal(current(h, review).report.observedSource, current(h, source).id)
  const restored = await todoHost(t, { policy: advisor, services: { fs }, state: structuredClone(h.rt.state) })
  await restored.rt.mekVerifyReviewInputs(restored.get(review.id))
  writeFileSync(original, 'changed\n')
  await assert.rejects(restored.action('accept', review, approval, 'a'), /original artifact/)
})

test('an intervening blocked attempt does not replace the original checklist with diagnostics', async t => {
  const { h, source, review, original } = await deliver(t)
  await h.finish(review, { ...correction, reads: [original] })
  await h.finish(source, { status: 'blocked', artifacts: ['diagnostics.txt'] })
  await h.action('revise', source, { feedback: 'Resolve the obstacle and update the export' }, 'a')
  await h.settle()
  await h.finish(source)
  assert.deepEqual(current(h, source).report.artifacts, [original])
})

test('final acceptance refuses a file swapped after individual verification', async t => {
  let version = 'v1'
  const fs = {
    resolve(path, { cwd }) { return { targetKey: 'export', displayPath: resolve(cwd ?? '/', path) } },
    stat() { return { type: 'file', version } },
  }
  const { h, review, original } = await deliver(t, { services: { fs } })
  await h.finish(review, { ...checked, reads: [original] })
  await h.action('accept', review, approval, 'a')
  await h.settle()
  const root = h.get(h.get(review.id).parentId)
  version = 'v2'
  await assert.rejects(h.action('accept', root, approval, 'a'), /original artifact/)
  assert.notEqual(h.get(root.id).status, 'completed')
  version = 'v1'
  await h.action('accept', root, approval, 'a')
  assert.equal(h.get(root.id).status, 'completed')
})
