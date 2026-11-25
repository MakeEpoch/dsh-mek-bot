import assert from 'node:assert/strict'
import { test } from 'node:test'
import { roomChatPage, roomChatVisiblePage } from '../src/host/mek-room-chat.js'

test('already logged formal member posts remain visible in the durable group pane', async () => {
  const source = { role: 'post', senderSessionId: 'designer', senderName: 'Designer', quiet: true, logged: 41, taskPost: true }
  const rt = {
    roomOf: () => ({ id: 'room' }), sessionOfRoom: () => 'room', roomProgress: new Map(), displayItems: () => [],
    ctx: { sessionController: { page: async () => ({ hasMore: false, records: [{ event: { seq: 7, type: 'user/message', data: { source, content: [{ type: 'text', text: 'Design checked and returned.' }] } } }] }) } },
  }
  const first = await roomChatPage(rt, 'room'), refreshed = await roomChatPage(rt, 'room')
  assert.equal(first.items[0].kind, 'post')
  assert.equal(first.items[0].botId, 'designer')
  assert.match(first.items[0].content[0].text, /Design checked/)
  assert.deepEqual(refreshed.items, first.items)
  source.taskPost = false
  assert.deepEqual((await roomChatPage(rt, 'room')).items, [], 'ordinary posts already represented by relay results stay deduplicated')
})

test('group pane pages durable history, keeps speaker identity and live rounds', async () => {
  let query
  const content = [{ type: 'text', text: JSON.stringify({ replies: [{ botId: 'writer', text: 'Complete reply' }] }) }]
  const rt = {
    roomOf: id => (id === 'room' ? { id: 'room', sessionId: 'room' } : undefined),
    sessionOfRoom: room => room.sessionId ?? room.id,
    ctx: { sessionController: { page: async request => { query = request; return { hasMore: true, records: [
      { event: { seq: 10, type: 'user/message', data: { source: { kind: 'user' } } } },
      { event: { seq: 11, type: 'tool/result', data: { message: { toolCallId: 'done', content } } } },
    ] } } } },
    displayItems: (_id, events) => events[0].type === 'user/message' ? [{ kind: 'user', seq: 10, text: 'Question' }] : [],
    roomProgress: new Map([['live', { roomId: 'room' }], ['other', { roomId: 'elsewhere' }]]),
  }
  const page = await roomChatPage(rt, 'room', { beforeSeq: 50 })
  assert.equal(query.beforeSeq, 50)
  assert.equal(query.address.sessionId, 'room')
  // More behind this page, so the cursor stays inside the same part.
  assert.deepEqual(page.cursor, { part: 0, beforeSeq: 10 })
  assert.equal(page.items[1].content, content)
  assert.deepEqual(page.progress, ['live'])
  await assert.rejects(roomChatPage(rt, 'ordinary'), { code: 'bot/not-found' })
  await assert.rejects(roomChatPage(rt, 'room', { beforeSeq: -1 }), { code: 'bot/invalid' })
  await assert.rejects(roomChatPage(rt, 'room', { part: 5 }), { code: 'bot/invalid' })
  // A cursor from before parts existed is a bare sequence number: the current part's.
  query = undefined
  const legacy = await roomChatPage(rt, 'room', 50)
  assert.equal(query.beforeSeq, 50)
  assert.deepEqual(legacy.cursor, { part: 0, beforeSeq: 10 })
})

// Regression: a group's own Session moves to a fresh part when its folder changes
// (parts.js sets `room.sessionId`, keeping `room.id` as the first Session's id). The
// native pane used to read `room.id` for ever, so the new part's messages never
// showed. It now reads the current part and pages back through the earlier ones.
test('a segmented group pane reads the current part and pages back into earlier ones', async () => {
  const asked = []
  const pages = {
    'room-current': { hasMore: false, records: [{ event: { seq: 21, type: 'user/message', data: { source: { kind: 'user' } } } }] },
    'room-earlier': { hasMore: false, records: [{ event: { seq: 3, type: 'user/message', data: { source: { kind: 'user' } } } }] },
  }
  const rt = {
    roomOf: id => (id === 'room' ? { id: 'room', sessionId: 'room-current', parts: [{ sessionId: 'room-earlier' }] } : undefined),
    sessionOfRoom: room => room.sessionId ?? room.id,
    ctx: { sessionController: { page: async request => { asked.push(request.address.sessionId); return pages[request.address.sessionId] } } },
    displayItems: (_id, events) => events.map(event => ({ kind: 'user', seq: event.seq, text: `line ${event.seq}` })),
    roomProgress: new Map(),
  }
  // The newest page is the group's current part, not the id the room was created with.
  const newest = await roomChatPage(rt, 'room')
  assert.equal(asked[0], 'room-current')
  assert.equal(newest.sessionId, 'room-current')
  assert.deepEqual(newest.items.map(item => item.seq), [21])
  // Nothing left in this part, so the cursor hands over to the part before it.
  assert.deepEqual(newest.cursor, { part: 0 })
  const earlier = await roomChatPage(rt, 'room', newest.cursor)
  assert.equal(asked[1], 'room-earlier')
  assert.equal(earlier.sessionId, 'room-earlier')
  assert.deepEqual(earlier.items.map(item => item.seq), [3])
  // The first part is the end of the chain.
  assert.equal(earlier.cursor, null)
})
test('overlapping sequences retain part identity and attachment provenance', async () => {
  const room = { id: 'original', sessionId: 'current', parts: [{ sessionId: 'earlier' }] }
  const rt = {
    roomOf: () => room, sessionOfRoom: value => value.sessionId, roomProgress: new Map(),
    ctx: { sessionController: { page: async () => ({ hasMore: false, records: [
      { event: { seq: 10, type: 'user/message', data: { source: { kind: 'user' } } } },
    ] }) } },
    displayItems: (sessionId, events) => [{ kind: 'user', seq: events[0].seq, imageSessionId: sessionId }],
  }
  const current = await roomChatPage(rt, 'original')
  const earlier = await roomChatPage(rt, 'original', current.cursor)
  assert.equal(current.items[0].imageSessionId, 'current')
  assert.equal(earlier.items[0].imageSessionId, 'earlier')
  assert.notEqual(current.items[0].key, earlier.items[0].key)
  assert.deepEqual([earlier.items[0].part, current.items[0].part], [0, 1])
})

test('group history skips hidden records and empty parts before showing its only message', async () => {
  const room = { id: 'old', sessionId: 'current', parts: [{ sessionId: 'old' }, { sessionId: 'middle' }] }
  const pages = {
    current: [{ event: { seq: 100, type: 'user/message', data: { source: { role: 'post' }, content: [{ type: 'text', text: '收到' }] } } }],
    middle: [{ event: { seq: 40, type: 'tool/result', data: { message: {
      toolCallId: 'relay', content: [{ type: 'text', text: '{"replies":[{"text":"[PASS]"}]}' }],
    } } } }],
    old: [{ event: { seq: 1, type: 'user/message', data: { source: { kind: 'user' } } } }],
  }
  const reads = []
  const rt = {
    roomOf: () => room, sessionOfRoom: value => value.sessionId, roomProgress: new Map(),
    ctx: { sessionController: { page: async ({ address }) => { reads.push(address.sessionId); return { records: pages[address.sessionId], hasMore: false } } } },
    displayItems: (_id, events) => events.map(event => ({ kind: 'user', seq: event.seq, text: 'Only message' })),
  }
  const page = await roomChatVisiblePage(rt, room.id)
  assert.deepEqual(reads, ['current', 'middle', 'old'])
  assert.deepEqual(page.items.map(item => [item.text, item.sessionId]), [['Only message', 'old']])
  assert.equal(page.sessionId, 'current')
  assert.equal(page.cursor, null)
  assert.equal(page.searchCursor, null)
  await roomChatVisiblePage(rt, room.id, undefined, page.sessionId)
  assert.deepEqual(reads, ['current', 'middle', 'old', 'current'], 'refresh does not rescan earlier parts')
})

test('group history probes only four raw pages and keeps a continuation across empty parts', async () => {
  const room = { id: 'r', sessionId: 'p6', parts: Array.from({ length: 6 }, (_, i) => ({ sessionId: 'p' + i })) }
  const rt = {
    roomOf: () => room, sessionOfRoom: value => value.sessionId, roomProgress: new Map(),
    ctx: { sessionController: { page: async ({ address }) => ({
      records: ['p0', 'p2'].includes(address.sessionId) ? [{ event: { seq: 1 } }] : [], hasMore: false,
    }) } },
    displayItems: sessionId => [{ kind: 'user', text: sessionId }],
  }
  const first = await roomChatVisiblePage(rt, room.id)
  assert.equal(first.items.length, 0)
  assert.equal(first.cursor, null)
  assert.deepEqual(first.searchCursor, { part: 2 })
  const second = await roomChatVisiblePage(rt, room.id, first.searchCursor)
  assert.deepEqual(second.items.map(item => item.text), ['p2'])
  assert.deepEqual(second.cursor, { part: 0 })
  const last = await roomChatVisiblePage(rt, room.id, second.cursor)
  assert.deepEqual(last.items.map(item => item.text), ['p0'])
  assert.equal(last.cursor, null)
})
