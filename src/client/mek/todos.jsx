import React from 'react'
import { language } from '../i18n.js'
import { Artifacts } from './artifacts.jsx'
import { taskProgress } from './task-progress.js'
import { CancelTask, reviewLabel, taskDraft, TaskReviewForm, taskStatus } from './tasks.jsx'

const text = (en, zh) => language().startsWith('zh') ? zh : en
const ended = task => ['completed', 'cancelled'].includes(task.status)
const label = task => ({ pending: text('To do', '待办'), waiting: text('Waiting for predecessors', '等待前置'), paused: text('Paused', '已暂停') }[task.status] ?? taskStatus(task.status))

function StageProgress({ task, children, roster }) {
  const progress = taskProgress(task, children)
  const phases = { paused: text('Paused', '已暂停'), cancelled: text('Cancelled', '已取消'), completed: text('Accepted', '已验收'), blocked: text('Needs attention', '需要处理'), review: text('Checking results', '检查成员回报'), running: text('Members working', '成员执行中'), 'final-review': text('Final acceptance', '等待整体验收'), waiting: text('Waiting for prerequisites or dispatch', '等待前置或安排') }
  return <section className="mek-stage-progress" aria-label={text('Task stages', '任务阶段')}>
    <div role="status"><span>{phases[task.status === 'blocked' ? 'blocked' : progress.phase]}</span><span>{progress.accepted}/{progress.total} {text('accepted', '已验收')}</span></div>
    <div className="mek-stage-track" role="progressbar" aria-label={text('Accepted stages', '已验收阶段')} aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.accepted}><span style={{ width: `${100 * progress.accepted / progress.total}%` }} /></div>
    <ol>{children.map((item, index) => <li key={item.id} data-state={item.status} title={`${item.title} · ${label(item)}`}><span aria-hidden="true">{item.status === 'completed' ? '✓' : index + 1}</span><span>{item.title}<small>{item.worker ? `${roster.byId[item.worker]?.name ?? text('Member unavailable', '成员不可用')} · ` : ''}{label(item)}</small></span></li>)}</ol>
  </section>
}

function CardQuestion({ task, operation, busy, draft }) {
  const [answer, update] = React.useState(() => draft?.read() ?? '')
  const setAnswer = value => { update(value); draft?.write(value) }
  const [error, setError] = React.useState('')
  const decision = task.decision
  const submit = async event => {
    event.preventDefault()
    setError('')
    try {
      await operation(task, 'answer', { decisionId: decision.id, answer: answer.trim() }, true)
      draft?.clear()
    }
    catch (failure) { setError(failure.message) }
  }
  return <form className="mek-task-review" onSubmit={submit}>
    <strong>{decision.question}</strong>
    {decision.detail && <p>{decision.detail}</p>}
    {decision.options?.length > 0 && <div className="mek-todo-actions">{decision.options.map((option, i) => {
      const value = typeof option === 'string' ? option : option.label
      return value ? <button type="button" key={i} disabled={busy} onClick={() => setAnswer(value)}>{value}</button> : null
    })}</div>}
    <label>{text('Your answer', '你的回复')}<textarea value={answer} onChange={event => setAnswer(event.target.value)} required rows={2} /></label>
    {error && <p role="alert">{error}</p>}
    <div className="mek-todo-actions">
      {task.startRequested && <button type="button" disabled={busy} onClick={() => operation(task, 'pause')}>{text('Pause', '暂停')}</button>}
      <button type="submit" data-primary="" disabled={busy || !answer.trim()}>{text('Send answer', '发送回复')}</button>
    </div>
  </form>
}

export function TodoCard(props) {
  const [review, setReview] = React.useState(null)
  const current = review && props.tasks.find(item => item.id === review.task.id)
  return <TodoRow {...props} review={current && !ended(current) && !props.roster.readOnly ? review : null} setReview={setReview} />
}

function TodoRow({ task, tasks, sheet, roster, busy, operation, child = false, initiallyOpen, ctx, onBoard = false, focusTaskId, openBoardTask, team, review, setReview }) {
  const reviewing = review?.task.id === task.id
  const unfinished = child ? [] : tasks.filter(item => item.id !== task.id && (item.rootId === task.id || item.parentId === task.id) && !ended(item))
  const children = tasks.filter(item => item.parentId === task.id).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
  const attention = !ended(task) && children.find(item => ['blocked', 'failed', 'unknown', 'needs_report', 'review'].includes(item.status))
  const finalReview = !ended(task) && task.status !== 'blocked' && !task.paused && task.startRequested && children.length > 0 && children.every(item => item.status === 'completed')
  const paused = task.paused || task.status === 'paused'
  const waitForParent = child && !tasks.find(item => item.id === task.parentId)?.startRequested
  const boardReview = !paused && task.boardLink && (task.status === 'review' || task.decision)
  const action = task.status === 'needs_report' && task.assignment?.resultAt && task.assignment.result?.trim() ? 'report'
    : task.status === 'review' || finalReview ? 'accept'
      : ['blocked', 'failed'].includes(task.status) && ['blocked', 'failed', 'completed'].includes(task.assignment?.status) ? 'retry' : undefined
  const question = onBoard && task.decision && !paused && !boardReview && !roster.readOnly && !ended(task)
  const interrupted = task.cancelledChildren > 0 && task.status === 'blocked'
  const report = task.assignment?.report
  const Container = sheet ? 'article' : 'details'
  return <Container open={sheet ? undefined : initiallyOpen} className={`mek-todo${child ? ' mek-todo-child' : ''}`} data-todo-id={task.id} data-task-state={task.status}>
    {sheet ? sheet({ task, todo: true, busy, unfinished: unfinished.length, pending: !!review, canRestoreChild: children.some(item => item.canRestore),
      status: interrupted ? task.status : attention?.status ?? (finalReview ? 'final_review' : task.status), scope: unfinished.map(item => [item.id, item.revision]),
      cancel: () => operation(task, 'cancel', {}, true),
    }) : <summary><span className="mek-todo-title">{task.projectTitle && !child && <small>{task.projectTitle}</small>}{task.title}</span><span>{label(attention ?? (finalReview ? { status: 'final_review' } : task))}</span></summary>}
    <div className="mek-todo-content">
      {children.length > 0 && <StageProgress task={task} children={children} roster={roster} />}
      {!sheet && <small className="mek-task-meta">{[
        task.parentId && text('Group assignment', '群任务分派'),
        task.worker && (roster.byId[task.worker]?.name ?? text('Member unavailable', '成员不可用')),
        task.reviewer && (task.reviewer === 'user' ? text('You review', '由你验收') : text('Coordinator reviews', '由群管理员验收')),
      ].filter(Boolean).join(' · ')}</small>}
      {question && !review
        ? <CardQuestion key={JSON.stringify([task.decision.id, task.revision])} task={task} busy={busy} operation={operation}
          draft={taskDraft(team, 'answer', task.id, task.decision.id, task.decision.question)} />
        : typeof task.waitForUser === 'string' && <p role="status">{task.waitForUser}</p>}
      {task.assignment?.repeatedOutcome && <p role="status">{text('No new evidence in consecutive attempts. Review the result and change approach before retrying.', '连续返工未增加证据，请核对已有结果并换一种方法。')}</p>}
      {!ended(task) && !paused && waitForParent ? <p role="status">{text('Start the main task first.', '请先开始主任务。')}</p>
        : task.queueReason && <p role="status">{{ manual: text('Manual start only', '等待手动开始'), capacity: text('Waiting for a free slot', '等待会话并发名额'), worker: text('Waiting for the assignee', '等待执行人空闲') }[task.queueReason]}</p>}
      {task.reason && !(sheet && interrupted) && <p role="status">{paused ? text('Dispatch paused. Existing operations may still be running.', '已暂停派工，已经开始的操作可能仍在运行。') : task.reason}</p>}
      {task.predecessors?.length > 0 && <p>{text('After: ', '前置：')}{task.predecessors.map(item => `${item.title} · ${label(item)}`).join(' / ')}</p>}
      {!sheet && task.instruction && task.instruction !== task.title && <p>{task.instruction}</p>}
      {report && <section className="mek-task-report"><strong>{text('Member report', '成员回报')}</strong>
        <p>{report.summary}</p>
        {report.verification?.map((entry, i) => <p key={i}><strong>{entry.result === 'passed' ? text('Passed', '通过') : entry.result === 'failed' ? text('Failed', '未通过') : text('Unverified', '未验证')} · {entry.criterion}</strong><br />{entry.evidence}</p>)}
        {report.evidence && <><strong>{text('Evidence', '交付证据')}</strong><p>{report.evidence}</p></>}
      </section>}
      {!report && task.assignment?.result && <p>{task.assignment.result}</p>}
      {ctx && report?.artifacts?.length > 0 && <Artifacts values={report.artifacts} sessionId={report.sourceSessionId ?? task.assignment.sessionId} ctx={ctx} />}
      {(!sheet || task.startRequested) && task.criteria?.length > 0 && !reviewing && !task.acceptance && <details className="mek-task-criteria"><summary>{text('Acceptance criteria', '验收要求')} · {task.criteria.length}</summary><ol>{task.criteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ol></details>}
      {(task.workDir || task.attachments?.length > 0 || (ctx && task.assignment?.sessionId)) && <details className="mek-task-execution">
        <summary>{text('Execution details', '执行信息')}</summary>
        {task.workDir && <p>{text('Working directory', '工作目录')} · {task.workDir}</p>}
        {task.attachments?.length > 0 && <><small>{text('Attachment references', '附件引用')}</small><ul>{task.attachments.map((item, i) => <li key={i}>{item}</li>)}</ul></>}
        {ctx && task.assignment?.sessionId && <button type="button" className="bt-soft" onClick={() => {
          ctx.uiWorkspace.openSession(task.assignment.sessionId)
          ctx.layout.selectPanel(null)
        }}>{text('Open execution session', '查看执行会话')}</button>}
      </details>}
      {onBoard && task.attemptHistory?.length > 1 && <details className="mek-board-attempts"><summary>{text('Previous attempts', '过往交付')}</summary>
        <ol>{task.attemptHistory.slice(0, -1).map(attempt => <li key={attempt.id}>
          <span>{taskStatus(attempt.status)}</span>
          {attempt.feedback && <p>{attempt.feedback}</p>}
          {(attempt.report?.summary || attempt.result) && <p>{attempt.report?.summary ?? attempt.result}</p>}
          {attempt.report?.evidence && <p>{attempt.report.evidence}</p>}
        </li>)}</ol>
      </details>}
      {task.acceptance?.checks?.map((check, i) => <p key={i}><strong>{check.criterion}</strong><br />{check.evidence}</p>)}
      {task.acceptance && <p><strong>{text('Accepted with evidence', '已检查并验收')}</strong><br />{task.acceptance.summary}<br />{task.acceptance.evidence}</p>}
      {children.map(item => <TodoRow key={item.id} task={item} tasks={tasks} roster={roster} busy={busy}
        team={team} review={review} setReview={setReview} operation={operation} ctx={ctx} onBoard={onBoard}
        openBoardTask={openBoardTask} initiallyOpen={focusTaskId === item.id || !!item.canRestore || (!!item.autoHold && !item.startRequested && !ended(item))} child />)}
      {child && task.canRestore && !roster.readOnly && !review && <>
        <p>{text('Restoring returns this subtask to the to-do list. It will only run when you start it.', '恢复后回到待办，需手动开始。')}</p>
        <div className="mek-todo-actions">
          <button type="button" disabled={busy} onClick={() => operation(task, 'restore')}>{text('Restore to to-do', '恢复为待办')}</button>
        </div>
      </>}
      {reviewing && <TaskReviewForm action={review.action}
        draft={taskDraft(team, 'todo', task.id, review.task.revision, review.task.workId, review.task.assignment?.resultAt, review.action)}
        stale={task.revision !== review.task.revision || task.assignment?.resultAt !== review.task.assignment?.resultAt || task.workId !== review.task.workId || task.paused || !!boardReview}
        pending={busy}
        initialSummary={review.action === 'report' ? review.task.assignment.result : ''}
        submit={values => operation(review.task, review.action, values, true)} close={() => setReview(null)} />}
      {!ended(task) && !roster.readOnly && !review && !question && <div className="mek-todo-actions">
        {boardReview && (openBoardTask ? <button type="button" data-primary="" onClick={() => openBoardTask(task.boardLink)}>{text('Review on project board', '在项目看板处理')}</button>
          : <p>{text('Enable Project board to review this linked card.', '请启用项目看板以处理关联卡片。')}</p>)}
        {!paused && !boardReview && action && <button type="button" data-primary="" disabled={busy}
          aria-haspopup={action === 'accept' ? 'dialog' : undefined}
          onClick={() => action === 'accept' ? team.actions.openReview(task, true) : setReview({ action, task })}>{reviewLabel(action)}</button>}
        {!task.startRequested && !interrupted && <button type="button" data-primary={sheet ? "" : undefined} disabled={busy || waitForParent || (onBoard && (task.ready === false || paused))} onClick={() => operation(task, 'start')}>{text('Start', '开始')}</button>}
        {onBoard && task.canUnqueue && <button type="button" disabled={busy} onClick={() => operation(task, 'unqueue')}>{text('Return to to-do', '移回待办')}</button>}
        {task.startRequested && (!paused || task.paused) && <button type="button" disabled={busy} onClick={() => operation(task, task.paused ? 'resume' : 'pause')}>{task.paused ? text('Resume', '继续') : text('Pause', '暂停')}</button>}
        {!sheet && !child && <CancelTask key={JSON.stringify([task.id, task.revision, ...unfinished.map(item => [item.id, item.revision])])}
          task={task} busy={busy} unfinished={unfinished.length} cancel={() => operation(task, 'cancel', {}, true)} />}
      </div>}
    </div>
  </Container>
}

export const TODO_CSS = `.mek-todos{flex:none;font-size:12px;color:var(--bt-ink);padding:0 16px;min-width:0}.mek-todo-toggle{display:flex;justify-content:space-between;width:100%;max-width:900px;margin:auto;padding:6px 0;background:transparent;border:0;color:inherit;font:inherit;cursor:pointer}.mek-todo-toggle span,.mek-todo-hint{color:var(--bt-ink-2)}.mek-todo-list{max-height:38vh;overflow:auto;max-width:900px;margin:auto;padding-bottom:8px}.mek-todo-create{display:flex;gap:6px;margin:6px 0}.mek-todo-create input{flex:1;min-width:0;padding:7px;border:1px solid var(--bt-line);border-radius:8px;background:var(--bt-card);color:inherit;font:inherit}.mek-todos button{font:inherit;color:inherit;cursor:pointer}.mek-todo-create button,.mek-todo-actions button{padding:5px 10px;border:1px solid var(--bt-line);border-radius:8px;background:transparent}.mek-todos button:disabled{opacity:.5;cursor:default}.mek-todos button:focus-visible,.mek-todos summary:focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}.mek-todo{border:1px solid var(--bt-line);border-radius:10px;margin:5px 0;min-width:0}.mek-todo summary{display:flex;align-items:flex-start;gap:10px;padding:8px;cursor:pointer}.mek-todo summary>span:last-child{flex:none;color:var(--bt-ink-2)}.mek-todo-title{flex:1;min-width:0;overflow-wrap:anywhere}.mek-todo-content{padding:0 8px 8px;overflow-wrap:anywhere}.mek-todo-content p{white-space:pre-wrap}.mek-todo-content small{display:block;color:var(--bt-ink-2)}.mek-todo-actions{display:flex;flex-wrap:wrap;gap:6px}.mek-todo-child{margin-left:4px}`

export const TASK_PROGRESS_CSS = `.mek-stage-progress{margin:0 0 12px;min-width:0}.mek-stage-progress>div:first-child{display:flex;justify-content:space-between;gap:8px;color:var(--bt-ink-2)}.mek-stage-progress>div:first-child>span:last-child{flex:none}.mek-stage-track{height:3px;background:var(--bt-hover);border-radius:4px;margin:8px 0}.mek-stage-track>span{display:block;height:100%;border-radius:inherit;background:var(--bt-accent)}.mek-stage-progress ol{list-style:none;padding:0;display:flex;flex-wrap:wrap;gap:8px}.mek-stage-progress li{display:flex;align-items:flex-start;gap:6px;flex:1 1 110px;min-width:0;max-width:100%}.mek-stage-progress li>span:first-child{flex:none;width:18px;height:18px;border:1px solid var(--bt-line);border-radius:50%;text-align:center;font-variant-numeric:tabular-nums}.mek-stage-progress li[data-state=completed]>span:first-child{color:var(--bt-accent);border-color:currentColor}.mek-stage-progress li>span:last-child{min-width:0;overflow-wrap:anywhere}.mek-stage-progress small{font-size:11px}.mek-task-criteria{margin-bottom:10px}.mek-task-criteria>summary{font-size:12px;padding:4px 0;color:var(--bt-ink-2)}`
