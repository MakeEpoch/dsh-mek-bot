import React, { useLayoutEffect, useRef } from 'react'
import { Composer } from '../bot-view/chat.js'
import { ChatRows, Elapsed, GroupReplies, GroupMessage, Shimmer, workPhrase } from '../cells.js'
import { BotMark } from '../mark.js'
import { useMemberWork, workState } from '../member-status.js'
import { contentText, stripHeader } from '../text.js'
import { t } from '../i18n.js'
import { visibleGroupReply, visibleGroupText } from '../../shared/group-task-text.js'
import { useGroupChat } from './use-group-chat.js'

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
  const scroll = useRef(null)
  const follow = useRef(true)
  const { view, error, rounds, refresh } = useGroupChat(sessionId, room?.sessionId ?? sessionId, scroll, follow)
  useLayoutEffect(() => {
    if (follow.current) scroll.current.scrollTop = scroll.current.scrollHeight
  }, [activityKey])
  return <div className="dsb-chat">
    <div ref={scroll} className="dsb-scroll" data-conversation-scroll="" onScroll={() => { const node = scroll.current; follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80 }}>
      <div className="dsb-column"><div className="dsb-flow" role="feed" aria-label={room?.name} aria-busy={view.loading}>
        {(view.cursor ?? view.searchCursor) !== null && <button className="bt-soft" onClick={() => refresh.current?.loadEarlier(view.cursor ?? view.searchCursor)}>{t(view.cursor ? 'Load earlier' : 'Find earlier messages')}</button>}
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
        {rounds.filter(round => !view.items.some(item => item.callId === round.callId)).map(round => <GroupReplies key={round.callId} sessionId={sessionId} callId={round.callId} done={false} roster={roster} actions={actions} useUi={hooks.useUi} useWork={hooks.useWork} showActivity={false} liveRound={round} />)}
        {error && <button className="bt-soft" role="alert" onClick={() => refresh.current?.retry()}>{error} · {t('Try again')}</button>}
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
    <div className="dsb-composer-root"><Composer sessionId={sessionId} placeholder={t('Message {name}', { name: room?.name ?? '' })} onSend={(text, images, id) => actions.send(sessionId, text, images, id)} actions={actions} useUi={hooks.useUi} useRoster={hooks.useRoster} /></div>
  </div>
}
