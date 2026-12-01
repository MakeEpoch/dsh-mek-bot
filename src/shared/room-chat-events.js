export const ROOM_CHAT_TOPIC = 'bot.room-chat'

export function roomChatTopic(roomId) {
  const bytes = new TextEncoder().encode(roomId)
  if (!bytes.length || bytes.length > 88) return null
  const key = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return `${ROOM_CHAT_TOPIC}.r${key}`
}

export function roomChatTopicId(topic) {
  const key = topic.slice(ROOM_CHAT_TOPIC.length + 2)
  if (!topic.startsWith(`${ROOM_CHAT_TOPIC}.r`) || !/^(?:[a-f0-9]{2}){1,88}$/.test(key)) return null
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
      .decode(Uint8Array.from(key.match(/../g), byte => Number.parseInt(byte, 16)))
  } catch {
    return null
  }
}
