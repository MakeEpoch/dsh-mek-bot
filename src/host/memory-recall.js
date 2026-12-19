// Ranking is local to one authorized read. Never pool documents, term counts
// or scores across calls: even document frequencies depend on the caller.
const normalize = value => value.replace(/\s+/g, ' ').trim()
const han = /\p{Script=Han}/u
const wordChar = /[a-z0-9_]/
const version = /^v?\d+(?:\.\d+)+$/
const path = /[/\\]|\.[a-z][a-z0-9]*$/i

function parts(word) {
  if (!han.test(word)) return [word]
  const terms = [word, ...(word.match(/[a-z0-9]+/g) ?? [])]
  for (const run of word.match(/\p{Script=Han}{2,}/gu) ?? []) {
    const chars = Array.from(run)
    for (let i = 1; i < chars.length; i++) terms.push(chars[i - 1] + chars[i])
  }
  return terms
}

// Keep partial substrings available as a fallback, but "mail" is not a
// whole-word match for "AI", nor is v1.2.3 a whole match for v1.2.
function whole(text, word) {
  const isVersion = version.test(word)
  const isPath = path.test(word)
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
    const end = at + word.length
    if (at && wordChar.test(word[0]) && wordChar.test(text[at - 1])) continue
    if (end < text.length && wordChar.test(word.at(-1)) && wordChar.test(text[end])) continue
    if (isVersion && (/\d\.$/.test(text.slice(Math.max(0, at - 2), at)) || /^[.-]\w/.test(text.slice(end, end + 2)))) continue
    if (isPath && (/^[/\\]|^[.-]\w/.test(text.slice(end, end + 2)) || (at && /[/\\.\w~-]/.test(text[at - 1])))) continue
    return true
  }
  return false
}

function occurrences(text, term) {
  let count = 0
  for (let at = text.indexOf(term); at !== -1; at = text.indexOf(term, at + term.length)) count++
  return count
}

const added = entry => /^\d{4}-\d{2}-\d{2}$/.test(entry.meta?.added) ? entry.meta.added : ''

export function rankMemory(records, query, limit = 30) {
  // Cap distinct input words before expansion so long Han phrases do not
  // crowd later search words out of the query.
  // Keep case for file references. A folded match can be a useful hint but
  // must never count as exact on a case-sensitive filesystem.
  const words = [...new Set(normalize(query.slice(0, 120)).split(' ').filter(Boolean)
    .map(word => path.test(word) ? word : word.toLowerCase()))].slice(0, 6)
  if (!words.length) return { full: false, hits: [] }
  const terms = [...new Set(words.flatMap(word => parts(word.toLowerCase())))]
  const phrase = words.join(' ')
  const df = terms.map(() => 0)
  const candidates = []
  let totalLength = 0
  let full = false
  for (const record of records) {
    const original = normalize(record.entry.text)
    const originalTopic = normalize(record.entry.file.topic ?? '')
    const body = original.toLowerCase()
    const topic = originalTopic.toLowerCase()
    const text = topic ? body + ' ' + topic : body
    const length = text.match(/\p{Script=Han}|[a-z0-9_]+|[^\s]/gu)?.length || 1
    totalLength += length
    const matches = []
    for (let i = 0; i < terms.length; i++) {
      const tf = occurrences(text, terms[i])
      if (tf) { df[i]++; matches.push([i, tf]) }
    }
    if (!matches.length) continue
    let inBody = 0
    let inTopic = 0
    for (const word of words) {
      const exact = path.test(word)
      if (whole(exact ? original : body, word)) inBody++
      else if (topic && whole(exact ? originalTopic : topic, word)) inTopic++
    }
    const coverage = inBody + inTopic
    if (coverage === words.length) full = true
    candidates.push({ record, length, matches, coverage, inBody, phrase: whole(body, phrase.toLowerCase()) })
  }

  const average = totalLength / records.length || 1
  const idf = df.map(count => Math.log1p((records.length - count + 0.5) / (count + 0.5)))
  const hits = full ? candidates.filter(hit => hit.coverage === words.length) : candidates
  // BM25, k1=1.2, b=0.75. Saturate term frequency so repeating a word in
  // a long note does not drown out a short, specific fact.
  for (const hit of hits) {
    const norm = 1.2 * (0.25 + 0.75 * hit.length / average)
    hit.score = hit.matches.reduce((sum, [i, tf]) => sum + idf[i] * tf * 2.2 / (tf + norm), 0)
    hit.user = hit.record.entry.meta?.by === 'user'
    hit.added = added(hit.record.entry)
  }
  // Metadata only breaks relevance ties. Added is not an expiry or edit
  // timestamp. Leave competing records separate with their original scope.
  hits.sort((a, b) => b.coverage - a.coverage || Number(b.phrase) - Number(a.phrase)
    || b.inBody - a.inBody || b.score - a.score || Number(b.user) - Number(a.user)
    || b.added.localeCompare(a.added))
  return { full, hits: hits.slice(0, limit).map(hit => hit.record) }
}
