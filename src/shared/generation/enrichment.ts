import type { PlanModel } from './types.js'
import { namesUnrecordedStructure } from './plan-draft.js'
import type { ArchitectureChoice, PlanEnrichment, SourcedStatement } from './types.js'

export function parseEnrichment(value: unknown, allowed: ReadonlySet<string>, model: PlanModel): { ok: true; enrichment: PlanEnrichment } | { ok: false; message: string } {
  if (!isRecord(value)) return { ok: false, message: 'The plan enrichment was not a JSON object.' }
  const summary = readStatements(value.summary, allowed, model)
  if (!summary.ok) return summary
  if (summary.statements.length === 0) return { ok: false, message: 'The plan enrichment did not include a grounded summary.' }
  const objectives = readStatements(value.objectives ?? [], allowed, model)
  if (!objectives.ok) return objectives
  const journeys = readStatements(value.journeys ?? [], allowed, model)
  if (!journeys.ok) return journeys
  const nonFunctional = readStatements(value.nonFunctional ?? [], allowed, model)
  if (!nonFunctional.ok) return nonFunctional
  const stateManagement = value.stateManagement === undefined ? { ok: true as const, statement: null } : readStatement(value.stateManagement, allowed, model)
  if (!stateManagement.ok) return stateManagement
  const environment = value.environment === undefined ? { ok: true as const, statement: null } : readStatement(value.environment, allowed, model)
  if (!environment.ok) return environment
  const decisions = readDecisions(value.decisions ?? [], allowed, model)
  if (!decisions.ok) return decisions
  return {
    ok: true,
    enrichment: {
      schemaVersion: 1,
      summary: summary.statements,
      objectives: objectives.statements,
      journeys: journeys.statements,
      nonFunctional: nonFunctional.statements,
      stateManagement: stateManagement.statement,
      environment: environment.statement,
      decisions: decisions.decisions,
      reviewNotes: []
    }
  }
}

export function parseArchitecture(value: unknown, allowed: ReadonlySet<string>, model: PlanModel): { ok: true; stateManagement: SourcedStatement | null; environment: SourcedStatement | null; decisions: ArchitectureChoice[] } | { ok: false; message: string } {
  if (!isRecord(value)) return { ok: false, message: 'The architecture response was not a JSON object.' }
  const stateManagement = value.stateManagement === undefined ? { ok: true as const, statement: null } : readStatement(value.stateManagement, allowed, model)
  if (!stateManagement.ok) return stateManagement
  const environment = value.environment === undefined ? { ok: true as const, statement: null } : readStatement(value.environment, allowed, model)
  if (!environment.ok) return environment
  const decisions = readDecisions(value.decisions ?? [], allowed, model)
  if (!decisions.ok) return decisions
  if (!stateManagement.statement && !environment.statement && decisions.decisions.length === 0) {
    return { ok: false, message: 'The architecture response did not include a grounded decision.' }
  }
  return { ok: true, stateManagement: stateManagement.statement, environment: environment.statement, decisions: decisions.decisions }
}

export function parseReview(value: unknown, model: PlanModel): { ok: true; notes: string[] } | { ok: false; message: string } {
  if (!isRecord(value)) return { ok: false, message: 'The plan review was not a JSON object.' }
  if (value.notes === undefined) return { ok: true, notes: [] }
  if (!Array.isArray(value.notes)) return { ok: false, message: 'The plan review did not include notes.' }
  const notes: string[] = []
  for (const note of value.notes) {
    if (typeof note !== 'string' || !note.trim()) return { ok: false, message: 'A review note was empty.' }
    if (namesUnrecordedStructure(note, model)) return { ok: false, message: 'A review note names a framework or folder that is not recorded.' }
    notes.push(note.trim())
  }
  return { ok: true, notes }
}

function readStatements(value: unknown, allowed: ReadonlySet<string>, model: PlanModel): { ok: true; statements: SourcedStatement[] } | { ok: false; message: string } {
  if (!Array.isArray(value)) return { ok: false, message: 'A plan section was not a list.' }
  const statements: SourcedStatement[] = []
  for (const item of value) {
    const statement = readStatement(item, allowed, model)
    if (!statement.ok) return statement
    if (statement.statement) statements.push(statement.statement)
  }
  return { ok: true, statements }
}

function readStatement(value: unknown, allowed: ReadonlySet<string>, model: PlanModel): { ok: true; statement: SourcedStatement | null } | { ok: false; message: string } {
  if (!isRecord(value) || typeof value.text !== 'string' || !Array.isArray(value.sources)) return { ok: false, message: 'A plan statement is missing text or sources.' }
  const text = value.text.trim()
  if (!text) return { ok: false, message: 'A plan statement was empty.' }
  const sources = value.sources.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
  if (sources.length === 0) return { ok: false, message: 'A plan statement has no source.' }
  if (sources.some((source) => !allowed.has(source))) return { ok: false, message: `A plan statement cites ${sources.find((source) => !allowed.has(source))}.` }
  if (namesUnrecordedStructure(text, model)) return { ok: false, message: 'A plan statement names a framework or folder that is not recorded.' }
  const kind = value.kind === 'assumption' || value.kind === 'decision' ? value.kind : 'fact'
  return { ok: true, statement: { text, kind, sources } }
}

function readDecisions(value: unknown, allowed: ReadonlySet<string>, model: PlanModel): { ok: true; decisions: ArchitectureChoice[] } | { ok: false; message: string } {
  if (!Array.isArray(value)) return { ok: false, message: 'Architecture decisions were not a list.' }
  const decisions: ArchitectureChoice[] = []
  for (const item of value) {
    if (!isRecord(item) || typeof item.topic !== 'string' || typeof item.choice !== 'string' || typeof item.reasoning !== 'string' || !Array.isArray(item.sources)) {
      return { ok: false, message: 'An architecture decision is missing its topic, choice, reasoning, or sources.' }
    }
    const sources = item.sources.filter((source): source is string => typeof source === 'string').map((source) => source.trim()).filter(Boolean)
    const missing = sources.find((source) => !allowed.has(source))
    if (sources.length === 0) return { ok: false, message: 'An architecture decision has no source.' }
    if (missing) return { ok: false, message: `An architecture decision cites ${missing}, which is not a source in the facts.` }
    const alternatives = Array.isArray(item.alternatives) ? item.alternatives.filter((entry): entry is string => typeof entry === 'string') : []
    const text = [item.choice, item.reasoning, ...alternatives, typeof item.tradeoffs === 'string' ? item.tradeoffs : ''].join(' ')
    if (namesUnrecordedStructure(text, model)) return { ok: false, message: 'An architecture decision names a framework or folder that is not recorded.' }
    decisions.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id : item.topic,
      topic: item.topic.trim(),
      choice: item.choice.trim(),
      reasoning: item.reasoning.trim(),
      alternatives,
      tradeoffs: typeof item.tradeoffs === 'string' ? item.tradeoffs.trim() : '',
      needsApproval: item.needsApproval !== false,
      status: 'proposed',
      sources
    })
  }
  return { ok: true, decisions }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
