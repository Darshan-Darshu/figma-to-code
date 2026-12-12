import type { CompileInput } from '../annotation/compile.js'
import { frameworkAdapter } from './adapter.js'
import { summarizeCodebase, type CodebaseSnapshot } from './codebase.js'
import { renderPlanDocuments } from './documents.js'
import { parseArchitecture, parseEnrichment, parseReview } from './enrichment.js'
import { allowedEvidence, analyzeGaps, parseProposedGaps, unresolvedCritical } from './gaps.js'
import { answerSource, emptyKnowledge, gapAnswer, remember } from './knowledge.js'
import { compilePlanModel } from './model.js'
import { annotationScreenSource, planFacts, sourceIds } from './plan-draft.js'
import { architectureMessages } from './prompts/architecture.js'
import { gapMessages } from './prompts/gaps.js'
import { reviewMessages } from './prompts/review.js'
import { understandingMessages } from './prompts/understanding.js'
import { questionsFor } from './questions.js'
import { createSession, failSession, moveSession, recordAnswer, rememberStage, replaceQuestions } from './session.js'
import type { ClarificationAnswer, ClarificationQuestion, KnowledgeFile, PlanEnrichment, PlanModel, PlanningSession, PlanningStatus, ProjectGap } from './types.js'
import { validatePlan } from './validate.js'
import { applyPlanUpdate } from './snapshot.js'
import { scopedInput, scopeError } from './scope.js'
import { sourceFingerprint } from './artifact.js'
import { mergeArchitecture, mergeEnrichment, mergeNotes, mergeProposedGaps, PLANNING_FACT_LIMIT, planningPayload, splitPlanningFacts, type ArchitectureSlice } from './planning-batches.js'
import { runPlanningHarness, type CompletePlanningAgent } from './planning-harness.js'
import type { AgentMessage, AgentTurn, ToolDefinition } from './agent-tools.js'

export interface CompleteJson {
  (messages: { role: 'system' | 'user' | 'assistant'; content: string }[]): Promise<
    { ok: true; body: unknown; usage?: { prompt?: number; completion?: number } } | { ok: false; message: string }
  >
}

export interface PlanEvent {
  event: 'stage' | 'questions' | 'done'
  state?: 'active' | 'done' | 'failed'
  stage?: string
  status: PlanningStatus
  detail?: string
  message?: string
  usage?: { prompt: number; completion: number; cached?: number }
}

export interface PlanningResult {
  model?: PlanModel
  code: number
  message: string
  input: CompileInput
  session: PlanningSession
  knowledge: KnowledgeFile
  documents: Record<string, string> | null
  events: PlanEvent[]
  publish: boolean
}

export async function runPlanning(request: {
  input: CompileInput
  session: PlanningSession | null
  knowledge?: KnowledgeFile
  action: 'start' | 'continue' | 'retry' | 'replan'
  codebase?: CodebaseSnapshot
  complete?: CompleteJson
  completeAgent?: CompletePlanningAgent
  runBudgetMs?: number
  now?: () => number
  signal?: AbortSignal
  readCode?: (filePath: string) => string | null
  onEvent?: (event: PlanEvent) => void
  onCheckpoint?: (session: PlanningSession) => Promise<void>
}): Promise<PlanningResult> {
  const events: PlanEvent[] = []
  let input = scopedInput(request.input)
  let knowledge = request.knowledge ?? emptyKnowledge()
  let session = request.session ?? createSession(input.project.fileKey, input.project.revision)
  let reviewedModel: PlanModel | undefined
  const emit = (event: PlanEvent) => {
    events.push(event)
    request.onEvent?.(event)
  }
  const finish = (code: number, message: string, documents: Record<string, string> | null, publish: boolean): PlanningResult => {
    if (code !== 0 && session.failedStage) emit({ event: 'stage', stage: session.failedStage.stage, state: 'failed', status: session.status, detail: session.failedStage.message })
    emit({ event: 'done', status: session.status, message })
    return { code, message, input, session, knowledge, documents, events, publish, model: reviewedModel }
  }

  if (input.selectedRootIds !== undefined) {
    const error = scopeError(input)
    if (error) return finish(1, error, null, false)
  }

  if (request.action !== 'replan' && request.session && (request.session.specRevision !== input.project.revision || (request.session.sourceFingerprint && request.session.sourceFingerprint !== sourceFingerprint(input)))) {
    session = { ...request.session, status: 'stale', stale: true }
    return finish(0, 'Figma or source context changed. Replan starts a fresh plan from the current sources.', null, false)
  }
  if (request.action === 'replan') {
    knowledge = emptyKnowledge()
    session = {
      ...createSession(input.project.fileKey, input.project.revision),
      activeFolder: session.activeFolder
    }
  }
  if (request.action === 'start' && session.status === 'awaiting_clarification' && session.pendingQuestions.length > 0) {
    emit({ event: 'questions', status: session.status, message: session.pendingQuestions[0]?.title ?? 'Answer the open questions.' })
    return finish(0, 'Answer the open questions.', null, false)
  }
  if (request.action === 'start' && session.status === 'approved') return finish(0, 'The plan is approved.', null, false)
  if (!frameworkAdapter(input.project.plan.framework)) return finish(1, 'Select a framework before approving the plan.', null, false)
  if (session.status !== 'initializing') session = { ...session, status: 'initializing', failedStage: undefined, activeProgress: undefined }
  session = { ...session, sourceFingerprint: sourceFingerprint(input) }

  session = must(moveSession(session, 'analyzing_sources'))
  const sourceStages = [
    ['figma', input.design ? `${Object.keys(input.design.nodes).length} layers` : 'No design file'],
    ['annotations', `${input.project.screens.length} screens`],
    ['api', `${input.project.operations.length} operations`],
    ['requirements', `${input.project.documents.length} documents`]
  ] as const
  for (const [stage, detail] of sourceStages) {
    session = rememberStage(session, stage)
    emit({ event: 'stage', stage, status: session.status, detail, state: 'done' })
  }
  session = must(moveSession(session, 'building_project_model'))
  const compiled = compilePlanModel(input, 'draft')
  session = must(moveSession(session, 'analyzing_gaps'))
  emit({ event: 'stage', stage: 'gaps', status: session.status, state: 'active', detail: 'Checking source gaps' })
  let gaps = analyzeGaps(input, compiled, knowledge).concat((session.proposedGaps ?? []).map((gap) => ({ ...gap, accepted: Boolean(gapAnswer(knowledge, gap.id)) })))
  const questions = questionsFor(gaps, input, compiled)
  const critical = unresolvedCritical(gaps)
  const skipHigh = request.action === 'continue' || request.action === 'retry'
  if (critical.length > 0 || (!skipHigh && questions.length > 0)) {
    session = must(moveSession(session, 'awaiting_clarification'))
    session = replaceQuestions(session, questions)
    emit({ event: 'questions', status: session.status, detail: `${questions.length} questions`, message: questions[0]?.title ?? '' })
    return finish(0, critical[0]?.description ?? questions[0]?.title ?? 'Answer the open questions.', null, false)
  }

  if (!request.complete && !request.completeAgent) {
    const failed = failSession(session, 'architecture', 'The plan model is not configured.')
    if ('session' in failed) session = failed.session
    return finish(1, 'The plan model is not configured.', null, false)
  }
  const allowed = new Set([...allowedEvidence(input), ...knowledge.entries.filter((entry) => entry.approved).map(answerSource)])
  const legacy = request.completeAgent ? null : planningFacts(input, compiled, knowledge, request.codebase)
  const split = legacy ? splitPlanningFacts(legacy.facts, legacy.summary, PLANNING_FACT_LIMIT) : { ok: true as const, parts: [] }
  if (!split.ok) {
    const { name, size } = legacy!.largestSource
    const message = `Planning context is too large (${legacy!.text.length} characters; limit ${PLANNING_FACT_LIMIT}). Largest source: ${name} (${size} characters). ${planningContextRemedy(name)} No evidence was removed.`
    return failRun(session, 'architecture', message, (next) => { session = next; return finish(1, message, null, false) })
  }
  session = must(moveSession(session, 'planning_architecture'))
  session = rememberStage(session, 'gaps')
  emit({ event: 'stage', stage: 'gaps', status: session.status, state: 'done', detail: 'Source gaps checked' })
  let enrichment: PlanEnrichment | null = null
  let architecture: ArchitectureSlice | null = null
  let notes: string[] = []
  let cursorPlan = ''
  if (request.completeAgent) {
    const outcome = await runPlanningHarness({
      compileInput: input,
      model: compiled,
      knowledge,
      session,
      codebase: request.codebase,
      readCode: request.readCode,
      allowed,
      skipHigh,
      completeAgent: request.completeAgent,
      runBudgetMs: request.runBudgetMs,
      now: request.now,
      signal: request.signal,
      async onPhase(phase) {
        session = phase.session
        if (phase.checkpoint) await request.onCheckpoint?.(session)
        const usage = phase.usage.prompt || phase.usage.completion || phase.usage.cached
          ? { prompt: phase.usage.prompt, completion: phase.usage.completion, ...(phase.usage.cached ? { cached: phase.usage.cached } : {}) }
          : undefined
        emit({ event: 'stage', stage: phase.stage, status: session.status, detail: phase.detail, usage, state: phase.state })
      }
    })
    session = outcome.session
    if (outcome.status === 'pause') {
      emit({ event: 'questions', status: session.status, message: outcome.questions[0]?.title })
      return finish(0, outcome.questions[0]?.title ?? 'Answer the open questions.', null, false)
    }
    if (outcome.status === 'revision') return finish(1, `Resolve the plan review: ${outcome.notes.join(' ')}`, null, false)
    if (outcome.status === 'failed') return failRun(session, outcome.stage, outcome.message, (next) => { session = next; return finish(1, outcome.message, null, false) })
    enrichment = outcome.enrichment
    architecture = outcome.architecture
    gaps = outcome.gaps
    cursorPlan = outcome.plan
  } else {
  const complete = request.complete!
  const parts = split.parts
  emit({ event: 'stage', stage: 'gaps', status: session.status, state: 'done', detail: `${gaps.length} gaps` })
  let proposedGaps: ProjectGap[] = []
  for (const part of parts) {
    const proposed = await ask(complete, gapMessages(part.text, part.count), (body) => parseProposedGaps(body, allowed), session)
    session = proposed.session
    if (!proposed.ok) return failRun(session, 'gaps', proposed.message, (next) => { session = next; return finish(1, proposed.message, null, false) })
    proposedGaps = mergeProposedGaps(proposedGaps, proposed.value.gaps)
  }
  const extra = [...(session.proposedGaps ?? []), ...proposedGaps].filter((gap, index, all) => all.findIndex((item) => item.id === gap.id) === index)
  session = { ...session, proposedGaps: extra }
  gaps = analyzeGaps(input, compiled, knowledge).concat(extra.map((gap) => ({ ...gap, accepted: Boolean(gapAnswer(knowledge, gap.id)) })))
  const proposedQuestions = questionsFor(gaps, input, compiled)
  if (proposedQuestions.some((question) => question.mandatory) || (!skipHigh && proposedQuestions.length)) {
    session = { ...session, status: 'awaiting_clarification', pendingQuestions: proposedQuestions }
    emit({ event: 'questions', status: session.status, message: proposedQuestions[0]?.title })
    return finish(0, proposedQuestions[0]?.title ?? 'Answer the open questions.', null, false)
  }
  session = rememberStage(session, 'gaps')

  const understandingSources = [...allowed].filter((id) => id.startsWith('screen:') || id.startsWith('answer:'))
  const screenSources = input.project.screens.map((screen) => annotationScreenSource(screen, input.project.screens))
  const answerSources = knowledge.entries.filter((entry) => entry.approved).map(answerSource)
  const citeable = [...screenSources, ...answerSources, ...[...allowed].filter((id) => !id.startsWith('node:') && !id.startsWith('screen:') && !id.startsWith('answer:')).sort()]
  if (parts.length === 1) emit({ event: 'stage', stage: 'architecture', status: session.status, detail: compiled.decisions.framework ?? 'Select a framework' })
  for (const part of parts) {
    if (part.count > 1) emit({ event: 'stage', stage: 'architecture', status: session.status, detail: `part ${part.index} of ${part.count}` })
    const understood = await ask(complete, understandingMessages(part.text, understandingSources, part.count, compiled.decisions.framework ?? ''), (body) => parseEnrichment(body, allowed, compiled), session)
    session = understood.session
    if (!understood.ok) return failRun(session, 'architecture', understood.message, (next) => { session = next; return finish(1, understood.message, null, false) })
    enrichment = mergeEnrichment(enrichment, understood.value.enrichment)
  }
  for (const part of parts) {
    if (part.count > 1) emit({ event: 'stage', stage: 'architecture', status: session.status, detail: `part ${part.index} of ${part.count}` })
    const decided = await ask(complete, architectureMessages(part.text, citeable, part.count, compiled.decisions.framework ?? ''), (body) => parseArchitecture(body, allowed, compiled), session)
    session = decided.session
    if (!decided.ok) return failRun(session, 'architecture', decided.message, (next) => { session = next; return finish(1, decided.message, null, false) })
    architecture = mergeArchitecture(architecture, decided.value)
  }
  if (!enrichment || !architecture) {
    const message = 'The plan enrichment did not include a grounded summary.'
    return failRun(session, 'architecture', message, (next) => { session = next; return finish(1, message, null, false) })
  }
  session = rememberStage(session, 'architecture')
  session = must(moveSession(session, 'generating_specifications'))
  const draft = { ...compiled, gaps, knowledge: knowledge.entries, enrichment: combine(enrichment!, architecture!, []) }
  const draftText = JSON.stringify(draft)
  for (const part of parts) {
    const reviewed = await ask(complete, reviewMessages(part.text, draftText, part.count), (body) => parseReview(body, compiled), session)
    session = reviewed.session
    if (!reviewed.ok) return failRun(session, 'review', reviewed.message, (next) => { session = next; return finish(1, reviewed.message, null, false) })
    notes = mergeNotes(notes, reviewed.value.notes)
  }
  if (notes.length > 0) {
    session = { ...session, status: 'needs_revision', reviewNotes: notes }
    return finish(1, `Resolve the plan review: ${notes.join(' ')}`, null, false)
  }
  }
  if (!enrichment || !architecture) {
    const message = 'The plan enrichment did not include a grounded summary.'
    return failRun(session, 'architecture', message, (next) => { session = next; return finish(1, message, null, false) })
  }
  const reviewedEnrichment = combine(enrichment, architecture, notes)
  const codebaseSummary = summarizeCodebase(request.codebase ?? { entries: [] })
  const model: PlanModel = { ...compiled, gaps, knowledge: knowledge.entries, enrichment: reviewedEnrichment, codebaseSummary: codebaseSummary || null, ...(cursorPlan ? { cursorPlan } : {}) }
  session = { ...session, reviewNotes: notes, codebaseSummary: codebaseSummary || null, enrichment: reviewedEnrichment, projectModelVersion: session.projectModelVersion + 1 }
  session = must(moveSession(session, 'generating_documents'))
  emit({ event: 'stage', stage: 'documents', status: session.status, state: 'active', detail: 'Rendering documents' })
  const documents = renderPlanDocuments(model)
  emit({ event: 'stage', stage: 'documents', status: session.status, state: 'done', detail: `${Object.keys(documents).length} documents` })
  session = rememberStage(session, 'documents')
  session = must(moveSession(session, 'generating_tasks'))
  emit({ event: 'stage', stage: 'tasks', status: session.status, state: 'done', detail: `${model.graph.tasks.length} tasks` })
  session = rememberStage(session, 'tasks')
  session = must(moveSession(session, 'validating'))
  emit({ event: 'stage', stage: 'validation', status: session.status, state: 'active', detail: 'Validating the generated plan' })
  const validation = validatePlan(model, documents, input)
  if (!validation.ok) {
    session = must(moveSession(session, 'needs_revision'))
    emit({ event: 'stage', stage: 'validation', status: session.status, state: 'failed', detail: validation.message })
    session = { ...session, failedStage: { stage: 'validation', message: validation.message, attempts: 1 } }
    return finish(1, validation.message, null, false)
  }
  session = rememberStage(session, 'validation')
  session = must(moveSession(session, 'awaiting_approval'))
  session = { ...session, artifactVersion: session.artifactVersion + 1, approval: 'pending' }
  reviewedModel = model
  emit({ event: 'stage', stage: 'validation', status: session.status, state: 'done', detail: 'Valid' })
  return finish(0, validation.message, documents, true)
}

export function applyPlanningAnswer(input: CompileInput, session: PlanningSession, knowledge: KnowledgeFile, answer: { questionId: string; value: string; notDecided?: boolean }): { input: CompileInput; session: PlanningSession; knowledge: KnowledgeFile } | { error: string } {
  const question = session.pendingQuestions.find((item) => item.id === answer.questionId)
  if (!question) return { error: 'That question is not open.' }
  if (session.status !== 'awaiting_clarification') return { error: 'The plan is not waiting for an answer.' }
  const notDecided = answer.notDecided === true
  if (notDecided && question.mandatory) return { error: 'This question needs an answer.' }
  const value = notDecided ? 'not_decided' : chosenValue(question, answer.value)
  if (!value) return { error: 'Enter an answer.' }
  const routeQuestion = compilePlanModel(input).unknowns.some((unknown) => unknown.kind === 'route' && question.gapIds.includes(unknown.id))
  if (routeQuestion && !value.startsWith('/')) return { error: 'Use a path such as /login.' }
  let project = input.project
  if (!notDecided && routeQuestion && question.screenIds[0]) {
    const applied = applyPlanUpdate(project, { kind: 'route', screenId: question.screenIds[0], value })
    if ('error' in applied) return applied
    project = applied.project
  }
  const saved = remember(knowledge, {
    category: notDecided ? 'assumption' : question.mandatory ? 'decision' : 'assumption',
    topic: question.gapIds[0] ?? question.id,
    value,
    source: 'user_clarification',
    approved: true,
    evidence: evidenceFor(input, question),
    gapId: question.gapIds[0]
  })
  let next = recordAnswer(session, { questionId: question.id, gapIds: question.gapIds, value, notDecided })
  const updated = must(moveSession(next, 'updating_knowledge'))
  const reopened = must(moveSession(updated, 'analyzing_gaps'))
  const compiled = compilePlanModel({ ...input, project }, 'draft')
  const gaps = analyzeGaps({ ...input, project }, compiled, saved).concat((session.proposedGaps ?? []).map((gap) => ({ ...gap, accepted: Boolean(gapAnswer(saved, gap.id)) })))
  const questions = questionsFor(gaps, { ...input, project }, compiled)
  next = replaceQuestions(must(moveSession(reopened, questions.length > 0 ? 'awaiting_clarification' : 'planning_architecture')), questions)
  if (next.status === 'planning_architecture') next = { ...next, status: 'awaiting_clarification', pendingQuestions: questions }
  return { input: { ...input, project }, session: { ...next, sourceFingerprint: sourceFingerprint({ ...input, project }) }, knowledge: saved }
}

export function acceptOpenAssumptions(session: PlanningSession, knowledge: KnowledgeFile): { session: PlanningSession; knowledge: KnowledgeFile } {
  let store = knowledge
  for (const question of session.pendingQuestions) {
    if (question.mandatory || session.answers.some((answer) => answer.questionId === question.id)) continue
    if (gapAnswer(store, question.gapIds[0] ?? '')) continue
    const value = question.recommendation ?? 'not_decided'
    store = remember(store, {
      category: 'assumption',
      topic: question.gapIds[0] ?? question.id,
      value,
      source: 'user_clarification',
      approved: true,
      evidence: question.screenIds.map((id) => `screen:${id}`),
      gapId: question.gapIds[0]
    })
  }
  const answers: ClarificationAnswer[] = session.pendingQuestions.filter((question) => !question.mandatory).map((question) => ({
    questionId: question.id,
    gapIds: question.gapIds,
    value: question.recommendation ?? 'not_decided',
    notDecided: !question.recommendation
  }))
  let next = session
  for (const answer of answers) next = recordAnswer(next, answer)
  return { session: next, knowledge: store }
}

export function acceptArchitectureDecision(knowledge: KnowledgeFile, choice: { topic: string; choice: string; sources: string[] }): KnowledgeFile {
  return remember(knowledge, {
    category: 'decision',
    topic: choice.topic,
    value: choice.choice,
    source: 'user_clarification',
    approved: true,
    evidence: choice.sources
  })
}

async function ask<T>(
  complete: CompleteJson,
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[],
  parse: (body: unknown) => { ok: true } & T | { ok: false; message: string },
  session: PlanningSession
): Promise<{ ok: true; value: T; session: PlanningSession } | { ok: false; message: string; session: PlanningSession }> {
  const first = await complete(messages)
  let current = addUsage(session, first.ok ? first.usage : undefined)
  if (!first.ok) return { ok: false, message: first.message, session: current }
  const parsed = parse(first.body)
  if (parsed.ok) return { ok: true, value: parsed, session: current }
  const second = await complete([...messages, { role: 'assistant', content: JSON.stringify(first.body) }, { role: 'user', content: `The previous response was rejected: ${parsed.message}` }])
  current = addUsage(current, second.ok ? second.usage : undefined)
  if (!second.ok) return { ok: false, message: second.message, session: current }
  const again = parse(second.body)
  if (!again.ok) return { ok: false, message: again.message, session: current }
  return { ok: true, value: again, session: current }
}

function failRun(session: PlanningSession, stage: string, message: string, finish: (session: PlanningSession) => PlanningResult): PlanningResult {
  const failed = failSession(session, stage, message)
  return finish('session' in failed ? failed.session : session)
}

function addUsage(session: PlanningSession, usage: { prompt?: number; completion?: number; cached?: number } | undefined): PlanningSession {
  if (!usage) return session
  const cached = (session.usage.cached ?? 0) + (usage.cached ?? 0)
  return {
    ...session,
    usage: {
      prompt: session.usage.prompt + (usage.prompt ?? 0),
      completion: session.usage.completion + (usage.completion ?? 0),
      ...(cached > 0 ? { cached } : {})
    }
  }
}

function combine(understanding: PlanEnrichment, architecture: { stateManagement: PlanEnrichment['stateManagement']; environment: PlanEnrichment['environment']; decisions: PlanEnrichment['decisions'] }, notes: string[]): PlanEnrichment {
  return {
    ...understanding,
    stateManagement: architecture.stateManagement,
    environment: architecture.environment,
    decisions: architecture.decisions.length > 0 ? architecture.decisions : understanding.decisions,
    reviewNotes: notes
  }
}

function planningFacts(input: CompileInput, model: PlanModel, knowledge: KnowledgeFile, codebase: CodebaseSnapshot | undefined): { text: string; facts: Record<string, unknown>; summary: string; largestSource: { name: string; size: number } } {
  const summary = codebase ? summarizeCodebase(codebase) : ''
  const facts = JSON.parse(planFacts(input, model)) as Record<string, unknown>
  const clarifications = knowledge.entries.filter((entry) => entry.approved).map((entry) => ({ source: answerSource(entry), value: entry.value }))
  if (clarifications.length > 0) facts.clarifications = clarifications
  const sources = [
    { name: 'Figma design', value: facts.design },
    { name: 'screen behavior and annotations', value: { behavior: facts.behavior, screens: facts.screens, bindings: facts.bindings } },
    { name: 'API catalog', value: facts.apiCatalog },
    { name: 'requirements documents', value: facts.documents },
    { name: 'business rules and components', value: { rules: facts.rules, registries: facts.registries } },
    { name: 'approved decisions', value: { answers: facts.answers, clarifications: facts.clarifications } },
    { name: 'existing codebase', value: summary }
  ]
  const largestSource = sources
    .map(({ name, value }) => ({ name, size: JSON.stringify(value).length }))
    .sort((left, right) => right.size - left.size)[0]!
  const text = planningPayload(facts, summary)
  return { text, facts, summary, largestSource }
}

function planningContextRemedy(source: string): string {
  if (source === 'Figma design' || source === 'screen behavior and annotations') return 'Select a smaller Figma frame or simplify its layer detail.'
  if (source === 'requirements documents') return 'Shorten the attached requirements documents.'
  if (source === 'API catalog') return 'Reduce or split the API catalog for this project.'
  if (source === 'existing codebase') return 'Limit the existing-codebase context.'
  return 'Reduce the largest planning evidence source.'
}

function chosenValue(question: ClarificationQuestion, value: string): string {
  const option = question.options.find((item) => item.id === value.trim())
  return (option?.label ?? value).trim()
}

function evidenceFor(input: CompileInput, question: ClarificationQuestion): string[] {
  const allowed = sourceIds(input)
  const evidence = [
    ...question.screenIds.map((id) => `screen:${id}`),
    ...question.gapIds.flatMap((id) => {
      if (id.startsWith('response-') || id.startsWith('auth-')) return [`operation:${id.replace(/^(response|auth)-/, '')}`]
      if (id.startsWith('path-')) return [`binding:${id.slice('path-'.length)}`]
      return []
    })
  ]
  return evidence.filter((id) => allowed.has(id))
}

function must<T extends { session: PlanningSession }>(result: T | { error: string }): PlanningSession {
  if ('error' in result) throw new Error(result.error)
  return result.session
}
