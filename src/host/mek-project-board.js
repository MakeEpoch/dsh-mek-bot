import { createHash } from 'node:crypto'
import { own, refuse } from './mek-safe.js'

function boardRefusal(code, message) {
  throw Object.assign(new Error(message), { code: `bot/board-${code}` })
}

function boardRequestId(projectId, cardId) {
  const key = `project-board:${projectId}:${cardId}`
  // Long workspace IDs can take the combined key past plan_todo's 150
  // character limit. Keep the identity stable across lost replies and restarts.
  return key.length <= 150 ? key : `project-board:sha256:${createHash('sha256').update(key).digest('hex')}`
}

function taskColumn(task) {
  if (['completed', 'cancelled', 'archived'].includes(task.status)) return 'done'
  if (['blocked', 'failed', 'unknown', 'needs_report'].includes(task.status)) return 'doing'
  if (task.status === 'review') return 'review'
  if (task.startRequested === false || (!task.startRequested && ['needs_start', 'waiting', 'pending'].includes(task.status))) return 'todo'
  return 'doing'
}

function needsAttention(task) {
  return Boolean(task.waitForUser || task.decision || [
    'review', 'blocked', 'failed', 'unknown', 'needs_report', 'needs_decision', 'needs_user',
    'waiting_browser', 'waiting_secret', 'waiting_approval',
  ].includes(task.status))
}

function reportOf(task) {
  return task.assignment?.report ?? task.work?.findLast(work => work.report)?.report ?? task.acceptance
}

// A pre-board to-do did not record its origin part. Segment end times identify
// the part it was created in even if the conversation now runs elsewhere.
function creationPart(subject, current, parts, createdAt) {
  if (!subject || !Number.isFinite(createdAt)) return undefined
  for (const segment of parts ?? []) {
    if (!Number.isFinite(segment.endedAt)) return undefined
    if (createdAt <= segment.endedAt) return segment.sessionId
  }
  return current
}

export function install(rt) {
  const { ctx, state } = rt
  const subscribers = new Set()
  rt.projectBoardStateSaved = () => {
    for (const notify of subscribers) {
      try { notify() } catch (error) { rt.warn('mek-bot: board subscriber failed: %s', error) }
    }
  }
  function project({ projectId, sessionIds }) {
    const workspace = ctx.workspaceRegistry.get(projectId)
    if (!workspace || !Array.isArray(sessionIds)) refuse('The selected workspace is unavailable.')
    const allowed = new Set(sessionIds)
    return { workspace, ids: new Set(workspace.sessionIds.filter(id => allowed.has(id))) }
  }
  const roomOfPart = id => rt.roomOf(rt.roomOwners.get(id) ?? rt.groupOwners.get(id)?.roomId ?? rt.pastOwners.get(id)?.roomId)
  function originOf(task) {
    if (task.originSessionId) return task.originSessionId
    const parent = task.parentId && own(state.mekTodos?.tasks, task.rootId)
    if (parent && parent !== task) return originOf(parent)
    const room = task.roomId && rt.roomOf(task.roomId)
    if (room) return creationPart(room, rt.sessionOfRoom(room), room.parts, task.createdAt)
    const root = own(state.mekTasks?.roots, task.executionId)
    if (root?.originSessionId) return root.originSessionId
    const bot = rt.botOf(task.botId)
    return creationPart(bot, rt.chatOf(task.botId), bot?.segments, task.createdAt)
  }

  function rootOrigin(root) {
    const room = roomOfPart(root.originSessionId)
    // Group member Sessions are implementation details. Their own workspace
    // may differ from the project that owns the originating group conversation.
    return room ? own(root.groupTimelines, room.id)?.sessionId
      ?? creationPart(room, rt.sessionOfRoom(room), room.parts, root.createdAt) : root.originSessionId
  }

  function sourceTarget(id) {
    const room = rt.roomOf(id)
    const bot = !room && rt.botOf(id)
    if (!room && !bot) return undefined
    return { room, bot, sessionId: room ? rt.sessionOfRoom(room) : rt.chatOf(id) }
  }

  function availableWorkers(room, workspace) {
    return room.members.map(id => rt.botOf(id)).filter(bot => {
      if (!bot) return false
      const path = rt.workDirOf({ roomId: room.id, botId: bot.id }) ?? rt.teamFolder()
      return path === workspace.path
    })
  }
  const groupHasWorker = (room, worker, workspace) => availableWorkers(room, workspace).some(bot => bot.id === worker)

  async function listTargets(source) {
    await rt.refresh()
    const { workspace, ids } = project(source)
    return [
      ...Object.values(state.bots).filter(bot => ids.has(rt.chatOf(bot.id))).map(bot => ({ id: bot.id, title: bot.name })),
      ...Object.values(state.rooms).filter(room => ids.has(rt.sessionOfRoom(room)) && groupHasWorker(room, room.admin, workspace))
        .map(room => ({ id: room.id, title: room.name, workers: availableWorkers(room, workspace).map(bot => ({ id: bot.id, title: bot.name })) })),
    ]
  }

  function matchingTodo(source, id, card) {
    const item = own(state.mekTodos?.tasks, id)
    if (!item || item.boardLink?.projectId !== source.projectId || item.boardLink.cardId !== card.id || !project(source).ids.has(originOf(item))) {
      refuse('That Bot work is unavailable for this project card.')
    }
    return item
  }

  function allowedToRun(task, source) {
    const { workspace, ids } = project(source)
    const target = sourceTarget(task.roomId ?? task.botId)
    return Boolean(target && ids.has(target.sessionId)
      && (!target.room || (groupHasWorker(target.room, target.room.admin, workspace)
        && groupHasWorker(target.room, task.worker ?? target.room.admin, workspace))))
  }

  rt.mekProjectBoardCanRun = task => {
    const projectId = task.boardLink?.projectId
    if (!projectId) return true
    const workspace = ctx.workspaceRegistry.get(projectId)
    return Boolean(workspace && allowedToRun(task, { projectId, sessionIds: workspace.sessionIds }))
  }

  function todoStatus(task) {
    const acceptedAt = task.acceptance?.at ?? task.completedAt ?? task.updatedAt
    return {
      ...(task.status === 'completed' && Number.isFinite(acceptedAt) && acceptedAt > 0 ? { acceptedAt } : {}),
      column: taskColumn(task),
      phase: task.phase ?? task.status,
      needsAttention: needsAttention(task),
      ...(task.status === 'cancelled' ? { archivedAt: task.updatedAt } : {}),
      checks: task.acceptance?.checks,
      report: reportOf(task),
      sessionId: task.assignment?.sessionId ?? originOf(task),
      waitForUser: task.waitForUser,
      decision: task.decision,
      groupTimeline: task.groupTimeline,
      version: task.revision,
    }
  }

  async function dispatch(source) {
    await rt.refresh()
    const { card, projectId, operationId } = source
    if (!card?.bot?.target || typeof operationId !== 'string' || !operationId) boardRefusal('rejected', 'Choose a Bot target and retry.')
    const target = sourceTarget(card.bot.target)
    const { workspace, ids } = project(source)
    const linked = () => Object.values(state.mekTodos?.tasks ?? {}).find(item => item.boardLink?.projectId === projectId && item.boardLink.cardId === card.id)
    const previous = linked()
    if (previous?.startRequested || previous?.workId) return { id: previous.id }
    const worker = card.bot.worker ?? target?.room?.admin ?? target?.bot?.id
    const acceptedTarget = target?.room ? groupHasWorker(target.room, target.room.admin, workspace) && groupHasWorker(target.room, worker, workspace)
      : worker === target?.bot?.id
    if (!target || !ids.has(target.sessionId) || !acceptedTarget) {
      boardRefusal('rejected', 'The Bot target or worker is no longer in this project.')
    }
    let task = previous
    if (!task) {
      try {
        task = await rt.mekTodoAction('mek-todo-plan', {
          target: card.bot.target, worker, requestId: boardRequestId(projectId, card.id),
          title: card.title, instruction: card.instruction?.trim() || card.title, criteria: card.criteria, attachments: card.attachments,
          boardCard: true, reviewer: 'user', autoHold: true,
        }, undefined, undefined, false, { projectId, cardId: card.id, sessionId: target.sessionId })
      } catch (error) {
        // Only a refusal before a plan exists releases the Board's intent.
        // Storage failures and lost receipts must reconcile the original operation.
        if (error?.code === 'bot/refused' && !linked()) boardRefusal('rejected', error.message)
        throw error
      }
      if (task.id !== linked()?.id) boardRefusal('rejected', 'This request belongs to a different task.')
    }
    try {
      await rt.mekTodoAction('mek-todo-start', { id: task.id, revision: task.revision })
    } catch (error) {
      const latest = matchingTodo(source, task.id, card)
      if (!latest.startRequested && !latest.workId) throw error
    }
    return { id: task.id }
  }

  async function read(source) {
    await rt.refresh()
    matchingTodo(source, source.id, source.card)
    return todoStatus(rt.mekTodoView(source.id))
  }

  async function review(source) {
    await rt.refresh()
    const { id, card, operationId, action } = source
    const existing = own(state.mekTodos?.tasks, id)
    if (!existing || existing.boardLink?.projectId !== source.projectId || existing.boardLink?.cardId !== card.id) {
      boardRefusal('rejected', 'That Bot work is unavailable for this project card.')
    }
    const task = rt.mekTodoView(id)
    if (task.boardReviews?.includes(operationId)) return todoStatus(task)
    if (!project(source).ids.has(originOf(existing))) boardRefusal('rejected', 'That Bot work has left this project.')
    if (source.version !== undefined && source.version !== task.revision) {
      boardRefusal('stale', 'The Bot result changed. Read it again before reviewing.')
    }
    if (action === 'return' && !rt.mekProjectBoardCanRun(task)) boardRefusal('rejected', 'The assigned conversation has left this project.')
    if (action === 'accept' && source.humanApproval === true && source.version !== task.revision) {
      boardRefusal('stale', 'Read the current Bot result before approval.')
    }
    const endpoint = { accept: 'mek-todo-accept', return: 'mek-todo-revise', answer: 'mek-todo-answer' }[action]
    if (!endpoint || typeof operationId !== 'string' || !operationId) boardRefusal('rejected', 'Choose a supported Bot action.')
    try {
      const result = await rt.mekTodoAction(endpoint, {
        id, revision: task.revision, humanApproval: source.humanApproval === true, summary: source.summary, evidence: source.evidence, checks: source.checks,
        feedback: source.feedback, answer: source.answer, decisionId: source.decisionId ?? task.decision?.id,
      }, undefined, undefined, false, undefined, { operationId, projectId: source.projectId, cardId: card.id })
      return todoStatus(result)
    } catch (error) {
      const current = own(state.mekTodos?.tasks, id)
      if (error.code === 'bot/refused' && current?.revision === task.revision && !current.boardReviews?.includes(operationId)) {
        boardRefusal('rejected', error.message)
      }
      throw error
    }
  }

  function placedProject(item) {
    const id = typeof item?.projectId === 'string' && item.projectId ? item.projectId : item?.boardLink?.projectId
    return typeof id === 'string' && id ? id : undefined
  }
  // An explicit project owns the card even when the execution session is registered
  // elsewhere. Cards without one keep the session membership they were saved with.
  function placedHere(item, source, ids, origin) {
    const explicit = placedProject(item)
    if (explicit) return explicit === source.projectId
    return ids.has(origin)
  }

  function counted(task) {
    const column = taskColumn(task)
    return column === 'review' || column === 'todo' ? { id: task.id, column } : undefined
  }

  async function listCards(source) {
    await rt.refresh()
    const { ids } = project(source)
    const result = []
    const readTodo = rt.mekTodoReader?.() ?? rt.mekTodoView
    const todos = Object.values(state.mekTodos?.tasks ?? {})
    const linked = new Set(todos.map(task => task.executionId).filter(Boolean))
    for (const item of todos) {
      const origin = originOf(item)
      if (!placedHere(item, source, ids, origin)) continue
      const task = readTodo(item.id)
      const targetId = task.roomId ?? task.botId
      const status = todoStatus(task)
      result.push({ id: task.id, targetId, originSessionId: origin, title: task.title, instruction: task.instruction,
        criteria: task.criteria, attachments: task.attachments, revision: task.revision, createdAt: task.createdAt,
        ...status, sessionId: ids.has(status.sessionId) ? status.sessionId : origin })
    }
    for (const root of Object.values(state.mekTasks?.roots ?? {})) {
      if (linked.has(root.id)) continue
      const origin = rootOrigin(root)
      if (!placedHere(root, source, ids, origin)) continue
      const task = rt.mekTaskView(root.id)
      if (!task) continue
      const room = roomOfPart(root.originSessionId)
      const acceptedAt = task.acceptedAt ?? task.updatedAt
      result.push({ id: root.id, targetId: room?.id ?? task.work?.find(work => work.fromRoom)?.fromRoom ?? task.work?.find(work => work.room)?.room ?? root.owner, originSessionId: origin, sessionId: origin,
        title: task.title, instruction: task.goal, criteria: task.criteria, column: taskColumn(task),
        phase: task.status, needsAttention: needsAttention(task),
        report: reportOf(task), createdAt: task.createdAt, groupTimeline: room && task.groupTimelines?.[room.id],
        ...(task.status === 'completed' && Number.isFinite(acceptedAt) && acceptedAt > 0 ? { acceptedAt } : {}),
        ...(['cancelled', 'archived'].includes(task.status) ? { archivedAt: task.updatedAt } : {}) })
    }
    return result
  }

  // One refresh and one pass over the saved work. Each requested project uses the
  // same placedHere rule as listCards; session ids stay inside that workspace.
  async function listPlacements(sources) {
    await rt.refresh()
    if (!Array.isArray(sources)) refuse('Choose the projects to count.')
    const buckets = sources.map(source => ({ source, ids: project(source).ids, cards: [] }))
    const readTodo = rt.mekTodoReader?.() ?? rt.mekTodoView
    const todos = Object.values(state.mekTodos?.tasks ?? {})
    const linked = new Set(todos.map(task => task.executionId).filter(Boolean))
    for (const item of todos) {
      const task = readTodo(item.id, true)
      const card = task && counted(task)
      if (!card) continue
      const origin = originOf(item)
      for (const bucket of buckets) {
        if (placedHere(item, bucket.source, bucket.ids, origin)) bucket.cards.push(card)
      }
    }
    for (const root of Object.values(state.mekTasks?.roots ?? {})) {
      if (linked.has(root.id)) continue
      const task = rt.mekTaskView(root.id)
      const card = task && !['cancelled', 'archived'].includes(task.status) && counted(task)
      if (!card) continue
      const origin = rootOrigin(root)
      for (const bucket of buckets) {
        if (placedHere(root, bucket.source, bucket.ids, origin)) bucket.cards.push(card)
      }
    }
    return buckets.map(bucket => ({ projectId: bucket.source.projectId, cards: bucket.cards }))
  }

  ctx.provide?.('mekBoardBot', {
    version: 1, listTargets, dispatch, read, review, listCards, listPlacements,
    subscribe(_source, onChange) {
      subscribers.add(onChange)
      return () => subscribers.delete(onChange)
    },
  })
}
