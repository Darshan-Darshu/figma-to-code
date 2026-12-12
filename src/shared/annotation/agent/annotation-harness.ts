import type { DesignFile } from '../../design.js'
import type { AnnotationProject } from '../types.js'
import { revisionReply, type ProposalCard } from './annotation-resolve.js'
import { executeAnnotationTool, LEAD_TOOLS, PHASE_TOOLS, type AnnotationTool, type ToolContext } from './annotation-tools.js'

export const PHASE_LIMIT = 8
export const STEP_LIMIT = 12

export interface AnnotationMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  toolCalls?: { id: string; name: string; arguments: Record<string, string> }[]
  name?: string
  toolCallId?: string
}

export interface AnnotationTurn {
  content: string
  toolCalls: { id: string; name: string; arguments: Record<string, string> }[]
  failed?: boolean
  message?: string
}

export interface AnnotationProgress {
  phase: string
  tool: string
  line: string
}

export interface AnnotationQuestion {
  question: string
  choices: string[]
}

export interface AnnotationRun {
  cards: ProposalCard[]
  skipped: { name: string; reason: string }[]
  note: string
  reply: string
  question: AnnotationQuestion | null
}

export interface AnnotationRunRequest {
  brief: string
  project: AnnotationProject
  file: DesignFile
  screenId?: string
  message?: string
  cards?: ProposalCard[]
}

export function isAnnotationRunRequest(value: unknown): value is AnnotationRunRequest {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  const screen = record.screenId
  const message = record.message
  const cards = record.cards
  if (message !== undefined && typeof message !== 'string') return false
  if (cards !== undefined && !Array.isArray(cards)) return false
  if (typeof message === 'string' && message.trim() && !Array.isArray(cards)) return false
  return typeof record.brief === 'string' && !!record.project && typeof record.project === 'object' && !!record.file && typeof record.file === 'object' && (screen === undefined || typeof screen === 'string')
}

export interface AnnotationHarnessInput {
  brief: string
  project: AnnotationProject
  file: DesignFile
  screenId?: string
  message?: string
  cards?: ProposalCard[]
  complete: (messages: AnnotationMessage[], tools: AnnotationTool[]) => Promise<AnnotationTurn>
  onProgress?: (event: AnnotationProgress) => void
  shouldStop?: () => boolean
}

const LEAD_SYSTEM = 'Split the annotation brief into screens that already exist. Call list_screens, then select_screens with those ids. Do not invent a screen. Do not read layers.'
const PHASE_SYSTEM = 'Propose annotations for one screen. Kinds are click, field, list, value, navigate, and note. A click, list, or value passes the API name or path in api. value is one metric or text layer filled by that API. A navigate passes the screen name in api. A field is an input. A note uses api as the note text. Use the visible words on the control. Do not search for the screen name, route, or frame name. A count or description such as "four boxes" is not a label. Call ask_user instead of choosing a similar layer. Call find_nodes with the exact visible text before every propose_annotation. propose_annotation does not save. Do not invent a node id. An id from read_screen_layers is not a match. Stop when the screen is proposed or you have asked the user.'
const REVISE_SYSTEM = 'Change the proposals already in review. The user message is the answer or the only change. Call find_nodes before propose_annotation when you add a label. Use the visible text the user confirmed. propose_annotation with the same label and kind replaces that card. drop_annotation removes a card the user asked to remove. Leave every other card as it is. Call ask_user if the answer is still unclear. Do not save.'

export async function runAnnotationHarness(input: AnnotationHarnessInput): Promise<AnnotationRun> {
  if (input.message?.trim()) return reviseAnnotation(input)
  const notes: string[] = []
  const skipped: AnnotationRun['skipped'] = []
  const chosen: AnnotationProject['screens'] = []
  if (input.screenId) {
    const screen = input.project.screens.find((item) => item.id === input.screenId)
    if (!screen) {
      skipped.push({ name: input.screenId, reason: 'This screen is not in the project.' })
      notes.push('Choose an annotation screen.')
    } else if (screen.frames.length === 0) {
      skipped.push({ name: screen.name, reason: 'Attach a frame to this screen before annotating.' })
      notes.push('Attach a frame to this screen before annotating.')
    } else chosen.push(screen)
  } else {
    const lead: ToolContext = emptyContext(input.project, input.file, null)
    const leadMessages: AnnotationMessage[] = [
      { role: 'system', content: LEAD_SYSTEM },
      { role: 'user', content: input.brief }
    ]
    await runPhase(input, leadMessages, LEAD_TOOLS, lead, 'Screens', notes)
    for (const id of lead.selection ?? []) {
      const screen = input.project.screens.find((item) => item.id === id)
      if (!screen) skipped.push({ name: id, reason: 'This screen is not in the project.' })
      else if (chosen.length >= PHASE_LIMIT) skipped.push({ name: screen.name, reason: 'Not attempted. A brief can cover 8 screens.' })
      else chosen.push(screen)
    }
    if ((lead.selection ?? []).length === 0) notes.push('No screens were selected.')
  }
  const cards: ProposalCard[] = []
  for (const screen of chosen) {
    if (input.shouldStop?.()) {
      notes.push('Cancelled.')
      break
    }
    const phase: ToolContext = emptyContext(input.project, input.file, screen.id)
    const messages: AnnotationMessage[] = [
      { role: 'system', content: PHASE_SYSTEM },
      { role: 'user', content: phaseBrief(input, screen, []) }
    ]
    await runPhase(input, messages, PHASE_TOOLS, phase, screen.name, notes)
    cards.push(...phase.cards)
    skipped.push(...phase.skipped)
    if (phase.question) return { cards, skipped, note: notes.filter(Boolean).join(' '), reply: '', question: phase.question }
  }
  return { cards, skipped, note: notes.filter(Boolean).join(' '), reply: '', question: null }
}

async function reviseAnnotation(input: AnnotationHarnessInput): Promise<AnnotationRun> {
  const notes: string[] = []
  const screen = input.project.screens.find((item) => item.id === input.screenId)
  if (!screen) return { cards: input.cards ?? [], skipped: [{ name: input.screenId || 'screen', reason: 'This screen is not in the project.' }], note: 'Choose an annotation screen.', reply: 'Choose an annotation screen.', question: null }
  const before = structuredClone(input.cards ?? [])
  const phase: ToolContext = emptyContext(input.project, input.file, screen.id)
  phase.cards = structuredClone(before)
  const messages: AnnotationMessage[] = [
    { role: 'system', content: REVISE_SYSTEM },
    { role: 'user', content: phaseBrief(input, screen, before) }
  ]
  await runPhase(input, messages, PHASE_TOOLS, phase, screen.name, notes)
  return {
    cards: phase.cards,
    skipped: phase.skipped,
    note: notes.filter(Boolean).join(' '),
    reply: phase.question ? phase.question.question : revisionReply(before, phase.cards),
    question: phase.question
  }
}

function phaseBrief(input: AnnotationHarnessInput, screen: AnnotationProject['screens'][number], cards: ProposalCard[]): string {
  const apis = input.project.operations.map((operation) => `${operation.id} ${operation.method} ${operation.path} ${operation.name}`).join('\n') || 'No APIs.'
  const proposals = cards.map((card) => `${card.label} ${card.kind} ${card.status} ${card.nodeName} ${card.api} included=${card.included} ${card.summary}`).join('\n')
  const change = input.message?.trim() ? `\n\nChange:\n${input.message.trim()}` : ''
  return `Brief:\n${input.brief}\n\nScreen: ${screen.name} (${screen.id})\n\nAPIs:\n${apis}\n\nProposals:\n${proposals || 'None.'}${change}`
}

async function runPhase(input: AnnotationHarnessInput, messages: AnnotationMessage[], tools: AnnotationTool[], context: ToolContext, phase: string, notes: string[]): Promise<void> {
  let steps = 0
  while (steps < STEP_LIMIT) {
    if (input.shouldStop?.()) {
      notes.push('Cancelled.')
      return
    }
    input.onProgress?.({ phase, tool: '', line: `Working on ${phase}.` })
    const turn = await input.complete(messages, tools)
    messages.push({ role: 'assistant', content: turn.content, toolCalls: turn.toolCalls })
    if (turn.failed) {
      notes.push(turn.message || 'The model failed.')
      return
    }
    if (turn.toolCalls.length === 0) return
    for (const call of turn.toolCalls) {
      if (steps >= STEP_LIMIT) {
        notes.push(`Stopped after ${STEP_LIMIT} tool steps.`)
        return
      }
      steps += 1
      input.onProgress?.({ phase, tool: call.name, line: `${phase}: ${call.name}` })
      const content = executeAnnotationTool(call.name, call.arguments, context)
      messages.push({ role: 'tool', content, name: call.name, toolCallId: call.id })
      if (context.question) return
      if (context.scopeScreenId === null && context.selection) return
      if (steps >= STEP_LIMIT) {
        notes.push(`Stopped after ${STEP_LIMIT} tool steps.`)
        return
      }
    }
  }
}

function emptyContext(project: AnnotationProject, file: DesignFile, scopeScreenId: string | null): ToolContext {
  return { project, file, scopeScreenId, finds: new Map(), cards: [], skipped: [], selection: null, proposalIndex: 0, question: null }
}

export { LEAD_TOOLS, PHASE_TOOLS }
