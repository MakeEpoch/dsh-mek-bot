import React, { useEffect, useRef, useState } from 'react'
import { call } from '../api.js'
import { language } from '../i18n.js'
import { SecretCard } from '../secret-card.js'
import { ApprovalCard } from '../member-status.js'
import { Artifacts } from './artifacts.jsx'
import { ChevronRightIcon } from '../icons.js'
import { isEnded } from './task-views.js'

const label = (en, zh) => language().startsWith('zh') ? zh : en
const states = {
  pending: ['To do', '待办'], waiting: ['Waiting for prerequisites', '等待前置任务'], paused: ['Paused', '已暂停'],
  final_review: ['Final review', '待总验收'],
  running: ['Working', '处理中'], queued: ['Queued', '等待执行'], needs_decision: ['Owner deciding', '负责人处理中'],
  waiting_secret: ['Waiting for a secure credential', '等待安全凭据'], waiting_decision: ['Waiting for the owner', '等待负责人决策'], review: ['Awaiting review', '待验收'],
  needs_report: ['Report required', '待补报告'], needs_user: ['Waiting for you', '等待用户决定'],
  waiting_approval: ['Waiting for approval', '等待授权'], unknown: ['Outcome unknown', '结果待核对'],
  completed: ['Accepted', '已验收'], cancelled: ['Cancelled', '已取消'], archived: ['Archived', '已归档'], failed: ['Needs attention', '需要处理'],
  blocked: ['Blocked', '遇到阻塞'], superseded: ['Revised', '已安排修正'],
  abandoned: ['Wait given up', '已放弃等待'],
  waiting_browser: ['Waiting for browser control', '等待浏览器交接'],
  needs_start: ['Needs an assignment', '未安排执行'],
}
export const taskStatus = value => label(...(states[value] ?? [value, value]))
// Why a task cannot be closed right now. The host derives these from durable work,
// so the card and finish_bot_task agree; the short id is what the owner needs to act.
const blockerLabel = item => {
  const id = String(item.id ?? '').slice(0, 8)
  const waited = item.waitedMinutes === undefined ? '' : ` ${item.waitedMinutes} min`
  const stalled = item.stalled ? label(' (stalled)', '（长时间无进展）') : ''
  return ({
    missing_report: label(`Report missing for ${id}`, `待补报告 ${id}`),
    unaccepted: label(`Result awaits acceptance ${id}`, `待接受 ${id}`),
    waiting_browser: label(`Waiting for browser control${waited} ${id}: the target page is unconfirmed; the owner can close this wait`, `等待浏览器交接${waited} ${id}：目标页面未确认，负责人可手动收口`),
    waiting_decision: label(`Waiting for a decision${waited} ${id}`, `等待决策${waited} ${id}`),
    waiting_secret: label(`Waiting for a secure credential${waited} ${id}`, `等待安全凭据${waited} ${id}`),
    waiting_approval: label(`Waiting for approval${waited} ${id}`, `等待授权${waited} ${id}`),
    running: label(`Running${stalled} ${id}`, `执行中${stalled} ${id}`),
    queued: label(`Queued to start ${id}`, `排队待启动 ${id}`),
    blocked: label(`Blocked by work ${id}`, `被 ${id} 阻塞`),
    failed: label(`Failed work ${id}`, `失败任务 ${id}`),
    unknown: label(`Outcome unknown for ${id}`, `结果待核对 ${id}`),
    open_decision: label(`Question still open ${id}`, `仍有未答问题 ${id}`),
    uncertain_delivery: label(`Delivery not confirmed ${id}`, `投递待确认 ${id}`),
  })[item.kind] ?? `${item.kind} ${id}`
}
const foldsKey = 'mek-bot:task-list-folds'
const savedFolds = () => {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(foldsKey))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch { return {} }
}

export function TaskAttention({ team, sessionId }) {
  const roster = team.hooks.useRoster(value => value)
  const work = team.hooks.useWork(value => value)
  const owner = roster.byId[sessionId]?.id
  const secrets = !owner ? [] : Object.entries(roster.secretRequests ?? {}).flatMap(([botId, requests]) => requests.filter(request => request.taskOwner === owner && request.status === 'pending').map(request => ({ botId, request })))
  const approvals = !owner ? [] : (work.approvals ?? []).filter(approval => approval.taskOwner === owner)
  if (!secrets.length && !approvals.length) return null
  return <section className="mek-task-attention" aria-label={label('Task requests', '任务请求')}>
    {secrets.map(({ botId, request }) => <SecretCard key={request.id} sessionId={request.sessionId} bot={roster.byId[botId]} request={request} roster={roster} actions={team.actions} />)}
    {approvals.map(approval => <ApprovalCard key={approval.id} approval={approval} bot={roster.byId[approval.botId] ?? { name: 'Bot' }} actions={team.actions} />)}
  </section>
}

export const reviewLabel = action => ({
  report: label('Add report', '补报告'), accept: label('Accept', '验收'), retry: label('Resolve blocker', '处理阻塞'), archive: label('Archive task', '归档任务'),
}[action])

// Keep typed fields within the active team. Approval, confirmation and in-flight state never persist.
const drafts = new WeakMap()
export function taskDraft(team, ...scope) {
  if (!team) return
  const key = JSON.stringify(scope)
  return {
    read: () => drafts.get(team)?.get(key),
    write(value) {
      if (!drafts.has(team)) drafts.set(team, new Map())
      const fields = drafts.get(team)
      fields.delete(key)
      fields.set(key, value)
      if (fields.size > 32) fields.delete(fields.keys().next().value)
    },
    clear: () => drafts.get(team)?.delete(key),
  }
}

export function CancelConfirmation({ task, busy, cancel, unfinished, back }) {
  const [error, setError] = useState('')
  const sending = useRef(false)
  const confirm = async () => {
    if (busy || sending.current) return
    sending.current = true
    setError('')
    try { await cancel(); back() }
    catch (failure) { setError(failure.message) }
    finally { sending.current = false }
  }
  return <section className="mek-cancel-confirm" role="group" aria-label={label('Cancel entire task', '取消整个任务')}>
    <strong>{label('Cancel “', '确定取消「')}{task.title ?? task.summary}{label('”?', '」？')}</strong>
    <p>{unfinished === undefined ? label('This cancels the task and all unfinished assignments.', '将取消主任务及所有未结束的分派。')
      : unfinished ? label(`This cancels the task and ${unfinished} unfinished subtasks.`, `将取消主任务及 ${unfinished} 个未结束的子任务。`)
        : label('Only this task will be cancelled.', '仅取消当前任务。')}
      {label(' Actions already taken cannot be undone.', '已经执行的操作无法撤回。')}</p>
    {error && <p role="alert">{error}</p>}
    <div className="mek-todo-actions">
      <button type="button" autoFocus disabled={busy} onClick={back}>{label('Keep task', '保留任务')}</button>
      <button type="button" data-danger="" disabled={busy} onClick={confirm}>{label('Confirm cancellation', '确认取消任务')}</button>
    </div>
  </section>
}

export function CancelTask({ task, busy, cancel, unfinished }) {
  const [confirming, setConfirming] = useState(false)
  const more = useRef(null)
  const back = () => {
    if (busy) return
    setConfirming(false)
    more.current?.focus()
  }
  return <details className="mek-task-options" onToggle={event => { if (!event.currentTarget.open) back() }}
    onKeyDown={event => {
      if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      if (confirming) back()
      else event.currentTarget.open = false
    }}>
    <summary ref={more}>{label('More actions', '更多操作')}</summary>
    {!confirming ? <button type="button" disabled={busy} onClick={() => setConfirming(true)}>{label('Cancel entire task', '取消整个任务')}</button>
      : <CancelConfirmation task={task} busy={busy} cancel={cancel} unfinished={unfinished} back={back} />}
  </details>
}

const reviewChildren = (roster, id) => (roster.todos ?? []).filter(child => child.parentId === id).sort((a, b) => a.id.localeCompare(b.id))
const todoVersion = task => [task.id, task.revision, task.workId, task.assignment?.resultAt, task.status]
const todoRef = task => ({
  id: task.id, revision: task.revision,
  ...(task.workId && { workId: task.workId }), ...(task.assignment?.resultAt && { resultAt: task.assignment.resultAt }),
})

function ReviewResult({ item, title, ctx }) {
  const report = item.report ?? item.acceptance
  const summary = report?.summary ?? item.result
  if (!summary && !report?.evidence && !report?.artifacts?.length) return null
  return <section>
    <strong>{title}</strong>
    {summary && <p>{summary}</p>}
    {report?.evidence && report.evidence !== summary && <p className="mek-review-evidence">{report.evidence}</p>}
    {report?.artifacts?.length > 0 && <Artifacts values={report.artifacts} sessionId={report.sourceSessionId ?? item.sourceSessionId ?? item.sessionId} ctx={ctx} />}
  </section>
}

export function ReviewDialog({ team, task, isTodo, close, ctx }) {
  const roster = team.hooks.useRoster(value => value)
  const [children] = useState(() => isTodo ? reviewChildren(roster, task.id) : [])
  const [detail, setDetail] = useState(() => isTodo || task.inboxFingerprint === undefined ? task : null)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [revising, setRevising] = useState(false)
  const sending = useRef(false)
  const dialog = useRef(null)
  const back = useRef(null)
  const version = JSON.stringify(isTodo ? [todoVersion(task), children.map(todoVersion)] : [task.id, task.updatedAt])
  const draft = taskDraft(team, 'review', isTodo, version)
  const [fields, setFields] = useState(() => draft.read() ?? { target: '', feedback: '' })
  const edit = patch => {
    const next = { ...fields, ...patch }
    setFields(next)
    draft.write(next)
    setError('')
  }
  React.useLayoutEffect(() => {
    const node = dialog.current
    node.showModal()
    return () => node.close()
  }, [])
  useEffect(() => {
    if (detail) return
    const controller = new AbortController()
    call('mek-task-detail', { taskId: task.id }, controller.signal).then(value => {
      if (!controller.signal.aborted) setDetail(value)
    }).catch(failure => { if (!controller.signal.aborted) setLoadError(failure.message) })
    return () => controller.abort()
  }, [task.id, detail])
  const current = (isTodo ? roster.todos : roster.tasks)?.find(item => item.id === task.id)
  const stale = !current || current.status !== 'review' || current.paused || (isTodo
    ? version !== JSON.stringify([todoVersion(current), reviewChildren(roster, task.id).map(todoVersion)])
    : current.updatedAt !== task.updatedAt || (detail && (detail.id !== task.id || detail.updatedAt !== task.updatedAt || detail.status !== 'review')))
  const warning = roster.readOnly ? label('This task is read-only.', '当前任务只读。')
    : stale ? label('Task changed. Reopen it to review the latest result.', '任务已更新，请重新打开验收。') : loadError
  const work = (detail?.work ?? []).filter(item => ['review', 'completed'].includes(item.status))
  const targets = isTodo ? (children.length ? children.filter(child => child.status === 'completed') : [task])
    : work.filter(item => !item.parent && item.resultAt)
  const selected = targets.length === 1 ? targets[0] : targets.find(item => item.id === fields.target)
  const blocked = busy || !detail || !!warning
  const leave = () => {
    if (sending.current) return
    if (!revising) return close()
    setError('')
    setRevising(false)
    back.current?.focus()
  }
  const submit = async () => {
    const feedback = fields.feedback.trim()
    if (sending.current || blocked || (revising && (!selected || !feedback))) return
    sending.current = true
    setBusy(true)
    setError('')
    try {
      if (isTodo) {
        if (revising) await call('mek-todo-revise', { ...todoRef(selected), feedback })
        else await call('mek-todo-accept', {
          ...todoRef(task), humanApproval: true,
          ...(children.length && { childVersions: children.map(({ id, revision }) => ({ id, revision })) }),
        })
      } else {
        await call('task-review', { taskId: task.id, updatedAt: task.updatedAt,
          ...(revising ? { action: 'revise', feedback, workId: selected.id, resultAt: selected.resultAt }
            : { action: 'accept', humanApproval: true }),
        })
      }
      draft.clear()
      await team.refresh()
      close()
    } catch (failure) { setError(failure.message) }
    finally { sending.current = false; setBusy(false) }
  }
  return <dialog className="mek-review-dialog" ref={dialog} aria-labelledby="mek-review-title"
    onCancel={event => { event.preventDefault(); leave() }}
    onKeyDown={event => {
      if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      leave()
    }}>
    <header>
      <div>
        <small>{[task.projectTitle, revising ? label('Send back', '打回') : label('Review delivery', '验收交付')].filter(Boolean).join(' · ')}</small>
        <h2 id="mek-review-title">{task.title ?? task.summary}</h2>
      </div>
      <button type="button" ref={back} aria-label={label('Close', '关闭')} disabled={busy} onClick={close}>×</button>
    </header>
    <div className="mek-review-body">
      {!detail && !warning && <p role="status">{label('Loading delivery…', '正在加载交付…')}</p>}
      {isTodo && !children.length && <ReviewResult item={task.assignment ?? task} title={roster.byId[task.worker]?.name ?? label('Delivery', '交付结果')} ctx={ctx} />}
      {children.map(child => <ReviewResult key={child.id} item={child.assignment ?? child} title={child.title} ctx={ctx} />)}
      {work.map(item => <ReviewResult key={item.id} item={item} title={item.name ?? label('Delivery', '交付结果')} ctx={ctx} />)}
      {detail?.criteria?.length > 0 && <section>
        <strong>{label('Acceptance criteria', '验收要求')}</strong>
        <ol>{detail.criteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ol>
      </section>}
    </div>
    <footer>
      {revising && <>
        {targets.length > 1 && <label>{label('Which result needs changes?', '打回哪一项？')}
          <select name="target" value={fields.target} disabled={busy} onChange={event => edit({ target: event.target.value })}>
            <option value="">{label('Choose a result', '请选择交付项')}</option>
            {targets.map((item, index) => <option key={item.id} value={item.id}>{index + 1}. {isTodo ? item.title : [item.name, item.instruction ?? item.report?.summary].filter(Boolean).join(' · ')}</option>)}
          </select>
        </label>}
        <label>{label('Reason for sending back', '打回原因')}
          <textarea autoFocus required rows={3} name="feedback" value={fields.feedback} disabled={busy}
            placeholder={label('What needs to change?', '请说明需要继续修改的内容')} onChange={event => edit({ feedback: event.target.value })} />
        </label>
      </>}
      {!busy && (warning || error) && <p role="alert">{warning || error}</p>}
      <div>
        {revising ? <button type="button" disabled={busy} onClick={leave}>{label('Back', '返回')}</button>
          : targets.length > 0 && <button type="button" disabled={blocked} onClick={() => { setError(''); setRevising(true) }}>{label('Send back', '打回')}</button>}
        <button type="button" data-primary="" disabled={blocked || (revising && (!selected || !fields.feedback.trim()))} onClick={submit}>
          {busy ? label('Submitting…', '提交中…') : revising ? label('Send back for revision', '打回并继续修改') : label('Approve', '通过')}
        </button>
      </div>
    </footer>
  </dialog>
}

export function TaskReviewForm({ action, initialSummary = '', initialEvidence = '', submit, close, draft, stale, pending }) {
  const original = useRef(draft).current
  const [fields, setFields] = useState(() => original?.read() ?? { summary: initialSummary, evidence: initialEvidence })
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const sending = useRef(false)
  const heading = useRef(null)
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
    heading.current?.scrollIntoView?.({ block: 'nearest' })
  }, [])
  const feedback = action === 'retry'
  const verify = action === 'report'
  const ready = feedback ? fields.feedback?.trim() : fields.summary.trim() && (!verify || (fields.evidence.trim() && checked))
  const input = (name, title, rows = 2) => <label key={name}>{title}
    <textarea name={name} autoFocus={action === 'archive'} required rows={rows} value={fields[name] ?? ''} disabled={busy} onChange={event => {
      const next = { ...fields, [name]: event.target.value }
      setFields(next)
      original?.write(next)
      setChecked(false)
    }} />
  </label>
  const save = async event => {
    event.preventDefault()
    if (!ready || pending || sending.current || stale) return
    setBusy(true)
    sending.current = true
    setError('')
    try {
      await submit(feedback ? { feedback: fields.feedback.trim() } : {
        summary: fields.summary.trim(), ...(verify && { evidence: fields.evidence.trim() }),
      })
      original?.clear()
      close()
    } catch (failure) { setError(failure.message) }
    finally { sending.current = false; setBusy(false) }
  }
  return <form className="mek-task-review" onSubmit={save} aria-label={reviewLabel(action)} onKeyDown={event => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
    event.preventDefault()
    event.stopPropagation()
    if (!sending.current) close()
  }}>
    {action !== 'archive' && <strong ref={heading} tabIndex={-1}>{reviewLabel(action)}</strong>}
    {action === 'archive' ? input('summary', label('Reason for archiving', '归档原因'), 3) : feedback ? <>
      {action === 'retry' && <p>{label('Retry this assignment after the blocker has been addressed.', '解决阻塞后，只重试这一项。')}</p>}
      {input('feedback', label('What changed and what still needs checking', '解阻情况和剩余验证'), 3)}
    </> : <>
      {input('summary', label('Outcome', '结果摘要'))}
      {input('evidence', label('Reviewed evidence', '已核对的证据'))}
      <label className="mek-task-review-check"><input type="checkbox" required disabled={busy} checked={checked} onChange={event => setChecked(event.target.checked)} />{label('I checked the outcome and evidence', '我已核对结果和证据')}</label>
    </>}
    <div className="mek-review-footer">
      {stale && <p role="alert">{label('The task changed. Go back and review the latest details.', '任务已更新，请返回详情核对最新内容。')}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="mek-todo-actions">
        <button type="button" disabled={busy} onClick={close}>{label('Back to details', '返回详情')}</button>
        <button type="submit" data-primary="" disabled={busy || pending || stale || !ready}>{action === 'retry' ? label('Retry assignment', '重试此项') : reviewLabel(action)}</button>
      </div>
    </div>
  </form>
}

export function TaskCard({ task: entry, roster, team, ctx, sheet, onChanged, initiallyOpen }) {
  const [busy, setBusy] = useState(false)
  const [review, setReview] = useState(null)
  const [expanded, setExpanded] = useState(initiallyOpen === true)
  const [loaded, setLoaded] = useState(null)
  const [failure, setFailure] = useState('')
  const [retry, retryLoad] = useState(0)
  const { id, updatedAt, inboxFingerprint } = entry
  const summary = inboxFingerprint !== undefined
  const task = summary ? (loaded?.version === inboxFingerprint && loaded?.updatedAt === updatedAt && loaded?.task.id === id ? loaded.task : entry) : entry
  useEffect(() => {
    if (!summary || !expanded) return
    const controller = new AbortController()
    setFailure('')
    call('mek-task-detail', { taskId: id }, controller.signal).then(value => {
      if (!controller.signal.aborted) setLoaded({ task: value, version: inboxFingerprint, updatedAt })
    }).catch(error => { if (!controller.signal.aborted) setFailure(error.message) })
    return () => controller.abort()
  }, [summary, expanded, id, inboxFingerprint, updatedAt, retry])
  const closed = isEnded(task)
  const openReview = (action, work) => setReview({ action, work, updatedAt: task.updatedAt })
  const submit = async (values, { action, work, updatedAt } = review) => {
    await call('task-review', { ...values, action, taskId: task.id, updatedAt, workId: work?.id, resultAt: work?.resultAt })
    await team.refresh(); onChanged?.(task.id)
  }
  const cancel = async taskId => {
    setBusy(true)
    try { await call('task-cancel', { taskId }); await team.refresh(); onChanged?.(taskId) }
    finally { setBusy(false) }
  }
  const Container = sheet ? 'article' : 'details'
  return <Container className="mek-task" {...(!sheet && { open: initiallyOpen, onToggle: event => setExpanded(event.currentTarget.open) })} data-task-state={task.status}>
      {sheet ? sheet({ task, busy, cancel: () => cancel(task.id), loading: summary && task === entry, pending: !!review,
        archive: async values => {
          setBusy(true)
          try { await submit(values, { action: 'archive', updatedAt: task.updatedAt }) }
          finally { setBusy(false) }
        },
      }) : <summary><span>{label('Team task', '团队任务')}</span><span>{taskStatus(task.status)}</span><span className="mek-task-preview">{task.title ?? task.summary}</span></summary>}
      {summary && task === entry ? expanded && <div className="mek-task-body">
        {failure ? <p role="alert">{failure} <button type="button" onClick={() => retryLoad(value => value + 1)}>{label('Try again', '重试')}</button></p>
          : <p role="status">{label('Loading task details…', '正在加载任务详情…')}</p>}
      </div> : <div className="mek-task-body">
        {task.archiveReason && <p>{label('Reason for archiving: ', '归档原因：')}{task.archiveReason}</p>}
        {(task.blockers ?? []).filter(item => item.kind !== 'criteria' &&
          !(sheet && ((item.kind === 'unaccepted' && task.status === 'review') || (item.kind === 'missing_report' && task.status === 'needs_report')))).map(item => <p key={`${item.kind}:${item.id}`} className="mek-task-blocker" data-kind={item.kind} role="status">{blockerLabel(item)}</p>)}
        {task.status === 'needs_report' && <p role="status">{label('Use the returned result and evidence to add a report.', '根据已返回的结果和证据补报告。')}</p>}
        {task.status === 'review' && <p role="status">{label('The results are ready for the owner to review and accept. The task is not still executing.', '结果已返回，等待负责人检查证据并验收。')}</p>}
        {(task.work ?? []).filter(item => item.status !== 'superseded').map(item => <div key={item.id} className="mek-task-step">
          <strong>{item.name}</strong><span>{taskStatus(item.status)}</span>
          {item.status === 'abandoned' && item.result && <p>{item.result}</p>}
          {item.repeatedOutcome && <p role="status">{label('Consecutive attempts have not added evidence. Check the result before retrying.', '连续返工未增加证据，请先核对已有结果。')}</p>}
          {item.repeatedOutcome && item.status === 'review' && !closed && !review && !roster.readOnly && <button type="button" onClick={() => openReview('retry', item)}>{label('Change approach', '更换方案')}</button>}
          {item.lateResultAt && <p><strong>{label('Late result', '迟到结果')}</strong><br />{item.lateResult}</p>}
          {item.report && (item.status !== 'abandoned' || item.lateResultAt) && <p>{item.report.summary}<br />{item.report.evidence}</p>}
          {item.status !== 'abandoned' && !item.report && item.result && <p>{item.result}</p>}
          {item.report?.artifacts?.length > 0 && (item.status !== 'abandoned' || item.lateResultAt) && <Artifacts values={item.report.artifacts} sessionId={item.report.sourceSessionId ?? item.sourceSessionId ?? item.sessionId ?? roster.byId[item.to]?.sessionId ?? item.to} ctx={ctx} />}
          {!roster.readOnly && !closed && !review && item.status === 'needs_report' && item.resultAt && item.result?.trim() && <button type="button" onClick={() => openReview('report', item)}>{reviewLabel('report')}</button>}
          {!roster.readOnly && !closed && !review && ['blocked', 'failed'].includes(item.status) && !task.work?.some(parent => parent.id === item.groupRoot && parent.id !== item.id && parent.resultAt) && <button type="button" onClick={() => openReview('retry', item)}>{reviewLabel('retry')}</button>}
        </div>)}
        {(task.decisions ?? []).filter(item => item.status === 'open').map(item => <p key={item.id}>{label('Question being handled by the owner: ', '负责人正在处理的问题：')}{item.question}</p>)}
        {sheet && task.workDir && <details className="mek-task-execution">
          <summary>{label('Execution details', '执行信息')}</summary>
          <p>{label('Current working directory', '当前工作目录')} · {task.workDir}</p>
        </details>}
        {task.deliveries?.some(item => item.status === 'uncertain') && <p role="status">{label('A delivery is being reconciled. The task has not been repeated.', '消息送达情况待核对，未重复执行任务。')}</p>}
        {review && !closed && !roster.readOnly && <TaskReviewForm action={review.action}
          draft={taskDraft(team, 'legacy', task.id, review.updatedAt, review.action, review.work?.id, review.work?.resultAt)}
          stale={task.updatedAt !== review.updatedAt} pending={busy}
          initialSummary={review.action === 'report' ? review.work.report?.summary ?? review.work.result : ''}
          initialEvidence={review.action === 'report' ? review.work.report?.evidence : ''}
          submit={submit} close={() => setReview(null)} />}
        {!roster.readOnly && !closed && !review && <div className="mek-todo-actions">
          {task.status === 'review' && <button type="button" data-primary="" disabled={busy} aria-haspopup="dialog" onClick={() => team.actions.openReview(task, false)}>{reviewLabel('accept')}</button>}
          {!sheet && task.canArchive && <button type="button" disabled={busy} onClick={() => openReview('archive')}>{reviewLabel('archive')}</button>}
          {!sheet && <CancelTask key={task.updatedAt} task={task} busy={busy} cancel={() => cancel(task.id)} />}
        </div>}
      </div>}
    </Container>
}

export function TaskProgress({ team, sessionId, ctx, all = false }) {
  const roster = team.hooks.useRoster(value => value)
  const [filter, setFilter] = useState('open')
  const [search, setSearch] = useState('')
  const [limit, setLimit] = useState(8)
  const [history, setHistory] = useState([])
  const [cursor, setCursor] = useState(null)
  const [loading, setLoading] = useState(false)
  const [failure, setFailure] = useState('')
  const [folds, setFolds] = useState(savedFolds)
  const query = useRef(0)
  useEffect(() => {
    if (!all) return
    const generation = ++query.current
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      setLoading(true); setFailure('')
      try {
        const value = await call('mek-task-list', { search, ...(['completed','cancelled','archived'].includes(filter) ? { status: filter } : {}), limit: 50 }, controller.signal)
        if (!controller.signal.aborted) { setHistory(value.tasks); setCursor(value.nextCursor) }
      } catch (error) { if (!controller.signal.aborted) setFailure(error.message) }
      finally { if (!controller.signal.aborted) setLoading(false) }
    }, 200)
    return () => { if (query.current === generation) query.current++; clearTimeout(timer); controller.abort() }
  }, [all, search, filter])
  const loadEarlier = async () => {
    const generation = query.current
    setLoading(true); setFailure('')
    try {
      const value = await call('mek-task-list', { before: cursor, search, ...(['completed','cancelled','archived'].includes(filter) ? { status: filter } : {}), limit: 50 })
      if (query.current === generation) { setHistory(previous => [...previous,...value.tasks]); setCursor(value.nextCursor) }
    } catch (error) { if (query.current === generation) setFailure(error.message) }
    finally { if (query.current === generation) setLoading(false) }
  }
  const owner = roster.byId[sessionId]?.id
  const room = roster.roomsById[sessionId]
  const roomSessions = new Set(room ? [room.id, sessionId, ...Object.values(room.sessions ?? {}), ...(room.parts ?? [])] : [])
  const known = all ? [...new Map([...history,...(roster.tasks ?? [])].map(task => [task.id, task])).values()] : (roster.tasks ?? [])
  const planned = new Set((roster.todos ?? []).map(task => task.executionId).filter(Boolean))
  const owned = known.filter(task => !planned.has(task.id) && (all || (room ? roomSessions.has(task.originSessionId) || task.roomIds?.includes(room.id) || task.work?.some(item => item.fromRoom === room.id || item.room === room.id) : task.owner === owner)))
  const tasks = owned.filter(task => !all || (filter === 'all' || (filter === 'open' ? !isEnded(task) : task.status === filter)) && `${task.title ?? ''} ${task.summary ?? ''} ${roster.byId[task.owner]?.name ?? ''}`.toLowerCase().includes(search.toLowerCase()))
  const foldOwner = room?.id ?? owner
  const expanded = all || folds[foldOwner] !== true
  const toggleTasks = () => setFolds(previous => {
    const next = { ...previous, [foldOwner]: previous[foldOwner] !== true }
    try { window.sessionStorage.setItem(foldsKey, JSON.stringify(next)) } catch { /* Folding still works when storage is unavailable. */ }
    return next
  })
  return <section className={`mek-tasks${all ? ' mek-task-ledger' : ''}`} aria-label={label('Team tasks', '团队任务')}>
    {!all && !owned.length && <p className="mek-task-empty">{label('No team tasks in this conversation.', '当前会话暂无团队任务。')}</p>}
    {!all && tasks.length > 0 && <button type="button" className="mek-task-toggle" aria-expanded={expanded} aria-label={expanded ? label('Collapse tasks', '收起任务') : label('Expand tasks', '展开任务')} onClick={toggleTasks}><span>{label('Team tasks', '团队任务')} · {tasks.length}</span><span>{expanded ? label('Collapse', '收起') : label('Expand', '展开')}</span></button>}
    {all && <div className="mek-form-row"><input aria-label={label('Search tasks', '搜索任务')} placeholder={label('Search tasks', '搜索任务')} value={search} onChange={event => setSearch(event.target.value)} /><select aria-label={label('Task status', '任务状态')} value={filter} onChange={event => setFilter(event.target.value)}>{[['open','Open tasks','未完成'],['completed','Accepted','已验收'],['cancelled','Cancelled','已取消'],['archived','Archived','已归档'],['all','All tasks','全部任务']].map(([key,en,zh]) => <option key={key} value={key}>{label(en,zh)}</option>)}</select></div>}
    {all && !tasks.length && <p>{label('No matching tasks.', '没有符合条件的任务。')}</p>}
    {expanded && tasks.slice(0, all ? tasks.length : limit).map(task => <TaskCard key={task.id} task={task} roster={roster} team={team} ctx={ctx} />)}
    {!all && expanded && tasks.length > limit && <div className="mek-task-footer"><button type="button" className="mek-task-more" onClick={() => setLimit(value => value + 8)}><span>{label('Show more tasks', '显示更多任务')}</span><span className="mek-task-more-count">{tasks.length - limit}</span><ChevronRightIcon /></button></div>}
    {all && cursor && <div className="mek-task-footer"><button type="button" className="mek-task-more" disabled={loading} onClick={() => void loadEarlier()}>{label('Load earlier tasks', '加载更早任务')}</button></div>}
    {all && loading && <p role="status">{label('Loading tasks…', '正在加载任务…')}</p>}
    {failure && <p role="alert">{failure}</p>}
  </section>
}

export const TASK_CSS = `.mek-tasks{flex:none;max-height:28vh;overflow:auto;padding:48px 16px 0;font-size:12px}.mek-task{border:1px solid var(--bt-line);border-radius:12px;margin:5px auto;max-width:900px}.mek-task-toggle{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;max-width:900px;margin:0 auto;padding:6px 0;border:0;background:transparent;color:var(--bt-ink);font:inherit;cursor:pointer}.mek-task-footer{display:flex;justify-content:center;max-width:900px;margin:6px auto 10px}.mek-task-more{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:28px;max-width:100%;padding:4px 12px;border:1px solid var(--bt-line);border-radius:999px;background:transparent;color:var(--bt-ink-2);font:inherit;line-height:18px;cursor:pointer;transition:background-color .12s ease,color .12s ease}.mek-task-more:hover:not(:disabled){background:var(--bt-hover);color:var(--bt-ink)}.mek-task-more:focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}.mek-task-more:disabled{opacity:.5;cursor:default}.mek-task-more>svg{flex:none;transform:rotate(90deg)}.mek-task-more-count{font-variant-numeric:tabular-nums;color:var(--bt-ink-3)}.mek-task-toggle>span:last-child{color:var(--bt-ink-2)}.mek-task-toggle:focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}.mek-task summary{display:flex;gap:10px;align-items:center;padding:8px 12px;cursor:pointer}.mek-task summary>span:first-child{flex:none;white-space:nowrap}.mek-task summary>span:nth-child(2){opacity:.7;white-space:nowrap}.mek-task-preview{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.6;min-width:0}.mek-task-body{padding:0 12px 10px}.mek-task-step{display:flex;flex-wrap:wrap;gap:10px;padding:6px 0}.mek-task-step p{flex-basis:100%;margin:0;white-space:pre-wrap;overflow-wrap:anywhere;max-height:130px;overflow:auto}.mek-task-body button{padding:5px 10px;border:1px solid var(--bt-line);border-radius:8px;background:transparent;cursor:pointer;color:inherit}`

export const LEDGER_CSS = `.mek-tasks.mek-task-ledger{max-height:none;padding:0;overflow:visible}.mek-task-ledger .mek-task,.mek-task-ledger .mek-task-footer{max-width:none}.mek-task-step .mek-artifacts{width:100%}`
