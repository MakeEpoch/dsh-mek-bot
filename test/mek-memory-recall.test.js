import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rankMemory } from '../src/host/memory-recall.js'

const row = (text, topic, meta, tag = 'yours') => ({ entry: { text, file: { topic }, meta }, tag })

test('exact identifiers, versions, paths and acronyms outrank accidental substrings', () => {
  for (const [query, partial, exact] of [
    ['AI', 'mail', 'Use AI for summaries'],
    ['v1.2', 'v1.20 v1.2.4 v1.2-rc', 'Build v1.2.'],
    ['1.2', '5.1.2', 'Use version 1.2 in staging'],
    ['/app/init.js', '/app/init.js.bak /old/app/init.js /app/init.jsx', 'Read /app/init.js before changes'],
    ['/repo/Makefile', '/repo/makefile', 'Read /repo/Makefile.'],
    ['src/file.js', 'other/src/file.js ./src/file.js src/file.Js', 'Read src/file.js in the repo'],
    ['C:\\Work\\Bot.js', 'C:\\work\\Bot.js', 'Use C:\\Work\\Bot.js'],
    ['Widget.tsx', 'widget.tsx', 'Widget.tsx changed'],
    ['helper_id', 'last_helper_id', 'helper_id is required'],
    ['AI中文', '中文教程', 'AI中文支持已开启'],
  ]) {
    const records = [row(partial), row(exact)]
    assert.deepEqual(rankMemory(records, query), { full: true, hits: records.slice(1) }, query)
    const fallback = rankMemory(records.slice(0, 1), query)
    assert.equal(fallback.full, false)
    assert.deepEqual(fallback.hits, records.slice(0, 1))
  }
})

test('matching an ordered phrase in the body wins over topic-only and scattered matches', () => {
  const phrase = row('Cold start performance is tracked weekly')
  const separate = row('Start cold')
  const topic = row('Status', 'cold')
  assert.deepEqual(rankMemory([topic, separate, phrase], 'cold start').hits, [phrase, separate])
  assert.deepEqual(rankMemory([topic, phrase], 'cold').hits, [phrase, topic])
})

test('partial matches consider the frequency of a term in this corpus only', () => {
  const a = row('draft notes')
  const b = row('alpha notes')
  const distractors = Array.from({ length: 30 }, (_, i) => row('draft ' + i))
  const documents = [a, b, ...distractors]
  assert.equal(rankMemory(documents, 'draft alpha').hits[0], b)
  assert.equal(rankMemory([a, b], 'draft alpha').hits[0], a)
  assert.deepEqual(rankMemory([a], 'alpha'), { full: false, hits: [] })
  assert.deepEqual(rankMemory([], 'draft'), { full: false, hits: [] })
})

test('later specific matches survive truncation and repeated Han words retain the next term', () => {
  const specific = row('上海项目生日记录')
  const noise = Array.from({ length: 35 }, (_, i) => row('不相关的内容 ' + i, '上海'))
  const records = [...noise, specific]
  const short = rankMemory(records, '上海')
  assert.equal(short.hits.length, 30)
  assert.equal(short.hits[0], specific)
  assert.deepEqual(rankMemory(records, '上海 上海 上海 上海 上海 上海 生日').hits, [specific])
  assert.equal(rankMemory([row('小李的生日')], '小李生日').hits.length, 1)
})

test('frequency saturation and length normalization keep rare partial hits visible', () => {
  const noisy = row('main '.repeat(50))
  const concise = row('delta status')
  const corpus = [noisy, concise, ...Array.from({ length: 10 }, () => row('main notes'))]
  assert.equal(rankMemory(corpus, 'main delta').hits[0], concise)
})

test('source and date only break ties and keep conflicting scope tags intact', () => {
  const a = row('deploy west', undefined, { added: '2026-10-01' })
  const b = row('deploy east', undefined, { added: '2026-10-02' }, 'team')
  const c = row('deploy south', undefined, { added: '2026-09-01', by: 'user' }, 'group')
  const records = [a, b, c]
  assert.deepEqual(rankMemory(records, 'deploy').hits, [c, b, a])
  assert.deepEqual(rankMemory(records, 'deploy west').hits, [a])
  assert.deepEqual(records, [a, b, c])
})
