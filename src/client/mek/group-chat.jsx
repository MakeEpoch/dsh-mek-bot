import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Composer } from '../bot-view/chat.js'
import { call } from '../api.js'
import { ChatRows, Elapsed, GroupReplies, GroupMessage, Shimmer, workPhrase } from '../cells.js'
import { BotMark } from '../mark.js'
import { useMemberWork, workState } from '../member-status.js'
import { contentText, stripHeader } from '../text.js'
import { t } from '../i18n.js'
import { visibleGroupReply, visibleGroupText } from '../../shared/group-task-text.js'

export function GroupChat({ sessionId, team }) {
  const { hooks, actions } = team
  const roster = hooks.useRoster(value => value)
  const room = roster.roomsById[sessionId]
  const { entries } = useMemberWork(room, hooks.useWork)
  const active = entries.filter(entry => entry.here && roster.byId[entry.id]).map(entry => ({
    ...entry,
    // A member may simultaneously wait for permission in another conversation.
    state: entry.approvals.some(approval => approval.roomId === sessionId) ? 'ask' : 'work',
  }))
  const activityKey = JSON.stringify(active)
  const [view, setView] = useState({ items: [], cursor: null, searchCursor: null, progress: [], loading: true })
  const [error, setError] = useState(null)
  const scroll = useRef(null)
  const follow = useRef(true)
  const request = useRef(null)
  const refresh = useRef(null)
  useEffect(() => {
    let stopped = false
    const abort = new AbortController()
    let knownSession, latestKey, lastRead = 0, refreshTimer
    const load = async cursor => {
      if (request.current) return
      request.current = true
      try {
        const page = await call('room-chat', { roomId: sessionId, visible: true, knownSession, cursor }, abort.signal)
        if (stopped) return
        setError(null)
        if (cursor === undefined) {
          lastRead = Date.now()
          const key = JSON.stringify([page.sessionId, page.items, page.progress])
          if (key === latestKey) return
          knownSession = page.sessionId
          latestKey = key
        }
        const node = scroll.current
        const beforeHeight = cursor === undefined ? null : node.scrollHeight
        setView(old => {
          const latest = cursor === undefined
          const changedPart = latest && old.sessionId && old.sessionId !== page.sessionId
          const entries = new Map((changedPart ? [] : old.items).map(item => [item.key, item]))
          for (const row of page.items) {
            const item = { ...row, sessionId: row.sessionId ?? page.sessionId ?? sessionId, part: row.part ?? page.part ?? 0 }
            item.key ??= `${item.sessionId}:${item.seq}:${item.kind}:${item.block ?? 0}`
            entries.set(item.key, item)
          }
          const pageHistory = !latest || old.loading || changedPart
          return {
            items: [...entries.values()].sort((a, b) => a.part - b.part || a.seq - b.seq || (a.block ?? 0) - (b.block ?? 0)),
            sessionId: latest ? page.sessionId : old.sessionId,
            cursor: pageHistory ? page.cursor : old.cursor,
            searchCursor: pageHistory ? page.searchCursor ?? null : old.searchCursor,
            progress: page.progress, loading: false, beforeHeight,
          }
        })
      } catch (failure) { if (!stopped) setError(failure.message) }
      finally { request.current = false }
    }
    refresh.current = load
    void load()
    const off = team.chat.on(event => {
      if (!['hello', 'revision', 'live'].includes(event) || refreshTimer !== undefined) return
      refreshTimer = setTimeout(() => { refreshTimer = undefined; void load() }, 0)
    })
    const timer = setInterval(() => {
      const running = team.work.getSnapshot().rooms?.[sessionId]?.length
      if (!document.hidden && (running || Date.now() - lastRead >= 14_000)) void load()
    }, 2000)
    return () => { stopped = true; abort.abort(); clearInterval(timer); clearTimeout(refreshTimer); off(); refresh.current = null }
  }, [sessionId, team])
  useLayoutEffect(() => {
    if (view.beforeHeight !== null && view.beforeHeight !== undefined) scroll.current.scrollTop += scroll.current.scrollHeight - view.beforeHeight
    else if (follow.current) scroll.current.scrollTop = scroll.current.scrollHeight
  }, [view])
  useLayoutEffect(() => {
    if (follow.current) scroll.current.scrollTop = scroll.current.scrollHeight
  }, [activityKey])
  return <div className="dsb-chat">
    <div ref={scroll} className="dsb-scroll" data-conversation-scroll="" onScroll={() => { const node = scroll.current; follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80 }}>
      <div className="dsb-column"><div className="dsb-flow" role="feed" aria-label={room?.name} aria-busy={view.loading}>
        {(view.cursor ?? view.searchCursor) !== null && <button className="bt-soft" onClick={() => refresh.current?.(view.cursor ?? view.searchCursor)}>{t(view.cursor ? 'Load earlier' : 'Find earlier messages')}</button>}
        {view.items.map(item => {
          if (item.kind === 'group') return <GroupReplies key={item.key} sessionId={sessionId} callId={item.callId} done content={item.content} roster={roster} actions={actions} useUi={hooks.useUi} useWork={hooks.useWork} showActivity={false} filterReply={visibleGroupReply} />
          if (item.kind === 'post') {
            const text = stripHeader(contentText(item.content))
            if (!visibleGroupText(text)) return null
            const bot = roster.byId[item.botId] ?? { id: item.botId, name: item.name, color: 'gray' }
            return <GroupMessage key={item.key} bot={bot} text={text} room={room} roster={roster} actions={actions} time={item.time} />
          }
          return <ChatRows key={item.key} items={[item]} sessionId={item.sessionId} roster={roster} actions={actions} useUi={hooks.useUi} clock />
        })}
        {view.progress.filter(id => !view.items.some(item => item.callId === id)).map(id => <GroupReplies key={id} sessionId={sessionId} callId={id} done={false} roster={roster} actions={actions} useUi={hooks.useUi} useWork={hooks.useWork} showActivity={false} filterReply={visibleGroupReply} />)}
        {error && <button className="bt-soft" role="alert" onClick={() => refresh.current?.()}>{error} · {t('Try again')}</button>}
        <div data-group-running="" hidden={active.length === 0}>
          {active.map(entry => {
            const bot = roster.byId[entry.id]
            const label = entry.state === 'ask' ? t('Waiting for your approval') : workPhrase(entry.doing)
            return <div key={entry.id} className="bt-typing" data-running-bot={entry.id} data-resource-wait={entry.doing.resourceWait ? '' : undefined} role="status">
              <BotMark bot={bot} size={22} state={entry.state === 'ask' ? 'alert' : workState(entry.doing)} />
              <span className="bt-typing-text"><span className="bt-typing-label" title={entry.doing.resourceWait ? label : undefined}><Shimmer>{bot.name} · {label}{entry.doing.resourceWait ? '' : '…'}</Shimmer></span><Elapsed at={entry.doing.since} className="bt-typing-time" /></span>
            </div>
          })}
        </div>
      </div></div>
    </div>
    <div className="dsb-composer-root"><Composer sessionId={sessionId} placeholder={t('Message {name}', { name: room?.name ?? '' })} onSend={async (text, images, id) => { await actions.send(sessionId, text, images, id); await refresh.current?.() }} actions={actions} useUi={hooks.useUi} useRoster={hooks.useRoster} /></div>
  </div>
}
