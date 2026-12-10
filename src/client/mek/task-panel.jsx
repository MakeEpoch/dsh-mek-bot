import React, { useEffect, useRef, useState } from 'react'
import { call } from '../api.js'
import { language } from '../i18n.js'
import { conversationTasks, isEnded } from './task-views.js'
import { TaskEditForm, ScheduleCard } from './todo-schedules.jsx'
import { TodoCard } from './todos.jsx'
import { TaskCard } from './tasks.jsx'

const text = (en, zh) => language().startsWith('zh') ? zh : en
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
    const evidence = [values.evidence, ...(values.checks ?? []).map(check => `${check.criterion}\n${check.evidence}`)].filter(Boolean).join('\n\n')
    return mutate(`mek-todo-${action === 'retry' ? 'revise' : action}`, { ...values, ...(evidence ? { evidence } : {}), id: task.id, revision: task.revision }, showInForm)
  }
  return { roster, view, busy, error, mutate, operation }
}

export function ConversationTaskPanel({ team, ctx, sessionId, owner, group, taskId, mode }) {
  const { roster, view, busy, error, mutate, operation } = useConversationTasks(team, sessionId)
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
  const plan = existing => <TaskEditForm existing={existing} target={view.target} workers={workers}
    defaultWorker={group ? owner?.admin : owner?.id} busy={busy}
    predecessors={view.todos.filter(task => !task.parentId && task.id !== existing?.id && (group ? task.roomId === view.target : task.botId === view.target))}
    save={mutate} close={() => setEditing(null)} />
  const entries = [...view.tasks, ...view.plans].filter(entry => {
    if (entry.kind === 'todo') return group ? entry.record.roomId === view.target : !entry.record.roomId && entry.record.botId === view.target
    if (entry.kind === 'legacy' && !group) return !entry.originGroup && !entry.record.roomIds?.length
    return entry.kind !== 'schedule'
  })
  const render = entry => (
    <div data-task-id={entry.record.id}>
      {entry.kind === 'legacy' ? <TaskCard task={entry.record} roster={roster} team={team} ctx={ctx} compact initiallyOpen={taskId === entry.record.id} />
          : editing === entry.record.id ? plan(entry.record) : <>
            <TodoCard task={entry.record} tasks={view.todos} roster={roster} busy={busy} operation={operation} ctx={ctx} onBoard focusTaskId={taskId}
              initiallyOpen={taskId === entry.record.id || entry.related.some(task => task.id === taskId)} />
            {!roster.readOnly && !entry.record.startRequested && !isEnded(entry.record) && <button type="button" className="bt-soft"
              onClick={() => setEditing(entry.record.id)}>{text('Edit task', '编辑任务')}</button>}
          </>}
    </div>
  )
  const selected = entry => entry.record.id === taskId || entry.related.some(task => task.id === taskId)
  if (mode === 'source') {
    const entry = entries.find(selected)
    return <section ref={panel} className="mek-task-panel" aria-label={text('Task details', '任务详情')}>
      {error && <p role="alert">{error}</p>}
      {entry ? render(entry) : <p role="status">{text('This task is unavailable in this conversation.', '此任务在当前会话中不可用。')}</p>}
    </section>
  }
  return <section ref={panel} className="mek-task-panel" aria-label={text('Conversation execution settings', '会话执行设置')}>
    {error && <p role="alert">{error}</p>}
    {!roster.readOnly && <>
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
    </>}
    {roster.readOnly && parallel > 0 && <p>{text('Automatic dispatch is on', '自动派工已开启')} · {parallel}</p>}
    {view.plans.filter(entry => entry.kind === 'schedule').map(entry =>
      <ScheduleCard key={entry.key} rule={entry.record} busy={busy || roster.readOnly} mutate={mutate} />)}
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
