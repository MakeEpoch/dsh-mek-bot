// Conversation-scoped work plans. Execution remains in the existing coordinator;
// a child keeps its identity across independent work exchanges and revisions.
import { randomUUID } from 'node:crypto'
import { groupTimelineRef } from './mek-coordination.js'
import { clone, own, refuse, safeText, teamTool, writable } from './mek-safe.js'

const ended = task => ['completed', 'cancelled'].includes(task.status)
const returned = work => ['review', 'failed', 'blocked'].includes(work?.status)
const inactiveWork = work => returned(work) || ['completed', 'cancelled', 'abandoned', 'superseded'].includes(work?.status)
const boardOrder = (left, right) => (left.boardOrder ?? Infinity) - (right.boardOrder ?? Infinity) || left.createdAt - right.createdAt
const userReview = task => task?.boardCard === true && task.reviewer === 'user'
const OPEN_WORK = new Set(['queued', 'running', 'waiting_decision', 'waiting_secret', 'waiting_approval', 'waiting_browser', 'unknown'])
const rules = `## Conversation to-dos
Use plan_todo for substantive work to retain a main task before execution. Casual conversation and group announcements create no tasks.
Give title a concise intended outcome in the user's language. Preserve the actual task title across reminders, approvals and progress questions; do not copy the latest chat sentence into it. Read existing plans before continuing a task; use its id rather than creating a duplicate.
In a group only its administrator coordinates: create one main task, split work into children with parent_id, assign members and dependencies, then control_todo start the main task. A member must not start a separate private plan for a group request.
For "remember this" leave the task pending. For an explicit request to do work, plan and start within its authorized scope without asking again. Do not require a project or user-filled owner.
list_todos reads your own plans and the group work assigned to you. Follow-ups within scope update the existing task. Use exact ids; ask only when the target is ambiguous.
Dependencies mean all predecessors were accepted, not merely that a member stopped speaking. The host waits and dispatches; never poll or sleep for work.
Members use report_bot_task for their existing assignment. The coordinator reads the result, accepts each returned child with control_todo accept and concrete evidence, or revises it with feedback. Accept the main task only after all children satisfy the goal. Do not repeat completed external actions just to add evidence.
Keep routine progress internal. Deliver the final outcome in the original conversation. Pause/cancel and unknown outcomes must not be described as success. Tool approvals and secure credentials retain their original DSH boundaries.`

const boardRules = `## Conversation task board
Use list_todos to find stable cards, then plan_todo for concrete work that can be assigned, delivered and checked. A casual message is not a card. For work the user only asks to remember, set auto_hold=true and leave it in To do. For an authorized request to start now, use control_todo start. The user can set the board to auto-start eligible cards.
Set board_card=true for an independently deliverable task. Provide a concise title, self-contained instructions, explicit completion checks, needed file references, and dependencies that must be accepted first. In a group the administrator creates and assigns shared cards. A broader multi-member goal can keep a planning parent with board_card=false and distinct deliverable children. A worker continues the existing assignment and must not create another card for it.
When working a card already dispatched to you, end with report_bot_task and name the outcome, evidence, and artifacts. If it is waiting for a decision, use ask_user. Only the named reviewer accepts. For a correction reuse the existing card so the original worker can continue.
Use DSH schedule tools for ordinary timed reminders. Timeline is available for detailed checklists and existing plans. Do not create a duplicate plan in Timeline for a board card.`

export function install(rt) {
  const { ctx, state } = rt
  const hasNativeTimeline = agent => Boolean(ctx.tools.get?.('timeline_tree', agent))
  rt.mekHasNativeTimeline = hasNativeTimeline
  const data = () => {
    if (state.mekTodos && state.mekTodos.version !== 1) refuse('To-dos were saved by a newer plugin. Update before changing them.')
    return state.mekTodos ??= { version: 1, tasks: {}, requests: {} }
  }
  const all = () => Object.values(data().tasks)
  const boards = () => data().boards ?? {}
  const targetOf = task => task.roomId ?? task.botId
  const setting = target => own(boards(), target)?.parallel ?? 0
  const pending = task => task.boardCard === true && !ended(task) && !task.startRequested && !task.workId
  const boardBacklog = target => all().filter(task => targetOf(task) === target && pending(task)).sort(boardOrder)
  const get = id => { const item = own(data().tasks, id); if (!item) refuse('Unknown to-do.'); return item }
  const rootOf = task => get(task.rootId)
  const children = task => all().filter(item => item.parentId === task.id)
  const scope = task => task.roomId ? `room:${task.roomId}` : `bot:${task.botId}`
  const owner = task => task.roomId ? rt.roomOf(task.roomId)?.admin : rt.botOf(task.botId)?.id
  const manages = (task, actor) => !actor || owner(task) === actor
  const visible = (task, actor) => !actor || (task.roomId ? rt.roomOf(task.roomId)?.members.includes(actor) : task.botId === actor || task.worker === actor)
  const save = () => rt.save({ required: true })
  const bump = task => { task.revision++; task.updatedAt = Date.now() }
  const workOf = task => own(state.mekTasks?.works, task.workId)
  const executionRoot = task => own(state.mekTasks?.roots, rootOf(task).executionId)
  const paused = task => task.paused || rootOf(task).paused
  let stopped = false, pumping = null, again = false
  let dispatchVersion = 0, savedDispatchVersion = 0
  let serial = Promise.resolve()
  // A whole command includes group Session preparation and persistence. Two
  // concurrent edits cannot both pass an old revision or prepare two attempts.
  const serialized = fn => {
    const run = serial.then(fn)
    serial = run.catch(() => {})
    return run
  }
  const assertManage = (task, actor) => {
    if (!manages(task, actor)) refuse('Only this conversation’s coordinator can change the plan.')
    if (ended(rootOf(task))) refuse('This main task has ended.')
  }
  // Main-task prerequisites also constrain every child. An accepted result is
  // usable only while its own inputs and accepted children are still current.
  const predecessors = task => [...new Set([...task.dependencies, ...(task.parentId ? rootOf(task).dependencies : [])])].map(id => get(id))
  const ready = (task, seen = new Set()) => predecessors(task).every(item => accepted(item, seen))
  function validInputs(task, seen = new Set()) {
    if (seen.has(task.id)) return false
    const next = new Set(seen).add(task.id)
    return ready(task, next) && (!task.inputVersions || predecessors(task).every(item => task.inputVersions[item.id] === item.resultVersion))
  }
  function accepted(task, seen = new Set()) {
    return task.status === 'completed' && validInputs(task, seen) && children(task).every(item => accepted(item, new Set(seen).add(task.id)))
  }
  const inputVersions = task => Object.fromEntries(predecessors(task).map(item => [item.id, item.resultVersion]))
  function checkGraph(candidate) {
    const tasks = new Map(all().map(item => [item.id, item]))
    tasks.set(candidate.id, candidate)
    const visiting = new Set(), visited = new Set()
    const visit = id => {
      if (visiting.has(id)) refuse('Task dependencies would form a cycle, including parent completion.')
      if (visited.has(id)) return
      visiting.add(id)
      const task = tasks.get(id)
      for (const dep of [...task.dependencies, ...(task.parentId ? tasks.get(task.rootId).dependencies : []), ...[...tasks.values()].filter(child => child.parentId === id).map(child => child.id)]) {
        const prior = tasks.get(dep)
        if (!prior || scope(prior) !== scope(candidate)) refuse('Choose predecessor tasks in the same conversation.')
        visit(dep)
      }
      visiting.delete(id); visited.add(id)
    }
    visit(candidate.id)
  }
  function projection(task) {
    const work = workOf(task)
    let status = task.status, reason = task.error ?? ''
    if (task.status === 'completed' && !accepted(task)) {
      status = 'blocked'; reason = 'An accepted prerequisite changed. Revise and check this result again before using it.'
    } else if (!ended(task)) {
      if (paused(task)) { status = 'paused'; reason = 'Automatic dispatch is paused. Existing operations may still be running.' }
      else if (!owner(task)) { status = 'blocked'; reason = 'Choose a group administrator before dispatch.' }
      else if (work) {
        status = work.status
        if (status === 'review' && (!work.report?.evidence || work.report.status !== 'completed')) status = 'needs_report'
        if (!validInputs(task)) { status = 'blocked'; reason = 'The predecessor result changed. Review the running assignment before continuing.' }
      } else if (!ready(task)) { status = 'waiting'; reason = 'Waiting for accepted predecessor results.' }
      else if (task.startRequested && children(task).length) status = 'running'
      else if (task.startRequested) status = 'queued'
    }
    const timeline = groupTimelineRef(executionRoot(task), task.roomId)
    const sessionId = work?.sourceSessionId ?? work?.sessionId ?? (work?.to && rt.chatOf(work.to))
    const decision = work && userReview(task) ? Object.values(state.mekTasks?.decisions ?? {}).find(item => item.workId === work.id && item.status === 'open') : undefined
    const question = own(state.questions, sessionId)
    const needsUser = Boolean(work && (['waiting_approval', 'waiting_secret', 'waiting_browser'].includes(work.status)
      || (work.status === 'waiting_decision' && userReview(task)) || (OPEN_WORK.has(work.status) && question)))
    return { ...clone(task), status, reason, coordinator: owner(task) ?? null, ready: ready(task),
      ...(needsUser ? { waitForUser: decision?.question ?? question?.question ?? true } : {}),
      ...(decision ? { decision: clone({ id: decision.id, question: decision.question, options: decision.options, detail: decision.detail }) } : {}),
      ...(timeline ? { groupTimeline: timeline } : {}),
      ...(task.boardCard ? { attemptHistory: task.attempts.slice(-10).map(id => own(state.mekTasks?.works, id)).filter(Boolean).map(item => clone({
        id: item.id, status: item.status, attempt: item.attempt, createdAt: item.createdAt, resultAt: item.resultAt,
        report: item.report, result: item.result, feedback: item.revisionFeedback,
      })) } : {}),
      predecessors: predecessors(task).map(item => ({ id: item.id, title: item.title, status: item.status, resultVersion: item.resultVersion })),
      ...(work ? { assignment: clone({ id: work.id, status: work.status, report: work.report, result: work.result, resultAt: work.resultAt, attempt: work.attempt, sessionId }) } : {}) }
  }
  function view(target, actor) {
    if (target && !rt.botOf(target) && !rt.roomOf(target)) refuse('Unknown conversation.')
    return all().filter(task => visible(task, actor) && (!target || task.roomId === target || task.botId === target || (!rt.roomOf(target) && task.worker === target)))
      .sort((a, b) => Number(ended(a)) - Number(ended(b)) || b.createdAt - a.createdAt).map(projection)
  }
  function rebind(root) {
    if (ended(root)) return
    const current = owner(root), exec = executionRoot(root)
    if (!current || !exec || exec.owner === current) return
    rt.mekReassignTodoRoot(exec.id, current, root.roomId, `todo-handover:${root.id}:${current}:${root.revision}`)
    root.coordinator = current; bump(root)
    dispatchVersion++
  }
  function dispatchError(task, error, status = task.status) {
    if (task.error === error && task.status === status) return
    task.error = error
    task.status = status
    dispatchVersion++
  }
  async function dispatch() {
    const activePerBoard = new Map()
    const tasks = all()
    for (const task of tasks) {
      if (!task.boardCard || ended(task) || !task.workId || !OPEN_WORK.has(workOf(task)?.status)) continue
      const target = targetOf(task)
      activePerBoard.set(target, (activePerBoard.get(target) ?? 0) + 1)
    }
    const ordered = tasks.sort((a, b) => Number(!a.startRequested) - Number(!b.startRequested) || boardOrder(a, b))
    for (const task of ordered) {
      const root = rootOf(task)
      if (root.roomId && owner(root) && executionRoot(root)?.owner !== owner(root) && root.executionId) await rt.prepareGroupMemberTask(rt.roomOf(root.roomId), rt.botOf(owner(root)))
      rebind(root)
      const target = targetOf(task), parallel = setting(target)
      const automatic = pending(task) && !task.autoHold && parallel > 0
      if (stopped || ended(root) || ended(task) || paused(task) || (!task.startRequested && !automatic)
        || task.workId || children(task).length || !ready(task)) continue
      if (rt.mekProjectBoardCanRun?.(task) === false) {
        dispatchError(task, 'The assigned conversation has left this project.')
        continue
      }
      if (task.boardCard && parallel && (activePerBoard.get(target) ?? 0) >= parallel) continue
      const coordinator = owner(task), worker = task.worker ?? coordinator
      if (!coordinator || !rt.botOf(worker) || (task.roomId && !rt.roomOf(task.roomId)?.members.includes(worker))) {
        dispatchError(task, 'The administrator or assigned member is unavailable.')
        continue
      }
      const validate = () => {
        if (data().tasks[task.id] !== task || data().tasks[root.id] !== root || rt.readOnly() !== undefined || ended(root) || paused(task) || !ready(task) || owner(task) !== coordinator) refuse('The plan changed before dispatch.')
        if (rt.mekProjectBoardCanRun?.(task) === false) refuse('The assigned conversation has left this project.')
      }
      if (!task.parentId && !task.worker && !task.boardCard) {
        if (!task.planningNoticeId) {
          const noticeId = randomUUID()
          await rt.mekArrangeTodo({ rootId: root.executionId, owner: coordinator, roomId: root.roomId, goal: root.title, criteria: root.criteria, taskId: root.id, noticeId, validate,
            prepared: id => { root.executionId = id; root.coordinator = coordinator; root.planningNoticeId = noticeId; bump(root); dispatchVersion++ } })
        }
        continue
      }
      const occupied = tasks.some(other => other.id !== task.id && (other.worker ?? owner(other)) === worker && other.workId && !ended(other) && !inactiveWork(workOf(other)))
      if (occupied) continue
      const versions = inputVersions(task)
      const inputs = task.attachments?.length ? `\nInput references (use your available workspace and permissions):\n${task.attachments.join('\n')}` : ''
      const reviewer = userReview(task) ? 'the user reviews the result' : 'the coordinator checks the result'
      const instruction = `To-do ${task.id} under main task ${root.id}: ${task.instruction}${inputs}\nCompletion checks: ${task.criteria.join('; ')}\nAccepted prerequisites:\n${predecessors(task).map(item => `${item.title}: ${item.acceptance?.summary ?? ''}\nEvidence: ${item.acceptance?.evidence ?? ''}`).join('\n')}\nReport with report_bot_task; ${reviewer}. This dispatch does not authorize unrelated work.`
      try {
        await rt.mekDispatchTodo({ rootId: root.executionId, owner: coordinator, goal: root.title, criteria: root.criteria, roomId: task.roomId, worker, instruction, brief: task.instruction, validate,
          prepared: ids => {
            if (ended(root) || paused(task) || !ready(task) || owner(task) !== coordinator) refuse('The plan changed before dispatch.')
            root.executionId = ids.rootId; root.coordinator = coordinator
            dispatchVersion++
            if (ids.workId) {
              task.workId = ids.workId; task.attempts.push(ids.workId); task.inputVersions = versions
              if (task.boardCard) task.worker = worker
              task.startRequested = true; task.status = 'running'; delete task.error; bump(task)
              if (task.boardCard) activePerBoard.set(target, (activePerBoard.get(target) ?? 0) + 1)
            }
          } })
      } catch (error) {
        if (task.workId && !own(state.mekTasks?.outbox, task.workId)) dispatchError(task, 'Dispatch was interrupted. Check the existing work before retrying.', 'unknown')
        else dispatchError(task, error.message)
      }
    }
    if (dispatchVersion !== savedDispatchVersion) {
      const version = dispatchVersion
      await save()
      savedDispatchVersion = version
    }
  }
  async function pump() {
    if (stopped || rt.readOnly() !== undefined) return
    if (pumping) { again = true; return pumping }
    pumping = serialized(dispatch)
    try { await pumping } finally { pumping = null; if (again) { again = false; void pump().catch(error => rt.warn('mek-bot: to-do dispatch: %s', error)) } }
  }
  const kick = () => { void pump().catch(error => rt.warn('mek-bot: to-do dispatch: %s', error)) }
  async function action(endpoint, body, actor, sessionId, scheduled = false, boardLink, boardReview) {
    await rt.load()
    if (endpoint === 'mek-todo-list') return { tasks: view(body.target, actor) }
    return serialized(async () => {
      await writable(rt)
      let task
      if (endpoint === 'mek-todo-plan') {
        const existing = body.id && get(body.id), parent = body.parentId && get(body.parentId)
        if (parent?.parentId) refuse('Add children to the main task, not to another child.')
        const activeRoom = rt.groupOwners.get(sessionId)?.roomId
        const target = existing?.roomId ?? existing?.botId ?? parent?.roomId ?? parent?.botId ?? body.target ?? activeRoom ?? actor
        const room = rt.roomOf(target), bot = rt.botOf(target)
        if (!room && !bot) refuse('Choose a Bot or group conversation.')
        const originSessionId = room ? rt.sessionOfRoom(room) : rt.chatOf(bot.id)
        if (boardLink && boardLink.sessionId !== originSessionId) refuse('The selected conversation changed parts.')
        if (activeRoom && activeRoom !== room?.id) refuse('A group turn can only plan work in this group.')
        const coordinator = room ? room.admin : bot.id
        if (actor && coordinator !== actor) refuse('Only the conversation’s administrator can plan this work.')
        const key = !existing ? safeText(rt, body.requestId, 'Stable request id', 150) : undefined
        const request = key && own(data().requests, `${target}:${key}`)
        if (request) return projection(get(request))
        const isBoardCard = existing ? existing.boardCard === true || body.boardCard === true : body.boardCard === true
        if (!room && !existing && !parent && !scheduled && !isBoardCard && hasNativeTimeline()) refuse('Create new private board cards with board_card=true, or use DSH Timeline for a checklist.')
        if (parent) assertManage(parent, actor)
        task = existing ?? { id: randomUUID(), rootId: parent?.rootId, ...(parent ? { parentId: parent.id } : {}), ...(room ? { roomId: room.id } : { botId: bot.id }),
          originSessionId: parent?.originSessionId ?? originSessionId,
          ...(boardLink ? { boardLink } : {}),
          status: 'pending', dependencies: [], criteria: [], attempts: [], revision: 0, resultVersion: 0, createdAt: Date.now() }
        task.rootId ??= task.id
        if (existing) {
          assertManage(task, actor)
          if (body.revision !== task.revision) refuse('The to-do changed. Read it again before editing.')
          if (task.workId || (task.startRequested && !paused(task) && (task.parentId || task.worker))) refuse('Pause pending work before editing, or revise a returned assignment.')
        }
        const candidate = { ...task,
          title: body.title === undefined ? task.title : safeText(rt, body.title, 'Task title', 240),
          instruction: body.instruction === undefined ? task.instruction : safeText(rt, body.instruction, 'Task instructions'),
          criteria: body.criteria === undefined ? task.criteria : (Array.isArray(body.criteria) && body.criteria.length <= 20 ? body.criteria : refuse('Provide at most 20 completion checks.')).map(item => safeText(rt, item, 'Completion check', 500)),
          dependencies: body.dependencies === undefined ? task.dependencies : [...new Set(Array.isArray(body.dependencies) && body.dependencies.length <= 100 ? body.dependencies : refuse('Provide at most 100 predecessors.'))],
          ...(body.worker ? { worker: body.worker } : {}) }
        if (isBoardCard) {
          if (children(task).length) refuse('This parent groups existing work. Edit its individual cards instead.')
          candidate.boardCard = true
          if (body.autoHold !== undefined) {
            if (typeof body.autoHold !== 'boolean') refuse('Automatic start hold must be true or false.')
            candidate.autoHold = body.autoHold
          }
          candidate.reviewer = body.reviewer ?? task.reviewer ?? (actor ? 'coordinator' : 'user')
          if (!['user', 'coordinator'].includes(candidate.reviewer)) refuse('Choose a reviewer for the card.')
          candidate.worker ??= coordinator
          if (body.attachments !== undefined) {
            if (!Array.isArray(body.attachments) || body.attachments.length > 20) refuse('Provide at most 20 input references.')
            candidate.attachments = [...new Set(body.attachments.map(item => safeText(rt, item, 'Input reference', 1000)))]
          }
        }
        if (!candidate.title) refuse('Give the task a title.')
        candidate.instruction ||= candidate.title
        if (candidate.worker && (!rt.botOf(candidate.worker) || (room && !room.members.includes(candidate.worker)) || (!room && actor && candidate.worker !== actor && rt.botOf(candidate.worker)?.private))) refuse('Choose an available member.')
        if (parent?.workId || (parent?.boardCard && !existing) || ended(parent ?? task)) refuse('This task cannot gain children after dispatch or completion.')
        checkGraph(candidate)
        task = Object.assign(task, candidate)
        if (parent?.startRequested) task.startRequested = true
        bump(task); data().tasks[task.id] = task
        if (key) data().requests[`${target}:${key}`] = task.id
      } else {
        task = get(body.id)
        if (boardReview) {
          if (task.boardLink?.projectId !== boardReview.projectId || task.boardLink.cardId !== boardReview.cardId) refuse('That work belongs to another card.')
          if (task.boardReviews?.includes(boardReview.operationId)) return projection(task)
        }
        assertManage(task, actor)
        const activeRoom = rt.groupOwners.get(sessionId)?.roomId
        if (activeRoom && task.roomId !== activeRoom) refuse('A group turn can only control work in this group.')
        if (task.roomId && executionRoot(task)?.owner !== owner(task) && rootOf(task).executionId) {
          await rt.prepareGroupMemberTask(rt.roomOf(task.roomId), rt.botOf(owner(task)))
          rebind(rootOf(task))
        }
        assertManage(task, actor)
        if (body.revision !== task.revision) refuse('The to-do changed. Read it again before acting.')
        const root = rootOf(task), family = all().filter(item => item.rootId === task.id || item.id === task.id)
        const review = async run => {
          if (!boardReview) return run()
          const previous = task.boardReviews
          task.boardReviews = [...(previous ?? []).slice(-31), boardReview.operationId]
          try { return await run() }
          catch (error) { task.boardReviews = previous; throw error }
        }
        if (endpoint === 'mek-todo-start' || endpoint === 'mek-todo-resume') {
          if (ended(task)) refuse('This task has ended.')
          if (rt.mekProjectBoardCanRun?.(task) === false) refuse('The assigned conversation has left this project.')
          for (const item of family) { item.startRequested = true; item.paused = false; delete item.autoHold; bump(item) }
        } else if (endpoint === 'mek-todo-unqueue') {
          if (!task.boardCard || ended(task) || task.workId || task.planningNoticeId || children(task).length) refuse('Only a board card that has not started can move back to to-do.')
          delete task.startRequested
          task.autoHold = true
          bump(task)
        } else if (endpoint === 'mek-todo-answer') {
          const decision = own(state.mekTasks?.decisions, body.decisionId), work = workOf(task)
          if (actor || !userReview(task) || !work || decision?.workId !== work.id || decision.status !== 'open') refuse('This card has no current question for the user.')
          if (paused(task) || !validInputs(task)) refuse('Resume the card and check its prerequisites before answering.')
          const answer = safeText(rt, body.answer, 'Answer')
          await review(() => rt.mekTaskCommand('answer_bot_question', { question_id: decision.id, answer }, owner(task), { todoReview: true }))
          bump(task)
        } else if (endpoint === 'mek-todo-pause') {
          task.paused = true; bump(task)
        } else if (endpoint === 'mek-todo-cancel') {
          if (task.parentId && task.workId && !returned(workOf(task))) refuse('Cancel the main task to stop its active assignments.')
          if (!task.parentId && root.executionId) await rt.mekCancelTask(root.executionId)
          for (const item of family) if (!ended(item)) { item.status = 'cancelled'; bump(item) }
        } else if (endpoint === 'mek-todo-accept') {
          if (actor && userReview(task)) refuse('The user is the reviewer for this card.')
          const evidence = safeText(rt, body.evidence, 'Verification evidence')
          const summary = safeText(rt, body.summary, 'Accepted result')
          if (paused(task)) refuse('Resume the task before accepting a result.')
          if (!validInputs(task)) refuse('Predecessor results are not accepted or their version changed.')
          if (children(task).some(item => !accepted(item))) refuse('All child tasks must have current accepted results before the main task.')
          const work = workOf(task)
          if (work && (work.status !== 'review' || work.report?.status !== 'completed' || !work.report.evidence || !work.resultAt)) refuse('Read a completed worker report and evidence before accepting.')
          if (!work && !children(task).length) refuse('Execute the task and check its result before accepting.')
          await review(async () => {
            if (executionRoot(task) && !task.parentId) await rt.mekTaskCommand('finish_bot_task', { task_id: root.executionId, summary, checks: root.criteria.map(criterion => ({ criterion, evidence, passed: true })) }, owner(task), { todoAcceptance: { id: task.id, by: actor ?? 'user', evidence } })
          })
          if (work) work.status = 'completed'
          if (task.status !== 'completed') accept(task, { summary, evidence, by: actor ?? 'user' })
        } else if (endpoint === 'mek-todo-revise') {
          if (actor && userReview(task)) refuse('The user is the reviewer for this card.')
          if (rt.mekProjectBoardCanRun?.(task) === false) refuse('The assigned conversation has left this project.')
          const feedback = safeText(rt, body.feedback, 'Revision instructions')
          const work = workOf(task)
          const accepted = task.status === 'completed' && work?.status === 'completed'
          if (accepted) work.status = 'review'
          if (!returned(work)) refuse('Only returned work can be revised. Unknown work must be reconciled first.')
          const before = new Set(Object.keys(state.mekTasks.works))
          try { await review(() => rt.mekTaskCommand('revise_bot_task', { task_id: work.id, feedback }, owner(task), { todoReview: !actor })) }
          catch (error) { if (accepted && work.status === 'review') work.status = 'completed'; throw error }
          const next = Object.values(state.mekTasks.works).find(item => !before.has(item.id) && item.previous === work.id)
          if (!next) refuse('Revision outcome needs reconciliation.')
          if (task.workId !== next.id) refuse('Revision link needs reconciliation.')
        } else refuse('Unknown to-do operation.')
      }
      await save()
      return projection(task)
    }).then(result => { kick(); return result })
  }
  async function boardAction(endpoint, { target, parallel, ids } = {}) {
    return serialized(async () => {
      await writable(rt)
      if (typeof target !== 'string' || (!rt.botOf(target) && !rt.roomOf(target))) refuse('Unknown conversation.')
      if (endpoint === 'mek-board-settings') {
        if (!Number.isInteger(parallel) || parallel < 0 || parallel > 20) refuse('Set auto-run parallelism from 0 to 20.')
        const byTarget = data().boards ??= {}
        byTarget[target] = { parallel }
      } else if (endpoint === 'mek-board-order') {
        const cards = boardBacklog(target), existing = new Map(cards.map(card => [card.id, card]))
        if (!Array.isArray(ids) || ids.length > cards.length || new Set(ids).size !== ids.length || ids.some(id => !existing.has(id))) refuse('Refresh the board before reordering its pending cards.')
        const order = ids.map(id => existing.get(id))
        const visible = new Set(ids)
        let position = 0
        for (const [index, card] of cards.entries()) {
          const sorted = visible.has(card.id) ? order[position++] : card
          if (sorted.boardOrder === index) continue
          sorted.boardOrder = index
          bump(sorted)
        }
      } else refuse('Unknown board operation.')
      await save()
      return { parallel: setting(target) }
    }).then(result => { kick(); return result })
  }
  const accept = (task, receipt) => {
    task.status = 'completed'; task.resultVersion++; task.inputVersions = inputVersions(task)
    task.acceptance = { ...receipt, at: Date.now() }
    bump(task)
  }
  rt.mekBoardAction = boardAction
  rt.mekBoardsView = () => clone(boards())
  rt.mekTodoUserReview = work => Boolean(work && userReview(all().find(item => item.workId === work.id)))
  rt.mekTodoAction = action
  rt.mekTodoView = id => projection(get(id))
  rt.mekTodosView = () => view()
  rt.mekTodoPump = pump
  rt.mekTodoReturnOwner = rootId => {
    const root = all().find(item => item.executionId === rootId && item.roomId)
    return root && root.coordinator ? { botId: root.coordinator, roomId: root.roomId } : undefined
  }
  rt.mekPrepareTodoDelivery = async (rootId, args) => {
    const root = all().find(item => item.executionId === rootId && item.roomId)
    if (!root) return
    for (let attempt = 0; attempt < 3; attempt++) {
      const botId = owner(root)
      if (!botId) refuse('The conversation needs an administrator before delivery.')
      const target = await rt.prepareGroupMemberTask(rt.roomOf(root.roomId), rt.botOf(botId))
      if (data().tasks[root.id] !== root) break
      if (owner(root) !== botId) continue
      rebind(root)
      const nestedReply = args.role === 'reply' && own(state.mekTasks?.works, args.replyTo)?.parent
      if (['reply', 'decision', 'notice'].includes(args.role) && !nestedReply) { args.toId = botId; args.sessionId = target.sessionId }
      return
    }
    throw Object.assign(new Error('The administrator changed before delivery.'), { code: 'bot/todo-waiting' })
  }
  rt.mekTodoReviewAdvice = work => {
    const task = all().find(item => item.workId === work.id)
    if (userReview(task)) return '\n\nThe user reviews this board card. Leave it in Review.'
    return task ? `\n\n[To-do review]\nReturned work belongs to stable to-do ${task.id}, main ${task.rootId}. Use list_todos to read its current revision and report. If a structured report is missing, use read_task and supplement_bot_report with the returned work id and verified evidence from the retained result. Accept this child with control_todo accept and concrete verification evidence; revise only when further work is needed. Only accept the main to-do after all required children were checked. Do not create a new main task or repeat completed external actions.` : undefined
  }
  rt.mekTodoAllowsDelivery = workId => {
    const task = all().find(item => item.workId === workId)
    return !task || (!ended(rootOf(task)) && !paused(task) && validInputs(task))
  }
  rt.mekTodoEnded = (execution, todoAcceptance) => {
    const root = all().find(item => !item.parentId && item.executionId === execution.id)
    if (!root) return
    for (const item of all().filter(item => item.rootId === root.id && !ended(item))) {
      if (execution.status === 'cancelled') item.status = 'cancelled'
      else if (item.id === root.id) {
        accept(item, { summary: execution.summary, evidence: todoAcceptance?.evidence ?? (execution.checks ?? []).map(check => check.evidence).join('\n'),
          by: todoAcceptance?.by ?? execution.owner })
        continue
      }
      bump(item)
    }
  }
  rt.mekTodoRevised = (previous, next) => {
    const task = all().find(item => item.workId === previous.id)
    if (!task) return
    task.workId = next.id; task.attempts.push(next.id); task.status = 'running'; task.resultVersion++
    task.inputVersions = inputVersions(task)
    delete task.acceptance; bump(task)
  }
  rt.mekCanFinishTodo = (rootId, todoAcceptance) => {
    const root = all().find(item => !item.parentId && item.executionId === rootId)
    if (userReview(root) && (todoAcceptance?.id !== root.id || todoAcceptance.by !== 'user')) refuse('The user is the reviewer for this card.')
    if (root && (paused(root) || !validInputs(root) || children(root).some(item => !accepted(item)))) refuse('Accept all planned child tasks with current prerequisite results before the main task.')
  }
  rt.mekCanReviseTodo = (work, todoReview) => {
    const task = all().find(item => item.workId === work.id)
    if (userReview(task) && !todoReview) refuse('The user is the reviewer for this card.')
    if (task && (paused(task) || !ready(task))) refuse('Resume the task and accept its prerequisites before revising this result.')
  }
  rt.mekTaskSubscribe(() => kick())
  ctx.tools.guard(exec => {
    const root = rt.mekTaskForSession(exec.agent?.id)
    const plan = root && all().find(item => item.executionId === root.id)
    if (!plan || ['list_todos', 'control_todo', 'report_bot_task', 'ask_user', 'show_view', 'list_tasks', 'read_task', 'cancel_bot_task'].includes(exec.name)) return
    const workId = rt.workOf(rt.live.get(exec.agent?.id)?.info)
    const task = all().find(item => item.workId === workId)
    if (paused(plan) || (task && (!validInputs(task) || task.paused))) return 'The to-do is paused or its predecessor result changed. Report the state; do not continue external actions.'
  })
  teamTool(rt, 'list_todos', 'Read your conversation to-dos and assigned group children, including exact ids, revisions and waiting reasons.', { target: { type: 'string' } }, (args, _exec, self) => ({ tasks: view(args.target, self) }))
  teamTool(rt, 'plan_todo', 'Record or update a main to-do or child, without executing it. Only the conversation coordinator may plan. Keep a stable request_id when retrying a create. Use control_todo to start.', {
    id: { type: 'string' }, revision: { type: 'number' }, request_id: { type: 'string' }, target: { type: 'string' }, parent_id: { type: 'string' },
    title: { type: 'string', required: true }, instruction: { type: 'string' }, worker: { type: 'string' },
    criteria: { type: 'array', items: { type: 'string' } }, dependencies: { type: 'array', items: { type: 'string' } },
    board_card: { type: 'boolean' }, auto_hold: { type: 'boolean' }, reviewer: { type: 'string', enum: ['coordinator', 'user'] },
    attachments: { type: 'array', items: { type: 'string' } },
  }, (args, exec, self) => action('mek-todo-plan', { ...args, parentId: args.parent_id, requestId: args.request_id, boardCard: args.board_card, autoHold: args.auto_hold }, self, exec.agent.id))
  teamTool(rt, 'control_todo', 'Start, pause, resume, cancel, accept a checked result, or revise returned work in the same to-do. Read the current revision first. Starting the main task starts its children when predecessors are accepted.', {
    id: { type: 'string', required: true }, revision: { type: 'number', required: true }, action: { type: 'string', required: true, enum: ['start', 'pause', 'resume', 'cancel', 'accept', 'revise'] }, summary: { type: 'string' }, evidence: { type: 'string' }, feedback: { type: 'string' },
  }, (args, exec, self) => action(`mek-todo-${args.action}`, args, self, exec.agent.id))
  ctx.effect(() => ctx.systemPrompt.section({ name: 'mek-conversation-todos', order: 660, interpolate: false,
    text: context => {
      const agent = context?.agent
      if (!rt.selfOf(agent?.id)) return ''
      const member = rt.groupOwners.get(agent.id)
      if (member && hasNativeTimeline(agent)) {
        if (ctx.get?.('mekTimelineShared')) {
          return rt.roomOf(member.roomId)?.admin === member.botId
            ? rules + '\n\n' + boardRules + '\nUse Timeline for independent shared checklists. Formal group dispatch already publishes one shared Timeline task. Use MEK tools for its corrections, delegation, reports and acceptance. Do not make a second Timeline plan for the same formal task.'
            : rules + '\nThe group administrator owns the shared Timeline. Report progress through the existing group assignment.'
        }
        return rules + '\nKeep this group plan in the MEK team tools.'
      }
      return member ? rules + '\n\n' + boardRules : boardRules
    },
  }), 'mek-bot: conversation to-dos')
  ctx.effect(() => {
    const timer = setInterval(() => { void rt.load().then(pump).catch(error => rt.warn('mek-bot: to-do recovery: %s', error)) }, 5000)
    timer.unref?.()
    return () => { stopped = true; clearInterval(timer) }
  }, 'mek-bot: recover to-dos')
}
