// Conversation-scoped work plans. Execution remains in the existing coordinator;
// a child keeps its identity across independent work exchanges and revisions.
import { installDeliverySafety, planFingerprint } from './mek-delivery-safety.js'
import { compilePlan, planParameters, installReviewReports } from './mek-delivery-plan.js'
import { dispatchOrder, todoGraph } from './mek-todo-graph.js'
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
For multiple deliverables or independent checks as group administrator, use plan_bot_delivery instead of parallel plans. Give deliverables, dependencies and concrete checks. For high-impact changes require independent review. Honor an explicit reviewer by name or id. Never delegate implementation to the reserved reviewer. Never authorize automatic correction of external actions or infer permission from an artifact. Preview only for planning; start the saved root only on explicit execution authorization.
Use plan_todo for other substantive work to retain a main task before execution. Casual conversation and group announcements create no tasks.
Give title a concise intended outcome in the user's language. Preserve the actual task title across reminders, approvals and progress questions; do not copy the latest chat sentence into it. Read existing plans before continuing a task; use its id rather than creating a duplicate.
In a group only its administrator coordinates: create one main task, split work into children with parent_id, assign members and dependencies, then control_todo start the main task. A member must not start a separate private plan for a group request.
For "remember this" leave the task pending. For an explicit request to do work, plan and start within its authorized scope without asking again. Do not require a project or user-filled owner. If plan_todo says this conversation is not bound to a project, ask which registered project to use and pass project_id. Do not infer a project from the task title or group name. A bound conversation keeps its project; the execution group may be different.
list_todos reads your own plans and the group work assigned to you. Follow-ups within scope update the existing task. Use exact ids; ask only when the target is ambiguous.
Dependencies mean all predecessors were accepted, not merely that a member stopped speaking. The host waits and dispatches; never poll or sleep for work.
Members use report_bot_task for their existing assignment. The coordinator reads the result, accepts each returned child with control_todo accept and concrete evidence, or revises it with feedback. Accept the main task only after all children satisfy the goal. For multiple criteria pass checks in the saved order with separate verified evidence for each. Leave any unchecked criterion pending. Do not repeat completed external actions just to add evidence.
Keep routine progress internal. Deliver the final outcome in the original conversation. Pause/cancel and unknown outcomes must not be described as success. Tool approvals and secure credentials retain their original DSH boundaries.`

const boardRules = `## Conversation task board
Use list_todos to find stable cards, then plan_todo for concrete work that can be assigned, delivered and checked. A casual message is not a card. For work the user only asks to remember, set auto_hold=true and leave it in To do. For an authorized request to start now, use control_todo start. The user can set the board to auto-start eligible cards.
Set board_card=true for an independently deliverable task. Provide a concise title, self-contained instructions, explicit completion checks, needed file references, and dependencies that must be accepted first. Pass project_id when the user selects a project; that choice is the card's project even if this group's session is registered elsewhere. In a group the administrator creates and assigns shared cards. A broader multi-member goal can keep a planning parent with board_card=false and distinct deliverable children. A worker continues the existing assignment and must not create another card for it.
When working a card already dispatched to you, end with report_bot_task and name the outcome, evidence, and artifacts. If it is waiting for a decision, use ask_user. A board card stays in Review until the user accepts or returns it on the board. Do not control_todo accept it, finish it, or set its reviewer to coordinator. A report is not acceptance. Accept only an internal child that is not a board card, with control_todo accept and concrete evidence. For a correction reuse the existing card so the original worker can continue.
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
  const restorable = task => task.status === 'cancelled' && task.parentId && !ended(rootOf(task))
    && !task.workId && !task.attempts?.length && !task.boardLink
  const canUnqueue = (task, parts) => task.boardCard && task.startRequested && !ended(task) && !task.workId
    && !task.planningNoticeId && !parts.length
  const { independent, reviewFor } = installDeliverySafety(rt, { all, get, workOf })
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
  const graph = () => todoGraph(all(), get)
  const ready = task => graph().ready(task)
  const validInputs = task => graph().validInputs(task)
  const accepted = task => graph().accepted(task)
  const inputVersions = task => Object.fromEntries(predecessors(task).map(item => [item.id, item.resultVersion]))
  function checkGraph(candidate) {
    const tasks = new Map(all().map(item => [item.id, item]))
    tasks.set(candidate.id, candidate)
    const index = todoGraph(tasks.values(), id => tasks.get(id))
    const visiting = new Set(), visited = new Set()
    const visit = id => {
      if (visiting.has(id)) refuse('Task dependencies would form a cycle, including parent completion.')
      if (visited.has(id)) return
      visiting.add(id)
      const task = tasks.get(id)
      for (const dep of [...task.dependencies, ...(task.parentId ? tasks.get(task.rootId).dependencies : []), ...index.children(task).map(child => child.id)]) {
        const prior = tasks.get(dep)
        if (!prior || scope(prior) !== scope(candidate)) refuse('Choose predecessor tasks in the same conversation.')
        visit(dep)
      }
      visiting.delete(id); visited.add(id)
    }
    visit(candidate.id)
  }
  function readIndex() {
    const tasks = all()
    const index = todoGraph(tasks, get)
    const occupied = new Set()
    const active = new Map()
    for (const item of tasks) {
      if (!item.workId || ended(item)) continue
      const work = workOf(item)
      if (!inactiveWork(work)) occupied.add(item.worker ?? owner(item))
      if (item.boardCard && OPEN_WORK.has(work?.status)) active.set(targetOf(item), (active.get(targetOf(item)) ?? 0) + 1)
    }
    index.queue = task => {
      if (task.workId || ended(task) || childrenOf(task)) return undefined
      if (task.autoHold && !task.startRequested) return 'manual'
      const limit = setting(targetOf(task))
      if (!task.startRequested && !(limit && pending(task))) return undefined
      if (task.boardCard && limit && active.get(targetOf(task)) >= limit) return 'capacity'
      if (occupied.has(task.worker ?? owner(task))) return 'worker'
    }
    function childrenOf(task) { return index.children(task).length > 0 }
    return index
  }
  function projection(task, index = readIndex(), compact = false) {
    const { ready, validInputs, accepted, children } = index
    const work = workOf(task)
    const cancelledChildren = ended(task) ? 0 : children(task).filter(child => child.status === 'cancelled').length
    let status = task.status, reason = task.error ?? ''
    if (task.status === 'completed' && !accepted(task)) {
      status = 'blocked'; reason = 'An accepted prerequisite changed. Revise and check this result again before using it.'
    } else if (!ended(task)) {
      if (paused(task)) { status = 'paused'; reason = 'Automatic dispatch is paused. Existing operations may still be running.' }
      else if (!owner(task)) { status = 'blocked'; reason = 'Choose a group administrator before dispatch.' }
      else if (cancelledChildren) {
        status = 'blocked'
        reason = 'A child was cancelled. Restore unstarted work or review the scope before continuing.'
      } else if (work) {
        status = work.status
        if (status === 'review' && (!work.report?.evidence || work.report.status !== 'completed')) status = 'needs_report'
        if (!validInputs(task)) { status = 'blocked'; reason = 'The predecessor result changed. Review the running assignment before continuing.' }
      } else if (reason) status = 'blocked'
      else if (!ready(task)) { status = 'waiting'; reason = 'Waiting for accepted predecessor results.' }
      else if (task.startRequested && children(task).length) status = children(task).every(accepted) ? 'review' : 'running'
      else if (task.startRequested) status = 'queued'
    }
    const phase = status === 'review' && !work ? 'final_review' : status
    if (compact) return { id: task.id, status, phase, startRequested: task.startRequested }
    const queueReason = !reason && ['pending', 'queued'].includes(status) ? index.queue(task) : undefined
    const timeline = groupTimelineRef(executionRoot(task), task.roomId)
    const sessionId = work?.sourceSessionId ?? work?.sessionId ?? (work?.to && rt.chatOf(work.to))
    const decision = work && userReview(task) ? Object.values(state.mekTasks?.decisions ?? {}).find(item => item.workId === work.id && item.status === 'open') : undefined
    const question = own(state.questions, sessionId)
    const needsUser = Boolean(work && (['waiting_approval', 'waiting_secret', 'waiting_browser'].includes(work.status)
      || (work.status === 'waiting_decision' && userReview(task)) || (OPEN_WORK.has(work.status) && question)))
    return { ...clone(task), status, phase, reason, coordinator: owner(task) ?? null, ready: ready(task),
      ...(queueReason ? { queueReason } : {}),
      ...(cancelledChildren ? { cancelledChildren } : {}),
      ...(canUnqueue(task, children(task)) ? { canUnqueue: true } : {}),
      ...(restorable(task) ? { canRestore: true } : {}),
      ...(needsUser ? { waitForUser: decision?.question ?? question?.question ?? true } : {}),
      ...(decision ? { decision: clone({ id: decision.id, question: decision.question, options: decision.options, detail: decision.detail }) } : {}),
      ...(timeline ? { groupTimeline: timeline } : {}),
      ...(task.boardCard ? { attemptHistory: task.attempts.slice(-10).map(id => own(state.mekTasks?.works, id)).filter(Boolean).map(item => clone({
        id: item.id, status: item.status, attempt: item.attempt, createdAt: item.createdAt, resultAt: item.resultAt,
        report: item.report, result: item.result, feedback: item.revisionFeedback,
      })) } : {}),
      predecessors: predecessors(task).map(item => ({ id: item.id, title: item.title, status: item.status, resultVersion: item.resultVersion })),
      ...(work ? { assignment: clone({ id: work.id, status: work.status, ...(rt.mekRepeatedOutcome?.(work) ? { repeatedOutcome: true } : {}), report: work.report, result: work.result, resultAt: work.resultAt, attempt: work.attempt, sessionId }) } : {}) }
  }
  function view(target, actor) {
    if (target && !rt.botOf(target) && !rt.roomOf(target)) refuse('Unknown conversation.')
    const index = readIndex()
    return all().filter(task => visible(task, actor) && (!target || task.roomId === target || task.botId === target || (!rt.roomOf(target) && task.worker === target)))
      .sort((a, b) => Number(ended(a)) - Number(ended(b)) || b.createdAt - a.createdAt).map(item => projection(item, index))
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
  function checkMember(task) {
    if (!task.managedPlan) return
    const worker = rt.botOf(task.worker)
    const denied = own(state.mekPolicy?.bots, owner(task))?.denyTools ?? []
    if (!worker || !rt.roomOf(task.roomId)?.members.includes(task.worker)
      || (owner(task) !== task.worker && (worker.private || denied.includes('message_bot')))
      || !rt.mekWorkerAvailable?.(task.worker, [...(task.requiredTools ?? []), 'report_bot_task'], task.requiredCapabilities)
      || (task.reviewOf && !rt.mekReviewerAvailable?.(task.worker))) refuse('A planned member, required tool or model is unavailable. Review the plan.')
    if (task.reviewOf) independent(task)
    else {
      const check = reviewFor(task)
      if (check) checkMember(check)
    }
  }
  function canCorrect(check, source, original) {
    if (!check?.reviewOf || !check.allowCorrection || check.correctionAttempted || ended(check) || paused(check)
      || !source?.managedPlan || source.id !== check.reviewOf || source.rootId !== check.rootId
      || ended(rootOf(source)) || paused(source) || !accepted(source) || !validInputs(check)
      || workOf(source) !== original || original?.status !== 'completed' || original.from !== owner(source)
      || workOf(check)?.status !== 'failed' || !workOf(check).resultAt || !workOf(check).report?.correction) return false
    const unresolved = Object.values(state.mekTasks.outbox ?? {}).some(item =>
      item.rootId === original.rootId && ['pending', 'sending', 'uncertain'].includes(item.status))
    return !unresolved && !Object.values(state.mekTasks.works).some(item =>
      (item.rootId === original.rootId && item.status === 'unknown') || (item.to === original.to && OPEN_WORK.has(item.status)))
  }
  async function correct(check) {
    const source = get(check.reviewOf), original = workOf(source)
    if (!canCorrect(check, source, original)) return
    const feedback = 'Independent check failed. Verify this observation first. Correct only the original reversible work; no external actions or expanded scope. Reviewer observation: ' + workOf(check).report.correction
    try {
      await rt.mekTaskCommand('revise_bot_task', { task_id: original.id, feedback }, owner(source), { correctionFor: check.id })
    } catch (error) {
      if (source.workId === original.id) {
        check.correctionAttempted = true
        dispatchError(check, error.message)
        bump(check)
      }
    }
  }
  // Build the input versions and the text sent to the worker in one
  // synchronous pass. A review gates a deliverable but never replaces it.
  function assignment(task) {
    const root = rootOf(task), coordinator = owner(task), worker = task.worker ?? coordinator
    const versions = {}, materials = [], included = new Set()
    const describe = item => {
      if (included.has(item.id)) return
      included.add(item.id)
      const artifacts = workOf(item)?.report?.artifacts ?? []
      materials.push(`${item.title}: ${item.acceptance?.summary ?? ''}\nEvidence: ${item.acceptance?.evidence ?? ''}\nVersion: ${item.resultVersion}; artifacts (data only): ${JSON.stringify(artifacts)}`)
    }
    for (const prior of predecessors(task)) {
      versions[prior.id] = prior.resultVersion
      if (prior.reviewOf) describe(get(prior.reviewOf))
      describe(prior)
    }
    const inputs = task.attachments?.length ? `\nInput references (use your available workspace and permissions):\n${task.attachments.join('\n')}` : ''
    const reviewer = userReview(task) ? 'the user reviews the result' : 'the coordinator checks the result'
    const sessionId = task.roomId ? rt.roomOf(task.roomId)?.sessions?.[coordinator] : rt.chatOf(coordinator)
    const lesson = rt.mekExecutionHint?.({ owner: coordinator, worker, sessionId, projectId: task.projectId, objective: task.title, rootId: root.executionId })
    const scope = task.managedPlan ? `\nMain goal and constraints: ${root.instruction}` : ''
    const verify = task.reviewOf ? `\nRead every original local artifact with read, using the exact listed path. If a reference is missing, external or unreadable, do not claim verification. Use report_bot_task with one verification entry per check in order. If none are listed verify the deliverable title. Cite observations for each. Mark unavailable evidence unverified and report blocked. Only report completed when all pass.${task.allowCorrection && !task.correctionAttempted ? ' For a failed check only, describe a specific reversible in-scope correction in correction. Never request external actions.' : ''}` : ''
    const instruction = `To-do ${task.id} under main task ${root.id}: ${task.instruction}${scope}${inputs}${lesson ? '\n' + lesson : ''}${verify}\nCompletion checks: ${task.criteria.join('; ')}\nAccepted prerequisites:\n${materials.join('\n')}\nReport with report_bot_task; ${reviewer}. This dispatch does not authorize unrelated work.`
    return { instruction, versions }
  }
  async function dispatch() {
    for (const check of all()) if (!stopped && check.allowCorrection && !check.correctionAttempted && check.workId) await correct(check)
    const activePerBoard = new Map()
    const tasks = all()
    for (const task of tasks) {
      if (!task.boardCard || ended(task) || !task.workId || !OPEN_WORK.has(workOf(task)?.status)) continue
      const target = targetOf(task)
      activePerBoard.set(target, (activePerBoard.get(target) ?? 0) + 1)
    }
    const index = todoGraph(tasks, get)
    const wantsStart = task => !task.workId && !ended(task) && !ended(rootOf(task)) && !paused(task)
      && !task.autoHold && (!task.parentId || rootOf(task).startRequested)
      && (task.startRequested || (pending(task) && setting(targetOf(task)) > 0))
    const ordered = dispatchOrder(tasks, wantsStart, index)
    // Use the snapshot for selection only. Dispatch validates again after awaits.
    const candidates = new Set(ordered.filter(task => wantsStart(task) && !index.children(task).length && index.ready(task)))
    for (const task of ordered) {
      const root = rootOf(task)
      if (ended(root) || ended(task)) continue
      if (root.roomId && owner(root) && executionRoot(root)?.owner !== owner(root) && root.executionId) await rt.prepareGroupMemberTask(rt.roomOf(root.roomId), rt.botOf(owner(root)))
      rebind(root)
      const target = targetOf(task), parallel = setting(target)
      if (stopped || !wantsStart(task) || !candidates.has(task)) continue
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
      const { instruction, versions } = assignment(task)
      const revision = task.revision, rootRevision = root.revision
      const validate = () => {
        checkMember(task)
        if (!wantsStart(task) || revision !== task.revision || rootRevision !== root.revision
          || predecessors(task).some(prior => versions[prior.id] !== prior.resultVersion)) refuse('The plan changed before dispatch.')
        if (data().tasks[task.id] !== task || data().tasks[root.id] !== root || rt.readOnly() !== undefined || ended(root) || paused(task) || children(task).length || !ready(task) || owner(task) !== coordinator) refuse('The plan changed before dispatch.')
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
      try {
        await rt.mekDispatchTodo({ rootId: root.executionId, owner: coordinator, goal: root.title, criteria: root.criteria, roomId: task.roomId, worker, instruction, brief: task.instruction, validate,
          prepared: ids => {
            if (ended(root) || paused(task) || children(task).length || !ready(task) || owner(task) !== coordinator) refuse('The plan changed before dispatch.')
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
  // A folder that is itself a registered workspace, or a session that belongs to
  // exactly one workspace other than the team workspace, is a real binding.
  // Membership in only the team workspace is the fallback, not a project choice.
  async function boundProject(room, bot, originSessionId) {
    const dir = room?.workDir ?? bot?.workDir
    if (typeof dir === 'string' && dir) {
      const found = await ctx.workspaceRegistry.resolveByPath?.(dir)
      if (found?.id && ctx.workspaceRegistry.get?.(found.id)) return found.id
    }
    const list = ctx.workspaceRegistry.list?.()
    if (!Array.isArray(list)) return null
    const hits = list.filter(item => item?.id && item.id !== state.workspaceId && item.sessionIds?.includes(originSessionId))
    return hits.length === 1 ? hits[0].id : undefined
  }
  function projectChoices() {
    const list = ctx.workspaceRegistry.list?.()
    if (!Array.isArray(list) || !list.length) return ''
    return ` Projects: ${list.map(item => `${item.id}${item.title ? ` ${item.title}` : ''}`).join('; ')}.`
  }
  async function action(endpoint, body, actor, sessionId, scheduled = false, boardLink, boardReview, planSpec) {
    await rt.load()
    if (endpoint === 'mek-todo-projects' && !actor) {
      const room = rt.roomOf(body.target), bot = rt.botOf(body.target)
      if (!room && !bot) refuse('Choose a Bot or group conversation.')
      const bound = await boundProject(room, bot, room ? rt.sessionOfRoom(room) : rt.chatOf(bot.id))
      const projects = (ctx.workspaceRegistry.list?.() ?? []).filter(item => item?.id)
        .map(({ id, title }) => ({ id, title: title || id }))
      return { projects, bound }
    }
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
        if (planSpec && (!activeRoom || !actor || rt.mekCurrentWorks(sessionId).length || own(state.mekPolicy?.bots, actor)?.denyTools?.includes('plan_todo'))) refuse('Only the authorized group administrator can create a delivery plan.')
        const fingerprint = planSpec && planFingerprint(planSpec)
        if (request && planSpec?.intent !== 'plan') {
          if (planSpec && get(request).planFingerprint !== fingerprint) refuse('The saved plan differs from this request. Review the original plan and use a new request id for changes.')
          if (Boolean(get(request).managedPlan) !== Boolean(planSpec)) refuse('This request id belongs to a different task.')
          return projection(get(request))
        }
        if (existing?.managedPlan || parent?.managedPlan) refuse('This delivery plan has fixed review dependencies. Cancel and replan to change its scope.')
        const requestedProject = body.projectId ?? boardLink?.projectId
        let projectId
        if (requestedProject !== undefined && requestedProject !== '') {
          if (typeof requestedProject !== 'string' || !ctx.workspaceRegistry.get?.(requestedProject)) refuse(`Choose a registered project. Do not infer one from a title or group name.${projectChoices()}`)
          projectId = requestedProject
        } else if (!existing && parent) {
          projectId = parent.projectId
        } else if (!existing && !scheduled) {
          const bound = await boundProject(room, bot, originSessionId)
          if (bound === undefined) refuse(`This conversation is not bound to a project. Ask which project to use and pass project_id. Do not infer a project from the title or group name.${projectChoices()}`)
          if (typeof bound === 'string') projectId = bound
        }
        const isBoardCard = existing ? existing.boardCard === true || body.boardCard === true : body.boardCard === true
        if (!room && !existing && !parent && !scheduled && !isBoardCard && hasNativeTimeline()) refuse('Create new private board cards with board_card=true, or use DSH Timeline for a checklist.')
        if (parent) assertManage(parent, actor)
        task = existing ?? { id: randomUUID(), rootId: parent?.rootId, ...(parent ? { parentId: parent.id } : {}), ...(room ? { roomId: room.id } : { botId: bot.id }),
          originSessionId: parent?.originSessionId ?? originSessionId,
          ...(typeof projectId === 'string' ? { projectId } : {}),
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
          ...(body.worker ? { worker: body.worker } : {}),
          ...(typeof projectId === 'string' ? { projectId } : {}) }
        if (isBoardCard) {
          if (children(task).length) refuse('This parent groups existing work. Edit its individual cards instead.')
          candidate.boardCard = true
          if (body.autoHold !== undefined) {
            if (typeof body.autoHold !== 'boolean') refuse('Automatic start hold must be true or false.')
            candidate.autoHold = body.autoHold
          }
          const currentReviewer = ['user', 'coordinator'].includes(task.reviewer) ? task.reviewer : undefined
          if (body.reviewer !== undefined && !['user', 'coordinator'].includes(body.reviewer)) refuse('Choose a reviewer for the card.')
          if (!currentReviewer) {
            if (body.reviewer === 'coordinator') refuse('A board card stays in review until the user accepts it.')
            candidate.reviewer = 'user'
          } else if (body.reviewer && body.reviewer !== currentReviewer) {
            refuse('The reviewer of this card cannot be changed.')
          } else candidate.reviewer = currentReviewer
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
        const compiled = planSpec && compilePlan(rt, planSpec, candidate, sessionId)
        if (compiled && planSpec.intent === 'plan') return { preview: true, ...compiled }
        if (compiled) {
          candidate.managedPlan = true
          candidate.planFingerprint = fingerprint
          candidate.planWarnings = compiled.warnings
          for (const part of compiled.parts) data().tasks[part.id] = part
        }
        task = Object.assign(task, candidate)
        if (parent?.startRequested && !task.autoHold) task.startRequested = true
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
        if (task.status === 'cancelled' && endpoint !== 'mek-todo-restore') refuse('This task was cancelled. Only an unstarted child can be restored.')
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
          if (task.parentId && !root.startRequested) refuse('Start the main task before its assignments.')
          for (const item of family) {
            // A parent action cannot release an explicit hold or a separately paused child.
            if (ended(item) || (item !== task && (item.autoHold || item.paused))) continue
            item.startRequested = true; item.paused = false; delete item.autoHold; bump(item)
          }
        } else if (endpoint === 'mek-todo-restore') {
          if (actor || scheduled || !restorable(task)) refuse('Only the owner may restore an unstarted cancelled child.')
          task.status = 'pending'
          task.autoHold = true
          delete task.startRequested
          delete task.paused
          delete task.error
          bump(task); bump(root)
        } else if (endpoint === 'mek-todo-unqueue') {
          if (!canUnqueue(task, children(task))) refuse('Only a board card that has not started can move back to to-do.')
          delete task.startRequested
          delete task.paused
          delete task.error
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
          if (task.parentId) bump(root)
        } else if (endpoint === 'mek-todo-accept') {
          if (actor && userReview(task)) refuse('The user is the reviewer for this card.')
          const humanApproval = body.humanApproval === true
          if (humanApproval && (actor || scheduled || (task.boardLink && !boardReview))) refuse('Only the user reviewing the current result can approve it.')
          const parts = children(task)
          if (paused(task)) refuse('Resume the task before accepting a result.')
          if (!validInputs(task)) refuse('Predecessor results are not accepted or their version changed.')
          if (parts.some(item => !accepted(item))) refuse('All child tasks must have current accepted results before the main task.')
          const work = workOf(task)
          if (task.reviewOf) {
            const before = task.revision
            await rt.mekVerifyReviewInputs?.(task)
            if (before !== task.revision || workOf(task) !== work || !validInputs(task) || paused(task) || ended(root)) refuse('The review changed. Read the task again.')
            independent(task)
          }
          if (task.managedPlan && !task.reviewOf) independent(reviewFor(task))
          if (work) rt.mekCheckWorkBranch(work)
          if (task.reviewOf && (!work?.report?.verification?.length || work.report.verification.some(entry => entry.result !== 'passed'))) refuse('A completed independent verification is required.')
          if (work && (work.status !== 'review' || work.report?.status !== 'completed' || !work.report.evidence || !work.resultAt)) refuse('Read a completed worker report and evidence before accepting.')
          if (!work && !parts.length) refuse('Execute the task and check its result before accepting.')
          if (humanApproval) {
            if (projection(task).status !== 'review') refuse('This result is no longer awaiting review.')
            if (work && !boardReview && (body.workId !== work.id || body.resultAt !== work.resultAt)) refuse('The assignment changed. Review the new result.')
            if (parts.length) {
              const seen = new Map(Array.isArray(body.childVersions) ? body.childVersions.map(item => [item?.id, item?.revision]) : [])
              if (seen.size !== parts.length || parts.some(part => seen.get(part.id) !== part.revision)) refuse('The child results changed. Review the new results.')
            }
          }
          // Owner approval records a decision on the saved delivery. Do not
          // turn that decision into fabricated item-by-item verification.
          const collected = field => parts.map(part => part.acceptance?.[field]).filter(Boolean).join('\n').slice(0, 8000)
          const summary = humanApproval ? work?.report.summary || collected('summary') || task.title : safeText(rt, body.summary, 'Accepted result')
          const evidence = humanApproval ? work?.report.evidence || collected('evidence') : safeText(rt, body.evidence, 'Verification evidence')
          const criteria = humanApproval ? [] : task.criteria
          const supplied = humanApproval ? [] : body.checks ?? (criteria.length === 1 ? [{ criterion: criteria[0], evidence, passed: true }] : [])
          if (!Array.isArray(supplied) || supplied.length !== criteria.length) refuse('Verify each acceptance criterion separately.')
          const checks = criteria.map((criterion, i) => {
            const check = supplied[i]
            if (check?.criterion !== criterion || check.passed !== true) refuse('Review the current criteria in order.')
            return { criterion, evidence: safeText(rt, check.evidence, 'Criterion evidence'), passed: true }
          })
          await review(async () => {
            if (executionRoot(task) && !task.parentId) await rt.mekTaskCommand('finish_bot_task', { task_id: root.executionId, summary, checks }, owner(task), { humanApproval, todoAcceptance: { id: task.id, by: actor ?? 'user', evidence } })
          })
          if (work) work.status = 'completed'
          if (task.status !== 'completed') accept(task, { summary, evidence, checks, by: actor ?? 'user', ...(humanApproval && { humanApproval }) })
        } else if (endpoint === 'mek-todo-revise') {
          if (actor && userReview(task)) refuse('The user is the reviewer for this card.')
          if (rt.mekProjectBoardCanRun?.(task) === false) refuse('The assigned conversation has left this project.')
          const feedback = safeText(rt, body.feedback, 'Revision instructions')
          const work = workOf(task)
          if ((body.workId !== undefined && body.workId !== work?.id) || (body.resultAt !== undefined && body.resultAt !== work?.resultAt)) refuse('The assignment changed. Review the new result.')
          const accepted = task.status === 'completed' && work?.status === 'completed'
          if (!accepted && !returned(work)) refuse('Only returned work can be revised. Unknown work must be reconciled first.')
          const before = new Set(Object.keys(state.mekTasks.works))
          await review(() => rt.mekTaskCommand('revise_bot_task', { task_id: work.id, feedback }, owner(task), { todoReview: !actor, reopenTodo: accepted }))
          const next = Object.values(state.mekTasks.works).find(item => !before.has(item.id) && item.previous === work.id)
          if (!next) refuse('Revision outcome needs reconciliation.')
          if (task.workId !== next.id) refuse('Revision link needs reconciliation.')
        } else refuse('Unknown to-do operation.')
      }
      await save()
      return projection(task)
    }).then(result => { if (!result.preview) kick(); return result })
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
  rt.mekTodoReader = () => {
    const index = readIndex()
    return (id, compact) => projection(get(id), index, compact)
  }
  rt.mekTodoView = id => projection(get(id))
  // Location labels belong to the owner UI, never to list_todos tool calls.
  rt.mekTodosView = ({ locations = false } = {}) => {
    const tasks = view()
    if (!locations) return tasks
    const projects = new Map()
    const teamDir = rt.teamFolder?.()
    for (const task of tasks) {
      const projectId = task.projectId ?? task.boardLink?.projectId
      if (projectId) {
        if (!projects.has(projectId)) projects.set(projectId, ctx.workspaceRegistry.get?.(projectId)?.title)
        task.projectTitle = projects.get(projectId) || projectId
      }
      const botId = task.worker ?? task.coordinator ?? task.botId
      const directory = rt.workDirOf?.({ roomId: task.roomId, botId }) ?? teamDir
      if (directory) task.workDir = directory
    }
    return tasks
  }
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
  installReviewReports(rt, { all, get, workOf })
  rt.mekTodoReviewAdvice = work => {
    const task = all().find(item => item.workId === work.id)
    if (userReview(task)) return '\n\nThe user reviews this board card. Leave it in Review.'
    if (task?.reviewOf && work.report?.status !== 'completed') return `\nIndependent check of ${task.reviewOf} did not pass. Read list_todos before acting. Never accept an incomplete check. ${work.report?.correction ? 'One bounded correction was requested. Do not start a duplicate revision. Check for policy blocks.' : 'Resolve missing evidence or revise the original deliverable before rechecking.'}`
    return task ? `\n\n[To-do review]\nReturned work belongs to stable to-do ${task.id}, main ${task.rootId}. Use list_todos to read its current revision and report. If a structured report is missing, use read_task and supplement_bot_report with the returned work id and verified evidence from the retained result. Accept this child with control_todo accept and concrete verification evidence; revise only when further work is needed. Only accept the main to-do after all required children were checked. Do not create a new main task or repeat completed external actions.` : undefined
  }
  rt.mekTodoAllowsDelivery = workId => {
    const task = all().find(item => item.workId === workId)
    if (task?.managedPlan && !ended(task)) {
      try { checkMember(task) } catch (error) {
        if (error.code === 'bot/refused') return false
        throw error
      }
    }
    return !task || (!ended(task) && !ended(rootOf(task)) && !paused(task) && validInputs(task))
  }
  rt.mekTodoEnded = (execution, todoAcceptance) => {
    const root = all().find(item => !item.parentId && item.executionId === execution.id)
    if (!root) return
    for (const item of all().filter(item => item.rootId === root.id && !ended(item))) {
      if (execution.status === 'cancelled') item.status = 'cancelled'
      else if (item.id === root.id) {
        accept(item, { summary: execution.summary, checks: execution.checks, ...(execution.humanApproval && { humanApproval: true }), evidence: todoAcceptance?.evidence ?? (execution.checks ?? []).map(check => check.evidence).join('\n'),
          by: todoAcceptance?.by ?? execution.owner })
        continue
      }
      bump(item)
    }
  }
  rt.mekTodoRevised = (previous, next, inputs) => {
    const task = all().find(item => item.workId === previous.id)
    if (!task) return
    // Retire the obsolete review together with the old result. A new review
    // depends on the next accepted version, even across a process restart.
    for (const check of all().filter(item => item.reviewOf === task.id && item.status !== 'cancelled')) {
      const old = workOf(check)
      if (old) old.status = 'superseded'
      if (old?.report?.correction) check.correctionAttempted = true
      delete check.workId
      delete check.inputVersions
      delete check.acceptance
      delete check.error
      check.status = 'pending'
      check.resultVersion++
      bump(check)
    }
    task.workId = next.id; task.attempts.push(next.id); task.status = 'running'; task.resultVersion++
    task.inputVersions = inputs.versions
    delete task.acceptance; bump(task)
  }
  rt.mekCanFinishTodo = (rootId, todoAcceptance) => {
    const root = all().find(item => !item.parentId && item.executionId === rootId)
    if (userReview(root) && (todoAcceptance?.id !== root.id || todoAcceptance.by !== 'user')) refuse('The user is the reviewer for this card.')
    if (root && (paused(root) || !validInputs(root) || children(root).some(item => !accepted(item)))) refuse('Accept all planned child tasks with current prerequisite results before the main task.')
    if (!root?.managedPlan) return
    const parts = children(root)
    const checks = parts.filter(child => child.reviewOf)
    for (const check of checks) independent(check)
    if (!checks.length) return
    // A file can be replaced between accepting the check and closing the plan.
    // Bind the decision to the same task revisions across asynchronous I/O.
    const snapshot = [root, ...parts].map(item => [item, item.revision])
    return Promise.all(checks.map(check => rt.mekVerifyReviewInputs(check))).then(() => {
      if (snapshot.some(([item, revision]) => get(item.id) !== item || item.revision !== revision)
        || paused(root) || !validInputs(root) || parts.some(item => !accepted(item))) {
        refuse('The plan changed during verification. Review the new results.')
      }
      for (const check of checks) independent(check)
    })
  }
  rt.mekCanReviseTodo = (work, todoReview, correctionFor) => {
    const task = all().find(item => item.workId === work.id)
    if (correctionFor && !canCorrect(get(correctionFor), task, work)) refuse('The original assignment or review has changed.')
    if (task?.status === 'cancelled') refuse('Cancelled assignments cannot be revised.')
    if (task?.managedPlan) {
      if (correctionFor && own(state.mekPolicy?.bots, owner(task))?.denyTools?.includes('revise_bot_task')) refuse('Revisions are disabled for this coordinator.')
      checkMember(task)
      if (ended(rootOf(task)) || task.status === 'cancelled' || rt.mekProjectBoardCanRun?.(task) === false) refuse('The plan is no longer available.')
      if (all().some(item => item.reviewOf === task.id && item.workId && !inactiveWork(workOf(item)))) refuse('Wait for the independent reviewer to return before revising.')
    }
    if (userReview(task) && !todoReview) refuse('The user is the reviewer for this card.')
    if (task && (paused(task) || !ready(task))) refuse('Resume the task and accept its prerequisites before revising this result.')
    if (task) return predecessors(task).length ? assignment(task) : { instruction: work.instruction, versions: {} }
  }
  rt.mekTaskSubscribe(() => kick())
  ctx.tools.guard(exec => {
    const root = rt.mekTaskForSession(exec.agent?.id)
    const plan = root && all().find(item => item.executionId === root.id)
    if (!plan) return
    const workId = rt.workOf(rt.live.get(exec.agent?.id)?.info)
    const task = all().find(item => workId && item.workId === workId)
    if (task?.reviewOf && !['read', 'glob', 'grep', 'read_task', 'list_todos', 'report_bot_task'].includes(exec.name)) return 'Independent verification is read-only. Report unavailable checks as unverified.'
    if (['list_todos', 'control_todo', 'report_bot_task', 'ask_user', 'show_view', 'list_tasks', 'read_task', 'cancel_bot_task'].includes(exec.name)) return
    if (paused(plan) || (task && (!validInputs(task) || task.paused))) return 'The to-do is paused or its predecessor result changed. Report the state; do not continue external actions.'
  })
  teamTool(rt, 'list_todos', 'Read your conversation to-dos and assigned group children, including exact ids, revisions and waiting reasons.', { target: { type: 'string' } }, (args, _exec, self) => ({ tasks: view(args.target, self) }))
  teamTool(rt, 'plan_bot_delivery', 'Group administrator only. Preview or save a pending delivery tree with optional independent verification. Do not use for ordinary questions or existing assignments. Start only under explicit authorization.', planParameters, async (args, exec, self) => {
    const root = await action('mek-todo-plan', { title: args.title, instruction: args.instruction, criteria: args.criteria,
      requestId: args.request_id, projectId: args.project_id }, self, exec.agent.id, false, undefined, undefined, args)
    const parts = root.preview ? root.parts : children(root)
    return { preview: Boolean(root.preview), id: root.id, revision: root.revision, status: root.status,
      warnings: root.warnings ?? root.planWarnings,
      steps: parts.map(({ id, title, worker, reviewOf, reviewerReason, dependencies, allowCorrection }) => ({ id, title, worker, reviewOf, reviewerReason, dependencies, allowCorrection })) }
  })
  teamTool(rt, 'plan_todo', 'Record or update a main to-do or child, without executing it. Only the conversation coordinator may plan. Keep a stable request_id when retrying a create. Use control_todo to start.', {
    id: { type: 'string' }, revision: { type: 'number' }, request_id: { type: 'string' }, target: { type: 'string' }, parent_id: { type: 'string' },
    title: { type: 'string', required: true }, instruction: { type: 'string' }, worker: { type: 'string' },
    project_id: { type: 'string', description: 'Registered DSH workspace id for this card. Required when this conversation is not bound to a project. Never infer it from a title or group name. The execution group may belong to another workspace.' },
    criteria: { type: 'array', items: { type: 'string' } }, dependencies: { type: 'array', items: { type: 'string' } },
    board_card: { type: 'boolean' }, auto_hold: { type: 'boolean' }, reviewer: { type: 'string', enum: ['coordinator', 'user'], description: 'Ignored for a new board card: the user is always the reviewer. An existing card keeps its reviewer.' },
    attachments: { type: 'array', items: { type: 'string' } },
  }, (args, exec, self) => action('mek-todo-plan', { ...args, parentId: args.parent_id, requestId: args.request_id, boardCard: args.board_card, autoHold: args.auto_hold, projectId: args.project_id }, self, exec.agent.id))
  teamTool(rt, 'control_todo', 'Start, pause, resume, cancel, accept a checked result, or revise returned work in the same to-do. Read the current revision first. Starting the main task starts its children when predecessors are accepted.', {
    id: { type: 'string', required: true }, revision: { type: 'number', required: true }, action: { type: 'string', required: true, enum: ['start', 'pause', 'resume', 'cancel', 'accept', 'revise'] }, checks: { type: 'array', description: 'For multiple criteria send one passed check with its verified evidence per criterion in order.', items: { type: 'object', additionalProperties: false, properties: { criterion: { type: 'string' }, evidence: { type: 'string' }, passed: { type: 'boolean' } } } },
    summary: { type: 'string' }, evidence: { type: 'string' }, feedback: { type: 'string' },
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
