// Native pane history reads the group's durable Session, never its bounded
// model-context log. The group's synthetic turns contain only group_relay.
//
// A group's own Session moves on to a fresh part when its folder changes
// (parts.js): `room.id` stays the first Session's id and `room.sessionId` the
// current one (store.js). The pane therefore reads `sessionOfRoom(room)` — the
// current part — and pages back through `room.parts`, each page naming the part
// it came from so the next read continues in the right Session.
import { parseReplies } from '../shared/group-replies.js'
import { visibleGroupReply, visibleGroupText } from '../shared/group-task-text.js'
import { contentText, stripHeader } from '../shared/message-text.js'
import { readSessionHistory } from './session-history.js'

const SCAN_PAGES = 4

function visible(item) {
  if (item.kind === 'post') return visibleGroupText(stripHeader(contentText(item.content)))
  if (item.kind !== 'group') return true
  const { replies, broken } = parseReplies(contentText(item.content))
  return broken || replies.some(visibleGroupReply)
}

// Find a page of visible history, then probe for an earlier visible page. A
// bounded scan keeps an explicit continuation when history is still unknown.
export async function roomChatVisiblePage(rt, roomId, cursor, knownSession, signal) {
  const start = await roomChatPage(rt, roomId, cursor, signal)
  if (cursor === undefined && knownSession === start.sessionId) return start
  let items = start.items.filter(visible)
  let next = start.cursor
  for (let pages = 1; next && pages < SCAN_PAGES; pages++) {
    let page
    try { page = await roomChatPage(rt, roomId, next, signal) }
    catch (error) {
      if (signal?.aborted) throw error
      // An unavailable older Session must not hide the current page.
      break
    }
    const older = page.items.filter(visible)
    if (older.length && items.length) return { ...start, items, cursor: next }
    if (older.length) items = older
    next = page.cursor
  }
  return { ...start, items, cursor: null, searchCursor: next }
}

function roomChain(rt, room) {
  const current = rt.sessionOfRoom(room) ?? room.id
  const chain = (room.parts ?? []).map(segment => segment.sessionId)
  if (chain.at(-1) !== current) chain.push(current)
  return chain
}

export function roomChatTarget(rt, room) {
  const chain = roomChain(rt, room)
  return { sessionId: chain.at(-1), part: chain.length - 1 }
}

export function roomChatProgress(rt, roomId) {
  return [...rt.roomProgress.entries()]
    .filter(([, round]) => round.roomId === roomId)
    .map(([callId, round]) => ({ callId, replies: (round.replies ?? []).filter(visibleGroupReply) }))
}

export function roomChatItems(rt, sessionId, index, events) {
  const items = []
  for (const event of events) {
    const start = items.length
    if (event.type === 'tool/result') {
      items.push({ kind: 'group', seq: event.seq, time: event.time, callId: event.data.message.toolCallId, content: event.data.message.content })
    } else if (event.type === 'user/message' && event.data?.source?.role === 'post' && (event.data.source.logged === undefined || event.data.source.taskPost === true) && !['failed', 'resumed', 'stopped', 'done'].some(key => event.data.source[key])) {
      const source = event.data.source
      items.push({ kind: 'post', seq: event.seq, time: event.time, botId: source.senderSessionId, name: source.senderName, content: event.data.content })
    } else items.push(...rt.displayItems(sessionId, [event]))
    for (let block = 0; block < items.length - start; block++) {
      Object.assign(items[start + block], { seq: event.seq, sessionId, part: index, block, key: `${sessionId}:${event.seq}:${block}` })
    }
  }
  return items
}

export const visibleRoomChatItems = items => items.filter(visible)

export async function roomChatPage(rt, roomId, cursor, signal) {
  const room = rt.roomOf(roomId)
  if (!room) throw Object.assign(new Error('Unknown group chat'), { code: 'bot/not-found' })
  // The oldest page, plus the panel's own beforeSeq pages and the part cursor.
  if (typeof cursor === 'number') cursor = { beforeSeq: cursor }
  if (cursor !== undefined && cursor !== null && (typeof cursor !== 'object' || Array.isArray(cursor))) throw Object.assign(new Error('Invalid chat cursor'), { code: 'bot/invalid' })
  const { beforeSeq, part } = cursor ?? {}
  if (beforeSeq !== undefined && (!Number.isSafeInteger(beforeSeq) || beforeSeq < 0)) throw Object.assign(new Error('Invalid chat cursor'), { code: 'bot/invalid' })
  if (part !== undefined && (!Number.isInteger(part) || part < 0)) throw Object.assign(new Error('Invalid chat cursor'), { code: 'bot/invalid' })
  // Oldest first, the current part last: the same chain `partsOf` builds, so the
  // cursor counts parts from the first one the group ever had. A room with no
  // `sessionId` (older state) makes its own id the single part, as before.
  const chain = roomChain(rt, room)
  const index = part ?? chain.length - 1
  // A bare sequence number without a part is the current part's, which is what the
  // pane asked for before the cursor named its part.
  if (index < 0 || index >= chain.length) throw Object.assign(new Error('Invalid chat cursor'), { code: 'bot/invalid' })
  const sessionId = chain[index]
  const page = await readSessionHistory(rt.ctx.sessionController, {
    address: { kind: 'session', sessionId },
    maxMessages: 60,
    ...(beforeSeq === undefined ? {} : { beforeSeq }),
  }, signal)
  const events = page.records.map(record => record.event)
  const items = roomChatItems(rt, sessionId, index, events)
  const progress = [...rt.roomProgress.entries()].filter(([, round]) => round.roomId === room.id).map(([callId]) => callId)
  // A part with more behind it pages within itself; the first page of a part with
  // nothing left hands over to the part before it.
  const nextPart = index - 1
  const next = page.hasMore && page.records.length > 0
    ? { part: index, beforeSeq: page.records[0]?.event.seq ?? null }
    : nextPart >= 0 ? { part: nextPart } : null
  return { sessionId, part: index, items, cursor: next, progress, seq: events.at(-1)?.seq ?? -1 }
}

// A reconnect only returns rows after the previously observed log cut. Walk
// backwards one page at a time while keeping that lower bound fixed.
export async function roomChatRead(rt, roomId, cursor, resume, signal) {
  const room = rt.roomOf(roomId)
  if (!room) throw Object.assign(new Error('Unknown group chat'), { code: 'bot/not-found' })
  const { sessionId, part } = roomChatTarget(rt, room)
  const visiblePage = async () => {
    const page = await roomChatVisiblePage(rt, roomId, cursor, undefined, signal)
    return { ...page, rounds: roomChatProgress(rt, room.id) }
  }
  if (resume?.sessionId !== sessionId) return visiblePage()
  const { afterSeq, beforeSeq } = resume
  if (!Number.isSafeInteger(afterSeq) || afterSeq < -1 || (beforeSeq !== undefined && (!Number.isSafeInteger(beforeSeq) || beforeSeq <= afterSeq))) {
    throw Object.assign(new Error('Invalid chat cursor'), { code: 'bot/invalid' })
  }
  const page = await roomChatPage(rt, roomId, { part, beforeSeq }, signal)
  if (beforeSeq === undefined && page.seq < afterSeq) return visiblePage()
  const items = visibleRoomChatItems(page.items).filter(item => item.seq > afterSeq)
  const next = page.cursor?.part === part && page.cursor.beforeSeq > afterSeq + 1 ? page.cursor.beforeSeq : null
  return { sessionId, seq: page.seq, items, afterSeq, beforeSeq: next, rounds: roomChatProgress(rt, room.id) }
}
