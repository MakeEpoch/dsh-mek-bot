import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { call } from '../api.js'
import { language } from '../i18n.js'
import { currentPart } from '../text.js'
import { conversationTasks, isEnded, taskFingerprint } from './task-views.js'
import { PlanForm, ScheduleCard } from './todo-schedules.jsx'
import { TodoCard } from './todos.jsx'
import { TaskCard } from './tasks.jsx'
import { TimelineHistory } from './timeline-history.jsx'

const text = (en, zh) => language().startsWith('zh') ? zh : en
export function SeenEntry({ entry, inbox, children }) {
  const ref = useRef(null)
  const fingerprint = taskFingerprint(entry)
  useEffect(() => {
    const node = ref.current
    if (!node || !inbox || typeof IntersectionObserver !== 'function') return
    let visible = false
    const read = () => { if (visible && document.visibilityState === 'visible') inbox.acknowledge(entry) }
    const observer = new IntersectionObserver(records => {
      visible = records.some(record => record.isIntersecting && record.intersectionRatio >= .1)
      read()
    }, { root: node.closest('.bt-drawer-body'), threshold: .1 })
    observer.observe(node)
    document.addEventListener('visibilitychange', read)
    return () => { observer.disconnect(); document.removeEventListener('visibilitychange', read) }
  }, [entry.key, fingerprint, inbox])
  return <div ref={ref} className="mek-inbox-entry" data-inbox-key={entry.key} data-unread={inbox?.unread(entry) || undefined}>{children}</div>
}
export function useConversationTasks(team, sessionId) {
  const roster = team.hooks.useRoster(value => value)
  const inbox = team.taskInbox
  useSyncExternalStore(inbox.subscribe, inbox.getSnapshot)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const sending = useRef(false)
  const view = conversationTasks(roster, sessionId)
  const acknowledge = id => {
    const next = conversationTasks(team.roster.getSnapshot(), sessionId)
    for (const entry of [...next.plans, ...next.tasks]) if (entry.record.id === id) inbox.acknowledge(entry)
  }
  const mutate = async (endpoint, body, showInForm = false) => {
    if (sending.current) {
      if (showInForm) throw new Error(text('Another change is being saved.', '正在保存另一项改动。'))
      return
    }
    sending.current = true; setBusy(true); setError('')
    try {
      const result = await call(endpoint, body)
      await team.refresh()
      acknowledge(result?.id ?? body.id ?? body.taskId)
      return result
    } catch (failure) { if (showInForm) throw failure; setError(failure.message) }
    finally { sending.current = false; setBusy(false) }
  }
  const operation = async (task, action, values = {}, showInForm = false) => {
    if (action === 'report') {
      const parent = view.todos.find(item => item.id === task.rootId) ?? task
      const root = roster.tasks?.find(item => item.id === parent.executionId)
      if (!root) throw new Error(text('Refresh the task and try again.', '请刷新任务后再试。'))
      return mutate('task-review', { ...values, action, taskId: root.id, updatedAt: root.updatedAt, workId: task.assignment.id, resultAt: task.assignment.resultAt }, showInForm)
    }
    const evidence = [values.evidence, ...(values.checks ?? []).map(check => `${check.criterion}\n${check.evidence}`)].filter(Boolean).join('\n\n')
    return mutate(`mek-todo-${action === 'retry' ? 'revise' : action}`, { ...values, ...(evidence ? { evidence } : {}), id: task.id, revision: task.revision }, showInForm)
  }
  return { roster, inbox, view, busy, error, acknowledge, mutate, operation }
}

function SavedTrees({ timeline, owner, group, ctx }) {
  const { cards, loading, unavailable, retry } = timeline.useCards([currentPart(owner), ...((group ? owner.ownParts : owner.parts) ?? [])])
  const [reports, setReports] = useState('')
  const [failure, setFailure] = useState('')
  const archives = useSyncExternalStore(timeline.subscribeArchives, timeline.getArchives)
  const open = async (card, archived) => {
    setFailure('')
    try {
      if (archived) await ctx.uiWorkspace.unarchiveSession(card.sessionId)
      timeline.openTimeline(card.sessionId)
    } catch (error) { setFailure(error.message) }
  }
  return <>
    {loading && <p role="status">{text('Loading task trees…', '正在加载任务树…')}</p>}
    {unavailable > 0 && <p role="status">{text('Some conversation parts are unavailable.', '部分会话段暂时无法读取。')} <button type="button" className="bt-soft" onClick={retry}>{text('Try again', '重试')}</button></p>}
    {failure && <p role="alert">{failure}</p>}
    {cards.map(card => {
      const archived = archives?.includes(card.sessionId)
      return <details key={card.id}>
        <summary>{card.title}</summary>
        <button type="button" className="bt-soft" onClick={() => void open(card, archived)}>
          {archived ? text('Restore part and open Timeline in DSH', '恢复会话段并在 DSH 打开时间线') : text('Open Timeline in DSH', '在 DSH 中打开时间线')}
        </button>
        {card.reportCount > 0 && <button type="button" className="bt-soft" aria-pressed={reports === card.id}
          onClick={() => setReports(reports === card.id ? '' : card.id)}>{reports === card.id ? text('Show task tree', '查看任务树') : text('Show reports', '查看报告')}</button>}
        <TimelineHistory card={card} reports={reports === card.id} />
      </details>
    })}
  </>
}

export function ConversationTaskPanel({ team, ctx, sessionId, owner, group, timeline, taskId, mode }) {
  const { roster, view, inbox, busy, error, acknowledge, mutate, operation } = useConversationTasks(team, sessionId)
  const [limit, setLimit] = useState(12)
  const [endedOpen, setEndedOpen] = useState(false)
  const [treesOpen, setTreesOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [editing, setEditing] = useState(null)
  const panel = useRef(null)
  useEffect(() => {
    if (!taskId) return
    const frame = requestAnimationFrame(() => {
      const selector = `[data-task-id="${CSS.escape(taskId)}"],[data-todo-id="${CSS.escape(taskId)}"]`
      const row = panel.current?.querySelector(selector)
      row?.querySelector('summary')?.focus({ preventScroll: true })
      row?.scrollIntoView?.({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [taskId])
  const parallel = roster.boards?.[view.target]?.parallel ?? 0
  const workers = group ? (owner?.members ?? []).map(id => roster.byId[id]).filter(Boolean) : []
  const plan = existing => <PlanForm board scheduleOnly={mode === 'settings'} existing={existing} target={view.target} workers={workers}
    defaultWorker={group ? owner?.admin : owner?.id} available={roster.todoSchedules?.available} busy={busy}
    predecessors={view.todos.filter(task => !task.parentId && task.id !== existing?.id && (group ? task.roomId === view.target : task.botId === view.target))}
    save={mutate} close={() => setEditing(null)} />
  const entries = [...view.tasks, ...view.plans].filter(entry => {
    if (entry.kind === 'todo') return group ? entry.record.roomId === view.target : !entry.record.roomId && entry.record.botId === view.target
    if (entry.kind === 'legacy' && !group) return !entry.originGroup && !entry.record.roomIds?.length
    return true
  })
  const active = entries.filter(entry => !isEnded(entry.record))
  const ended = entries.filter(entry => isEnded(entry.record))
  const render = entry => <SeenEntry key={entry.key} entry={entry} inbox={inbox}>
    <div data-task-id={entry.record.id}>
      {entry.kind === 'schedule' ? <ScheduleCard rule={entry.record} busy={busy} mutate={mutate} initiallyOpen={taskId === entry.record.id} />
        : entry.kind === 'legacy' ? <TaskCard task={entry.record} roster={roster} team={team} ctx={ctx} compact onChanged={acknowledge} initiallyOpen={taskId === entry.record.id} />
          : editing === entry.record.id ? plan(entry.record) : <>
            <TodoCard task={entry.record} tasks={view.todos} roster={roster} busy={busy} operation={operation} ctx={ctx} onBoard focusTaskId={taskId}
              initiallyOpen={taskId === entry.record.id || entry.related.some(task => task.id === taskId)} />
            {!roster.readOnly && !entry.record.startRequested && !isEnded(entry.record) && <button type="button" className="bt-soft"
              onClick={() => setEditing(entry.record.id)}>{text('Edit task', '编辑任务')}</button>}
          </>}
    </div>
  </SeenEntry>
  const selected = entry => entry.record.id === taskId || entry.related.some(task => task.id === taskId)
  if (mode === 'source') {
    const entry = entries.find(selected)
    return <section ref={panel} className="mek-task-panel" aria-label={text('Task details', '任务详情')}>
      {error && <p role="alert">{error}</p>}
      {entry ? render(entry) : <p role="status">{text('This task is unavailable in this conversation.', '此任务在当前会话中不可用。')}</p>}
    </section>
  }
  const visible = active.filter((entry, index) => index < limit || selected(entry))
  return <section ref={panel} className="mek-task-panel" aria-label={text('Conversation tasks', '会话任务')}>
    {error && <p role="alert">{error}</p>}
    {!roster.readOnly && <>
      {(mode !== 'settings' || roster.todoSchedules?.available) && <button type="button" className="bt-soft" aria-expanded={editing === 'new'} onClick={() => setEditing(editing === 'new' ? null : 'new')}>
        {mode === 'settings' ? text('Add schedule', '新增定时') : text('Add task or schedule', '新增任务或定时')}
      </button>}
      <details className="mek-task-auto" onToggle={event => setSettingsOpen(event.currentTarget.open)}>
        <summary>{parallel > 0 ? text('Automatic dispatch is on', '自动派工已开启') : text('Automatic dispatch', '自动派工')}</summary>
        {settingsOpen && <form key={parallel} className="mek-plan-form" onSubmit={event => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          void mutate('mek-board-settings', { target: view.target, parallel: data.has('auto') ? Number(data.get('parallel')) : 0 })
        }}>
          <label className="mek-board-hold"><input type="checkbox" name="auto" defaultChecked={parallel > 0} />
            {text('Start ready conversation tasks automatically', '自动开始符合条件的会话任务')}</label>
          <label>{text('Concurrent tasks', '同时执行数')}<input type="number" name="parallel" min={1} max={20} defaultValue={parallel || 5} required /></label>
          <button type="submit" className="bt-soft" disabled={busy}>{text('Save settings', '保存设置')}</button>
        </form>}
      </details>
      {editing === 'new' && plan()}
    </>}
    {roster.readOnly && parallel > 0 && <p>{text('Automatic dispatch is on', '自动派工已开启')} · {parallel}</p>}
    {mode === 'settings' ? entries.filter(entry => entry.kind === 'schedule').map(render) : <>
    {!entries.length && <p className="mek-task-empty">{text('No tasks in this conversation.', '本会话暂无任务。')}</p>}
    <div className="mek-plan-list">{visible.map(render)}</div>
    {active.length > visible.length && <button type="button" data-more-tasks="" className="bt-soft" onClick={() => setLimit(limit + 12)}>{text('Show more', '显示更多')}</button>}
    {ended.length > 0 && <details className="mek-ended-tasks" open={endedOpen || ended.some(selected)}
      onToggle={event => setEndedOpen(event.currentTarget.open)}><summary>{text('Ended', '已结束')}</summary><div>{(endedOpen || ended.some(selected)) && ended.map(render)}</div></details>}
    {timeline && owner && <details className="mek-ended-tasks" onToggle={event => setTreesOpen(event.currentTarget.open)}>
      <summary>{text('Saved task trees', '历史任务树')}</summary>
      {treesOpen && <SavedTrees timeline={timeline} owner={owner} group={group} ctx={ctx} />}
    </details>}
    </>}
  </section>
}

const TASK_REVIEW_CSS = `
.mek-task-review{display:grid;gap:10px;min-width:0;padding:10px 0}
.mek-task-review>label{display:grid;gap:4px;min-width:0;overflow-wrap:anywhere}
.mek-task-review>label.mek-task-review-check{display:flex;align-items:center;gap:6px}
.mek-task-review textarea{width:100%;box-sizing:border-box;resize:vertical;border:1px solid var(--bt-line);border-radius:8px;background:var(--bt-hover);color:var(--bt-ink);font:inherit;padding:6px}
.mek-task-step>button{margin-top:4px;padding:4px 8px;border:1px solid var(--bt-line);border-radius:6px;background:var(--bt-hover);color:var(--bt-ink);font:inherit;cursor:pointer}
`

export const TASK_PANEL_CSS = `.mek-task-drawer{min-width:0}.mek-task-panel{min-width:0;font-size:12px}.mek-task-panel :is(.mek-todo,.mek-task){min-width:0;max-width:100%;box-sizing:border-box;margin:0;border-radius:12px}.mek-task-panel :is(.mek-todo,.mek-task)>summary{padding:12px;align-items:flex-start;gap:8px}.mek-task-panel .mek-task>summary>.mek-task-title{flex:1 1 0%;min-width:0;white-space:normal;overflow-wrap:anywhere}.mek-task-panel :is(.mek-todo,.mek-task)>summary>span:last-child{flex:none;font-size:11px;color:var(--bt-ink-2);white-space:nowrap}.mek-inbox-entry{position:relative;min-width:0}.mek-inbox-entry[data-unread]::before{content:'';position:absolute;top:18px;left:3px;width:5px;height:5px;border-radius:50%;background:var(--bt-danger,#e02135);z-index:1}.mek-task-attention{flex:none;max-height:28vh;overflow:auto;padding:8px 16px 0;font-size:12px}.mek-task-empty{color:var(--bt-ink-3);padding:16px 0}.bt-panel-view>.bt-tabs{flex:none;min-height:28px;flex-wrap:nowrap;margin:8px 16px 0}.bt-panel-view>.bt-drawer-top{flex:none}.bt-drawer-body>.bt-drawer-id{flex:none;padding:4px 0 8px}.bt-tabs .bt-tab{display:inline-flex;align-items:center;gap:5px}.bt-tabs .bt-tab:focus-visible,.mek-task-panel button:focus-visible,.mek-task-panel summary:focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}.mek-tab-dot,.mek-nav-unread{display:inline-block;flex:none;width:6px;height:6px;border-radius:50%;background:var(--bt-danger,#e02135)}.mek-team-tools .bt-round{position:relative}.mek-team-tools .mek-tab-dot{position:absolute;top:2px;right:2px}` + TASK_REVIEW_CSS
