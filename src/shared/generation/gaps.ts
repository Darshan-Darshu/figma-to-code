import type { CompileInput } from '../annotation/compile.js'
import { gapAnswer } from './knowledge.js'
import { sourceIds } from './plan-draft.js'
import type { KnowledgeFile, PlanModel, PlanUnknown, ProjectGap } from './types.js'

export function analyzeGaps(input: CompileInput, model: PlanModel, knowledge: KnowledgeFile): ProjectGap[] {
  return model.unknowns.map((unknown) => gapFromUnknown(input, model, knowledge, unknown)).sort((left, right) => severityRank(left.severity) - severityRank(right.severity) || left.id.localeCompare(right.id))
}

export function unresolvedCritical(gaps: ProjectGap[]): ProjectGap[] {
  return gaps.filter((gap) => gap.severity === 'critical' && gap.needsUser && !gap.accepted)
}

export function unresolvedQuestions(gaps: ProjectGap[]): ProjectGap[] {
  return gaps.filter((gap) => gap.needsUser && !gap.accepted && (gap.severity === 'critical' || gap.severity === 'high'))
}

export function acceptProposedGaps(current: ProjectGap[], proposed: ProjectGap[], allowed: ReadonlySet<string>): ProjectGap[] {
  const known = new Set(current.map((gap) => gap.id))
  const extra = proposed.filter((gap) => !known.has(gap.id) && gap.evidence.length > 0 && gap.evidence.every((id) => allowed.has(id)))
  return [...current, ...extra]
}

export function parseProposedGaps(value: unknown, allowed: ReadonlySet<string>): { ok: true; gaps: ProjectGap[] } | { ok: false; message: string } {
  if (!isRecord(value)) return { ok: false, message: 'Gap analysis was not a JSON object.' }
  if (value.gaps === undefined) return { ok: true, gaps: [] }
  if (!Array.isArray(value.gaps)) return { ok: false, message: 'Gap analysis did not include a gaps array.' }
  const gaps: ProjectGap[] = []
  for (const item of value.gaps) {
    const parsed = readProposed(item)
    if (!parsed) return { ok: false, message: 'A proposed gap is missing its id, description, or evidence.' }
    if (parsed.evidence.some((id) => !allowed.has(id))) return { ok: false, message: `Gap ${parsed.id} cites evidence that is not in the project.` }
    gaps.push(parsed)
  }
  return { ok: true, gaps }
}

export function allowedEvidence(input: CompileInput): Set<string> {
  return sourceIds(input)
}

function gapFromUnknown(input: CompileInput, model: PlanModel, knowledge: KnowledgeFile, unknown: PlanUnknown): ProjectGap {
  const saved = gapAnswer(knowledge, unknown.id)
  const critical = unknown.kind === 'route' || unknown.kind === 'source'
  const screenIds = unknown.screenId ? [unknown.screenId] : []
  const operationIds = operationIdsFor(unknown)
  const evidence = [
    ...screenIds.map((id) => `screen:${id}`),
    ...operationIds.map((id) => `operation:${id}`),
    ...nodeEvidence(input, unknown.screenId)
  ]
  return {
    id: unknown.id,
    description: unknown.message,
    category: saved ? saved.category : 'unknown',
    severity: critical ? 'critical' : 'high',
    evidence,
    requirementIds: model.requirements.filter((item) => item.screenId && screenIds.includes(item.screenId)).map((item) => item.id),
    screenIds,
    operationIds,
    impact: unknown.fix ?? 'The plan cannot invent this detail.',
    resolution: saved?.value ?? unknown.fix ?? 'Answer the question or accept the gap as an assumption.',
    needsUser: true,
    unknownKind: unknown.kind,
    accepted: Boolean(saved) && !(critical && saved?.value === 'not_decided')
  }
}

function operationIdsFor(unknown: PlanUnknown): string[] {
  if (unknown.kind !== 'schema' && unknown.kind !== 'auth') return []
  const prefix = unknown.kind === 'schema' ? 'response-' : 'auth-'
  return unknown.id.startsWith(prefix) ? [unknown.id.slice(prefix.length)] : []
}

function nodeEvidence(input: CompileInput, screenId: string | undefined): string[] {
  if (!screenId) return []
  const screen = input.project.screens.find((item) => item.id === screenId)
  return (screen?.frames ?? []).map((frame) => `node:${frame.nodeId}`)
}

function readProposed(value: unknown): ProjectGap | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.description !== 'string' || !Array.isArray(value.evidence)) return null
  const evidence = value.evidence.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
  if (evidence.length === 0) return null
  const severity = value.severity === 'critical' || value.severity === 'high' || value.severity === 'medium' || value.severity === 'low' ? value.severity : 'medium'
  return {
    id: value.id,
    description: value.description,
    category: 'unknown',
    severity,
    evidence,
    requirementIds: [],
    screenIds: [],
    operationIds: [],
    impact: typeof value.impact === 'string' ? value.impact : 'This gap changes the plan.',
    resolution: typeof value.resolution === 'string' ? value.resolution : 'Confirm the missing detail.',
    needsUser: severity === 'critical' || severity === 'high',
    accepted: false
  }
}

function severityRank(severity: ProjectGap['severity']): number {
  if (severity === 'critical') return 0
  if (severity === 'high') return 1
  if (severity === 'medium') return 2
  return 3
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
