import React from 'react'
import { language } from '../i18n.js'

const text = (en, zh) => language().startsWith('zh') ? zh : en

function PlanTasks({ tasks }) {
  const byParent = new Map()
  for (const task of tasks) {
    const siblings = byParent.get(task.parent) ?? []
    siblings.push(task)
    byParent.set(task.parent, siblings)
  }
  const status = {
    pending: text('Pending', '未开始'), active: text('Working', '进行中'),
    blocked: text('Blocked', '被阻塞'), paused: text('Paused', '已暂停'),
    done: text('Complete', '已完成'), retired: text('Retired', '已停止'),
  }
  const branch = parent => {
    const tasks = byParent.get(parent)
    if (!tasks?.length) return null
    return <ul>{tasks.map(task => <li key={task.id}>
      <details>
        <summary><span>{task.title}</span> · {status[task.status] ?? task.status}</summary>
        {task.description && <p>{task.description}</p>}
        {task.note && <p>{task.note}</p>}
        {task.details && <p>{task.details}</p>}
      </details>
      {branch(task.id)}
    </li>)}</ul>
  }
  return branch(null) ?? <p>{text('No saved steps.', '没有已保存的步骤。')}</p>
}

function Reports({ reports }) {
  if (!reports.length) return <p>{text('No saved reports in this conversation part.', '这个会话段没有已保存的报告。')}</p>
  return <div>{[...reports].sort((a, b) => b.end - a.end).map(report => <details key={report.id}>
    <summary><time dateTime={new Date(report.end).toISOString()}>{new Date(report.end).toLocaleString(language())}</time></summary>
    {[
      [text('Progress', '进展'), report.summary.progress],
      [text('Uncertainties', '待核实'), report.summary.uncertainties],
      [text('User actions', '需要处理'), report.summary.userActions],
    ].map(([title, lines]) => lines?.length > 0 && <section key={title}>
      <strong>{title}</strong>
      <ul>{lines.map((line, index) => <li key={index}>{line}</li>)}</ul>
    </section>)}
  </details>)}</div>
}

export function TimelineHistory({ card, reports }) {
  return <section className="mek-board-timeline-history" data-tree-id={card.treeId}
    aria-label={reports ? text('Saved reports', '历史报告') : text('Saved task tree', '历史任务树')}>
    {reports ? <Reports reports={card.reports} /> : <>
      {card.description && <p>{card.description}</p>}
      <PlanTasks tasks={card.tasks} />
    </>}
  </section>
}
