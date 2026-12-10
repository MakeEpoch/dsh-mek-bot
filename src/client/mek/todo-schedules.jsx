import React, { useRef, useState } from 'react'
import { language } from '../i18n.js'

const text = (en, zh) => language().startsWith('zh') ? zh : en
export function scheduleSummary(rule) {
  const when = rule.when ?? {}
  const time = when.kind === 'at' ? new Date(when.at).toLocaleString(undefined, { timeZone: 'Asia/Shanghai' })
    : `${when.kind === 'weekly' ? text('Weekly', '每周') : text('Daily', '每天')} ${when.time ?? ''}`
  const action = { reminder: text('Remind', '提醒'), todo: text('Create a to-do', '生成待办'), execute: text('Arrange work', '安排执行') }[rule.action]
  if (when.kind === 'rrule') return `${text('Custom recurrence', '自定义周期')} · ${action}`
  return `${time} · ${action} · ${text('Beijing time', '北京时间')}`
}
export function ScheduleCard({ rule, busy, mutate, initiallyOpen }) {
  return <details open={initiallyOpen} className="mek-todo mek-schedule-card" data-rule-id={rule.id}>
    <summary><span className="mek-todo-title">{rule.title}<small>{scheduleSummary(rule)}</small></span><span>{rule.state === 'unknown' ? text('Needs checking', '待核对') : rule.state === 'ended' ? text('Ended', '已结束') : rule.state === 'cancelled' ? text('Cancelled', '已取消') : rule.enabled ? text('Planned', '计划中') : text('Paused', '已暂停')}</span></summary>
    <div className="mek-todo-content">
      {rule.nextAt && <p>{text('Next: ', '下次：')}{new Date(rule.nextAt).toLocaleString(undefined, { timeZone: 'Asia/Shanghai' })}</p>}
      {rule.error && <p role="alert">{rule.error}</p>}
      {rule.instances?.slice(-3).map(instance => <small key={instance.id}>{new Date(instance.scheduledAt).toLocaleString(undefined, { timeZone: 'Asia/Shanghai' })} · {instance.reason ?? instance.status}{instance.notification === 'unknown' ? text(' · delivery needs checking', ' · 送达待核对') : ''}</small>)}
      {!['ended', 'cancelled'].includes(rule.state) && <button type="button" disabled={busy} onClick={() => void mutate(`mek-todo-schedule-${rule.enabled ? 'pause' : 'resume'}`, { id: rule.id, revision: rule.revision ?? 1, expectedUpdatedAt: rule.bindings?.[0]?.updatedAt ?? null })}>{rule.enabled ? text('Pause plan', '暂停计划') : text('Resume plan', '恢复计划')}</button>}
    </div>
  </details>
}

export function TaskEditForm({ target, busy, save, close, workers = [], predecessors = [], existing, defaultWorker }) {
  const [title, setTitle] = useState(existing?.title ?? '')
  const [instruction, setInstruction] = useState(existing?.instruction ?? '')
  const [worker, setWorker] = useState(existing?.worker ?? '')
  const [criteria, setCriteria] = useState(existing?.criteria?.join('\n') ?? '')
  const [reviewer, setReviewer] = useState(existing?.reviewer ?? 'user')
  const [manual, setManual] = useState(existing?.autoHold === true)
  const [attachments, setAttachments] = useState(existing?.attachments?.join('\n') ?? '')
  const [dependencies, setDependencies] = useState(() => existing?.dependencies ?? existing?.predecessors?.map(item => item.id) ?? [])
  const request = useRef(null), submitting = useRef(false)
  const field = setter => event => { setter(event.target.value); request.current = null }
  const submit = async event => {
    event.preventDefault()
    if (submitting.current) return
    submitting.current = true
    request.current ??= crypto.randomUUID()
    try {
      const result = await save('mek-todo-plan', {
        target, requestId: request.current, id: existing.id, revision: existing.revision,
        title: title.trim(), instruction: instruction.trim() || title.trim(), boardCard: true,
        ...(worker || defaultWorker ? { worker: worker || defaultWorker } : {}),
        criteria: criteria.split('\n').map(item => item.trim()).filter(Boolean),
        attachments: attachments.split('\n').map(item => item.trim()).filter(Boolean),
        dependencies, reviewer, autoHold: manual,
      })
      if (result) close()
    } finally { submitting.current = false }
  }
  return <form className="mek-plan-form" onSubmit={submit}>
    <label>{text('What needs doing?', '要做什么')}<input autoFocus required maxLength={120} aria-label={text('Card title', '卡片标题')} placeholder={text('Describe one thing to do', '用一句话描述事项')} value={title} onChange={field(setTitle)} /></label>
    <label>{text('Instructions', '任务说明')}<textarea rows={3} value={instruction} onChange={field(setInstruction)} /></label>
      {workers.length > 0 && <label>{text('Assignee', '执行人')}<select value={worker} onChange={field(setWorker)}>
        <option value="">{text('Conversation owner', '会话负责人')}</option>
        {workers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>}
      {workers.length > 0 && <label>{text('Reviewer', '验收人')}<select value={reviewer} onChange={field(setReviewer)}><option value="user">{text('You', '你')}</option><option value="coordinator">{text('Group coordinator', '群管理员')}</option></select></label>}
      <label className="mek-board-hold"><input type="checkbox" checked={manual} onChange={event => {
        setManual(event.currentTarget.checked)
        request.current = null
      }} />{text('Start this card manually', '这张卡片手动开始')}</label>
      <label>{text('Attachment references', '附件引用')}<textarea rows={2} value={attachments} onChange={field(setAttachments)} placeholder={text('One file path or URL per line', '每行一个文件路径或链接')} /></label>
      <label>{text('Acceptance criteria', '验收要求')}<textarea rows={2} value={criteria} onChange={field(setCriteria)} placeholder={text('One criterion per line', '每行一条验收要求')} /></label>
      {predecessors.length > 0 && <label>{text('Prerequisites', '前置卡片')}<select multiple value={dependencies} onChange={event => {
        setDependencies([...event.currentTarget.selectedOptions].map(option => option.value))
        request.current = null
      }}>{predecessors.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>}
    <div className="mek-plan-actions"><button type="button" disabled={busy} onClick={close}>{text('Cancel', '取消')}</button><button type="submit" disabled={busy || !title.trim()}>{text('Save card', '保存卡片')}</button></div>
  </form>
}
export const TODO_SCHEDULE_CSS = `.mek-plan-form{display:flex;flex-direction:column;gap:12px;margin:12px 0 16px;padding:12px;border:1px solid var(--bt-line);border-radius:12px;background:var(--bt-card)}.mek-plan-form label{display:flex;flex-direction:column;gap:6px;color:var(--bt-ink-2);font-size:12px}.mek-plan-form input,.mek-plan-form select,.mek-plan-form textarea{box-sizing:border-box;width:100%;min-width:0;padding:8px;border:1px solid var(--bt-line);border-radius:8px;background:var(--bt-main);color:var(--bt-ink);font:inherit}.mek-plan-form label.mek-board-hold{flex-direction:row;align-items:center}.mek-plan-form .mek-board-hold input{width:auto}.mek-plan-actions{display:flex;justify-content:flex-end;gap:8px}.mek-plan-actions button,.mek-schedule-card button{padding:6px 10px;border:1px solid var(--bt-line);border-radius:8px;background:transparent;color:inherit;font:inherit;cursor:pointer}.mek-schedule-card small{display:block;margin-top:4px;color:var(--bt-ink-2);font-size:11px;line-height:16px;overflow-wrap:anywhere}`
