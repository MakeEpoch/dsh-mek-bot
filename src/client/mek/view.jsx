import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createTeam } from '../bot-view/team.js'
import { Chat } from '../bot-view/chat.js'
import appCss from '../bot-view/chat.css'
import { HeaderPill } from '../header.js'
import { Overlays } from '../overlays.js'
import { ErrorToast, FEEDBACK_CSS } from '../feedback.js'
import { SHELL_CSS, CONVERSATION_CSS } from '../styles.js'
import { SIDEBAR_CSS } from '../sidebar.js'
import { BOT_SETTINGS_CSS } from '../bot-settings.js'
import { GROUP_SETTINGS_CSS } from '../group-settings.js'
import { TURN_ERROR_CSS } from '../turn-error.js'
import { MODEL_CSS } from '../model-menu.js'
import { FOLDER_CSS } from '../folder-menu.js'
import { AVATAR_LIBRARY_CSS } from '../avatar-library.js'
import { PROVIDERS_CSS } from '../providers-page.js'
import { SECRET_CSS } from '../secret-card.js'
import { USAGE_CSS } from '../usage-page.js'
import { ABOUT_CSS } from '../about.js'
import { MEMBER_CSS } from '../member-status.js'
import { USER_MESSAGE_CSS } from '../user-message.js'
import { BROWSER_CSS } from '../browser-pane.js'
import { WIDGET_CSS } from '../widget-cell.js'
import { HANDOFF_CSS } from '../handoff-card.js'
import { SIDE_CSS } from '../side-chat.js'
import { allThemes, themeCss, layoutOf, widthOf, flatWidthOf } from '../themes.js'
import { installLocale } from '../i18n.js'
import { createLocale } from '../bot-view/locale.js'
import { watchDeletedSubjects } from './lifecycle.js'
import { rememberConversation } from './navigation.js'
import { attachAgentActions } from './agent-actions.js'
import { ReviewDialog, TaskAttention, TASK_CSS, LEDGER_CSS } from './tasks.jsx'
import { TeamOverview, OVERVIEW_CSS } from './overview.jsx'
import { ARTIFACT_CSS } from './artifacts.jsx'
import { BROWSER_WORKSPACE_CSS } from './browser.jsx'
import { TeamHeader, TEAM_HEADER_CSS, COMPACT_HEADER_CSS } from './header.jsx'
import { GroupChat } from './group-chat.jsx'
import { NativeQuestion } from './native-question.jsx'
import { SessionPermissions, PERMISSION_CSS } from './permissions.jsx'
import { TODO_CSS, TASK_PROGRESS_CSS } from './todos.jsx'
import { TODO_SCHEDULE_CSS } from './todo-schedules.jsx'
import { ConversationTaskPanel, TASK_PANEL_CSS } from './task-panel.jsx'
import { WechatLinks, WECHAT_LINKS_CSS } from './wechat-links.jsx'
import { SessionQueue, SESSION_QUEUE_CSS } from './session-queue.jsx'
import { Delivery, DELIVERY_CSS } from './delivery.jsx'
import { deliveries } from './delivery.js'
import { currentPart } from '../text.js'
import { mountScene, sceneRoot, scopeCss } from './dom.js'

const STYLES = TASK_PROGRESS_CSS + TURN_ERROR_CSS + SHELL_CSS + CONVERSATION_CSS + SIDEBAR_CSS + BOT_SETTINGS_CSS + GROUP_SETTINGS_CSS + MODEL_CSS + FOLDER_CSS + AVATAR_LIBRARY_CSS + PROVIDERS_CSS + SECRET_CSS + USAGE_CSS + FEEDBACK_CSS + ABOUT_CSS + MEMBER_CSS + USER_MESSAGE_CSS + BROWSER_CSS + WIDGET_CSS + HANDOFF_CSS + SIDE_CSS + appCss

function TeamView({ ctx, requests, teamState, useSessionStatus, projectBoard, viewport }) {
  const team = useMemo(() => { const value = createTeam(teamState); value.actions.schedules = undefined; value.actions.composeGoal = undefined; attachAgentActions(value, ctx); return value }, [ctx, teamState])
  useEffect(() => {
    const stopWatching = watchDeletedSubjects(team)
    const stopRemembering = rememberConversation(team)
    const stop = team.start()
    return () => { stopWatching(); stopRemembering(); stop() }
  }, [team])
  const { hooks, actions } = team
  actions.sessionPermission = ctx.sessions.retain ? sessionId => <SessionPermissions key={sessionId} ctx={ctx} sessionId={sessionId} /> : undefined
  const board = useSyncExternalStore(projectBoard.subscribe, projectBoard.getSnapshot)
  const [boardOpen, setBoardOpen] = useState(false)
  const [taskId, setTaskId] = useState()
  const [review, setReview] = useState(null)
  actions.openReview = (task, isTodo) => setReview({ task, isTodo })
  const openBoardTask = board?.Drawer ? setBoardOpen : undefined
  actions.TaskPanel = useMemo(() => function TaskPanel({ sessionId, mode, navigation }) {
    const roster = hooks.useRoster(value => value)
    const bot = roster.byId[sessionId]
    const room = roster.roomsById[sessionId]
    const owner = room ?? bot
    return <ConversationTaskPanel navigation={navigation} team={team} ctx={ctx} sessionId={sessionId} owner={owner} group={Boolean(room)} taskId={mode === 'source' ? taskId : undefined} mode={mode} openBoardTask={openBoardTask} />
  }, [team, ctx, hooks, taskId, openBoardTask])
  actions.WechatLinks = useMemo(() => function Links(props) { return <WechatLinks {...props} editable={!team.roster.getSnapshot().readOnly} /> }, [team])
  actions.Queue = useMemo(() => function Queue({ sessionId }) {
    const roster = useSyncExternalStore(team.roster.subscribe, team.roster.getSnapshot)
    const owner = roster.byId[sessionId] ?? roster.roomsById[sessionId]
    const part = owner ? currentPart(owner) : sessionId
    return ctx.sessions.retain ? <SessionQueue key={part} ctx={ctx} sessionId={part} editable={!roster.readOnly} /> : null
  }, [team, ctx])
  const shown = hooks.useShown(value => value)
  const roster = hooks.useRoster(value => value)
  const showingTask = hooks.useUi(ui => ui.details === shown && ui.tab === 'sourceTask' && ui.view === 'details')
  const items = useMemo(() => deliveries(roster), [roster])
  const openDelivery = ({ target, focus }, reviewResult = false) => {
    if (focus.boardLink && openBoardTask && (focus.status === 'review' || (focus.decision && focus.status !== 'paused'))) {
      openBoardTask(focus.boardLink)
      return
    }
    if (reviewResult && focus.status === 'review' && !focus.boardLink && !roster.readOnly) {
      actions.openReview(focus, roster.todos?.some(todo => todo.id === focus.id) ?? false)
      return
    }
    const bot = roster.byId[target]
    if (target !== shown && (!bot || currentPart(bot) !== shown)) actions.openSession(target)
    setTaskId(focus.id)
    actions.showDetails(bot ? currentPart(bot) : target, 'sourceTask')
  }
  const prefs = roster.prefs
  useEffect(() => {
    const root = sceneRoot()
    if (!root) return
    root.dataset.btMotion = prefs?.motion ?? 'normal'
    root.dataset.btLayout = layoutOf(prefs)
    root.style.setProperty('--bt-msg-w', String(widthOf(prefs) / 100))
    root.style.setProperty('--bt-flat-w', String(flatWidthOf(prefs) / 100))
  }, [prefs])
  useEffect(() => {
    if (!requests) return
    let stopped = false
    const show = async () => {
      const request = requests.getSnapshot()
      if (!request || document.hidden) return
      const id = typeof request === 'string' ? request : request.targetId
      await team.refresh().catch(() => {})
      if (stopped || requests.getSnapshot() !== request) return
      const { byId, roomsById } = team.roster.getSnapshot()
      const target = byId[id] ?? roomsById[id]
      if (target) {
        actions.openSession(id)
        if (typeof request !== 'string') {
          setBoardOpen(false)
          const snapshot = team.roster.getSnapshot()
          const todo = request.review && snapshot.todos?.find(item => item.id === request.taskId)
          const delivery = request.review && (todo || snapshot.tasks?.find(item => item.id === request.taskId))
          if (delivery?.status === 'review' && !delivery.boardLink && !snapshot.readOnly) {
            actions.openReview(delivery, Boolean(todo))
          } else {
            setTaskId(request.taskId)
            actions.showDetails(roomsById[id] ? id : currentPart(target), request.taskId ? 'sourceTask' : 'details')
          }
        }
      }
      requests.set(null)
    }
    const unsubscribe = requests.subscribe(show)
    document.addEventListener('visibilitychange', show)
    void show()
    return () => {
      stopped = true
      unsubscribe()
      document.removeEventListener('visibilitychange', show)
    }
  }, [team, requests])
  const OverviewPage = useMemo(() => function OverviewPage() { return <TeamOverview team={team} ctx={ctx} embedded /> }, [team, ctx])
  const hostSessions = useSyncExternalStore(ctx.sessions.list.subscribe, ctx.sessions.list.getSnapshot)
  const ownSessions = useSyncExternalStore(team.sessions.subscribe, team.sessions.getSnapshot)
  const sessionList = useMemo(() => {
    const byId = Object.fromEntries(Object.entries(hostSessions.byId).map(([id, row]) => [id, { ...row, retainedBy: {} }]))
    for (const [id, row] of Object.entries(ownSessions.byId)) byId[id] = { ...byId[id], retainedBy: {}, ...row }
    return { ...ownSessions, byId }
  }, [hostSessions, ownSessions])
  const views = { ...hooks, actions, TeamOverview: OverviewPage,
    useFrame: selector => selector({ viewport, sidebarWidth: 0, collapsedWidth: 0 }),
    useSessions: selector => selector(sessionList),
  }
  const themed = themeCss(allThemes()[prefs?.theme] ?? allThemes().deepseek, prefs?.accent)
  const owner = roster.roomsById[shown] ?? roster.byId[shown]
  return <>
    <style>{scopeCss(themed)}</style>
    <div className="dsb-frame mek-team-frame">
      <TeamHeader inbox={items.filter(item => item.attention)} openDelivery={item => openDelivery(item, true)} team={team} views={views} openProjectBoard={board?.Drawer && owner ? () => setBoardOpen(true) : undefined} />
      <main className="dsb-main dsb_centerCol" data-mek-session={shown}>
        {shown && <React.Fragment key={shown}><div className="dsb-head"><HeaderPill {...views} showTitle={false} sessionId={shown} useSession={team.sessionHook(shown)} /></div><Delivery sourceId={showingTask ? taskId : undefined} items={items.filter(item => item.target === owner?.id)} roster={roster} open={openDelivery} /><TaskAttention team={team} sessionId={shown} />{roster.roomsById[shown] ? <GroupChat sessionId={shown} team={team} /> : <Chat sessionId={shown} team={team}>{useSessionStatus && <NativeQuestion useSessionStatus={useSessionStatus} sessionId={shown} />}</Chat>}</React.Fragment>}
      </main>
      <Overlays {...views} embedded /><ErrorToast {...views} />
      {review && <ReviewDialog team={team} ctx={ctx} task={review.task} isTodo={review.isTodo} close={() => setReview(null)} />}
      {boardOpen && board?.Drawer && owner && <board.Drawer projectId={boardOpen.projectId} cardId={boardOpen.cardId} sessionId={currentPart(owner)} close={() => setBoardOpen(false)} />}
    </div>
  </>
}

export function NativeBot({ ctx, panelId, requests, teamState, useSessionStatus, projectBoard }) {
  const root = useRef(null)
  const [ready, setReady] = useState(false)
  const [viewport, setViewport] = useState(0)
  useLayoutEffect(() => teamState.start(ctx.layout.panelInfo, panelId), [ctx, panelId, teamState])
  useLayoutEffect(() => {
    const release = mountScene(root.current)
    // DSH can resize this pane without a window resize (sidebar or other panels).
    const measure = () => setViewport(root.current?.clientWidth ?? 0)
    const observer = new ResizeObserver(measure)
    observer.observe(root.current)
    measure()
    const locale = installLocale(createLocale(navigator.language))
    const dark = matchMedia('(prefers-color-scheme: dark)')
    const paint = () => root.current?.toggleAttribute('data-ds-dark-theme', dark.matches)
    paint(); dark.addEventListener('change', paint); setReady(true)
    return () => { observer.disconnect(); dark.removeEventListener('change', paint); locale(); release() }
  }, [])
  return <div ref={root} className="mek-bot-scene" style={{ width: '100%', height: '100%', minWidth: 0, minHeight: 0, position: 'relative', contain: 'layout paint', isolation: 'isolate', overflow: 'hidden' }}>
    <style>{scopeCss(STYLES + DELIVERY_CSS + TASK_CSS + LEDGER_CSS + ARTIFACT_CSS + OVERVIEW_CSS + BROWSER_WORKSPACE_CSS + TEAM_HEADER_CSS + COMPACT_HEADER_CSS + PERMISSION_CSS + TODO_CSS + TODO_SCHEDULE_CSS + TASK_PANEL_CSS + WECHAT_LINKS_CSS + SESSION_QUEUE_CSS)}</style>
    {ready && <TeamView ctx={ctx} requests={requests} teamState={teamState} useSessionStatus={useSessionStatus} projectBoard={projectBoard} viewport={viewport} />}
  </div>
}
