import React, { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ChevronRightIcon, CloseIcon, ExpandIcon, PlusIcon, SlidersIcon } from '../icons.js'
import { language } from '../i18n.js'
import { useEscape } from '../overlay-hooks.js'
import { currentPart } from '../text.js'
import { boardColumns, projectBoard } from './board-model.js'
import { PlanForm, ScheduleCard, scheduleSummary } from './todo-schedules.jsx'
import { SeenEntry, useConversationTasks } from './task-panel.jsx'
import { TaskCard, taskStatus } from './tasks.jsx'
import { TodoCard } from './todos.jsx'
import { TimelineHistory } from './timeline-history.jsx'

const text = (en, zh) => language().startsWith('zh') ? zh : en
const noCards = { cards: [], loading: false, unavailable: 0 }
const emptyBoard = () => noCards
const stop = () => () => {}
const empty = []
const noArchives = () => empty

function ExpandedBoard({ children, close }) {
  const dialog = useRef(null)
  useEscape(close)
  useLayoutEffect(() => {
    const node = dialog.current
    node.showModal()
    return () => node.close()
  }, [])
  return <dialog className="mek-board-dialog" ref={dialog} aria-label={text('Expanded task board', '展开的任务看板')}
    onCancel={event => { event.preventDefault(); close() }}>
    {children}
  </dialog>
}

function TimelineDetails({ card, timeline, ctx }) {
  const archived = useSyncExternalStore(timeline?.subscribeArchives ?? stop, timeline?.getArchives ?? noArchives)?.includes(card.sessionId)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reports, setReports] = useState(false)
  const open = async () => {
    setBusy(true)
    setError('')
    try {
      if (archived) await ctx.uiWorkspace.unarchiveSession(card.sessionId)
      timeline.openTimeline(card.sessionId)
    } catch (failure) { setError(failure.message) }
    finally { setBusy(false) }
  }
  return <>
    {timeline && <button type="button" className="bt-soft" disabled={busy} onClick={() => void open()}>
      {archived ? text('Restore part and open Timeline in DSH', '恢复会话段并在 DSH 打开时间线') : text('Open Timeline in DSH', '在 DSH 中打开时间线')} ↗
    </button>}
    {error && <p role="alert">{error}</p>}
    {card.reports?.length > 0 && <button type="button" className="bt-soft" aria-pressed={reports}
      onClick={() => setReports(!reports)}>{reports ? text('Show task tree', '查看任务树') : text('Show reports', '查看报告')}</button>}
    <TimelineHistory key={card.id} card={card} reports={reports} />
  </>
}

function boardStatus(entry) {
  const { record, kind } = entry
  if (kind === 'timeline') return ({
    blocked: text('Blocked', '被阻塞'),
    paused: text('Paused', '已暂停'), done: text('Plan complete', '计划已完成'), retired: text('Retired', '已停止'),
  })[record.status]
  if (kind === 'schedule') return scheduleSummary(record)
  if (record.status === 'waiting') return text('Waiting for prerequisites', '等待前置任务')
  if (record.status === 'paused') return text('Paused', '已暂停')
  if (['pending', 'running', 'review', 'completed'].includes(record.status)) return null
  return taskStatus(record.status)
}

function BoardTile({ entry, owner, roster, readOnly, busy, select, start, shift, drag, stopDrag, drop, movable }) {
  const { record, kind, column } = entry
  const worker = record.worker ?? record.assignee ?? record.owner ?? record.coordinator
  const name = roster.byId[worker]?.name ?? (kind === 'todo' && !worker ? owner?.name : null)
  const reviewer = column === 'review' && record.reviewer === 'coordinator' ? text('Coordinator reviews', '由管理员验收') : undefined
  const predecessor = record.status === 'waiting' && record.predecessors?.find(item => item.status !== 'completed')
  const status = boardStatus(entry)
  const summary = record.acceptance?.summary ?? record.assignment?.report?.summary ?? record.assignment?.result
  const attention = entry.needsMe && (column === 'review' ? text('Your review', '由你验收') : text('Needs you', '需要你'))
  const draggable = !readOnly && kind === 'todo' && column === 'todo'
  return <article className="mek-board-card" data-board-card={record.id} data-board-kind={kind}
    draggable={draggable} onDragStart={draggable ? event => drag(event, record.id) : undefined}
    onDragEnd={stopDrag} onDragOver={draggable ? event => event.preventDefault() : undefined}
    onDrop={draggable ? event => drop(event, record.id) : undefined}>
    <button type="button" className="mek-board-card-main" onClick={select}
      aria-label={record.title ?? record.summary}>
      <span className="mek-board-card-title"><strong>{record.title ?? record.summary}</strong><ChevronRightIcon /></span>
      {summary && <span className="mek-board-summary">{summary}</span>}
      {(name || kind === 'timeline' || status || reviewer || predecessor || attention) && <span className="mek-board-card-meta">
        {name && <span>{name}</span>}
        {kind === 'timeline' && <span>{text('Task tree', '任务树')}</span>}
        {status && <span className="mek-board-state">{status}</span>}
        {reviewer && <span>{reviewer}</span>}
        {predecessor && <span>{predecessor.title}</span>}
        {attention && <span className="mek-board-attention">{attention}</span>}
      </span>}
    </button>
    {draggable && <div className="mek-board-card-actions">
      <button type="button" className="bt-soft" disabled={busy || record.ready === false || record.status === 'waiting' || record.paused} onClick={start}>{text('Start', '开始')}</button>
      {movable && <>
        <button type="button" className="bt-soft" aria-label={text('Move earlier', '向前移动')} disabled={busy || !movable.earlier} onClick={() => shift(-1)}>↑</button>
        <button type="button" className="bt-soft" aria-label={text('Move later', '向后移动')} disabled={busy || !movable.later} onClick={() => shift(1)}>↓</button>
      </>}
    </div>}
  </article>
}

export function ConversationTaskBoard({ team, ctx, sessionId, owner, group, timeline }) {
  const { roster, inbox, view, busy, error, acknowledge, mutate, operation } = useConversationTasks(team, sessionId)
  const [modal, setModal] = useState(false)
  const [selection, select] = useState('')
  const [mode, setMode] = useState('')
  const [onlyMine, setOnlyMine] = useState(false)
  const [settings, setSettings] = useState(false)
  const [showClosed, setShowClosed] = useState(false)
  const [limits, setLimits] = useState({})
  const dragged = useRef('')
  const boardRoot = useRef(null)
  const boardSessions = owner ? [currentPart(owner), ...((group ? owner.ownParts : owner.parts) ?? [])] : []
  const useCards = timeline?.useCards ?? emptyBoard
  const historical = useCards(boardSessions)
  const columns = projectBoard(view, historical.cards, boardSessions, group)
  const cards = Object.values(columns).flat()
  const selected = cards.find(entry => entry.key === selection)
  const treeRef = selected?.record.groupTimeline ?? selected?.record.groupTimelines?.[view.target]
  const selectedTimeline = selected?.kind === 'timeline' ? selected.record : historical.cards.find(card => card.sessionId === treeRef?.sessionId && card.treeId === treeRef.treeId)
  const ordered = columns.todo.filter(entry => entry.kind === 'todo')
  const eligible = ordered.filter(({ record }) => record.boardCard && !record.startRequested && !record.workId).map(entry => entry.record.id)
  const ready = eligible.length > 1 && !onlyMine
  const parallel = roster.boards?.[view.target]?.parallel ?? 0
  const readOnly = Boolean(roster.readOnly)
  const needsMe = cards.filter(entry => entry.needsMe).length
  const expandLabel = modal ? text('Close expanded board', '收起看板') : text('Expand board', '展开看板')
  const settingsLabel = text('Board settings', '看板设置')
  const workers = group ? (owner?.members ?? []).map(id => roster.byId[id]).filter(Boolean) : []
  const defaultWorker = group ? owner?.admin : owner?.id
  const dependencies = view.todos.filter(task => !task.parentId && task.id !== selected?.record.id && (group ? task.roomId === view.target : task.botId === view.target))
  const closeCard = () => {
    select('')
    setMode('')
    if (selected) requestAnimationFrame(() => {
      boardRoot.current?.querySelector(`[data-board-card="${CSS.escape(selected.record.id)}"] .mek-board-card-main`)?.focus()
    })
  }
  const reorder = (id, index) => {
    const ids = eligible.slice()
    const current = ids.indexOf(id)
    if (busy || current < 0 || index < 0 || index >= ids.length || index === current) return
    ids.splice(current, 1)
    ids.splice(index, 0, id)
    void mutate('mek-board-order', { target: view.target, ids })
  }
  const drag = (event, id) => {
    dragged.current = id
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', id)
  }
  const stopDrag = () => { dragged.current = '' }
  const start = task => void operation(task, 'start')
  const drop = (event, id) => {
    event.preventDefault()
    event.stopPropagation()
    if (dragged.current) reorder(dragged.current, eligible.indexOf(id))
    stopDrag()
  }
  const dropStart = event => {
    event.preventDefault()
    const item = ordered.find(entry => entry.record.id === dragged.current)
    if (item && !busy && !readOnly && item.record.ready !== false && !item.record.paused && item.record.status !== 'waiting') start(item.record)
    stopDrag()
  }
  const expand = () => { setModal(!modal); stopDrag() }
  const renderTile = entry => {
    const index = eligible.indexOf(entry.record.id)
    const tile = <BoardTile entry={entry} owner={owner} roster={roster} readOnly={readOnly} busy={busy}
      select={() => { select(entry.key); if (entry.bucket) inbox.acknowledge(entry) }}
      start={() => start(entry.record)} shift={delta => reorder(entry.record.id, index + delta)} drag={drag} stopDrag={stopDrag} drop={drop}
      movable={ready && index >= 0 && { earlier: index > 0, later: index < eligible.length - 1 }} />
    return entry.bucket ? <SeenEntry key={entry.key} entry={entry} inbox={inbox}>{tile}</SeenEntry> : <React.Fragment key={entry.key}>{tile}</React.Fragment>
  }
  const content = <section ref={boardRoot} className="mek-task-panel mek-board" aria-label={text('Task board', '任务看板')} data-board-expanded={modal || undefined}>
    <header className="mek-board-toolbar">
      {modal && <strong className="mek-board-title">{owner?.name ?? text('Task board', '任务看板')}</strong>}
      <div className="mek-board-toolbar-actions">
        <button type="button" className="bt-soft bt-soft-sm mek-board-filter" aria-pressed={onlyMine} onClick={() => { setOnlyMine(!onlyMine); closeCard() }}>{text('Needs me', '需要我')}{needsMe > 0 && <span>{needsMe}</span>}</button>
        {!readOnly && <button type="button" className="bt-soft bt-soft-sm mek-board-primary" onClick={() => { closeCard(); setMode('new') }}><PlusIcon />{text('Add card', '新建卡片')}</button>}
        {!readOnly && <button type="button" className="bt-soft bt-soft-sm mek-board-icon" aria-expanded={settings} aria-label={settingsLabel} title={settingsLabel} onClick={() => setSettings(!settings)}><SlidersIcon /></button>}
        <button type="button" className="bt-soft bt-soft-sm mek-board-icon" aria-label={expandLabel} title={expandLabel} onClick={expand}>{modal ? <CloseIcon /> : <ExpandIcon />}</button>
      </div>
    </header>
    {settings && !readOnly && <form className="mek-board-settings" onSubmit={event => {
      event.preventDefault()
      const data = new FormData(event.currentTarget)
      void mutate('mek-board-settings', { target: view.target, parallel: data.has('auto') ? Number(data.get('parallel')) : 0 })
    }}>
      <label><input type="checkbox" name="auto" key={`auto:${parallel}`} defaultChecked={parallel > 0} />{text('Start ready cards automatically', '自动开始符合条件的卡片')}</label>
      <label>{text('Concurrent cards', '同时执行数')}<input type="number" name="parallel" key={parallel} min={1} max={20} defaultValue={parallel || 5} required /></label>
      <button type="submit" className="bt-soft" disabled={busy}>{text('Save settings', '保存设置')}</button>
    </form>}
    {error && <p role="alert" className="mek-board-error">{error}</p>}
    {!selected && mode === 'new' && <PlanForm board target={view.target} predecessors={dependencies} workers={workers} defaultWorker={defaultWorker} available={roster.todoSchedules?.available} busy={busy} save={mutate} close={closeCard} />}
    {selected ? <div className="mek-board-detail">
      <div className="mek-board-card-actions">
        <button type="button" className="bt-soft" onClick={closeCard}>{text('Back to board', '返回看板')}</button>
        {selectedTimeline && selected.kind !== 'timeline' && <button type="button" className="bt-soft" onClick={() => setMode(mode === 'timeline' ? '' : 'timeline')}>
          {mode === 'timeline' ? text('Card details', '卡片详情') : text('Open task tree', '打开任务树')}
        </button>}
      </div>
      {selectedTimeline && (selected.kind === 'timeline' || mode === 'timeline') ? <>
        {selected.kind === 'timeline' && <h2>{selected.record.title}</h2>}
        <TimelineDetails card={selectedTimeline} timeline={timeline} ctx={ctx} />
      </> : selected.kind === 'legacy' ? <TaskCard initiallyOpen task={selected.record} roster={roster} team={team} ctx={ctx} compact onChanged={acknowledge} />
        : selected.kind === 'schedule' ? <ScheduleCard rule={selected.record} busy={busy} mutate={mutate} initiallyOpen />
        : <>
          {mode === 'edit' ? <PlanForm board existing={selected.record} target={view.target} predecessors={dependencies} workers={workers} defaultWorker={defaultWorker} busy={busy} save={mutate} close={() => setMode('')} />
            : <>
              {!readOnly && !selected.record.startRequested && <button type="button" className="bt-soft" onClick={() => setMode('edit')}>{text('Edit card', '编辑卡片')}</button>}
              <TodoCard initiallyOpen task={selected.record} tasks={view.todos} roster={roster} busy={busy} operation={operation} ctx={ctx} onBoard />
            </>}
        </>}
    </div> : mode !== 'new' && <>
      <div className="mek-board-columns">
        {boardColumns.map(({ id, title }) => {
          const list = onlyMine ? columns[id].filter(entry => entry.needsMe) : columns[id]
          const limit = limits[id] ?? 12
          return <section key={id} className="mek-board-column" aria-label={text(...title)} data-board-column={id} data-empty={list.length === 0 || undefined}
            onDragOver={id === 'doing' ? event => { if (dragged.current) event.preventDefault() } : undefined}
            onDrop={id === 'doing' ? dropStart : undefined}>
            <h2>{text(...title)} <span className="mek-board-count">{list.length}</span></h2>
            {list.slice(0, limit).map(renderTile)}
            {list.length > limit && <button type="button" className="bt-soft" onClick={() => setLimits(value => ({ ...value, [id]: limit + 12 }))}>{text('Show more', '显示更多')}</button>}
          </section>
        })}
      </div>
      {!onlyMine && columns.closed.length > 0 && <details className="mek-board-closed" open={showClosed} onToggle={event => setShowClosed(event.currentTarget.open)}>
        <summary>{text('Closed cards', '已归档或取消')} · {columns.closed.length}</summary>
        {showClosed && columns.closed.slice(0, limits.closed ?? 12).map(renderTile)}
        {showClosed && columns.closed.length > (limits.closed ?? 12) && <button type="button" className="bt-soft"
          onClick={() => setLimits(value => ({ ...value, closed: (value.closed ?? 12) + 12 }))}>{text('Show more', '显示更多')}</button>}
      </details>}
      {historical.loading && <p role="status">{text('Loading task trees…', '正在加载任务树…')}</p>}
      {historical.unavailable > 0 && <p role="status">{text('Some conversation parts are unavailable.', '部分会话段暂时无法读取。')} {historical.retry && <button type="button" className="bt-soft" onClick={historical.retry}>{text('Try again', '重试')}</button>}</p>}
    </>}
  </section>
  return modal ? <ExpandedBoard close={() => setModal(false)}>{content}</ExpandedBoard> : content
}

export const BOARD_CSS = `
.mek-board{display:flex;flex-direction:column;gap:10px;min-width:0;color:var(--bt-ink);font:inherit}
.mek-board-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding-bottom:8px;border-bottom:1px solid var(--bt-line)}
.mek-board-title{font-size:15px;font-weight:650;min-width:0;overflow-wrap:anywhere}
.mek-board-toolbar-actions,.mek-board-settings,.mek-board-card-actions{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.mek-board-toolbar-actions{flex:1;justify-content:flex-end;min-width:0}
.mek-board-filter{display:inline-flex;align-items:center;gap:5px;margin-inline-end:auto}
.mek-board-dialog .mek-board-filter{margin-inline-end:0}
.mek-board-filter>span,.mek-board-count{font-variant-numeric:tabular-nums}
.mek-board-icon,.mek-board-primary{display:inline-flex;align-items:center;justify-content:center;gap:3px}
.mek-board-icon{width:28px;padding:0;background:transparent}
.mek-board-icon:hover,.mek-board-icon[aria-expanded=true]{background:var(--bt-hover)}
.mek-board-primary>svg{width:14px;height:14px}
.mek-board .mek-board-primary{color:var(--bt-accent-ink);background:var(--bt-accent)}
.mek-board .mek-board-primary:hover{background:color-mix(in srgb,var(--bt-accent) 90%,var(--bt-ink))}
.mek-board button[aria-pressed=true]{color:var(--bt-accent);background:var(--bt-hover)}
.mek-board-settings{border:1px solid var(--bt-line);border-radius:10px;padding:10px}
.mek-board-settings label{display:inline-flex;align-items:center;gap:6px}
.mek-board-settings input[type=number]{width:54px;box-sizing:border-box;color:inherit;background:var(--bt-card);border:1px solid var(--bt-line);border-radius:6px;padding:5px}
.mek-board-columns{display:grid;gap:8px;min-width:0}
.mek-board-column{display:flex;flex-direction:column;gap:5px;min-width:0;padding:7px;background:color-mix(in srgb,var(--bt-hover) 60%,var(--bt-main));border:1px solid var(--bt-line);border-radius:10px}
.mek-board-column>h2{margin:0;padding:2px 3px;font-size:12px;font-weight:650;display:flex;align-items:center;gap:6px}
.mek-board-column>h2::before{content:'';display:block;width:6px;height:6px;flex:none;border-radius:50%;background:var(--bt-ink-3)}
.mek-board-column:is([data-board-column=doing],[data-board-column=review]):not([data-empty])>h2::before{background:var(--bt-accent)}
.mek-board-column[data-empty]>h2{color:var(--bt-ink-2);font-weight:500}
.mek-board-count{margin-inline-start:auto;color:var(--bt-ink-2);font-size:11px}
.mek-board-card{border:1px solid var(--bt-line);background:var(--bt-main);border-radius:8px;min-width:0}
.mek-board-card-main{width:100%;min-width:0;display:grid;gap:4px;padding:8px 9px;background:transparent;color:inherit;border:0;font:inherit;text-align:start;cursor:pointer;border-radius:inherit;overflow-wrap:anywhere}
.mek-board-card-main:hover{background:var(--bt-hover)}
.mek-board-card-title{display:flex;align-items:flex-start;justify-content:space-between;gap:6px}
.mek-board-card-title>strong{font-size:13px;font-weight:600;line-height:1.35}
.mek-board-card-title>svg{color:var(--bt-ink-3);flex:none;margin-top:2px}
.mek-board-card-meta{display:flex;align-items:center;flex-wrap:wrap;gap:3px 7px;color:var(--bt-ink-2);font-size:11px}
.mek-board-state,.mek-board-attention{padding:1px 5px;border-radius:4px;background:var(--bt-hover)}
.mek-board-summary{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;color:var(--bt-ink-2)}
.mek-board-attention{color:var(--bt-accent);font-weight:600}
.mek-board-card-actions{padding:0 8px 6px}
.mek-board-card-actions .bt-soft{height:27px;padding:0 9px;font-size:12px}
.mek-board-closed{display:grid;gap:7px}.mek-board-closed summary{cursor:pointer;padding:5px 3px;color:var(--bt-ink-2)}
.mek-board-detail{display:flex;flex-direction:column;align-items:stretch;gap:8px;min-width:0}
.mek-board-detail>.bt-soft{align-self:flex-start}
.mek-board-detail>h2{font-size:16px;margin:6px 0;overflow-wrap:anywhere}
.mek-board-dialog{box-sizing:border-box;max-width:calc(100vw - 24px);width:1120px;max-height:calc(100dvh - 24px);border:1px solid var(--bt-line-2);border-radius:16px;background:var(--bt-main);color:var(--bt-ink);padding:16px;overscroll-behavior:contain;font:inherit}
.mek-board-dialog::backdrop{background:color-mix(in srgb,var(--bt-ink) 26%,transparent)}
.mek-board-dialog .mek-board{font-size:13px}
.mek-board-dialog .mek-board-columns{grid-template-columns:repeat(4,minmax(0,1fr));align-items:stretch}
.mek-board-dialog .mek-board-column{min-height:120px}
.mek-board-dialog .mek-board-detail{width:min(100%,700px);align-self:center}
@media(max-width:780px){.mek-board-dialog .mek-board-columns{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:480px){.mek-board-dialog .mek-board-columns{grid-template-columns:minmax(0,1fr)}.mek-board-dialog .mek-board-column{min-height:0}}
`
