import React, { useEffect, useRef, useState } from 'react'
import { ChevronDownIcon } from '../icons.js'
import { copy } from './copy.js'
import { taskStatus } from './tasks.jsx'
import { currentDelivery } from './delivery.js'

function deliveryLabel({ focus }) {
  if (focus.status === 'paused') return taskStatus(focus.status)
  if (focus.decision || typeof focus.waitForUser === 'string') return copy('Needs your reply', '等你回复')
  if (focus.phase === 'final_review') return copy('Main task ready for final review', '主任务待总验收')
  return taskStatus(focus.phase ?? focus.status)
}

function actionLabel({ focus }, readOnly) {
  if (readOnly || focus.status === 'paused') return copy('Details', '详情')
  if (focus.decision || typeof focus.waitForUser === 'string') return copy('Reply', '回复')
  switch (focus.status) {
    case 'review': return copy('Review', '验收')
    case 'needs_report': return copy('Add report', '补报告')
    case 'needs_decision': return copy('View question', '查看问题')
    case 'needs_user': return copy('Decide', '决策')
    case 'blocked': case 'failed': return copy('See blocker', '查阻塞')
    case 'unknown': return copy('Check', '核对')
    default: return copy('Details', '详情')
  }
}

function details({ record, focus, target, total, done }, roster) {
  const owner = roster.byId[record.coordinator ?? record.owner ?? record.botId]?.name
  const worker = roster.byId[focus.worker]?.name
  const who = [owner, worker !== owner && worker].filter(Boolean).join(' → ')
  const step = focus !== record && focus.title
  const project = focus.projectTitle ?? record.projectTitle
  const queue = { manual: copy('Manual start', '等待手动开始'), capacity: copy('Waiting for capacity', '等待并发名额'), worker: copy('Assignee busy', '等待执行人空闲') }[focus.queueReason]
  const checks = focus.criteriaCount ?? focus.criteria?.length
  const progress = total ? copy(`${done}/${total} accepted`, `已验收 ${done}/${total}`) : checks && copy(`${checks} checks`, `${checks} 项验收`)
  const scope = [project, roster.roomsById[target]?.name, who].filter(Boolean).join(' · ')
  return {
    title: record.title || record.summary || copy('Task', '任务'),
    caption: [scope, step, queue, progress, focus.decision?.question].filter(Boolean).join(' · '),
    scope: [scope, step || queue].filter(Boolean).join(' · '),
  }
}

export function DeliveryRow({ item, roster, active, onClick }) {
  const { title, scope } = details(item, roster)
  const state = deliveryLabel(item)
  return <button role="menuitem" className="mek-inbox-item" type="button" title={[title, scope, state].filter(Boolean).join('\n')}
    aria-current={active ? 'true' : undefined} onClick={onClick}>
    <span>{title}</span><small>{[scope, state].filter(Boolean).join(' · ')}</small>
  </button>
}

function TaskPicker({ items, current, roster, open }) {
  const [visible, show] = useState(false)
  const trigger = useRef(null)
  const menu = useRef(null)
  const label = copy('Choose a task', '选择任务')
  const index = items.findIndex(item => item.record.id === current?.record.id)
  useEffect(() => {
    if (!visible) return
    const panel = menu.current
    const first = panel.querySelector('[aria-current]') ?? panel.querySelector('button')
    first?.focus()
    const away = event => {
      if (!panel.contains(event.target) && !trigger.current?.contains(event.target)) show(false)
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('focusin', away)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('focusin', away)
    }
  }, [visible])
  const dismiss = () => { show(false); trigger.current?.focus() }
  const navigate = event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); dismiss(); return }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const buttons = [...menu.current.querySelectorAll('button')]
    const i = buttons.indexOf(event.target)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (i + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
    buttons[next]?.focus()
  }
  return <>
    <button ref={trigger} type="button" className="mek-task-picker" aria-label={label} title={label}
      aria-haspopup="menu" aria-expanded={visible} onClick={() => show(!visible)}>
      {index < 0 ? copy(`Other tasks (${items.length})`, `其他任务（${items.length}）`) : `${index + 1}/${items.length}`}<ChevronDownIcon />
    </button>
    {visible && <div ref={menu} className="mek-inbox-menu mek-picker-menu" role="menu" aria-label={label} onKeyDown={navigate}>
      {items.map((item, i) => <DeliveryRow key={item.record.id} item={item} active={i === index} roster={roster} onClick={() => {
        dismiss()
        open(item)
      }} />)}
    </div>}
  </>
}

export function Delivery({ items, roster, open, sourceId }) {
  const [folded, fold] = useState(false)
  if (!items.length) return null
  const item = currentDelivery(items, sourceId, roster.todos)
  const picker = <TaskPicker items={items} current={item} roster={roster} open={open} />
  if (!item) return <section className="mek-delivery mek-other-tasks">{picker}</section>
  const { title, caption } = details(item, roster)
  const collapsed = folded && caption
  return <section className="mek-delivery" aria-label={copy('Current delivery', '当前交付')} data-attention={item.attention || undefined}>
    <div className="mek-delivery-row" data-folded={collapsed || undefined}>
      <button type="button" className="mek-delivery-main" onClick={() => open(item)} title={[title, caption, item.focus.workDir].filter(Boolean).join('\n')}>
        <span className="mek-delivery-top"><strong>{deliveryLabel(item)}</strong>{title}</span>
      </button>
      {!collapsed && caption && <small className="mek-delivery-caption" title={caption}>{caption}</small>}
      {items.length > 1 && picker}
      <button type="button" className="mek-delivery-action" onClick={() => open(item, true)}>{actionLabel(item, roster.readOnly)}</button>
      {caption && <button type="button" className="mek-delivery-fold" aria-expanded={!folded} aria-label={copy('Toggle summary', '展开或收起摘要')} onClick={() => fold(!folded)}><ChevronDownIcon /></button>}
    </div>
  </section>
}

export const DELIVERY_CSS = `
.mek-delivery{container-type:inline-size;position:relative;flex:none;min-width:0;margin:8px 12px 0;color:var(--bt-ink);font:13px/1.5 var(--bt-font)}
.mek-delivery:has(.mek-picker-menu){z-index:30}
.mek-delivery-row{display:grid;grid-template-columns:minmax(0,1fr) auto auto auto;align-items:center;column-gap:5px;padding:7px 8px 7px 14px;border:1px solid var(--bt-line);border-radius:12px;background:var(--bt-card)}
.mek-delivery button,.mek-inbox-count{border:0;background:transparent;color:var(--bt-ink-2);font:inherit;cursor:pointer;border-radius:8px;padding:5px;min-height:32px;box-sizing:border-box;white-space:nowrap}
.mek-delivery button:hover,.mek-inbox-count:hover,.mek-inbox-menu .mek-inbox-item[aria-current]{background:var(--bt-hover)}
.mek-delivery button:focus-visible{outline:2px solid var(--bt-accent);outline-offset:1px}
.mek-delivery .mek-delivery-main{grid-area:1/1;min-width:0;min-height:22px;padding:0;text-align:left;color:inherit}
.mek-delivery-top,.mek-delivery-caption{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mek-delivery-top{font-weight:500;font-size:14px}
.mek-delivery-top strong{font-weight:600;font-size:12px;color:var(--bt-ink-2);margin-inline-end:9px}
.mek-delivery-caption{grid-area:2/1;font-size:12px;color:var(--bt-ink-2);margin-top:2px}
.mek-delivery-row>.mek-task-picker{grid-area:1/2/3}
.mek-task-picker,.mek-delivery-fold{display:flex;align-items:center;justify-content:center;gap:3px;font-variant-numeric:tabular-nums}
.mek-delivery .mek-delivery-action,.mek-inbox-count{grid-area:1/3/3;padding:5px 12px;font-weight:500;color:var(--bt-accent);background:color-mix(in srgb,var(--bt-accent) 9%,transparent)}
.mek-delivery .mek-delivery-fold{grid-area:1/4/3;width:32px}
.mek-delivery-fold[aria-expanded=true] svg{transform:rotate(180deg)}
.mek-delivery[data-attention] .mek-delivery-top strong{color:var(--bt-accent)}
.mek-inbox-count{grid-area:1/1;justify-self:start;max-width:100%;overflow:hidden;text-overflow:ellipsis;font-size:13px}
.mek-inbox-menu{position:absolute;max-height:min(420px,55dvh);overflow:auto;overscroll-behavior:contain;box-sizing:border-box}
.mek-inbox-menu.mek-picker-menu{right:0;top:calc(100% + 4px);width:min(380px,100%);padding:6px;background:var(--bt-card);border-radius:12px;border:1px solid var(--bt-line);box-shadow:0 10px 30px rgb(0 0 0 / .12)}
.mek-team-header .mek-inbox-menu{width:min(360px,calc(100% - 16px))}
.mek-inbox-menu button.mek-inbox-item{display:grid;gap:4px;text-align:left;width:100%;padding:10px 12px;height:auto;min-height:48px;min-width:0;grid-template-columns:minmax(0,1fr);color:var(--bt-ink);white-space:normal}
.mek-inbox-item>span,.mek-inbox-item>small{display:block;font-size:14px;line-height:1.45;white-space:normal;overflow-wrap:anywhere}
.mek-inbox-item>small{font-size:12px;color:var(--bt-ink-2)}
.mek-team-tools .mek-inbox-badge{position:absolute;top:1px;right:1px;border-radius:999px;padding:0 4px;font:11px/15px var(--bt-font);background:var(--bt-accent);color:white}
@container (max-width:540px){
  .mek-delivery-row{padding:4px 5px 4px 12px;column-gap:4px}
  .mek-delivery-row button,.mek-other-tasks .mek-task-picker{min-width:44px;min-height:44px}
  .mek-delivery .mek-delivery-main{grid-column:1/4;min-height:44px;white-space:normal}
  .mek-delivery-top{white-space:normal;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
  .mek-delivery-row>.mek-delivery-fold{grid-area:1/4}
  .mek-delivery-row>.mek-task-picker{grid-area:2/2}
  .mek-delivery-row>.mek-delivery-action{grid-area:2/3/3/5;padding:6px 10px}
  .mek-delivery-row[data-folded] .mek-delivery-top{-webkit-line-clamp:1}
  .mek-delivery-row[data-folded] .mek-delivery-main{grid-column:1/2}
  .mek-delivery-row[data-folded]>.mek-task-picker{grid-area:1/2}
  .mek-delivery-row[data-folded]>.mek-delivery-action{grid-area:1/3}
}
`
