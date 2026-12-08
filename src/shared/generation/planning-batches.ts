import type { ArchitectureChoice, PlanEnrichment, ProjectGap, SourcedStatement } from './types.js'

export const PLANNING_FACT_LIMIT = 120_000

export interface PlanningPart {
  text: string
  index: number
  count: number
}

export interface ArchitectureSlice {
  stateManagement: SourcedStatement | null
  environment: SourcedStatement | null
  decisions: ArchitectureChoice[]
}

interface FrameTemplate {
  screen: Record<string, unknown>
  frame: Record<string, unknown>
}

type PlanningUnit =
  | { kind: 'node'; screenIndex: number; frameIndex: number; row: unknown }
  | { kind: 'document'; order: number; meta: Record<string, unknown>; text: string }
  | { kind: 'api'; order: number; item: unknown }

interface DocumentEntry {
  order: number
  document: Record<string, unknown>
}

export function planningPartLine(index: number, count: number): string {
  return `Part ${index} of ${count}. Other parts are sent separately and merged. Use only this part plus the shared project fields.`
}

export function planningPartInstruction(partCount: number): string {
  if (partCount <= 1) return ''
  return 'Other parts are sent separately and merged. Use only this part plus the shared project fields.'
}

export function planningPayload(facts: Record<string, unknown>, summary: string): string {
  const json = JSON.stringify(facts)
  return summary ? `${json}\n\nExisting codebase:\n${summary}` : json
}

export function splitPlanningFacts(facts: Record<string, unknown>, summary: string, limit = PLANNING_FACT_LIMIT): { ok: true; parts: PlanningPart[] } | { ok: false } {
  const full = planningPayload(facts, summary)
  if (full.length <= limit) return { ok: true, parts: [{ text: full, index: 1, count: 1 }] }
  const budget = limit - prefixAllowance()
  if (budget <= 0) return { ok: false }

  const shell = clone(facts)
  const templates = new Map<string, FrameTemplate>()
  const units: PlanningUnit[] = []
  if (Array.isArray(shell.design)) {
    const partitioned = partitionDesign(shell.design, templates)
    shell.design = partitioned.design
    units.push(...partitioned.units)
  }
  let extractedCatalog = false
  const takeCatalog = () => {
    if (extractedCatalog || !Array.isArray(shell.apiCatalog) || shell.apiCatalog.length === 0) return false
    shell.apiCatalog.forEach((item, order) => units.push({ kind: 'api', order, item }))
    shell.apiCatalog = []
    extractedCatalog = true
    return true
  }
  while (planningPayload(shell, summary).length > budget) {
    const document = takeLargestDocument(shell)
    if (document) {
      units.push(document)
      continue
    }
    if (takeCatalog()) continue
    return { ok: false }
  }
  let ready = fitUnits(shell, units, templates, summary, budget)
  while (!ready) {
    const document = takeLargestDocument(shell)
    if (document) {
      units.push(document)
      ready = fitUnits(shell, units, templates, summary, budget)
      continue
    }
    if (takeCatalog()) {
      ready = fitUnits(shell, units, templates, summary, budget)
      continue
    }
    return { ok: false }
  }
  const groups = packUnits(shell, ready, templates, summary, budget)
  if (!groups) return { ok: false }
  if (groups.length === 1) {
    const text = planningPayload(renderFacts(shell, groups[0], templates), summary)
    if (text.length > limit) return { ok: false }
    return { ok: true, parts: [{ text, index: 1, count: 1 }] }
  }
  const count = groups.length
  const parts = groups.map((group, index) => {
    const body = planningPayload(renderFacts(shell, group, templates), summary)
    const text = `${planningPartLine(index + 1, count)}\n\n${body}`
    return { text, index: index + 1, count }
  })
  if (parts.some((part) => part.text.length > limit)) return { ok: false }
  return { ok: true, parts }
}

export function mergeProposedGaps(current: ProjectGap[], incoming: ProjectGap[]): ProjectGap[] {
  const next = [...current]
  for (const gap of incoming) {
    if (next.some((item) => item.id === gap.id)) continue
    next.push(gap)
  }
  return next
}

export function mergeEnrichment(current: PlanEnrichment | null, incoming: PlanEnrichment): PlanEnrichment {
  if (!current) return incoming
  return {
    ...incoming,
    summary: mergeStatements(current.summary, incoming.summary),
    objectives: mergeStatements(current.objectives, incoming.objectives),
    journeys: mergeStatements(current.journeys, incoming.journeys),
    nonFunctional: mergeStatements(current.nonFunctional, incoming.nonFunctional),
    stateManagement: current.stateManagement,
    environment: current.environment,
    decisions: current.decisions,
    reviewNotes: current.reviewNotes
  }
}

export function mergeArchitecture(current: ArchitectureSlice | null, incoming: ArchitectureSlice): ArchitectureSlice {
  if (!current) return clone(incoming)
  return {
    stateManagement: joinStatements(current.stateManagement, incoming.stateManagement),
    environment: joinStatements(current.environment, incoming.environment),
    decisions: mergeDecisions(current.decisions, incoming.decisions)
  }
}

export function mergeNotes(current: string[], incoming: string[]): string[] {
  const next = [...current]
  for (const note of incoming) {
    if (!next.includes(note)) next.push(note)
  }
  return next
}

function mergeStatements(current: SourcedStatement[], incoming: SourcedStatement[]): SourcedStatement[] {
  const seen = new Set(current.map(statementKey))
  const next = [...current]
  for (const statement of incoming) {
    const key = statementKey(statement)
    if (seen.has(key)) continue
    seen.add(key)
    next.push(statement)
  }
  return next
}

function joinStatements(current: SourcedStatement | null, incoming: SourcedStatement | null): SourcedStatement | null {
  if (!current) return incoming ? clone(incoming) : null
  if (!incoming) return clone(current)
  return {
    text: joinDistinct(current.text, incoming.text),
    kind: current.kind,
    sources: unique([...current.sources, ...incoming.sources])
  }
}

function mergeDecisions(current: ArchitectureChoice[], incoming: ArchitectureChoice[]): ArchitectureChoice[] {
  const next = current.map((decision) => clone(decision))
  for (const decision of incoming) {
    const found = next.find((item) => item.topic === decision.topic)
    if (!found) {
      next.push(clone(decision))
      continue
    }
    found.choice = joinDistinct(found.choice, decision.choice)
    found.reasoning = joinDistinct(found.reasoning, decision.reasoning)
    found.tradeoffs = joinDistinct(found.tradeoffs, decision.tradeoffs)
    found.alternatives = unique([...found.alternatives, ...decision.alternatives])
    found.sources = unique([...found.sources, ...decision.sources])
    found.needsApproval = found.needsApproval || decision.needsApproval
  }
  return next
}

function statementKey(statement: SourcedStatement): string {
  return `${statement.text}\n${[...statement.sources].sort().join('|')}`
}

function joinDistinct(left: string, right: string): string {
  if (!left) return right
  if (!right || left === right) return left
  return `${left}\n${right}`
}

function unique(values: string[]): string[] {
  return [...new Set(values)]
}

function prefixAllowance(): number {
  return planningPartLine(1_000_000, 1_000_000).length + 2
}

function partitionDesign(design: unknown[], templates: Map<string, FrameTemplate>): { design: unknown[]; units: PlanningUnit[] } {
  const units: PlanningUnit[] = []
  const kept: unknown[] = []
  design.forEach((screen, screenIndex) => {
    if (!isRecord(screen) || !Array.isArray(screen.frames)) {
      kept.push(screen)
      return
    }
    const { frames, ...screenRest } = screen
    const keptFrames: unknown[] = []
    frames.forEach((frame, frameIndex) => {
      if (!isRecord(frame)) {
        keptFrames.push(frame)
        return
      }
      const contract = isRecord(frame.contract) ? frame.contract : null
      const nodes = contract && Array.isArray(contract.nodes) ? contract.nodes : []
      if (nodes.length === 0) {
        keptFrames.push(frame)
        return
      }
      const frameRest = clone(frame)
      if (isRecord(frameRest.contract)) frameRest.contract = { ...frameRest.contract, nodes: [] }
      templates.set(`${screenIndex}:${frameIndex}`, { screen: clone(screenRest), frame: frameRest })
      for (const row of nodes) units.push({ kind: 'node', screenIndex, frameIndex, row })
    })
    if (keptFrames.length > 0) kept.push({ ...screenRest, frames: keptFrames })
  })
  return { design: kept, units }
}

function takeLargestDocument(shell: Record<string, unknown>): PlanningUnit | null {
  if (!Array.isArray(shell.documents)) return null
  const documents: DocumentEntry[] = []
  shell.documents.forEach((document, order) => {
    if (isRecord(document)) documents.push({ order, document })
  })
  let pick = -1
  let size = 0
  for (let index = 0; index < documents.length; index += 1) {
    const text = documents[index]?.document.text
    if (typeof text === 'string' && text.length > size) {
      size = text.length
      pick = index
    }
  }
  const chosen = pick >= 0 ? documents[pick] : undefined
  if (!chosen || size === 0) return null
  const { text: _text, ...meta } = chosen.document
  shell.documents = shell.documents.filter((document) => document !== chosen.document)
  return { kind: 'document', order: chosen.order, meta, text: String(chosen.document.text) }
}

function fitUnits(shell: Record<string, unknown>, units: PlanningUnit[], templates: Map<string, FrameTemplate>, summary: string, budget: number): PlanningUnit[] | null {
  const ready: PlanningUnit[] = []
  for (const unit of units) {
    if (unit.kind !== 'document') {
      if (!fits(shell, [unit], templates, summary, budget)) return null
      ready.push(unit)
      continue
    }
    const windows = textWindows(unit.text, (text) => fits(shell, [{ ...unit, text }], templates, summary, budget))
    if (!windows) return null
    for (const text of windows) ready.push({ ...unit, text })
  }
  return ready
}

function textWindows(text: string, fitsText: (text: string) => boolean): string[] | null {
  if (text.length === 0) return []
  if (fitsText(text)) return [text]
  const pieces = paragraphPieces(text)
  const windows: string[] = []
  let index = 0
  while (index < pieces.length) {
    let taken = ''
    let next = index
    while (next < pieces.length && fitsText(taken + pieces[next])) {
      taken += pieces[next]
      next += 1
    }
    if (next > index) {
      windows.push(taken)
      index = next
      continue
    }
    const size = largestPrefix(pieces[index] ?? '', (slice) => fitsText(slice))
    if (size <= 0) return null
    windows.push((pieces[index] ?? '').slice(0, size))
    const rest = (pieces[index] ?? '').slice(size)
    if (rest) pieces[index] = rest
    else index += 1
  }
  return windows
}

function paragraphPieces(text: string): string[] {
  const pieces: string[] = []
  let start = 0
  while (start < text.length) {
    const breakAt = text.indexOf('\n\n', start)
    if (breakAt === -1) {
      pieces.push(text.slice(start))
      break
    }
    pieces.push(text.slice(start, breakAt + 2))
    start = breakAt + 2
  }
  return pieces
}

function largestPrefix(text: string, fitsText: (text: string) => boolean): number {
  if (!text || !fitsText(text.slice(0, 1))) return 0
  let low = 1
  let high = text.length
  let best = 1
  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    if (fitsText(text.slice(0, mid))) {
      best = mid
      low = mid + 1
    } else high = mid - 1
  }
  return best
}

function packUnits(shell: Record<string, unknown>, units: PlanningUnit[], templates: Map<string, FrameTemplate>, summary: string, budget: number): PlanningUnit[][] | null {
  if (units.length === 0) return planningPayload(shell, summary).length <= budget ? [[]] : null
  const groups: PlanningUnit[][] = []
  let current: PlanningUnit[] = []
  for (const unit of units) {
    if (fits(shell, [...current, unit], templates, summary, budget)) {
      current.push(unit)
      continue
    }
    if (current.length === 0) return null
    groups.push(current)
    current = [unit]
  }
  if (current.length > 0) groups.push(current)
  return groups
}

function fits(shell: Record<string, unknown>, units: PlanningUnit[], templates: Map<string, FrameTemplate>, summary: string, budget: number): boolean {
  return planningPayload(renderFacts(shell, units, templates), summary).length <= budget
}

function renderFacts(shell: Record<string, unknown>, units: PlanningUnit[], templates: Map<string, FrameTemplate>): Record<string, unknown> {
  const facts = clone(shell)
  const keptDesign = Array.isArray(facts.design) ? facts.design : []
  const partitionedDesign = renderDesign(units, templates)
  if (keptDesign.length > 0 || partitionedDesign.length > 0) facts.design = [...keptDesign, ...partitionedDesign]
  const documents = renderDocuments(Array.isArray(facts.documents) ? facts.documents : [], units)
  if (Array.isArray(shell.documents) || documents.length > 0) facts.documents = documents
  const catalog = renderCatalog(Array.isArray(facts.apiCatalog) ? facts.apiCatalog : [], units)
  if (Array.isArray(shell.apiCatalog) || catalog.length > 0) facts.apiCatalog = catalog
  return facts
}

function renderDesign(units: PlanningUnit[], templates: Map<string, FrameTemplate>): unknown[] {
  const screens = new Map<number, { screen: Record<string, unknown>; frames: Map<number, { frame: Record<string, unknown>; rows: unknown[] }> }>()
  for (const unit of units) {
    if (unit.kind !== 'node') continue
    const template = templates.get(`${unit.screenIndex}:${unit.frameIndex}`)
    if (!template) continue
    let screen = screens.get(unit.screenIndex)
    if (!screen) {
      screen = { screen: clone(template.screen), frames: new Map() }
      screens.set(unit.screenIndex, screen)
    }
    let frame = screen.frames.get(unit.frameIndex)
    if (!frame) {
      frame = { frame: clone(template.frame), rows: [] }
      screen.frames.set(unit.frameIndex, frame)
    }
    frame.rows.push(unit.row)
  }
  return [...screens.entries()].sort((left, right) => left[0] - right[0]).map(([, screen]) => ({
    ...screen.screen,
    frames: [...screen.frames.entries()].sort((left, right) => left[0] - right[0]).map(([, frame]) => {
      const contract = isRecord(frame.frame.contract) ? { ...frame.frame.contract, nodes: frame.rows } : frame.frame.contract
      return { ...frame.frame, contract }
    })
  }))
}

function renderDocuments(existing: unknown[], units: PlanningUnit[]): unknown[] {
  const grouped = new Map<number, { meta: Record<string, unknown>; text: string }>()
  for (const unit of units) {
    if (unit.kind !== 'document') continue
    const current = grouped.get(unit.order)
    if (current) current.text += unit.text
    else grouped.set(unit.order, { meta: unit.meta, text: unit.text })
  }
  const extracted = [...grouped.entries()].sort((left, right) => left[0] - right[0]).map(([, document]) => ({ ...document.meta, text: document.text }))
  return [...existing, ...extracted]
}

function renderCatalog(existing: unknown[], units: PlanningUnit[]): unknown[] {
  const extracted = units.flatMap((unit) => unit.kind === 'api' ? [{ order: unit.order, item: unit.item }] : [])
  extracted.sort((left, right) => left.order - right.order)
  return [...existing, ...extracted.map((entry) => entry.item)]
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
