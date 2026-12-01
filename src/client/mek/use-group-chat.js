import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { call } from '../api.js'
import { openRoomFeed } from './feed.js'

const initial = { items: [], cursor: null, searchCursor: null, loading: true }

function mergeItems(existing, incoming) {
  const entries = new Map(existing.map(item => [item.key, item]))
  for (const item of incoming) entries.set(item.key, item)
  return [...entries.values()].sort((a, b) => a.part - b.part || a.seq - b.seq || a.block - b.block)
}

export function useGroupChat(roomId, currentPart, scroll, follow) {
  const [view, setView] = useState(initial)
  const [error, setError] = useState(null)
  const [rounds, setRounds] = useState([])
  const refresh = useRef(null)
  const keep = useRef(null)

  useEffect(() => {
    const abort = new AbortController()
    const { signal } = abort
    let head, retry = sync, syncing = false, needsSync = false, paging = false
    let awaitingReady = true, catchingUp = true, roundRevision = 0, compatibility = false
    const buffered = []
    const read = options => call('room-chat', { roomId, live: true, ...options }, signal)

    function append(items) {
      const fresh = items.filter(item => item.sessionId === head.sessionId && item.seq > head.seq)
      if (!fresh.length) return
      head.seq = fresh.at(-1).seq
      setView(old => ({ ...old, items: mergeItems(old.items, fresh) }))
    }

    async function sync() {
      clearTimeout(firstRead)
      needsSync = true
      catchingUp = true
      if (syncing) return
      syncing = true
      try {
        while (needsSync && !signal.aborted) {
          needsSync = false
          const revision = roundRevision
          const resume = head && { sessionId: head.sessionId, afterSeq: head.seq }
          let page = await read({ resume })
          const seq = page.seq
          const missing = [page.items]
          while (page.beforeSeq != null && !signal.aborted) {
            page = await read({ resume: { ...resume, beforeSeq: page.beforeSeq } })
            missing.push(page.items)
          }
          if (signal.aborted) return
          const caughtUp = page.afterSeq !== undefined
          const items = caughtUp ? missing.reverse().flat() : page.items
          head = { sessionId: page.sessionId, seq: caughtUp ? Math.max(seq, resume.afterSeq) : page.seq }
          if (!caughtUp) retry = sync
          if (roundRevision === revision) setRounds(page.rounds ?? [])
          setView(old => caughtUp
            ? (items.length ? { ...old, items: mergeItems(old.items, items) } : old)
            : { items, cursor: page.cursor, searchCursor: page.searchCursor ?? null, loading: false })
          if (retry === sync) setError(null)
        }
        if (head && !awaitingReady) {
          catchingUp = false
          append(buffered.splice(0).sort((a, b) => a.seq - b.seq))
        }
      } catch (failure) {
        if (!signal.aborted) {
          buffered.length = 0
          retry = sync
          setError(failure.message)
          setView(old => old.loading ? { ...old, loading: false } : old)
        }
      } finally { syncing = false }
    }

    async function loadEarlier(cursor) {
      if (paging || !head) return
      const sessionId = head.sessionId
      paging = true
      try {
        const page = await read({ cursor })
        if (signal.aborted || head.sessionId !== sessionId) return
        const node = scroll.current
        if (node && page.items.length && !follow.current) {
          keep.current = node.scrollHeight - node.scrollTop
        }
        setView(old => ({ ...old, items: mergeItems(old.items, page.items), cursor: page.cursor, searchCursor: page.searchCursor ?? null }))
        retry = sync
        setError(null)
      } catch (failure) {
        if (!signal.aborted && head.sessionId === sessionId) {
          retry = () => loadEarlier(cursor)
          setError(failure.message)
        }
      } finally { paging = false }
    }

    refresh.current = { loadEarlier, retry: () => retry(), partChanged(part) { if (compatibility && head && part !== head.sessionId) void sync() } }
    // A slow/unavailable feed should never prevent the first history read.
    const firstRead = setTimeout(sync, 1000)
    const stop = openRoomFeed(roomId, (event, data) => {
      if (event === 'lost') {
        awaitingReady = true
        catchingUp = true
        buffered.length = 0
      } else if (event === 'room-ready' || event === 'hello' || event === 'room-chat-change') {
        compatibility = event !== 'room-ready'
        awaitingReady = false
        void sync()
      } else if (event === 'room-rounds') {
        roundRevision += 1
        setRounds(data)
      } else if (event === 'room-items') {
        // Keep the resume cursor behind any unread gap, even if its read failed.
        if (syncing || awaitingReady) buffered.push(...data.items)
        else if (catchingUp || head?.sessionId !== data.sessionId) return
        else append(data.items)
      }
    })
    return () => { abort.abort(); clearTimeout(firstRead); stop(); refresh.current = null }
  }, [roomId, scroll, follow])

  useEffect(() => { refresh.current?.partChanged(currentPart) }, [currentPart])
  useLayoutEffect(() => {
    const node = scroll.current
    if (keep.current !== null) {
      node.scrollTop = node.scrollHeight - keep.current
      keep.current = null
    } else if (follow.current) node.scrollTop = node.scrollHeight
  }, [view.items, rounds, scroll, follow])

  return { view, error, rounds, refresh }
}
