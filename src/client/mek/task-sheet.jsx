import React, { useLayoutEffect, useRef, useState } from 'react'
import { BotMark } from '../mark.js'
import { ChatsIcon, ChevronLeftIcon, ClockIcon, CloseIcon, DotsIcon, PencilIcon } from '../icons.js'
import { copy, when } from './copy.js'
import { isEnded } from './task-views.js'
import { CancelConfirmation, taskDraft, TaskReviewForm, taskStatus } from './tasks.jsx'

function ActionIcon({ cancel }) {
  return <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
    {cancel ? <><circle cx="10" cy="10" r="7" /><path d="M5 5l10 10" /></> : <path d="M2.5 3.5h15v4h-15zM4 7.5v9h12v-9M8 11h4" />}
  </svg>
}

function ActionDialog({ children, close, title }) {
  const ref = useRef(null)
  useLayoutEffect(() => {
    const node = ref.current
    node.showModal()
    return () => node.close()
  }, [])
  return <dialog ref={ref} className="mek-review-dialog mek-sheet-dialog" aria-label={title}
    onCancel={event => { event.preventDefault(); close() }}>{children}</dialog>
}

function TaskActions({ task, team, busy, cancel, unfinished, edit, archive }) {
  const [active, setActive] = useState('')
  const trigger = useRef(null)
  const popover = useRef(null)
  const close = () => { if (!busy) { setActive(''); requestAnimationFrame(() => trigger.current?.focus()) } }
  useLayoutEffect(() => {
    if (active !== 'menu') return
    const menu = popover.current
    menu.querySelector('button')?.focus()
    // A dialog takes focus as it mounts. Only a still-open menu can dismiss itself.
    const away = event => {
      if (menu.isConnected && !menu.contains(event.target) && !trigger.current?.contains(event.target)) setActive('')
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('focusin', away)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('focusin', away)
    }
  }, [active])
  const keys = event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return }
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const items = [...popover.current.querySelectorAll('button')]
    const next = items.indexOf(event.target) + (event.key === 'ArrowUp' ? -1 : 1)
    items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (next + items.length) % items.length].focus()
  }
  const more = copy('More actions', '更多操作')
  return <div className="mek-sheet-actions">
    <button type="button" aria-label={more} title={more} aria-haspopup="menu" aria-expanded={active === 'menu'}
      disabled={busy} ref={trigger} onClick={() => setActive(active ? '' : 'menu')}><DotsIcon /></button>
    {active === 'menu' && <div className="mek-sheet-menu" role="menu" aria-label={more} ref={popover} onKeyDown={keys}>
      {edit && <button type="button" role="menuitem" onClick={() => { close(); edit() }}><PencilIcon />{copy('Edit task', '编辑任务')}</button>}
      {archive && <button type="button" role="menuitem" onClick={() => setActive('archive')}><ActionIcon />{copy('Archive task', '归档任务')}</button>}
      <button type="button" role="menuitem" data-danger="" onClick={() => setActive('cancel')}><ActionIcon cancel />{copy('Cancel entire task', '取消整个任务')}</button>
    </div>}
    {active === 'cancel' && <ActionDialog title={copy('Cancel entire task', '取消整个任务')} close={close}>
      <CancelConfirmation task={task} busy={busy} cancel={cancel} unfinished={unfinished} back={close} />
    </ActionDialog>}
    {active === 'archive' && archive && <ActionDialog title={copy('Archive task', '归档任务')} close={close}>
      <h2>{task.title || task.summary}</h2>
      <TaskReviewForm action="archive" close={close} pending={busy}
        draft={taskDraft(team, 'legacy', task.id, task.updatedAt, 'archive')}
        submit={archive} />
    </ActionDialog>}
  </div>
}

export function TaskBar({ back, close, hasStrip, children, editing, title }) {
  const detail = copy('Conversation details', '会话详情')
  return <div className="mek-sheet-bar">
    <button type="button" title={detail} aria-label={detail} onClick={back}><ChevronLeftIcon /></button>
    <strong title={title}>{title || (editing ? copy('Edit task', '编辑任务') : copy('Task details', '任务详情'))}</strong>
    {children}
    {!hasStrip && <button type="button" aria-label={copy('Close details', '关闭详情')} onClick={close}><CloseIcon /></button>}
  </div>
}

export function TaskHeading({ task, roster, team, navigation, status, pending, loading, todo, edit, archive, canRestoreChild, ...options }) {
  const owner = roster.byId[task.coordinator ?? task.botId ?? task.owner]
  const worker = roster.byId[task.worker]
  const title = task.title || task.summary || copy('Task', '任务')
  const heading = useRef(null)
  const [pinned, setPinned] = useState(false)
  useLayoutEffect(() => {
    const root = heading.current?.closest('.mek-task-drawer')
    if (!root || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([entry]) => {
      setPinned(!entry.isIntersecting && entry.boundingClientRect.top < root.getBoundingClientRect().top + 60)
    }, { root, rootMargin: '-56px 0px 0px' })
    observer.observe(heading.current)
    return () => observer.disconnect()
  }, [])
  const goal = (todo ? task.instruction : task.goal)?.trim()
  const state = status ?? task.status
  const result = !todo && ['completed', 'archived'].includes(state) && task.summary?.trim()
  const time = new Date(task.createdAt ?? 0)
  const unassigned = state === 'needs_start' && !roster.readOnly
  const interrupted = task.cancelledChildren > 0 && task.status === 'blocked'
  const goToChat = event => {
    const input = event.currentTarget.closest('.mek-bot-scene')?.querySelector('.dsb-main textarea[data-composer-input]')
    navigation.close()
    input?.focus({ preventScroll: true })
  }
  return <>
    <TaskBar {...navigation} title={pinned ? title : undefined}>
      {!loading && !pending && !roster.readOnly && !isEnded(task) &&
        <TaskActions key={JSON.stringify([task.id, task.revision, task.updatedAt, options.scope])} task={task} team={team}
          edit={edit} archive={task.canArchive && archive} {...options} />}
    </TaskBar>
    <div className="mek-sheet-intro">
      <h2 ref={heading} tabIndex={-1}>{title}</h2>
      <div className="mek-sheet-meta">
        <span className="mek-sheet-status" data-state={state}>{taskStatus(state)}</span>
        {owner && <span title={copy('Owner', '负责人')}><BotMark bot={owner} size={18} />{owner.name}</span>}
        {worker && worker !== owner && <span title={copy('Assignee', '执行人')}>{copy('Assigned to ', '执行人 ')}{worker.name}</span>}
        {time > 0 && <time title={copy('Created', '创建时间')} dateTime={time.toISOString()}><ClockIcon />{when(time)}</time>}
        {todo && task.reviewer && <span>{task.reviewer === 'user' ? copy('You review', '由你验收') : copy('Coordinator reviews', '由群管理员验收')}</span>}
        {task.projectTitle && <span>{task.projectTitle}</span>}
      </div>
    </div>
    {!loading && <div className="mek-sheet-info">
      {result && result !== title.trim() && result !== goal && <section className="mek-sheet-result">
        <h3>{copy('Delivery summary', '交付结论')}</h3><p>{result}</p>
      </section>}
      {goal && goal !== title.trim() && <section><h3>{copy('Objective', '任务目标')}</h3><p>{goal}</p></section>}
      {unassigned && <section className="mek-sheet-next">
        <ChatsIcon />
        <div><strong>{copy('Next step', '安排执行')}</strong>
          <p>{copy('Ask the owner to assign the work in chat.', '在会话中告诉负责人如何分派任务。')}</p></div>
        <button type="button" onClick={goToChat}>{copy('Back to chat', '回到会话')}</button>
      </section>}
      {interrupted && <section className="mek-sheet-next" role="status">
        <ChatsIcon />
        <div><strong>{copy(`${task.cancelledChildren} cancelled subtasks`, `已取消 ${task.cancelledChildren} 个子任务`)}</strong>
          <p>{canRestoreChild && !roster.readOnly
            ? copy('Restore the unstarted steps below or replan in chat.', '可在下方恢复未执行的子任务，或回到会话重新安排。')
            : copy('Cancelled work cannot count toward acceptance. The owner needs to replan.', '取消的子任务不能计入验收，需由负责人重新安排。')}</p></div>
        {!roster.readOnly && <button type="button" onClick={goToChat}>{copy('Back to chat', '回到会话')}</button>}
      </section>}
      {(!todo || !task.startRequested) && task.criteria?.length > 0 && <section>
        <h3>{copy('Acceptance criteria', '验收要求')}</h3>
        <ol>{task.criteria.map((criterion, i) => {
          const evidence = !todo && task.checks?.find(check => check.criterion === criterion && check.passed)?.evidence
          return <li key={i}><span aria-hidden="true">{i + 1}</span><div>{criterion}{evidence && <p>{evidence}</p>}</div></li>
        })}</ol>
      </section>}
    </div>}
  </>
}

export const SHEET_CSS = `
.bt-drawer-body.mek-task-drawer{padding:0;scroll-padding-block:60px 16px}
.mek-task-drawer .mek-task-panel{flex:none;container-type:inline-size;--sheet-pad:clamp(18px,5cqi,32px)}
.mek-task-panel [data-task-id]>article:is(.mek-task,.mek-todo){border:0;border-radius:0;padding:0;margin:0;max-width:none;overflow:visible;background:none}
.mek-sheet-bar{position:sticky;top:0;z-index:5;background:var(--bt-main);display:flex;align-items:center;padding:8px 12px;gap:4px;border-bottom:1px solid var(--bt-line)}
.mek-sheet-bar>strong{margin-inline-end:auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:14px;font-weight:600}
.mek-sheet-bar>button,.mek-sheet-actions>button{display:grid;place-items:center;width:36px;border:0;padding:0;border-radius:10px;background:none;color:var(--bt-ink-2)}
.mek-sheet-bar button>svg{width:18px;height:18px;flex:none}
.mek-sheet-bar>button:hover,.mek-sheet-actions>button:is(:hover,[aria-expanded=true]),.mek-sheet-menu button:is(:hover,:focus-visible){background:var(--bt-hover);color:var(--bt-ink)}
.mek-sheet-actions{position:relative}
.mek-sheet-menu{position:absolute;inset-inline-end:0;top:calc(100% + 4px);width:max-content;min-width:168px;max-width:calc(100cqi - 72px);padding:5px;border:1px solid var(--bt-line);border-radius:14px;background:var(--bt-main);box-shadow:var(--bt-glass-shadow)}
.mek-sheet-menu button{display:flex;align-items:center;gap:10px;width:100%;border:0;border-radius:9px;background:none;padding:9px 12px;text-align:start}
.mek-sheet-menu button[data-danger]{color:var(--bt-danger)}
.mek-sheet-menu button[data-danger]:is(:hover,:focus-visible){background:color-mix(in srgb,var(--bt-danger) 8%,transparent)}
.mek-sheet-intro,.mek-sheet-info{margin:0 var(--sheet-pad);overflow-wrap:anywhere}
.mek-sheet-intro{padding:24px 0 20px;border-bottom:1px solid var(--bt-line)}
.mek-sheet-intro h2{margin:0;font-size:clamp(19px,4cqi,23px);line-height:1.38;font-weight:650;outline:none;text-wrap:pretty}
.mek-sheet-meta{display:flex;align-items:center;flex-wrap:wrap;gap:9px 16px;margin-top:14px;color:var(--bt-ink-2);font-size:13px}
.mek-sheet-meta>span,.mek-sheet-meta>time{display:flex;align-items:center;gap:6px;min-width:0}
.mek-sheet-meta>time svg{width:15px;height:15px}
.mek-sheet-meta .mek-sheet-status{--tone:var(--bt-accent);color:color-mix(in srgb,var(--tone) 70%,var(--bt-ink));background:color-mix(in srgb,var(--tone) 10%,transparent);border-radius:7px;padding:3px 9px;font-size:12px;font-weight:550}
.mek-sheet-meta .mek-sheet-status:before{content:'';width:6px;height:6px;border-radius:50%;background:var(--tone)}
.mek-sheet-status:is([data-state=needs_start],[data-state=needs_report],[data-state=waiting]){--tone:#d38a1b}
.mek-sheet-status:is([data-state=blocked],[data-state=failed]){--tone:var(--bt-danger)}
.mek-sheet-status:is([data-state=completed],[data-state=review],[data-state=final_review]){--tone:#17986c}
.mek-sheet-info{line-height:1.7}
.mek-sheet-info>section{margin-top:22px}
.mek-sheet-info h3{font-size:14px;font-weight:600;margin:0 0 8px}
.mek-sheet-info p{margin:0;white-space:pre-wrap;text-wrap:pretty}
.mek-sheet-info ol{display:grid;gap:12px;margin:0;padding:0;list-style:none}
.mek-sheet-info li{display:flex;align-items:flex-start;gap:10px;white-space:pre-wrap;text-wrap:pretty}
.mek-sheet-info li>div{min-width:0}
.mek-sheet-info li p{margin-top:3px;color:var(--bt-ink-2)}
.mek-sheet-info .mek-sheet-result{background:var(--bt-hover);padding:14px 16px;border-radius:12px;font-size:14px}
.mek-sheet-info .mek-sheet-result h3{color:var(--bt-ink-2);font-size:12px;margin-bottom:4px}
.mek-sheet-info li>span{display:grid;place-items:center;flex:none;min-width:22px;height:22px;margin-top:1px;color:var(--bt-ink-2);background:var(--bt-hover);font-size:12px;border-radius:7px;font-weight:550}
.mek-sheet-next{display:grid;grid-template-columns:auto 1fr auto;align-items:center;gap:10px;padding:16px;background:color-mix(in srgb,var(--bt-accent) 6%,transparent);border-radius:14px}
.mek-sheet-next>svg{width:20px;height:20px;color:var(--bt-accent);align-self:start;margin-top:2px}
.mek-sheet-next p{font-size:13px;margin-top:2px;color:var(--bt-ink-2)}
.mek-sheet-next button{background:var(--bt-main);border:1px solid color-mix(in srgb,var(--bt-accent) 20%,transparent);border-radius:9px;padding:5px 12px;font-size:13px;color:var(--bt-accent);font-weight:550}
.mek-sheet-next button:hover{background:var(--bt-accent);color:var(--bt-accent-ink)}
.mek-task-panel [data-task-id]>article>:is(.mek-task-body,.mek-todo-content),.mek-sheet-editor{padding:20px var(--sheet-pad) 28px;overflow-wrap:anywhere}
.mek-task-panel [data-task-id]>article>.mek-task-body>p:first-child{margin-top:0}
.mek-task-panel .mek-task-step{padding:14px 0;border-top:1px solid var(--bt-line);align-items:center}
.mek-task-panel .mek-task-step>span{font-size:13px;color:var(--bt-ink-2);margin-inline-start:auto}
.mek-task-panel .mek-task-step p{line-height:1.7;max-height:none;overflow:visible}
.mek-sheet-editor .mek-plan-form{border:0;margin:0;padding:0;gap:16px;background:none}
.mek-sheet-editor .mek-plan-form label{font-size:13px;color:var(--bt-ink)}
.mek-sheet-editor .mek-plan-form :is(input,textarea,select){font-size:14px}
.mek-task-panel article>.mek-todo-content>.mek-task-report{margin-top:0}
.mek-task-panel article>:is(.mek-task-body,.mek-todo-content)>.mek-todo-actions:empty{display:none}
.mek-task-panel article>:is(.mek-task-body,.mek-todo-content)>.mek-todo-actions>button{padding:7px 18px;border-radius:10px;min-height:44px}
.mek-task-panel .mek-sheet-dialog{padding:22px;width:min(420px,calc(100vw - 24px));box-sizing:border-box;overflow:auto}
.mek-sheet-dialog .mek-cancel-confirm{padding:0;border:0}
.mek-sheet-dialog .mek-cancel-confirm strong{font-size:17px;font-weight:600}
.mek-sheet-dialog .mek-cancel-confirm p{margin:10px 0 20px;color:var(--bt-ink-2);text-wrap:pretty}
.mek-sheet-dialog .mek-cancel-confirm [role=alert]{color:var(--bt-danger)}
.mek-sheet-dialog .mek-review-footer{padding:4px 0 0;background:none;border:0}
.mek-sheet-dialog .mek-todo-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px}
.mek-sheet-dialog .mek-todo-actions button[data-danger]{background:var(--bt-danger);border-color:var(--bt-danger);color:var(--bt-accent-ink)}
@container (max-width:420px){
  .mek-sheet-bar{padding:6px 8px}
  .mek-sheet-meta{gap:8px 10px}
  .mek-sheet-intro{padding:18px 0 16px}
  .mek-sheet-next{grid-template-columns:auto 1fr;padding:14px}
  .mek-sheet-next button{grid-column:2;justify-self:start}
  .mek-sheet-bar>button,.mek-sheet-actions>button{min-height:44px;width:44px;flex:none}
  .mek-task-drawer .mek-task-panel :is(button,summary){min-height:44px;min-width:44px}
  .mek-sheet-editor .mek-plan-form :is(input:not([type=checkbox]),textarea,select){font-size:16px}
}
`
