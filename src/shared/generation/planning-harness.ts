import type { CompileInput } from '../annotation/compile.js'
import type { CodebaseSnapshot } from './codebase.js'
import { parseArchitecture, parseEnrichment, parseReview } from './enrichment.js'
import { analyzeGaps, parseProposedGaps } from './gaps.js'
import { gapAnswer } from './knowledge.js'
import { CHARS_PER_TOKEN, COMPACT_INPUT_TOKENS, KEEP_RECENT_TOOLS, estimate, type AgentMessage, type AgentTurn, type ToolDefinition } from './agent-tools.js'
import type { ArchitectureSlice } from './planning-batches.js'
import { PLANNING_LEAD_TOOLS, PLANNING_TOOLS, executePlanningTool, planningToolState, type PlanningPhaseKind, type PlanningToolState } from './planning-tools.js'
import { moveSession, rememberStage } from './session.js'
import { questionsFor } from './questions.js'
import type { ClarificationQuestion, KnowledgeFile, PlanEnrichment, PlanModel, PlanningEvidenceNote, PlanningSession, ProjectGap } from './types.js'

export const PLANNING_PHASE_CALLS = 12
export const PLANNING_PHASE_TOKENS = 40_000
const BUDGET_NOTE = 'The phase budget was spent.'

const LEAD_SYSTEM = 'You are the planning lead. Call run_phase for the next stage only. Workers read evidence and return a short note. Do not edit files, run commands, or browse.'

const PHASE_PROMPTS: Record<PlanningPhaseKind, string> = {
  evidence: 'Planning phase: evidence. Read this screen, its sections, its linked operations, and its annotation. Record cited facts with record_finding. Call report_phase when the note is complete. Do not edit the project.',
  gaps: 'Planning phase: gaps. Return {"gaps":[]} or proposed gaps through report_phase. A gap evidence id must be an id a read tool returned in this phase. Do not invent a question.',
  understanding: 'Planning phase: understanding. Return the grounded enrichment JSON through report_phase. Do not name a framework, folder, or command.',
  architecture: 'Planning phase: architecture. Return architecture JSON through report_phase. Cite a screen source. Do not switch the framework or add a package.',
  review: 'Planning phase: review. Return {"notes":[]} or contradiction notes through report_phase. Do not approve the plan. Compare the draft contracts with the evidence.'
}

interface Usage {
  prompt: number
  completion: number
  cached: number
}

interface Stage {
  id: string
  kind: PlanningPhaseKind
  screenId: string
}

type PhaseSuccess = {
  ok: true
  note: string
  findings: string
  usage: Usage
  gaps?: ProjectGap[]
  enrichment?: PlanEnrichment
  architecture?: ArchitectureSlice
  notes?: string[]
}

type PhaseFailure = { ok: false; budget?: boolean; message: string; usage: Usage }

export type PlanningHarnessResult =
  | { status: 'ready'; session: PlanningSession; enrichment: PlanEnrichment; architecture: ArchitectureSlice; gaps: ProjectGap[] }
  | { status: 'pause'; session: PlanningSession; questions: ClarificationQuestion[] }
  | { status: 'revision'; session: PlanningSession; notes: string[] }
  | { status: 'failed'; session: PlanningSession; stage: string; message: string }

export async function runPlanningHarness(input: {
  compileInput: CompileInput
  model: PlanModel
  knowledge: KnowledgeFile
  session: PlanningSession
  codebase?: CodebaseSnapshot
  allowed: ReadonlySet<string>
  skipHigh: boolean
  completeAgent: (messages: AgentMessage[], tools: ToolDefinition[]) => Promise<AgentTurn>
  onPhase?: (phase: { stage: string; detail: string; usage: Usage }) => void
}): Promise<PlanningHarnessResult> {
  let session = input.session
  const framework = input.compileInput.project.plan.framework ?? ''
  const evidence = new Map((session.planningEvidence ?? []).map((item) => [item.screenId, item]))
  const stages = stageList(input.compileInput, evidence)
  const leadMessages: AgentMessage[] = [
    { role: 'system', content: LEAD_SYSTEM },
    { role: 'user', content: `Next stage: ${stages[0]?.id ?? 'gaps'}` }
  ]
  let enrichment: PlanEnrichment | null = null
  let architecture: ArchitectureSlice | null = null
  let gaps = analyzeGaps(input.compileInput, input.model, input.knowledge)
  let understanding = ''
  let reviewOverride = ''
  let reviewRetries = 0
  let mistakes = 0
  let index = 0
  const addUsage = (usage: Usage) => {
    const cached = (session.usage.cached ?? 0) + usage.cached
    session = {
      ...session,
      usage: {
        prompt: session.usage.prompt + usage.prompt,
        completion: session.usage.completion + usage.completion,
        ...(cached > 0 ? { cached } : {})
      }
    }
  }

  while (index < stages.length) {
    const stage = stages[index]!
    const turn = await input.completeAgent(leadMessages, PLANNING_LEAD_TOOLS)
    addUsage(readUsage(turn))
    leadMessages.push({ role: 'assistant', content: turn.content, toolCalls: turn.toolCalls })
    if (turn.failed) return { status: 'failed', session, stage: stage.kind, message: turn.message ?? 'The plan model failed.' }
    const call = (turn.toolCalls ?? [])[0]
    if (!call || call.name !== 'run_phase' || call.arguments.stage !== stage.id) {
      mistakes += 1
      const text = !call || call.name !== 'run_phase' ? 'Unknown tool. Call run_phase for the next stage.' : `Run ${stage.id} next.`
      if (mistakes > 1) return { status: 'failed', session, stage: stage.kind, message: text }
      leadMessages.push({ role: 'tool', name: call?.name ?? 'run_phase', toolCallId: call?.id ?? 'run_phase', content: text })
      continue
    }
    const phase = await runPhase({
      ...input,
      stage,
      framework,
      brief: briefFor(stage, input, evidence, gaps, enrichment, architecture, understanding, framework, reviewOverride),
      tools: PLANNING_TOOLS
    })
    addUsage(phase.usage)
    if (!phase.ok) {
      const message = phase.budget ? BUDGET_NOTE : phase.message
      return { status: 'failed', session, stage: stage.kind, message }
    }
    leadMessages.push({ role: 'tool', name: 'run_phase', toolCallId: call.id, content: phase.note })
    if (stage.kind === 'evidence') {
      const note = phase.note
      evidence.set(stage.screenId, { screenId: stage.screenId, note, findings: phase.findings })
      session = { ...session, planningEvidence: [...evidence.values()] }
      input.onPhase?.({ stage: 'evidence', detail: stage.screenId, usage: phase.usage })
    }
    if (stage.kind === 'gaps') {
      const proposed = phase.gaps ?? []
      const extra = [...(session.proposedGaps ?? []), ...proposed].filter((gap, gapIndex, all) => all.findIndex((item) => item.id === gap.id) === gapIndex)
      session = { ...session, proposedGaps: extra }
      gaps = analyzeGaps(input.compileInput, input.model, input.knowledge).concat(extra.map((gap) => ({ ...gap, accepted: Boolean(gapAnswer(input.knowledge, gap.id)) })))
      session = rememberStage(session, 'gaps')
      input.onPhase?.({ stage: 'gaps', detail: `${gaps.length} gaps`, usage: phase.usage })
      const proposedQuestions = questionsFor(gaps, input.compileInput, input.model)
      if (proposedQuestions.some((question) => question.mandatory) || (!input.skipHigh && proposedQuestions.length > 0)) {
        session = { ...session, status: 'awaiting_clarification', pendingQuestions: proposedQuestions }
        return { status: 'pause', session, questions: proposedQuestions }
      }
    }
    if (stage.kind === 'understanding' && phase.enrichment) {
      enrichment = phase.enrichment
      understanding = phaseNote(enrichment.summary.map((item) => `${item.text} (${item.sources.join(', ')})`).join('\n'))
      input.onPhase?.({ stage: 'understanding', detail: `${enrichment.summary.length} statements`, usage: phase.usage })
    }
    if (stage.kind === 'architecture' && phase.architecture) {
      architecture = phase.architecture
      session = rememberStage(session, 'architecture')
      input.onPhase?.({ stage: 'architecture', detail: framework, usage: phase.usage })
    }
    if (stage.kind === 'review') {
      const notes = phase.notes ?? []
      input.onPhase?.({ stage: 'review', detail: `${notes.length} notes`, usage: phase.usage })
      if (notes.length > 0) {
        if (reviewRetries >= 1) {
          session = { ...session, status: 'needs_revision', reviewNotes: notes }
          return { status: 'revision', session, notes }
        }
        reviewRetries += 1
        reviewOverride = notes.join('\n')
        const moved = moveSession(session, 'generating_specifications')
        if (!('error' in moved)) session = moved.session
        leadMessages.push({ role: 'user', content: `Next stage: ${stage.id}` })
        continue
      }
    }
    index += 1
    const next = stages[index]
    if (next) leadMessages.push({ role: 'user', content: `Next stage: ${next.id}` })
  }
  if (!enrichment || !architecture) return { status: 'failed', session, stage: 'architecture', message: 'The plan enrichment did not include a grounded summary.' }
  const moved = session.status === 'planning_architecture' ? moveSession(session, 'generating_specifications') : { session }
  if ('error' in moved) return { status: 'failed', session, stage: 'review', message: moved.error }
  return { status: 'ready', session: moved.session, enrichment, architecture, gaps }
}

async function runPhase(input: {
  compileInput: CompileInput
  model: PlanModel
  allowed: ReadonlySet<string>
  codebase?: CodebaseSnapshot
  stage: Stage
  framework: string
  brief: string
  tools: ToolDefinition[]
  completeAgent: (messages: AgentMessage[], tools: ToolDefinition[]) => Promise<AgentTurn>
}): Promise<PhaseSuccess | PhaseFailure> {
  const prompt = PHASE_PROMPTS[input.stage.kind]
  const tools = input.tools
  let messages: AgentMessage[] = [
    { role: 'system', content: prompt },
    { role: 'user', name: 'planning_brief', content: input.brief }
  ]
  const state = planningToolState(input.compileInput, input.codebase, input.stage.kind, input.stage.screenId)
  const usage = emptyUsage()
  let parseFailures = 0
  for (let call = 0; call < PLANNING_PHASE_CALLS; call += 1) {
    if (usage.prompt + usage.completion >= PLANNING_PHASE_TOKENS) return { ok: false, budget: true, message: BUDGET_NOTE, usage }
    messages = planningCompact(messages)
    if (estimate(messages) / CHARS_PER_TOKEN >= PLANNING_PHASE_TOKENS) return { ok: false, budget: true, message: BUDGET_NOTE, usage }
    const turn = await input.completeAgent(messages, tools)
    const spent = readUsage(turn)
    usage.prompt += spent.prompt
    usage.completion += spent.completion
    usage.cached += spent.cached
    messages.push({ role: 'assistant', content: turn.content, toolCalls: turn.toolCalls })
    if (turn.failed) return { ok: false, message: turn.message ?? 'The plan model failed.', usage }
    const calls = turn.toolCalls ?? []
    if (calls.length === 0) {
      messages.push({ role: 'user', content: 'Call report_phase with the phase JSON.' })
      continue
    }
    for (const toolCall of calls) {
      const executed = executePlanningTool(state, toolCall.name, toolCall.arguments)
      if (executed.report === undefined) {
        messages.push({ role: 'tool', name: toolCall.name, toolCallId: toolCall.id, content: executed.text })
        if (toolCall.name === 'report_phase') {
          parseFailures += 1
          if (parseFailures > 1) return { ok: false, message: executed.text, usage }
        }
        continue
      }
      const accepted = acceptReport(input.stage.kind, executed.report, state, input.model, input.allowed, input.framework)
      if (!accepted.ok) {
        parseFailures += 1
        messages.push({ role: 'tool', name: toolCall.name, toolCallId: toolCall.id, content: accepted.message })
        if (parseFailures > 1) return { ok: false, message: accepted.message, usage }
        continue
      }
      return { ok: true, note: phaseNote(accepted.note), findings: state.findings.join('\n'), usage, ...accepted.value }
    }
  }
  return { ok: false, budget: true, message: BUDGET_NOTE, usage }
}

function acceptReport(
  kind: PlanningPhaseKind,
  body: unknown,
  state: PlanningToolState,
  model: PlanModel,
  allowed: ReadonlySet<string>,
  framework: string
): { ok: true; note: string; value: Omit<PhaseSuccess, 'ok' | 'note' | 'findings' | 'usage'> } | { ok: false; message: string } {
  if (kind === 'evidence') return { ok: true, note: state.findings.join('\n') || 'No findings.', value: {} }
  if (kind === 'gaps') {
    const parsed = parseProposedGaps(body, allowed)
    if (!parsed.ok) return parsed
    for (const gap of parsed.gaps) {
      const missing = gap.evidence.find((id) => !state.returned.has(id))
      if (missing) return { ok: false, message: `Refused source ${missing}. Read ${state.screenId ? `screen:${state.screenId}` : 'list_screens'}.` }
    }
    return { ok: true, note: parsed.gaps.map((gap) => gap.id).join('\n') || 'No added gaps.', value: { gaps: parsed.gaps } }
  }
  if (kind === 'understanding') {
    if (namesBlockedStructure(JSON.stringify(body))) return { ok: false, message: 'Understanding cannot name a framework, folder, or command.' }
    const parsed = parseEnrichment(body, allowed, model)
    if (!parsed.ok) return parsed
    return { ok: true, note: parsed.enrichment.summary.map((item) => item.text).join('\n'), value: { enrichment: parsed.enrichment } }
  }
  if (kind === 'architecture') {
    if (addsPackage(body)) return { ok: false, message: 'Planning cannot add a package.' }
    if (switchesFramework(body, framework)) return { ok: false, message: `The framework stays ${framework}.` }
    const parsed = parseArchitecture(body, allowed, model)
    if (!parsed.ok) return parsed
    if (parsed.decisions.some((decision) => !decision.sources.some((source) => source.startsWith('screen:')))) {
      return { ok: false, message: 'Cite a screen source.' }
    }
    return {
      ok: true,
      note: parsed.decisions.map((decision) => decision.choice).join('\n'),
      value: { architecture: { stateManagement: parsed.stateManagement, environment: parsed.environment, decisions: parsed.decisions } }
    }
  }
  const parsed = parseReview(body, model)
  if (!parsed.ok) return parsed
  return { ok: true, note: parsed.notes.join('\n') || 'No review notes.', value: { notes: parsed.notes } }
}

export function planningCompact(messages: AgentMessage[], budget = COMPACT_INPUT_TOKENS * CHARS_PER_TOKEN): AgentMessage[] {
  let current = messages
  for (let pass = 0; pass < 8; pass += 1) {
    if (estimate(current) <= budget) return current
    const next = dropOldestReads(current)
    if (next === current) return current
    current = next
  }
  return current
}

export function phaseNote(text: string): string {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean).slice(0, 5)
  return lines.join('\n') || 'No findings.'
}

function dropOldestReads(messages: AgentMessage[]): AgentMessage[] {
  const pinned = messages.filter((message) => message.role === 'system' || (message.role === 'user' && message.name === 'planning_brief'))
  const pinnedSet = new Set(pinned)
  const rest = messages.filter((message) => !pinnedSet.has(message))
  const starts: number[] = []
  for (let index = 0; index < rest.length; index += 1) {
    const message = rest[index]
    if (!message) continue
    if (message.role === 'assistant' && (message.toolCalls?.length ?? 0) > 0) starts.push(index)
    else if (message.role === 'tool' && rest[index - 1]?.role !== 'assistant') starts.push(index)
  }
  if (starts.length <= 1) return messages
  const keep = Math.min(KEEP_RECENT_TOOLS, starts.length - 1)
  const start = starts[starts.length - keep] ?? 0
  if (start <= 0) return messages
  return [...pinned, { role: 'user', content: 'Earlier reads were compacted.' }, ...rest.slice(start)]
}

function stageList(input: CompileInput, evidence: Map<string, PlanningEvidenceNote>): Stage[] {
  const screens = input.project.screens
    .filter((screen) => !evidence.has(screen.id))
    .map((screen) => ({ id: `evidence:${screen.id}`, kind: 'evidence' as const, screenId: screen.id }))
  return [
    ...screens,
    { id: 'gaps', kind: 'gaps', screenId: '' },
    { id: 'understanding', kind: 'understanding', screenId: '' },
    { id: 'architecture', kind: 'architecture', screenId: '' },
    { id: 'review', kind: 'review', screenId: '' }
  ]
}

function briefFor(
  stage: Stage,
  input: { compileInput: CompileInput; model: PlanModel; knowledge: KnowledgeFile },
  evidence: Map<string, PlanningEvidenceNote>,
  gaps: ProjectGap[],
  enrichment: PlanEnrichment | null,
  architecture: ArchitectureSlice | null,
  understanding: string,
  framework: string,
  reviewOverride: string
): string {
  if (stage.kind === 'evidence') {
    const screen = input.compileInput.project.screens.find((item) => item.id === stage.screenId)
    return `Screen ${stage.screenId}\nRoute ${screen?.route ?? ''}`
  }
  const notes = [...evidence.values()].map((item) => item.findings || item.note).filter(Boolean).join('\n\n') || 'No findings.'
  if (stage.kind === 'gaps') {
    const deterministic = analyzeGaps(input.compileInput, input.model, input.knowledge).map((gap) => ({
      id: gap.id,
      description: gap.description,
      severity: gap.severity,
      evidence: gap.evidence
    }))
    return `Evidence:\n${notes}\n\nDeterministic gaps:\n${JSON.stringify(deterministic)}`
  }
  if (stage.kind === 'understanding') return `Evidence:\n${notes}`
  if (stage.kind === 'architecture') return `Framework: ${framework}\n\nUnderstanding:\n${understanding || notes}`
  if (reviewOverride) return reviewOverride
  return `Draft contracts:\n${JSON.stringify({
    screens: input.model.spec.screens,
    requirements: input.model.requirements,
    gaps: gaps.map((gap) => ({ id: gap.id, description: gap.description, severity: gap.severity, evidence: gap.evidence })),
    summary: enrichment?.summary ?? [],
    decisions: architecture?.decisions ?? []
  })}`
}

function namesBlockedStructure(text: string): boolean {
  return /\b(react|vue|angular|next(?:\.js)?|svelte|nuxt)\b/i.test(text)
    || /(?:src|app|pages|components|lib)\/[A-Za-z0-9_./-]+/.test(text)
    || /\b(npm|pnpm|yarn|npx)\b/.test(text)
}

function addsPackage(value: unknown): boolean {
  return isRecord(value) && ('packages' in value || 'dependencies' in value || 'package' in value)
}

function switchesFramework(value: unknown, framework: string): boolean {
  if (!isRecord(value) || typeof value.framework !== 'string') return false
  return value.framework.trim().toLowerCase() !== framework.trim().toLowerCase()
}

function readUsage(turn: AgentTurn): Usage {
  return {
    prompt: turn.usage?.prompt ?? 0,
    completion: turn.usage?.completion ?? 0,
    cached: turn.usage?.cached ?? 0
  }
}

function emptyUsage(): Usage {
  return { prompt: 0, completion: 0, cached: 0 }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
