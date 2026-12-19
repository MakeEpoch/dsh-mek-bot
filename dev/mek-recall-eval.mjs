// Offline ranking check. Synthetic records only. No DSH profile or model.
import { rankMemory } from '../src/host/memory-recall.js'

// Reference behavior from memory.js before the ranking change.
function baseline(records, query) {
  const squash = text => text.replace(/\s+/g, ' ').trim().toLowerCase()
  const words = [...new Set(squash(query).split(' ').filter(Boolean))].slice(0, 6)
  const terms = [...new Set(words.flatMap(word => {
    if (!/[\u4e00-\u9fff]/.test(word)) return [word]
    const parts = new Set(word.match(/[a-z0-9]+/g) ?? [])
    for (const run of word.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
      for (let i = 1; i < run.length; i++) parts.add(run.slice(i - 1, i + 1))
    }
    return [word, ...parts]
  }))]
  const scored = records.map(record => {
    const hay = squash(record.entry.text + ' ' + (record.entry.file.topic ?? ''))
    return { record, count: terms.filter(term => hay.includes(term)).length }
  }).filter(hit => hit.count)
  const every = scored.filter(hit => hit.count === terms.length)
  return (every.length ? every : scored.sort((a, b) => b.count - a.count)).slice(0, 30).map(hit => hit.record)
}

const records = []
const add = (id, text, topic) => records.push({ id, tag: 'yours', entry: { text, file: { topic } } })
add('mail', 'Send office mail on Fridays')
add('ai', 'AI inference runs on the lab workstation')
add('tea', 'User prefers green tea')
add('train', 'Tickets for the night train are refundable')
add('hotel', '周末上海出差安排住外滩的酒店')
add('birthday', '女友小李的生日是十月二十二日')
add('windows', 'Windows 构建记录保存在归档中')
add('platforms', 'Run on both Linux and Windows')
add('stable', 'Release v1.20 is now available')
add('beta', 'Release v1.2.4 notes')
add('target', 'Release v1.2 notes from the compatibility check')
add('workspace', '管理员负责工作区管理')
add('handbook', '工作区的管理员可查看成员列表')
add('narrow', '移动设备使用单栏布局')
add('wide', '桌面设备使用双栏布局')
add('feature', 'AI中文教程在书架上')
add('backup', 'Read /srv/app/settings.js.bak')
add('path', 'Read /srv/app/settings.js in the project directory')
add('differentCase', '/repo/makefile')
add('exactCase', 'Read /repo/Makefile for build options')
add('nested', 'other/src/file.js')
add('relative', 'Read src/file.js in the active checkout')
add('profile', '线上默认 profile 是 web')
add('glossary', 'Glossary entry for deployments', 'cold-start')
add('cold', 'cold-start latency is tracked in the runtime dashboard')
add('old', 'Project Alpha stores the weekly review minutes and the budget')
add('alpha', 'Alpha project budget')
add('post', 'Post the status summary weekly')
add('offline', 'Offline tests use deterministic examples')
for (let i = 0; i < 32; i++) add('noise-' + i, 'Service index ' + i, 'staging')
add('stage', 'Staging hosts are local to the team')
add('topic', 'Keep fixtures here', 'testdata')

const cases = [
  ['AI', 'ai'], ['green tea', 'tea'], ['night train', 'train'], ['周末上海出差', 'hotel'],
  ['小李生日', 'birthday'], ['Windows 构建', 'windows'], ['Linux Windows', 'platforms'],
  ['release v1.2', 'target'], ['v1.20', 'stable'], ['v1.2.4 notes', 'beta'],
  ['工作区 管理员', 'handbook'], ['移动设备', 'narrow'], ['桌面 双栏', 'wide'],
  ['AI中文', 'feature'], ['/srv/app/settings.js', 'path'], ['默认 profile', 'profile'],
  ['/repo/Makefile', 'exactCase'], ['src/file.js', 'relative'],
  ['cold-start', 'cold'], ['Alpha project', 'alpha'], ['status summary', 'post'],
  ['offline tests', 'offline'], ['staging', 'stage'], ['testdata', 'topic'],
]
const unrelated = ['thermometer', '月球轨道', 'skylark']
for (const [name, search] of [['baseline', baseline], ['rankMemory', (rows, query) => rankMemory(rows, query).hits]]) {
  const misses = []
  let top5 = 0
  for (const [query, id] of cases) {
    const hits = search(records, query)
    if (hits[0]?.id !== id) misses.push([query, hits[0]?.id])
    if (hits.slice(0, 5).some(hit => hit.id === id)) top5++
  }
  console.log(JSON.stringify({ name, records: records.length, queries: cases.length, top1: cases.length - misses.length, top5, misses, unrelated: unrelated.length, empty: unrelated.filter(q => !search(records, q).length).length }))
}
