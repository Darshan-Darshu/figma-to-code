import type { CompileInput } from '../annotation/compile.js'
import type { CodebaseSnapshot } from './codebase.js'
import { parseArchitecture, parseEnrichment, parseReview } from './enrichment.js'
import { analyzeGaps, parseProposedGaps } from './gaps.js'
import { gapAnswer } from './knowledge.js'
import { CHARS_PER_TOKEN, COMPACT_INPUT_TOKENS, KEEP_RECENT_TOOLS, estimate, type AgentMessage, type AgentTurn, type ToolDefinition } from './agent-tools.js'
import type { ArchitectureSlice } from './planning-batches.js'
import { namesUnrecordedStructure } from './plan-draft.js'
import { compileDesignContract, sectionTokenRefs } from './design-contract.js'
import { PLANNING_LEAD_TOOLS, PLANNING_TOOLS, executePlanningTool, planningToolState, type PlanningPhaseKind, type PlanningToolState } from './planning-tools.js'
import { moveSession, rememberStage } from './session.js'
import { questionsFor } from './questions.js'
import type { ClarificationQuestion, KnowledgeFile, PlanEnrichment, PlanModel, PlanningEvidenceNote, PlanningSession, ProjectGap } from './types.js'

export const PLANNING_PHASE_CALLS = 25
export const PLANNING_PHASE_TOKENS = 300_000
const BUDGET_NOTE = 'The phase budget was spent.'
const BRIEF_TOO_LARGE = 'The planning brief is too large.'
const BRIEF_BUDGET = COMPACT_INPUT_TOKENS * CHARS_PER_TOKEN - 4_000
const ENRICHMENT_EXAMPLE = 'Return {"summary":[{"text":"...","kind":"fact","sources":["screen:..."]}],"objectives":[],"journeys":[],"nonFunctional":[]}.'

const LEAD_SYSTEM = 'You are the planning lead. Call run_phase for the next stage only. Workers read evidence and return a short note. Do not edit files, run commands, or browse.'

const PHASE_PROMPTS: Record<PlanningPhaseKind, string> = {
  evidence: 'Planning phase: evidence. The brief is this batch. Call report_phase from these cards. Call read_nodes for one child level only when a card is not enough. Record cited facts with record_finding. Do not edit the project.',
  gaps: 'Planning phase: gaps. Return {"gaps":[]} or proposed gaps through report_phase. A gap evidence id must be an id a read tool returned in this phase. Do not invent a question.',
  understanding: 'Planning phase: understanding. Return the grounded enrichment JSON through report_phase. You may name the selected framework and its recorded folders. Do not name a different framework, an invented folder, or an unrecorded command.',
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
  brief?: string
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
  const evidence = new Map((session.planningEvidence ?? []).map((item) => [item.batchId ?? `legacy:${item.screenId}`, item]))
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
  const budgetRetries = new Map<string, number>()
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
    const retrying = (budgetRetries.get(stage.id) ?? 0) > 0
    const brief = briefFor(stage, input, evidence, gaps, enrichment, architecture, understanding, framework, reviewOverride)
    const phase = await runPhase({
      ...input,
      stage,
      framework,
      brief: retrying ? `${brief}\n\nCall report_phase with the phase JSON.` : brief,
      tools: PLANNING_TOOLS
    })
    addUsage(phase.usage)
    if (!phase.ok) {
      if (phase.budget && (budgetRetries.get(stage.id) ?? 0) < 1) {
        budgetRetries.set(stage.id, 1)
        leadMessages.push({ role: 'tool', name: 'run_phase', toolCallId: call.id, content: `${BUDGET_NOTE}\nCall report_phase with the phase JSON.` })
        leadMessages.push({ role: 'user', content: `Next stage: ${stage.id}` })
        continue
      }
      const message = phase.budget ? BUDGET_NOTE : phase.message
      return { status: 'failed', session, stage: stage.kind, message }
    }
    leadMessages.push({ role: 'tool', name: 'run_phase', toolCallId: call.id, content: phase.note })
    if (stage.kind === 'evidence') {
      const note = phase.note
      evidence.set(stage.id, { screenId: stage.screenId, batchId: stage.id, note, findings: phase.findings })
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
    if (usage.prompt + usage.completion >= PLANNING_PHASE_TOKENS) return spentPhase(input.stage, state, usage)
    messages = planningCompact(messages)
    if (pinnedBriefTooLarge(messages)) return { ok: false, message: BRIEF_TOO_LARGE, usage }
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
  return spentPhase(input.stage, state, usage)
}

function spentPhase(stage: Stage, state: PlanningToolState, usage: Usage): PhaseSuccess | PhaseFailure {
  if (stage.kind === 'evidence' && state.findings.length > 0) {
    const findings = state.findings.join('\n')
    return { ok: true, note: phaseNote(findings), findings, usage }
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
    if (namesUnrecordedStructure(JSON.stringify(body), model)) return { ok: false, message: 'Understanding cannot name a different framework, an invented folder, or an unrecorded command.' }
    const parsed = parseEnrichment(body, allowed, model)
    if (!parsed.ok) return { ok: false, message: `${parsed.message} ${ENRICHMENT_EXAMPLE}` }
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
  const notes = [...evidence.values()]
  const screens = input.project.screens.flatMap((screen) => evidenceStages(input, screen.id, notes))
  return [
    ...screens,
    { id: 'gaps', kind: 'gaps', screenId: '' },
    { id: 'understanding', kind: 'understanding', screenId: '' },
    { id: 'architecture', kind: 'architecture', screenId: '' },
    { id: 'review', kind: 'review', screenId: '' }
  ]
}

function evidenceStages(input: CompileInput, screenId: string, notes: PlanningEvidenceNote[]): Stage[] {
  if (notes.some((item) => item.screenId === screenId && !item.batchId)) return []
  return evidenceBatches(input, screenId).filter((stage) => !notes.some((item) => item.batchId === stage.id))
}

function evidenceBatches(input: CompileInput, screenId: string): Stage[] {
  const screen = input.project.screens.find((item) => item.id === screenId)
  const cards = sectionCards(input, screenId)
  const groups = packCards(cards, BRIEF_BUDGET)
  const count = groups.length
  return groups.map((group, index) => {
    const body = group.length > 0 ? group.join('\n') : 'none'
    return {
      id: `evidence:${screenId}:${index + 1}`,
      kind: 'evidence' as const,
      screenId,
      brief: `Screen ${screenId}\nRoute ${screen?.route ?? ''}\nBatch ${index + 1} of ${count}\nSections:\n${body}`
    }
  })
}

function sectionCards(input: CompileInput, screenId: string): string[] {
  const screen = input.project.screens.find((item) => item.id === screenId)
  const frame = screen?.frames[0]
  const contract = frame ? compileDesignContract(input.design?.nodes, frame.nodeId, screenId, input.design?.styles ?? []) : null
  if (!contract || contract.sections.length === 0) return []
  return contract.sections.map((section) => {
    const name = section.name.replace(/\s+/g, ' ').slice(0, 80)
    const text = (section.text ?? '').replace(/\s+/g, ' ').slice(0, 80)
    const tokens = sectionTokenRefs(contract, section)
    return `- ${section.nodeId} ${name} ${section.box.width}x${section.box.height}${text ? ` text=${JSON.stringify(text)}` : ''} children=${section.childIds?.length ?? 0}${tokens ? ` tokens=${tokens}` : ''}`
  })
}

function packCards(cards: string[], budget: number): string[][] {
  if (cards.length === 0) return [[]]
  const groups: string[][] = []
  let current: string[] = []
  const size = (items: string[]) => items.join('\n').length
  for (const card of cards) {
    if (current.length > 0 && size([...current, card]) > budget) {
      groups.push(current)
      current = []
    }
    current.push(card)
  }
  if (current.length > 0) groups.push(current)
  return groups
}

function cappedNotes(notes: PlanningEvidenceNote[]): string {
  const parts: string[] = []
  let size = 0
  for (const item of notes) {
    const text = item.findings || item.note
    if (!text) continue
    if (size + text.length > BRIEF_BUDGET) {
      parts.push('Further evidence omitted. Call read_screen.')
      break
    }
    parts.push(text)
    size += text.length + 2
  }
  return parts.join('\n\n') || 'No findings.'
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
  if (stage.kind === 'evidence') return stage.brief ?? `Screen ${stage.screenId}`
  const notes = cappedNotes([...evidence.values()])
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
  const lines = ['Draft contracts:']
  for (const screen of input.model.spec.screens) lines.push(`- ${screen.id} ${screen.route ?? ''}`)
  for (const gap of gaps) lines.push(`- gap ${gap.id} ${gap.severity}`)
  for (const item of enrichment?.summary ?? []) lines.push(`- ${item.text}`)
  for (const decision of architecture?.decisions ?? []) lines.push(`- ${decision.topic}: ${decision.choice}`)
  return lines.join('\n')
}

function pinnedBriefTooLarge(messages: AgentMessage[]): boolean {
  const pinned = messages.filter((message) => message.role === 'system' || (message.role === 'user' && message.name === 'planning_brief'))
  return estimate(pinned) > COMPACT_INPUT_TOKENS * CHARS_PER_TOKEN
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
