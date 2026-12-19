import React, { useRef, useState } from 'react'
import { occurrence, ruleTime } from './schedule-time.js'
import { language } from '../i18n.js'

const text = (en, zh) => language().startsWith('zh') ? zh : en
export function scheduleSummary(rule) {
  const when = rule.when ?? {}
  const action = { reminder: text('Remind', '提醒'), todo: text('Create a to-do', '生成待办'), execute: text('Arrange work', '安排执行') }[rule.action]
  return [ruleTime(when, language()), action].join(' · ')
}
export function ScheduleCard({ rule, busy, mutate, initiallyOpen }) {
  return <details open={initiallyOpen} className="mek-todo mek-schedule-card" data-rule-id={rule.id}>
    <summary><span className="mek-todo-title">{rule.title}<small>{scheduleSummary(rule)}</small></span><span>{rule.state === 'unknown' ? text('Needs checking', '待核对') : rule.state === 'ended' ? text('Ended', '已结束') : rule.state === 'cancelled' ? text('Cancelled', '已取消') : rule.enabled ? text('Planned', '计划中') : text('Paused', '已暂停')}</span></summary>
    <div className="mek-todo-content">
      {rule.nextAt && <p>{text('Next: ', '下次：')}{occurrence(rule.nextAt, rule.when?.timeZone, language())}</p>}
      {rule.error && <p role="alert">{rule.error}</p>}
      {rule.instances?.slice(-3).map(instance => <small key={instance.id}>{occurrence(instance.scheduledAt, rule.when?.timeZone, language())} · {instance.reason ?? instance.status}{instance.notification === 'unknown' ? text(' · delivery needs checking', ' · 送达待核对') : ''}</small>)}
      {!['ended', 'cancelled'].includes(rule.state) && <button type="button" disabled={busy} onClick={() => void mutate(`mek-todo-schedule-${rule.enabled ? 'pause' : 'resume'}`, { id: rule.id, revision: rule.revision ?? 1, expectedUpdatedAt: rule.bindings?.[0]?.updatedAt ?? null })}>{rule.enabled ? text('Pause plan', '暂停计划') : text('Resume plan', '恢复计划')}</button>}
    </div>
  </details>
}

export function TaskEditForm({ draft, target, busy, save, close, workers = [], predecessors = [], existing, options, defaultWorker }) {
  const base = useRef(existing).current
  const conflict = existing?.id !== base?.id || existing?.revision !== base?.revision
  const card = !base || base.boardCard === true
  const original = useRef(draft).current
  const [values, setValues] = useState(() => original?.read() ?? {
    projectId: options?.bound ?? '', title: existing?.title ?? '', instruction: existing?.instruction ?? '',
    worker: existing?.worker ?? '', criteria: existing?.criteria?.join('\n') ?? '',
    manual: !existing || existing.autoHold === true, attachments: existing?.attachments?.join('\n') ?? '',
    dependencies: existing?.dependencies ?? existing?.predecessors?.map(item => item.id) ?? [],
  })
  const { projectId, title, instruction, worker, criteria, manual, attachments, dependencies } = values
  const reviewer = existing?.reviewer ?? 'user'
  const request = useRef(values.requestId), submitting = useRef(false)
  const update = (key, value) => {
    const next = { ...values, [key]: value, requestId: undefined }
    request.current = null
    setValues(next)
    original?.write(next)
  }
  const field = key => event => update(key, event.target.value)
  const dismiss = () => { original?.clear(); close() }
  const submit = async event => {
    event.preventDefault()
    if (conflict || busy || submitting.current || !title.trim()) return
    submitting.current = true
    request.current ??= crypto.randomUUID()
    original?.write({ ...values, requestId: request.current })
    try {
      const result = await save('mek-todo-plan', {
        target, ...(projectId && { projectId }), requestId: request.current, id: base?.id, revision: base?.revision,
        title: title.trim(), instruction: instruction.trim() || title.trim(), boardCard: card,
        ...(card && (worker || defaultWorker) ? { worker: worker || defaultWorker } : {}),
        criteria: criteria.split('\n').map(item => item.trim()).filter(Boolean),
        attachments: attachments.split('\n').map(item => item.trim()).filter(Boolean),
        dependencies, reviewer, autoHold: manual,
      })
      if (result) dismiss()
    } finally { submitting.current = false }
  }
  return <form className="mek-plan-form" onSubmit={submit}>
    {conflict && <p role="alert">{text('Task changed elsewhere. Copy your draft, then discard it and reopen to read the latest version.', '任务已在别处更新。请复制需要保留的草稿，放弃后重新打开最新版本。')}</p>}
    {options?.projects.length > 0 && <label>{text('Project', '所属项目')}<select required value={projectId} onChange={field('projectId')}>
      <option value="">{text('Choose a project', '选择项目')}</option>
      {options.projects.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
    </select></label>}
    <label>{text('What needs doing?', '要做什么')}<input autoFocus required maxLength={120} aria-label={text('Card title', '卡片标题')} placeholder={text('Describe one thing to do', '用一句话描述事项')} value={title} onChange={field('title')} /></label>
    <label>{text('Instructions', '任务说明')}<textarea rows={3} value={instruction} onChange={field('instruction')} /></label>
      {card && <>
      {workers.length > 0 && <label>{text('Assignee', '执行人')}<select value={worker} onChange={field('worker')}>
        <option value="">{text('Conversation owner', '会话负责人')}</option>
        {workers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>}
      {workers.length > 0 && base && <small>{reviewer === 'user' ? text('You accept this card on the board.', '这张卡片由你在看板验收。') : text('Reviewer: Group coordinator', '由群管理员验收')}</small>}
      <label className="mek-board-hold"><input type="checkbox" checked={manual} onChange={event => {
        update('manual', event.currentTarget.checked)
      }} />{text('Start this card manually', '这张卡片手动开始')}</label>
      <label>{text('Attachment references', '附件引用')}<textarea rows={2} value={attachments} onChange={field('attachments')} placeholder={text('One file path or URL per line', '每行一个文件路径或链接')} /></label>
      </>}
      <label>{text('Acceptance criteria', '验收要求')}<textarea rows={2} value={criteria} onChange={field('criteria')} placeholder={text('One criterion per line', '每行一条验收要求')} /></label>
      {predecessors.length > 0 && <label>{text('Prerequisites', '前置卡片')}<select multiple value={dependencies} onChange={event => {
        update('dependencies', [...event.currentTarget.selectedOptions].map(option => option.value))
      }}>{predecessors.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>}
    <div className="mek-plan-actions"><button type="button" disabled={busy} onClick={dismiss}>{text('Discard draft', '放弃草稿')}</button><button type="submit" disabled={busy || conflict || !title.trim()}>{base ? text('Save card', '保存卡片') : text('Create task', '创建任务')}</button></div>
  </form>
}
export const TODO_SCHEDULE_CSS = `.mek-plan-form{display:flex;flex-direction:column;gap:12px;margin:12px 0 16px;padding:12px;border:1px solid var(--bt-line);border-radius:12px;background:var(--bt-card)}.mek-plan-form label{display:flex;flex-direction:column;gap:6px;color:var(--bt-ink-2);font-size:12px}.mek-plan-form input,.mek-plan-form select,.mek-plan-form textarea{box-sizing:border-box;width:100%;min-width:0;padding:8px;border:1px solid var(--bt-line);border-radius:8px;background:var(--bt-main);color:var(--bt-ink);font:inherit}.mek-plan-form label.mek-board-hold{flex-direction:row;align-items:center}.mek-plan-form .mek-board-hold input{width:auto}.mek-plan-actions{display:flex;justify-content:flex-end;gap:8px}.mek-plan-actions button,.mek-schedule-card button{padding:6px 10px;border:1px solid var(--bt-line);border-radius:8px;background:transparent;color:inherit;font:inherit;cursor:pointer}.mek-schedule-card small{display:block;margin-top:4px;color:var(--bt-ink-2);font-size:11px;line-height:16px;overflow-wrap:anywhere}`
