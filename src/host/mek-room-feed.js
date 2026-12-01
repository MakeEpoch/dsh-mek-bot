import { roomChatItems, roomChatProgress, roomChatTarget, visibleRoomChatItems } from './mek-room-chat.js'

const BATCH_MS = 80

export function createRoomFeed(rt, compatibilityClients) {
  const rooms = new Map()
  const dirty = new Set()
  let timer

  function publishReady(room, output) {
    output.snapshot('room-ready', { sessionId: room.sessionId })
    output.snapshot('room-rounds', room.rounds)
  }

  function flush() {
    timer = undefined
    for (const roomId of dirty) {
      const room = rt.roomOf(roomId)
      const watch = rooms.get(roomId)
      if (watch && room) {
        const { sessionId } = roomChatTarget(rt, room)
        const items = watch.items.filter(item => item.sessionId === sessionId)
        watch.items = []
        const rounds = roomChatProgress(rt, roomId)
        const json = JSON.stringify(rounds)
        if (watch.sessionId !== sessionId) {
          Object.assign(watch, { sessionId, rounds, json })
          for (const output of watch.outputs) publishReady(watch, output)
        } else if (watch.json !== json) {
          Object.assign(watch, { rounds, json })
          for (const output of watch.outputs) output.snapshot('room-rounds', rounds)
        }
        if (items.length) for (const output of watch.outputs) output.emit('room-items', { sessionId, items })
      }
      for (const client of compatibilityClients) client('room-chat-change', { roomId })
    }
    dirty.clear()
  }

  function schedule(roomId) {
    if (!rooms.has(roomId) && compatibilityClients.size === 0) return
    dirty.add(roomId)
    timer ??= setTimeout(flush, BATCH_MS)
  }

  return {
    follow(roomId, output, signal) {
      const room = rt.roomOf(roomId)
      if (signal.aborted || room?.id !== roomId) return
      let watch = rooms.get(roomId)
      if (!watch) {
        const { sessionId } = roomChatTarget(rt, room)
        const rounds = roomChatProgress(rt, roomId)
        watch = { sessionId, rounds, json: JSON.stringify(rounds), outputs: new Set(), items: [] }
        rooms.set(roomId, watch)
      }
      watch.outputs.add(output)
      publishReady(watch, output)
      return () => {
        watch.outputs.delete(output)
        if (watch.outputs.size === 0) rooms.delete(roomId)
      }
    },
    event(session, event) {
      if (rooms.size === 0 && compatibilityClients.size === 0) return
      const roomId = rt.roomOwners.get(session.id)
      if (roomId === undefined) return
      const watch = rooms.get(roomId)
      if (!watch && compatibilityClients.size === 0) return
      const room = rt.roomOf(roomId)
      if (!room) return
      const { part, sessionId } = roomChatTarget(rt, room)
      if (session.id !== sessionId) return
      const items = visibleRoomChatItems(roomChatItems(rt, sessionId, part, [event]))
      if (!items.length) return
      watch?.items.push(...items)
      schedule(roomId)
    },
    progress: schedule,
    stateChanged() {
      for (const [roomId, watch] of rooms) {
        const room = rt.roomOf(roomId)
        if (room && rt.sessionOfRoom(room) !== watch.sessionId) schedule(roomId)
      }
    },
    dispose() { clearTimeout(timer); dirty.clear(); rooms.clear() },
  }
}
