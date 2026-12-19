import React, { useEffect, useRef, useState } from 'react'
import { call } from '../api.js'
import { language } from '../i18n.js'
import { conversationTasks, isEnded, sourceTask } from './task-views.js'
import { TaskEditForm, ScheduleCard } from './todo-schedules.jsx'
import { TodoCard } from './todos.jsx'
import { TaskHeading, TaskBar, SHEET_CSS } from './task-sheet.jsx'
import { TaskCard, taskDraft } from './tasks.jsx'

const text = (en, zh) => language().startsWith('zh') ? zh : en

// Older closed tasks are deliberately absent from the live inbox. Read just the
// requested one, scoped to this Bot or group, and never insert it into the feed.
function HistoryTask({ taskId, target, roster, group, navigation, render }) {
  const [result, setResult] = useState(null)
  const [retry, reload] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    call('mek-task-detail', { taskId, target }, signal).then(task => {
      if (!signal.aborted) setResult({ task })
    }).catch(error => {
      if (!signal.aborted) setResult({ retryable: !['bot/not-found', 'bot/refused', 'bot/read-only'].includes(error.code) })
    })
    return () => controller.abort()
  }, [taskId, target, retry])
  const task = result?.task
  if (task?.id === taskId && isEnded(task)) {
    const entry = sourceTask(conversationTasks({ ...roster, tasks: [task] }, target), taskId, group)
    if (entry) return render(entry)
  }
  return <>
    <TaskBar {...navigation} />
    <p className="mek-sheet-editor" role="status">
      {!result ? text('Loading task details…', '正在加载任务详情…')
        : result.retryable ? <>{text('Could not load this task.', '任务详情加载失败。')} <button type="button" className="bt-soft"
            onClick={() => { setResult(null); reload(value => value + 1) }}>{text('Try again', '重试')}</button></>
          : text('This task is unavailable in this conversation.', '此任务在当前会话中不可用。')}
    </p>
  </>
}

function useConversationTasks(team, sessionId) {
  const roster = team.hooks.useRoster(value => value)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const sending = useRef(false)
  const view = conversationTasks(roster, sessionId)
  const mutate = async (endpoint, body, showInForm = false) => {
    if (sending.current) {
      if (showInForm) throw new Error(text('Another change is being saved.', '正在保存另一项改动。'))
      return
    }
    sending.current = true; setBusy(true); setError('')
    try {
      const result = await call(endpoint, body)
      await team.refresh()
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
    return mutate(`mek-todo-${action === 'retry' ? 'revise' : action}`, { ...values, id: task.id, revision: task.revision }, showInForm)
  }
  return { roster, view, busy, error, mutate, operation }
}

export function ConversationTaskPanel({ navigation, team, ctx, sessionId, owner, group, taskId, mode, openBoardTask }) {
  const { roster, view, busy, error, mutate, operation } = useConversationTasks(team, sessionId)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [editing, setEditing] = useState(null)
  const beginTask = async () => {
    const options = await mutate('mek-todo-projects', { target: view.target })
    if (options) setEditing(options)
  }
  const panel = useRef(null)
  useEffect(() => {
    if (!taskId) return
    const previousFocus = document.activeElement
    const frame = requestAnimationFrame(() => {
      // Do not steal focus from a control opened before the first paint.
      if (document.activeElement !== previousFocus && document.activeElement !== document.body) return
      const selector = `[data-task-id="${CSS.escape(taskId)}"],[data-todo-id="${CSS.escape(taskId)}"]`
      const row = panel.current?.querySelector(selector)
      const title = row?.querySelector('.mek-sheet-intro h2,summary')
      title?.focus({ preventScroll: true })
      if (row?.hasAttribute('data-task-id')) panel.current.parentElement.scrollTop = 0
      else row?.scrollIntoView?.({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [taskId])
  const parallel = roster.boards?.[view.target]?.parallel ?? 0
  const pending = view.todos.filter(item => item.boardCard && !item.startRequested && !item.workId && !isEnded(item) && (item.roomId ?? item.botId) === view.target)
  const held = pending.filter(item => item.autoHold || item.paused).length
  const eligible = pending.filter(item => !item.autoHold && !item.paused && item.ready && item.status === 'pending')
  const workers = group ? (owner?.members ?? []).map(id => roster.byId[id]).filter(Boolean) : []
  const plan = existing => <TaskEditForm key={existing?.id ?? view.target}
    draft={taskDraft(team, 'plan', view.target, existing?.id, existing?.revision, existing ? undefined : editing?.bound)}
    existing={existing} options={existing ? undefined : editing} target={view.target} workers={workers}
    defaultWorker={group ? owner?.admin : owner?.id} busy={busy}
    predecessors={view.todos.filter(task => !task.parentId && task.id !== existing?.id && (group ? task.roomId === view.target : task.botId === view.target))}
    save={mutate} close={() => setEditing(null)} />
  const render = entry => {
    const task = entry.record
    const editable = entry.kind === 'todo' && !roster.readOnly && !task.managedPlan && !task.startRequested && !task.decision && !isEnded(task)
    const sheet = options => <TaskHeading {...options} team={team} navigation={navigation} roster={roster}
      edit={editable ? () => setEditing(task.id) : undefined} />
    return <div key={taskId} data-task-id={task.id}>
      {entry.kind === 'legacy' ? <TaskCard task={task} roster={roster} team={team} ctx={ctx} sheet={sheet} initiallyOpen />
        : editable && editing === task.id ? <><TaskBar {...navigation} editing /><div className="mek-sheet-editor">{plan(task)}</div></>
          : <TodoCard team={team} task={task} tasks={view.todos} roster={roster} busy={busy} operation={operation}
            ctx={ctx} openBoardTask={openBoardTask} onBoard focusTaskId={taskId} sheet={sheet} initiallyOpen />}
    </div>
  }
  if (mode === 'source') {
    const entry = sourceTask(view, taskId, group)
    const missing = taskId && (group ? roster.roomsById[view.target] : roster.byId[view.target]) &&
      !roster.tasks?.some(task => task.id === taskId) && !roster.todos?.some(task => task.id === taskId || task.executionId === taskId)
    return <section ref={panel} className="mek-task-panel" aria-label={text('Task details', '任务详情')}>
      {error && <p role="alert">{error}</p>}
      {entry ? render(entry) : missing
        ? <HistoryTask key={JSON.stringify([view.target, taskId])} taskId={taskId} target={view.target} roster={roster} group={group} navigation={navigation} render={render} />
        : <><TaskBar {...navigation} /><p className="mek-sheet-editor" role="status">{text('This task is unavailable in this conversation.', '此任务在当前会话中不可用。')}</p></>}
    </section>
  }
  return <section ref={panel} className="mek-task-panel" aria-label={text('Conversation execution settings', '会话执行设置')}>
    {error && <p role="alert">{error}</p>}
    {!roster.readOnly && <>
      {!openBoardTask && (editing?.projects ? plan() : <button type="button" className="bt-soft" disabled={busy} onClick={beginTask}>{text('New task', '新建任务')}</button>)}
      <details className="mek-task-auto" onToggle={event => setSettingsOpen(event.currentTarget.open)}>
        <summary>{parallel > 0 ? text('Automatic dispatch is on', '自动派工已开启') : text('Automatic dispatch', '自动派工')}</summary>
        {settingsOpen && <form key={parallel} className="mek-plan-form" onSubmit={event => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          void mutate('mek-board-settings', { target: view.target, parallel: data.has('auto') ? Number(data.get('parallel')) : 0 })
        }}>
          <p>{text(`Ready to queue: ${eligible.length} · Manual or paused: ${held} · Waiting: ${pending.length - held - eligible.length}`, `可排队 ${eligible.length} · 手动或暂停 ${held} · 等待条件 ${pending.length - held - eligible.length}`)}</p>
          {eligible.length > 0 && <small>{[...new Set(eligible.map(item => roster.byId[item.worker ?? item.coordinator]?.name).filter(Boolean))].join('、')}</small>}
          <small>{text('Turning this off stops automatic starts in this conversation. Running and explicitly requested tasks continue.', '关闭后停止本会话的自动派工。已运行和明确要求开始的任务仍会继续。')}</small>
          <label className="mek-board-hold"><input type="checkbox" name="auto" defaultChecked={parallel > 0} />
            {text('Start ready conversation tasks automatically', '自动开始符合条件的会话任务')}</label>
          <label>{text('Concurrent tasks', '同时执行数')}<input type="number" name="parallel" min={1} max={20} defaultValue={parallel || 5} required /></label>
          <button type="submit" className="bt-soft" disabled={busy}>{text('Save settings', '保存设置')}</button>
        </form>}
      </details>
    </>}
    {roster.readOnly && parallel > 0 && <p>{text('Automatic dispatch is on', '自动派工已开启')} · {parallel}</p>}
    {view.plans.filter(entry => entry.kind === 'schedule').map(entry =>
      <ScheduleCard key={entry.key} rule={entry.record} busy={busy || roster.readOnly} mutate={mutate} />)}
  </section>
}

const TASK_REVIEW_CSS = `
.mek-task-drawer .mek-task-panel{font-size:14px;line-height:1.55}
.mek-task-panel .mek-todo-title small,.mek-task-panel .mek-task-meta,.mek-task-panel .mek-stage-progress small{display:block;font-size:12px;font-weight:400;color:var(--bt-ink-2)}
.mek-task-panel .mek-todo-title small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mek-task-panel .mek-todo-title,.mek-task-panel .mek-task-title{max-height:7em;overflow:auto}
.mek-task-panel .mek-todo-content{padding:0 12px 12px}
.mek-task-panel .mek-todo-content .mek-todo-child{margin:10px 0}
.mek-task-panel .mek-task-report{margin:14px 0 8px}
.mek-task-report p{margin:4px 0 12px}
.mek-task-panel .mek-task-criteria{margin:0}
.mek-task-panel :is(.mek-task-body,.mek-todo-content) :is(.mek-task-execution,.mek-task-criteria,.mek-board-attempts,.mek-task-options)>summary{display:list-item;padding:8px 0;color:var(--bt-ink-2);font-size:13px}
.mek-task-panel .mek-todo-content > .mek-todo-actions{margin-top:12px}
.mek-task-panel :is(button,summary),.mek-task-review-check,.mek-task-options summary{min-height:36px;box-sizing:border-box;cursor:pointer}
.mek-task-panel button,.mek-task-options button{font:inherit;color:inherit}
.mek-task-panel .mek-todo-actions button[data-primary],.mek-task-panel .mek-plan-actions button[type=submit]{background:var(--bt-accent);border-color:var(--bt-accent);color:var(--bt-accent-ink);font-weight:600}
.mek-task-panel button:disabled,.mek-task-options button:disabled{opacity:.55;cursor:default}
.mek-task-options{flex:1 0 100%;min-width:0}
.mek-task-options summary{padding:8px 0;color:var(--bt-ink-2);font-size:13px}
.mek-task-options>button,.mek-task-options .mek-cancel-confirm button[data-danger],.mek-task-panel [role=alert]{color:var(--bt-danger)}
.mek-task-options .mek-cancel-confirm button[data-danger]{border-color:currentColor}
.mek-cancel-confirm{border-inline-start:3px solid var(--bt-danger);padding:4px 10px;overflow-wrap:anywhere}
.mek-cancel-confirm p{margin:6px 0 10px}
.mek-task-panel [data-task-id]:has(.mek-cancel-confirm) .mek-todo-actions:not(.mek-cancel-confirm > *) > button,.mek-task-panel [data-task-id]:has(.mek-cancel-confirm,.mek-task-review) > .bt-soft{display:none}
.mek-task-review{display:grid;gap:12px;min-width:0;padding:12px 0 0;overflow-wrap:anywhere}
.mek-task-review>label{display:grid;gap:6px;min-width:0}
.mek-task-review>label.mek-task-review-check{display:flex;align-items:center;gap:8px}
.mek-task-review-check input{margin:0;min-width:18px;height:18px;accent-color:var(--bt-accent)}
.mek-task-review textarea{width:100%;box-sizing:border-box;resize:vertical;border:1px solid var(--bt-line);border-radius:8px;background:var(--bt-hover);color:var(--bt-ink);font:inherit;padding:8px}
.mek-task-review textarea:focus-visible{outline:2px solid var(--bt-accent);outline-offset:1px}
.mek-review-footer{position:sticky;bottom:0;background:var(--bt-main);border-top:1px solid var(--bt-line);padding:10px 0}
.mek-review-dialog{position:fixed;inset:0;margin:auto;width:min(520px,calc(100vw - 24px));max-width:none;max-height:min(760px,90dvh);padding:0;border:1px solid var(--bt-line-2);border-radius:18px;color:var(--bt-ink);background:var(--bt-card);box-shadow:var(--bt-glass-shadow);font:14px/1.6 var(--bt-font);overflow:auto;overflow-wrap:anywhere;overscroll-behavior:contain}
.mek-review-dialog[open]{display:flex;flex-direction:column}
.mek-review-dialog::backdrop{background:color-mix(in srgb,var(--bt-user) 32%,transparent)}
.mek-review-dialog header{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:18px 20px 14px;border-bottom:1px solid var(--bt-line)}
.mek-review-dialog header>div{min-width:0;max-height:18dvh;overflow:auto}
.mek-review-dialog small{display:block;color:var(--bt-ink-2);font-size:13px}
.mek-review-dialog h2{margin:3px 0 0;font-size:18px;line-height:1.4;font-weight:600}
.mek-review-dialog button{font:inherit;cursor:pointer;min-height:44px;color:inherit;border-radius:10px;border:1px solid var(--bt-line-2);background:transparent;padding:8px 18px}
.mek-review-dialog button:disabled{opacity:.55;cursor:default}
.mek-review-dialog button:enabled:hover{background:var(--bt-hover)}
.mek-review-dialog button:focus-visible,.mek-review-dialog :is(select,textarea):focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}
.mek-review-dialog header button{flex:none;width:44px;margin:-6px -8px 0 0;padding:0;border:0;font-size:24px;color:var(--bt-ink-2)}
.mek-review-body{overflow:auto;overscroll-behavior:contain;min-height:48px;padding:16px 20px}
.mek-review-body section+section{border-top:1px solid var(--bt-line);margin-top:14px;padding-top:14px}
.mek-review-body p{white-space:pre-wrap;margin:6px 0 0}
.mek-review-body ol{margin:6px 0 0;padding-inline-start:22px}
.mek-review-evidence{color:var(--bt-ink-2)}
.mek-review-dialog footer{flex:none;padding:14px 20px 18px;border-top:1px solid var(--bt-line)}
.mek-review-dialog footer>div{display:flex;justify-content:flex-end;gap:10px}
.mek-review-dialog footer button{min-width:92px}
.mek-review-dialog footer button[data-primary]{background:var(--bt-accent);border-color:var(--bt-accent);color:var(--bt-accent-ink);font-weight:600}
.mek-review-dialog footer button[data-primary]:enabled:hover{background:var(--bt-accent);filter:brightness(.96)}
.mek-review-dialog footer label{display:grid;gap:5px;margin-bottom:12px}
.mek-review-dialog footer :is(textarea,select){width:100%;min-width:0;box-sizing:border-box;border:1px solid var(--bt-line-2);border-radius:8px;background:var(--bt-main);color:inherit;font:inherit;padding:9px 10px;resize:vertical}
.mek-review-dialog [role=alert]{margin:0 0 12px;color:var(--bt-danger)}
@media(max-width:540px){
  .mek-review-dialog :is(header,footer,.mek-review-body){padding-inline:14px}
  .mek-review-dialog footer button{min-width:0;flex:1 0 auto;padding-inline:10px}
  .mek-review-dialog footer :is(textarea,select){font-size:16px}
}
.mek-review-footer .mek-todo-actions{justify-content:flex-end;gap:10px}
.mek-task-step>button{margin-top:4px;padding:4px 8px;border:1px solid var(--bt-line);border-radius:6px;background:var(--bt-hover);color:var(--bt-ink);font:inherit;cursor:pointer}
@media(max-width:640px),(pointer:coarse){
  .mek-task-panel :is(button,summary),.mek-task-review-check,.mek-task-options summary{min-height:44px;min-width:44px}
  .mek-task-panel :is(textarea,select,input:not([type=checkbox])){font-size:16px;min-height:44px}
  .mek-task-panel .mek-todo-content{padding:0 10px 10px}
  .mek-review-footer .mek-todo-actions button{flex:1 0 auto}
}
`

export const TASK_PANEL_CSS = `.mek-task-drawer{min-width:0}.mek-task-panel{min-width:0;font-size:12px}.mek-task-panel :is(.mek-todo,.mek-task){min-width:0;max-width:100%;box-sizing:border-box;margin:0;border-radius:12px}.mek-task-panel :is(.mek-todo,.mek-task)>summary{padding:12px;align-items:flex-start;gap:8px}.mek-task-panel .mek-task>summary>.mek-task-title{flex:1 1 0%;min-width:0;white-space:normal;overflow-wrap:anywhere}.mek-task-panel :is(.mek-todo,.mek-task)>summary>span:last-child{flex:none;font-size:11px;color:var(--bt-ink-2);white-space:nowrap}.mek-inbox-entry{position:relative;min-width:0}.mek-inbox-entry[data-unread]::before{content:'';position:absolute;top:18px;left:3px;width:5px;height:5px;border-radius:50%;background:var(--bt-danger,#e02135);z-index:1}.mek-task-attention{flex:none;max-height:28vh;overflow:auto;padding:8px 16px 0;font-size:12px}.mek-task-empty{color:var(--bt-ink-3);padding:16px 0}.bt-panel-view>.bt-tabs{flex:none;min-height:28px;flex-wrap:nowrap;margin:8px 16px 0}.bt-panel-view>.bt-drawer-top{flex:none}.bt-drawer-body>.bt-drawer-id{flex:none;padding:4px 0 8px}.bt-tabs .bt-tab{display:inline-flex;align-items:center;gap:5px}.bt-tabs .bt-tab:focus-visible,.mek-task-panel button:focus-visible,.mek-task-panel summary:focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}.mek-tab-dot,.mek-nav-unread{display:inline-block;flex:none;width:6px;height:6px;border-radius:50%;background:var(--bt-danger,#e02135)}.mek-team-tools .bt-round{position:relative}.mek-team-tools .mek-tab-dot{position:absolute;top:2px;right:2px}` + TASK_REVIEW_CSS + SHEET_CSS
