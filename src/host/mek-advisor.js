// Read-only planning. Advice does not create work or change execution policy.
import { lessons, median, metered, pastOutcomes, planningBudget, planningScope } from './mek-experience.js'
import { own, refuse, safeText, teamTool } from './mek-safe.js'

const active = new Set(['queued', 'running', 'waiting_decision', 'waiting_secret', 'waiting_approval', 'waiting_browser'])
const blocked = new Set(['blocked', 'failed', 'unknown'])
const reviewerTools = ['read', 'report_bot_task']
const intents = {
  answer: 'Answer directly in the original conversation.',
  plan: 'Present the proposed steps and dependencies only. Wait for authorization before implementation.',
  record: 'Keep the requested note or pending item without starting work.',
  execute: 'Respect the authorized scope, current work, tools, budget, approvals and project directory. Check each criterion before delivery.',
}

// Use only public role labels and common bilingual equivalents. Unknown domains
// can still match a literal product, language, or specialist term.
const specialties = {
  coding: /开发|编程|代码|实现|修复|工程师|\b(?:coding|code|coder|programming|developer|implement|engineer|fix)\b/i,
  verification: /验收|测试|验证|复核|审查|质检|\b(?:verify|verification|qa|tests?|testing|tester|review|reviewer)\b/i,
  design: /设计|界面|交互|\b(?:design|designer|ui|ux)\b/i,
  writing: /写作|撰写|文案|编辑|起草|\b(?:write|writer|writing|copywriting|editor|draft)\b/i,
  research: /调研|研究|检索|搜集|\b(?:research|researcher|investigate|investigation)\b/i,
  analysis: /分析|统计|数据|\b(?:analysis|analytics|analyst|statistics|data)\b/i,
  translation: /翻译|本地化|\b(?:translate|translator|translation|localization)\b/i,
}

function terms(value) {
  const words = new Set()
  for (const token of value.toLowerCase().match(/[a-z][a-z0-9+#.-]+|[\u4e00-\u9fff]{2,}/g) ?? []) {
    if (/^[a-z]/.test(token)) {
      if (!['the', 'for', 'and', 'to', 'in', 'on', 'of', 'bot', 'with', 'this', 'work', 'task'].includes(token)) words.add(token)
    } else {
      for (let i = 1; i < token.length; i++) words.add(token.slice(i - 1, i + 1))
    }
  }
  return words
}

function profile(text) {
  return { terms: terms(text), skills: Object.keys(specialties).filter(key => specialties[key].test(text)) }
}

function memberStats(state, bots, scope) {
  const members = new Map(bots.map(({ id, name }) => [id, {
    id, name, completed: 0, firstPass: 0, revised: 0, blocked: 0, active: 0, held: 0, stale: 0,
  }]))
  // Never base one conversation's suggestion on outcomes in another.
  const inScope = item => {
    if (!scope) return true
    return scope.includes(item)
  }
  for (const work of Object.values(state.mekTasks?.works ?? {})) {
    const member = members.get(work.to)
    if (!member || !inScope(work) || (scope && (work.from !== scope.self || work.room !== scope.roomId))) continue
    if (['superseded', 'cancelled', 'abandoned'].includes(work.status)) continue
    const revised = work.attempt > 1 || Boolean(work.previous)
    if (revised) member.revised++
    if (work.status === 'completed') {
      member.completed++
      if (!revised) member.firstPass++
    } else if (active.has(work.status)) member.active++
    else if (blocked.has(work.status)) member.blocked++
  }
  for (const lease of Object.values(state.mekPolicy?.leases ?? {})) {
    const member = members.get(lease.botId)
    if (member && inScope(lease) && (lease.status === 'held' || lease.status === 'stale')) member[lease.status]++
  }
  return members
}

// Capability names are shared; never expose mount errors, tool configuration,
// private prompts or the other members of a pack in an explanation.
function capabilities(state, statuses, bot) {
  const available = new Set()
  const library = state.capabilities?.items
  for (const name of bot.capabilities ?? []) {
    const status = own(own(statuses, bot.id), name)?.state
    const item = own(library, name)
    if (!item || (status && status !== 'ready')) continue
    const children = item.kind === 'pack' ? item.items : [name]
    if (!children?.length || !children.every(id => {
      const child = own(library, id)
      return child?.kind === 'skill' || (child?.kind === 'mcp' && (child.transport !== 'stdio' || child.approved === true))
    })) continue
    available.add(name)
    for (const id of children) available.add(id)
  }
  return available
}

// Intentionally use only the cache. Refreshing can change selected models or
// unpause other sessions. An empty or partial cache proves no outage.
function modelReadiness(rt, eligible) {
  const catalog = new Map((rt.cachedCatalog?.() ?? []).map(item => [item.ref, item]))
  const models = new Map()
  for (const bot of eligible) {
    const requested = bot.model ?? bot.appliedModel
    const ref = catalog.has(requested) ? requested : bot.appliedModel
    const state = catalog.get(ref)
    const status = !state ? 'unknown' : state.needsKey || rt.isUsable?.(ref) === false ? 'unavailable' : 'available'
    models.set(bot.id, status)
  }
  return models
}

function rank(goal, bots, stats, attached, models, complexity, outcomes, required = []) {
  const wanted = profile(goal)
  const efficiency = { simple: 0.5, standard: 0.2, complex: 0.08 }[complexity]
  const rows = bots.map(bot => {
    const role = profile(bot.name + ' ' + (bot.role ?? ''))
    const skills = wanted.skills.filter(key => role.skills.includes(key))
    const overlap = [...wanted.terms].filter(term => role.terms.has(term)).length
    const { id, name, completed, firstPass, active, blocked, held, stale, revised } = stats.get(bot.id)
    // Two neutral observations keep a new member competitive. Never infer
    // success from a worker report which has not yet been accepted.
    const history = (firstPass + 1) / (completed + 2)
    const matched = [...attached.get(bot.id)].filter(name => required.includes(name)
      || name.split('-').some(part => part.length >= 3 && wanted.terms.has(part)))
    const fit = skills.length * 4 + Math.min(2, overlap) + Math.min(2, matched.length)
    const similar = outcomes?.get(bot.id)
    const reliability = similar ? (similar.accepted - similar.revised + 1) / (similar.samples + 2) : 0.5
    const load = active * 2 + blocked + held + stale * 2
    const model = models.get(id)
    const score = fit + history + reliability * (complexity === 'complex' ? 2 : 1) - load + (model === 'available' ? 0.5 : 0)
    return { score, model, fit, id, name, skills, overlap, completed, firstPass,
      revised, active, blocked, held, stale, matchedCapabilities: matched.length, similar }
  })
  // Use comparable samples only. Missing measurements confer no advantage.
  // Time spans dispatch to return, including queuing. Tokens cover whole roots.
  for (const [count, metric] of [['timed', 'medianReturnMs'], ['measuredRoots', 'medianRootTokens']]) {
    const peers = rows.filter(row => row.fit && row.similar?.[count] >= 2)
    if (peers.length < 2) continue
    const values = peers.map(row => row.similar[metric])
    const low = Math.min(...values), high = Math.max(...values)
    if (high <= low) continue
    for (const row of peers) row.score += efficiency * ((high + low) / 2 - row.similar[metric]) / high
  }
  return rows.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
}

// A public role label is a preference. A different member with permission to
// read and report can check evidence, without gaining a specialist label.
function chooseReviewer(rows, self, group, requested, requestedId) {
  if (requested) {
    const reviewer = rows.find(item => item.id === requestedId)
    return { reviewer, reviewerReason: reviewer ? 'requested' : 'requested_unavailable' }
  }
  const specialist = rows.find(item => item.id !== self && item.skills.includes('verification'))
  if (specialist) return { reviewer: specialist, reviewerReason: 'specialist' }
  if (group) {
    const peer = rows.find(item => item.id !== self)
    if (peer) return { reviewer: peer, reviewerReason: 'peer' }
    const coordinator = rows.find(item => item.id === self)
    if (coordinator) return { reviewer: coordinator, reviewerReason: 'coordinator' }
  }
  return { reviewerReason: 'unavailable' }
}

// Numeric segments of a registered DSH session UUID can resemble a card
// number. Resolve these opaque references only; screen free-form input as usual.
function memberReference(rt, value, label) {
  if (value === undefined) return
  if (typeof value === 'string' && /^session-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
    && rt.botOf(value)?.id === value) return value
  return safeText(rt, value, label, 200)
}

function advise(rt, args, sessionId, self) {
  const intent = args.intent
  if (typeof intent !== 'string' || !Object.hasOwn(intents, intent)) refuse('Choose the user’s actual intent.')
  const result = { intent, adviceOnly: true, guidance: intents[intent] }
  if (intent !== 'execute') return result
  const goal = safeText(rt, args.objective, 'One concrete objective', 1000)
  const requested = memberReference(rt, args.worker, 'Assigned member')
  const requestedReviewer = memberReference(rt, args.reviewer, 'Independent reviewer')
  const tools = args.required_tools ?? []
  if (!Array.isArray(tools) || tools.length > 20 || tools.some(tool => typeof tool !== 'string' || !/^[\w.-]{1,120}$/.test(tool))) refuse('Use up to 20 exact tool names.')
  const complexity = args.complexity ?? 'standard'
  if (!['simple', 'standard', 'complex'].includes(complexity)) refuse('Choose simple, standard or complex work.')
  result.complexity = complexity
  const required = args.required_capabilities ?? []
  if (!Array.isArray(required) || required.length > 20 || required.some(name => typeof name !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(name))) refuse('Use up to 20 shared capability names.')
  const { state } = rt
  const group = rt.groupOwners.get(sessionId)
  const room = group && rt.roomOf(group.roomId)
  if (group && (!room || room.admin !== self || !room.members.includes(self))) return { ...result, route: 'coordinator' }
  if (!group && rt.chatOf(self) !== sessionId) refuse('Use the current conversation.')
  const denied = id => own(state.mekPolicy?.bots, id)?.denyTools ?? []
  const ancestors = rt.upstreamOf(rt.mekCurrentWorks(sessionId))
  const members = room && new Set(room.members)
  const eligible = Object.values(state.bots).filter(bot => (!members || members.has(bot.id)) &&
    (bot.id === self || !bot.private) && !ancestors.has(bot.id) && !bot.blocked)
  const scope = planningScope(rt, self, sessionId, room?.id, args.project_id, args.task_id)
  const stats = memberStats(state, eligible, scope)
  const outcomes = pastOutcomes(state, scope, goal, stats)
  const statuses = rt.capabilityStatusesView?.()
  const attached = new Map(eligible.map(bot => [bot.id, capabilities(state, statuses, bot)]))
  result.budget = planningBudget(rt, scope)
  const models = modelReadiness(rt, eligible)
  const peers = denied(self).includes('message_bot') ? [] : eligible.filter(bot => bot.id !== self && models.get(bot.id) !== 'unavailable')
  // A verifier can inspect a change without needing the author's write tools.
  const reviewerId = requestedReviewer && rt.findBot(requestedReviewer)?.id
  const canWork = bot => (requested || bot.id !== reviewerId)
    && !denied(bot.id).includes('report_bot_task') && !tools.some(tool => denied(bot.id).includes(tool))
    && required.every(name => attached.get(bot.id).has(name))
  const ranked = rank(goal, peers.filter(canWork), stats, attached, models, complexity, outcomes, required)
  const local = models.get(self) !== 'unavailable' && eligible.some(bot => bot.id === self && canWork(bot))
  const explicit = requested && rt.findBot(requested)?.id
  const selected = requested ? ranked.find(item => item.id === explicit) : ranked.find(item => item.fit > 0)
  if (requested && !selected && !(local && explicit === self)) return { ...result, route: 'requested_unavailable' }
  const route = selected ? 'delegate' : local ? 'self' : 'no_match'
  const explain = row => row && ({ id: row.id, name: row.name, skills: row.skills, matchedTerms: row.overlap,
    modelReadiness: row.model, matchedCapabilities: row.matchedCapabilities, similar: row.similar,
    completed: row.completed, firstPass: row.firstPass, revised: row.revised, active: row.active, blocked: row.blocked, held: row.held, stale: row.stale })
  const review = (requestedReviewer || (args.independent_review ?? (complexity === 'complex'))) && route !== 'no_match'
  let verification = {}
  if (review) {
    const author = selected?.id ?? self
    const candidates = group && author !== self ? [...peers, ...eligible.filter(bot => bot.id === self)] : peers
    const available = candidates.filter(bot => bot.id !== author && !bot.private && models.get(bot.id) !== 'unavailable'
      && !reviewerTools.some(tool => denied(bot.id).includes(tool)))
    const rows = rank('verification', available, stats, attached, models, complexity)
    const { reviewer, reviewerReason } = chooseReviewer(rows, self, group, requestedReviewer, reviewerId)
    verification = { reviewer: explain(reviewer) ?? null, reviewerReason,
      sequence: reviewer ? 'Verify original artifacts after delivery. Recheck independence before dispatch.'
        : 'No eligible independent reviewer. Choose a different member with read and report_bot_task permissions before starting.' }
  }
  const similar = outcomes.get(selected?.id ?? (local ? self : undefined))
  const budget = result.budget
  if (similar?.measuredRoots >= 2 && (budget.remainingTokens ?? budget.maxTokens) !== null &&
    similar.medianRootTokens > (budget.remainingTokens ?? budget.maxTokens)) {
    budget.caution = 'Comparable whole tasks exceeded this token envelope at the median. Narrow the scope or review the budget before dispatch.'
  }
  if (similar?.timed >= 2 && budget.deadlineAt !== null && Date.now() + similar.medianReturnMs > budget.deadlineAt) {
    budget.timeCaution = 'The median prior dispatch-to-return time exceeds the remaining time. Check the deadline before dispatch.'
  }
  const hint = lessons(similar)
  return { ...result, route, requested: Boolean(requested), worker: explain(selected),
    ...(route === 'self' && similar ? { similar } : {}), ...(hint ? { experience: hint } : {}),
    ...verification }
}

// Token usage is metered once per root. It cannot be attributed to a
// particular worker when several members contribute to that task.
function usageSummary(state) {
  const roots = Object.values(state.mekTasks?.roots ?? {})
  let measured = 0, knownTokens = 0, calls = 0
  for (const root of roots) {
    const meter = own(state.mekPolicy?.tasks, root.id)
    const usage = meter?.usage
    if (!Number.isSafeInteger(usage?.calls) || usage.calls <= 0) continue
    calls += usage.calls
    if (!Number.isFinite(usage.total) || usage.total < 0) continue
    knownTokens += usage.total
    if (meter.usageComplete === true) measured++
  }
  const tasks = roots.length, unknown = tasks - measured
  return { tasks, measured, unknown, knownTokens, totalTokens: unknown ? null : knownTokens, calls }
}

// Track elapsed wall time including review waits. Never price unmetered calls.
function deliverySummary(state) {
  const elapsed = [], costs = []
  let accepted = 0
  for (const root of Object.values(state.mekTasks?.roots ?? {})) {
    if (!['completed', 'archived'].includes(root.status) || !Number.isFinite(root.acceptedAt)) continue
    accepted++
    if (Number.isFinite(root.createdAt) && root.createdAt <= root.acceptedAt) elapsed.push(root.acceptedAt - root.createdAt)
    const record = own(state.mekPolicy?.tasks, root.id)
    if (metered(record)) costs.push(record.usage.total)
  }
  return { accepted, timed: elapsed.length, medianMs: median(elapsed), metered: costs.length,
    meanTokens: costs.length ? Math.round(costs.reduce((sum, value) => sum + value, 0) / costs.length) : null }
}

export function install(rt) {
  // Fast recheck when a saved plan is about to be dispatched. The coordinator
  // still checks identity, group membership, current authorization and limits.
  rt.mekWorkerAvailable = (workerId, requiredTools = [], requiredCapabilities = []) => {
    const bot = rt.botOf(workerId)
    if (!bot || bot.blocked || modelReadiness(rt, [bot]).get(workerId) === 'unavailable') return false
    const denied = own(rt.state.mekPolicy?.bots, workerId)?.denyTools ?? []
    if (requiredTools.some(name => denied.includes(name))) return false
    if (!requiredCapabilities.length) return true
    const attached = capabilities(rt.state, rt.capabilityStatusesView?.(), bot)
    return requiredCapabilities.every(name => attached.has(name))
  }
  rt.mekReviewerAvailable = id => !rt.botOf(id)?.private && rt.mekWorkerAvailable(id, reviewerTools)
  rt.mekPlanAdvice = (args, sessionId) => {
    const self = rt.selfOf(sessionId)
    if (!self) refuse('Only a team Bot can request planning advice.')
    return advise(rt, { intent: 'execute', ...args }, sessionId, self)
  }
  rt.mekExecutionHint = ({ owner, worker, sessionId, projectId, objective, rootId }) => {
    if (!owner || !worker || !sessionId || rt.selfOf(sessionId) !== owner) return ''
    const group = rt.groupOwners.get(sessionId)
    const room = group && rt.roomOf(group.roomId)
    if (group ? room?.admin !== owner || !room.members.includes(worker) : rt.chatOf(owner) !== sessionId) return ''
    if (!rt.botOf(worker) || (worker !== owner && rt.botOf(worker).private)) return ''
    const scope = planningScope(rt, owner, sessionId, room?.id, projectId, rootId, { optional: true })
    if (!scope) return ''
    return lessons(pastOutcomes(rt.state, scope, objective, new Set([worker])).get(worker))
  }
  // Owner UI only. The tool below has a narrower, conversation-scoped view.
  rt.mekAdvisorView = () => ({
    members: [...memberStats(rt.state, Object.values(rt.state.bots)).values()],
    usage: usageSummary(rt.state),
    delivery: deliverySummary(rt.state),
  })
  teamTool(rt, 'advise_bot_plan', 'Read-only guidance for a single objective. Never starts or authorizes work. Only prior assignments visible in this conversation inform the ranking. Confirm actual tool availability before delegating.', {
    intent: { type: 'string', required: true, enum: Object.keys(intents) },
    objective: { type: 'string', description: 'For execute, one deliverable without private data or credentials.' },
    worker: { type: 'string', description: 'Exact user-selected Bot name or ID. Omit if unspecified.' },
    task_id: { type: 'string', description: 'Current execution root in this conversation, if continuing a specific task.' },
    project_id: { type: 'string', description: 'Current project, when known. Never guess a project from the objective.' },
    complexity: { type: 'string', enum: ['simple', 'standard', 'complex'], description: 'Simple favors lower measured time and whole-task token use. Complex favors reliable outcomes and suggests independent review. Default standard. No model changes.' },
    required_capabilities: { type: 'array', items: { type: 'string' }, description: 'Exact shared skill, MCP or pack names that must be attached to the worker. Check actual availability before use.' },
    required_tools: { type: 'array', items: { type: 'string' }, description: 'Required worker tools to screen explicit role restrictions. Reviewers are assessed separately.' },
    independent_review: { type: 'boolean', description: 'Seek a different reviewer. Prefer specialists, then independent group members, then a non-implementing coordinator.' },
    reviewer: { type: 'string', description: 'Exact requested reviewer name or ID. Implies independent review. Never substitute a different reviewer.' },
  }, (args, exec, self) => advise(rt, args, exec.agent.id, self))
  rt.ctx.effect(() => rt.ctx.systemPrompt.section({ name: 'mek-advisor', order: 665, interpolate: false,
    text: context => rt.selfOf(context?.agent?.id) ? `## Planning
Answer simple questions directly. Respect plan-only, record-only and pending approval requests; never start that work. For authorized specialist work use advise_bot_plan when choosing a worker. Respect explicit assignments; if unavailable report the constraint. Split only independent deliverables or distinct verification, preserve dependencies and avoid duplicate assignments. Advice is scoped and does not grant permissions. Check availability, budget and workspace before dispatch. Heed prior failures and budget cautions. Historical tokens cover whole tasks, never individual workers or money. Missing observations are unknown. Verify each criterion against actual artifacts; use an independent reviewer when required.` : '',
  }), 'mek-bot: planning advice')
}
