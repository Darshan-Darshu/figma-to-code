import type { CompileInput } from '../annotation/compile.js'
import { summarizeCodebase, type CodebaseSnapshot } from './codebase.js'
import { renderPlanDocuments } from './documents.js'
import { parseArchitecture, parseEnrichment, parseReview } from './enrichment.js'
import { allowedEvidence, analyzeGaps, parseProposedGaps, unresolvedCritical } from './gaps.js'
import { answerSource, compatibleKnowledge, emptyKnowledge, gapAnswer, remember } from './knowledge.js'
import { compilePlanModel } from './model.js'
import { annotationScreenSource, planFacts, sourceIds } from './plan-draft.js'
import { architectureMessages } from './prompts/architecture.js'
import { gapMessages } from './prompts/gaps.js'
import { reviewMessages } from './prompts/review.js'
import { understandingMessages } from './prompts/understanding.js'
import { questionsFor } from './questions.js'
import { createSession, failSession, moveSession, recordAnswer, rememberStage, replaceQuestions } from './session.js'
import type { ClarificationAnswer, ClarificationQuestion, KnowledgeFile, PlanEnrichment, PlanModel, PlanningSession, PlanningStatus } from './types.js'
import { validatePlan } from './validate.js'
import { applyPlanUpdate } from './snapshot.js'

export interface CompleteJson {
  (messages: { role: 'system' | 'user' | 'assistant'; content: string }[]): Promise<
    { ok: true; body: unknown; usage?: { prompt?: number; completion?: number } } | { ok: false; message: string }
  >
}

export interface PlanEvent {
  event: 'stage' | 'questions' | 'done'
  stage?: string
  status: PlanningStatus
  detail?: string
  message?: string
}

export interface PlanningResult {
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
  onEvent?: (event: PlanEvent) => void
}): Promise<PlanningResult> {
  const events: PlanEvent[] = []
  let input = request.input
  let knowledge = request.knowledge ?? emptyKnowledge()
  let session = request.session ?? createSession(input.project.fileKey, input.project.revision)
  const emit = (event: PlanEvent) => {
    events.push(event)
    request.onEvent?.(event)
  }
  const finish = (code: number, message: string, documents: Record<string, string> | null, publish: boolean): PlanningResult => {
    emit({ event: 'done', status: session.status, message })
    return { code, message, input, session, knowledge, documents, events, publish }
  }

  if (request.action !== 'replan' && request.session && request.session.specRevision !== input.project.revision) {
    session = { ...request.session, status: 'stale', stale: true }
    return finish(0, 'Annotations changed. Replan keeps accepted decisions that still apply.', null, false)
  }
  if (request.action === 'replan') {
    knowledge = compatibleKnowledge(knowledge, sourceIds(input))
    session = {
      ...(request.session ?? session),
      specRevision: input.project.revision,
      stale: false,
      status: 'initializing',
      approval: 'pending',
      completedStages: [],
      failedStage: undefined
    }
  }
  if (request.action === 'start' && session.status === 'awaiting_clarification' && session.pendingQuestions.length > 0) {
    emit({ event: 'questions', status: session.status, message: session.pendingQuestions[0]?.title ?? 'Answer the open questions.' })
    return finish(0, 'Answer the open questions.', null, false)
  }
  if (request.action === 'start' && session.status === 'approved') return finish(0, 'The plan is approved.', null, false)
  if (input.project.plan.framework !== 'react') return finish(1, 'Select a framework before approving the plan.', null, false)
  if (session.status !== 'initializing') session = { ...session, status: 'initializing' }

  session = must(moveSession(session, 'analyzing_sources'))
  const sourceStages = [
    ['figma', input.design ? `${Object.keys(input.design.nodes).length} layers` : 'No design file'],
    ['annotations', `${input.project.screens.length} screens`],
    ['api', `${input.project.operations.length} operations`],
    ['requirements', `${input.project.documents.length} documents`]
  ] as const
  for (const [stage, detail] of sourceStages) {
    session = rememberStage(session, stage)
    emit({ event: 'stage', stage, status: session.status, detail })
  }
  session = must(moveSession(session, 'building_project_model'))
  const compiled = compilePlanModel(input, 'draft')
  session = must(moveSession(session, 'analyzing_gaps'))
  let gaps = analyzeGaps(input, compiled, knowledge)
  const questions = questionsFor(gaps, input, compiled)
  const critical = unresolvedCritical(gaps)
  const skipHigh = request.action === 'continue' || request.action === 'retry'
  if (critical.length > 0 || (!skipHigh && questions.length > 0)) {
    session = must(moveSession(session, 'awaiting_clarification'))
    session = replaceQuestions(session, questions)
    emit({ event: 'questions', status: session.status, detail: `${questions.length} questions`, message: questions[0]?.title ?? '' })
    return finish(0, critical[0]?.description ?? questions[0]?.title ?? 'Answer the open questions.', null, false)
  }

  if (!request.complete) {
    const failed = failSession(session, 'architecture', 'The plan model is not configured.')
    if ('session' in failed) session = failed.session
    return finish(1, 'The plan model is not configured.', null, false)
  }
  const complete = request.complete
  const allowed = new Set([...allowedEvidence(input), ...knowledge.entries.filter((entry) => entry.approved).map(answerSource)])
  const facts = planningFacts(input, compiled, knowledge, request.codebase)
  session = must(moveSession(session, 'planning_architecture'))
  emit({ event: 'stage', stage: 'gaps', status: session.status, detail: `${gaps.length} gaps` })
  const proposed = await ask(complete, gapMessages(facts), (body) => parseProposedGaps(body, allowed), session)
  session = proposed.session
  if (!proposed.ok) return failRun(session, 'gaps', proposed.message, (next) => { session = next; return finish(1, proposed.message, null, false) })
  gaps = analyzeGaps(input, compiled, knowledge).concat(proposed.value.gaps.filter((gap) => !gaps.some((item) => item.id === gap.id)))
  session = rememberStage(session, 'gaps')

  emit({ event: 'stage', stage: 'architecture', status: session.status, detail: 'React' })
  const understood = await ask(complete, understandingMessages(facts, [...allowed].filter((id) => id.startsWith('screen:') || id.startsWith('answer:'))), (body) => parseEnrichment(body, allowed, compiled), session)
  session = understood.session
  if (!understood.ok) return failRun(session, 'architecture', understood.message, (next) => { session = next; return finish(1, understood.message, null, false) })
  const screenSources = input.project.screens.map((screen) => annotationScreenSource(screen, input.project.screens))
  const answerSources = knowledge.entries.filter((entry) => entry.approved).map(answerSource)
  const citeable = [...screenSources, ...answerSources, ...[...allowed].filter((id) => !id.startsWith('node:') && !id.startsWith('screen:') && !id.startsWith('answer:')).sort()]
  const architecture = await ask(complete, architectureMessages(facts, citeable), (body) => parseArchitecture(body, allowed, compiled), session)
  session = architecture.session
  if (!architecture.ok) return failRun(session, 'architecture', architecture.message, (next) => { session = next; return finish(1, architecture.message, null, false) })
  session = rememberStage(session, 'architecture')
  session = must(moveSession(session, 'generating_specifications'))
  const reviewed = await ask(complete, reviewMessages(facts), (body) => parseReview(body, compiled), session)
  session = reviewed.session
  const notes = reviewed.ok ? reviewed.value.notes : []
  const enrichment = combine(understood.value.enrichment, architecture.value, notes)
  const codebaseSummary = summarizeCodebase(request.codebase ?? { entries: [] })
  const model: PlanModel = { ...compiled, gaps, knowledge: knowledge.entries, enrichment, codebaseSummary: codebaseSummary || null }
  session = { ...session, reviewNotes: notes, codebaseSummary: codebaseSummary || null, enrichment, projectModelVersion: session.projectModelVersion + 1 }
  session = must(moveSession(session, 'generating_documents'))
  const documents = renderPlanDocuments(model)
  emit({ event: 'stage', stage: 'documents', status: session.status, detail: `${Object.keys(documents).length} documents` })
  session = rememberStage(session, 'documents')
  session = must(moveSession(session, 'generating_tasks'))
  emit({ event: 'stage', stage: 'tasks', status: session.status, detail: `${model.graph.tasks.length} tasks` })
  session = rememberStage(session, 'tasks')
  session = must(moveSession(session, 'validating'))
  const validation = validatePlan(model, documents, input)
  if (!validation.ok) {
    session = must(moveSession(session, 'needs_revision'))
    emit({ event: 'stage', stage: 'validation', status: session.status, detail: validation.message })
    return finish(1, validation.message, null, false)
  }
  session = rememberStage(session, 'validation')
  session = must(moveSession(session, 'awaiting_approval'))
  session = { ...session, artifactVersion: session.artifactVersion + 1, approval: 'pending' }
  emit({ event: 'stage', stage: 'validation', status: session.status, detail: 'Valid' })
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
  if (question.type === 'text' && question.screenIds.length > 0 && question.mandatory && !value.startsWith('/')) return { error: 'Use a path such as /login.' }
  let project = input.project
  if (!notDecided && question.mandatory && question.screenIds[0]) {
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
  const gaps = analyzeGaps({ ...input, project }, compiled, saved)
  const questions = questionsFor(gaps, { ...input, project }, compiled)
  next = replaceQuestions(must(moveSession(reopened, questions.length > 0 ? 'awaiting_clarification' : 'planning_architecture')), questions)
  if (next.status === 'planning_architecture') next = { ...next, status: 'awaiting_clarification', pendingQuestions: questions }
  return { input: { ...input, project }, session: next, knowledge: saved }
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

function addUsage(session: PlanningSession, usage: { prompt?: number; completion?: number } | undefined): PlanningSession {
  if (!usage) return session
  return {
    ...session,
    usage: {
      prompt: session.usage.prompt + (usage.prompt ?? 0),
      completion: session.usage.completion + (usage.completion ?? 0)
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

function planningFacts(input: CompileInput, model: PlanModel, knowledge: KnowledgeFile, codebase: CodebaseSnapshot | undefined): string {
  const summary = codebase ? summarizeCodebase(codebase) : ''
  const facts = JSON.parse(planFacts(input, model)) as Record<string, unknown>
  const clarifications = knowledge.entries.filter((entry) => entry.approved).map((entry) => ({ source: answerSource(entry), value: entry.value }))
  if (clarifications.length > 0) facts.clarifications = clarifications
  return [JSON.stringify(facts), summary ? `Existing codebase:\n${summary}` : ''].filter(Boolean).join('\n\n')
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
