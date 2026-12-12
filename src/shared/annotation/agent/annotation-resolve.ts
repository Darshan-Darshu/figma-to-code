import { isNodeAnnotation } from '../entries.js'
import { upsertAnnotation, upsertBinding } from '../index.js'
import { updateScreen } from '../project.js'
import type { AnnotationCategory, AnnotationProject, NodeAnnotation, NodeBinding, NodeRole, ScreenAction, ScreenQuery } from '../types.js'
import type { DesignFile, DesignNode } from '../../design.js'
import { compileProposalKind } from './annotation-compile.js'

export const GENERIC_LAYER = /^(rectangle|frame|group|ellipse|line|vector|image)\s+\d+$/i

export interface NodeCandidate {
  key: string
  nodeId: string
  nodeName: string
  strength: 'strong' | 'weak'
  reason: string
}

export interface ProposalRequest {
  screenId: string
  label: string
  candidateKey: string
  nodeId: string
  kind: string
  api?: string
}

export interface ProposalCandidate {
  key: string
  nodeId: string
  nodeName: string
  reason: string
}

export interface ProposalCard {
  id: string
  status: 'wired' | 'ambiguous' | 'unmatched' | 'invalid'
  screenId: string
  screenName: string
  label: string
  kind: string
  category: string
  summary: string
  nodeId: string | null
  nodeName: string
  reason: string
  effect: 'add' | 'replace'
  included: boolean
  candidates: ProposalCandidate[]
  data: Record<string, unknown> | null
  action: ScreenAction | null
  query: ScreenQuery | null
  api: string
  problem: string
}

export function normalizeLabel(label: string): string {
  return label.trim().toLowerCase().replace(/\s+/g, ' ')
}

export function isScreenLabel(project: AnnotationProject, file: DesignFile, screenId: string, label: string): boolean {
  const wanted = normalizeLabel(label)
  if (!wanted) return false
  return screenLabels(project, file, screenId).has(wanted)
}

export function screenLabelProblem(label: string): string {
  return `${label.trim()} is the screen, not a control. Call ask_user with the visible text of the layers you mean.`
}

function screenLabels(project: AnnotationProject, file: DesignFile, screenId: string): Set<string> {
  const labels = new Set<string>()
  const screen = project.screens.find((item) => item.id === screenId)
  if (!screen) return labels
  const add = (value: string | null | undefined) => {
    const text = normalizeLabel(value ?? '')
    if (!text) return
    labels.add(text)
    if (text.startsWith('/')) labels.add(text.slice(1))
    const bare = text.replace(/[-\s]+\d+$/, '')
    if (bare && bare !== text) labels.add(bare)
  }
  add(screen.name)
  add(screen.route)
  add(screen.id)
  for (const frame of screen.frames) add(file.nodes[frame.nodeId]?.name)
  return labels
}

export function findMapKey(screenId: string, label: string): string {
  return `${screenId}\n${normalizeLabel(label)}`
}

export function findNodes(file: DesignFile, project: AnnotationProject, screenId: string, label: string): NodeCandidate[] {
  const wanted = normalizeLabel(label)
  if (!wanted) return []
  const screen = project.screens.find((item) => item.id === screenId)
  if (!screen) return []
  const seen = new Set<string>()
  const candidates: NodeCandidate[] = []
  for (const frame of screen.frames) {
    for (const node of nodesUnder(file, frame.nodeId)) {
      if (seen.has(node.id)) continue
      seen.add(node.id)
      const candidate = candidateFor(screenId, wanted, label.trim(), node)
      if (candidate) candidates.push(candidate)
    }
  }
  return candidates.sort((a, b) => Number(b.strength === 'strong') - Number(a.strength === 'strong') || a.nodeName.localeCompare(b.nodeName))
}

export function resolveProposal(project: AnnotationProject, file: DesignFile, request: ProposalRequest, finds: Map<string, NodeCandidate[]>): ProposalCard | null {
  const compiled = compileProposalKind(project, request)
  if (!compiled.ok) return null
  const proposal = compiled.proposal
  const screen = project.screens.find((item) => item.id === request.screenId)
  const screenName = screen?.name ?? request.screenId
  const id = `proposal-${request.screenId}-${normalizeLabel(request.label)}-${proposal.kind}`
  const blank = (status: ProposalCard['status'], problem: string, extras?: Partial<ProposalCard>): ProposalCard => ({
    id,
    status,
    screenId: request.screenId,
    screenName,
    label: request.label.trim(),
    kind: proposal.kind,
    category: proposal.category,
    summary: problem,
    nodeId: null,
    nodeName: '',
    reason: problem,
    effect: 'add',
    included: false,
    candidates: [],
    data: proposal.data,
    action: proposal.action,
    query: proposal.query,
    api: proposal.api,
    problem,
    ...extras
  })
  if (!screen) return blank('unmatched', 'This screen is not in the project.')
  const found = finds.get(findMapKey(request.screenId, request.label)) ?? []
  const strong = found.filter((item) => item.strength === 'strong')
  if (strong.length === 0) return blank('unmatched', 'No exact layer matches this label.')
  if (strong.length > 1) {
    return blank('ambiguous', 'Choose a layer.', {
      summary: `${proposal.category} needs a layer choice.`,
      candidates: strong.map(present)
    })
  }
  const only = strong[0]!
  const cited = request.candidateKey.trim()
  const nodeId = request.nodeId.trim()
  if ((cited && cited !== only.key) || (nodeId && nodeId !== only.nodeId)) return blank('unmatched', 'The proposed node is not the matching layer.')
  if (!file.nodes[only.nodeId]) return blank('unmatched', 'The matching layer is not in the design file.')
  const effect = effectFor(project, only.nodeId, proposal.category)
  return blank('wired', '', {
    status: 'wired',
    summary: summaryFor(proposal.category, proposal.data),
    nodeId: only.nodeId,
    nodeName: only.nodeName,
    reason: only.reason,
    effect,
    included: true,
    candidates: [present(only)],
    problem: ''
  })
}

export function setIncluded(cards: ProposalCard[], id: string, included: boolean): ProposalCard[] {
  return cards.map((card) => {
    if (card.id !== id) return card
    if (included && card.status !== 'wired') return card
    return { ...card, included }
  })
}

export function wireCandidate(cards: ProposalCard[], id: string, nodeId: string): ProposalCard[] {
  return cards.map((card) => {
    if (card.id !== id || card.status !== 'ambiguous') return card
    const candidate = card.candidates.find((item) => item.nodeId === nodeId)
    if (!candidate) return card
    return {
      ...card,
      status: 'wired',
      nodeId: candidate.nodeId,
      nodeName: candidate.nodeName,
      reason: candidate.reason,
      included: true,
      summary: summaryFor(card.category, card.data ?? {})
    }
  })
}

export function applyIncludedCards(project: AnnotationProject, cards: ProposalCard[]): AnnotationProject {
  let next = project
  for (const card of cards) {
    if (!card.included || card.status !== 'wired' || !card.nodeId || !card.data) continue
    next = applyScreenParts(next, card)
    if (card.category === 'Binding') {
      const binding = bindingFrom(card)
      if (binding) next = upsertBinding(next, binding)
      continue
    }
    const annotation = annotationFrom(next, card)
    if (!annotation || !isNodeAnnotation(annotation)) continue
    next = upsertAnnotation(next, annotation)
  }
  return next
}

export function revisionReply(before: ProposalCard[], after: ProposalCard[]): string {
  const key = (card: ProposalCard) => `${card.screenId}\n${normalizeLabel(card.label)}\n${card.kind}`
  const previous = new Map(before.map((card) => [key(card), card]))
  const current = new Map(after.map((card) => [key(card), card]))
  const lines: string[] = []
  for (const [id, card] of current) {
    const prior = previous.get(id)
    if (!prior) lines.push(`Added ${card.label}.`)
    else if (prior.api !== card.api && card.api) lines.push(`${card.label} now calls ${card.api}.`)
    else if (prior.summary !== card.summary) lines.push(`${card.label} now ${card.summary}.`)
  }
  for (const [id, card] of previous) {
    if (!current.has(id)) lines.push(`Removed ${card.label}.`)
  }
  return lines.join(' ') || 'No changes.'
}

function candidateFor(screenId: string, wanted: string, label: string, node: DesignNode): NodeCandidate | null {
  const text = normalizeLabel(node.text ?? '')
  const name = normalizeLabel(node.name)
  const component = normalizeLabel(node.inspect?.componentName ?? '')
  const generic = GENERIC_LAYER.test(node.name.trim()) || GENERIC_LAYER.test(node.inspect?.componentName?.trim() ?? '')
  if (text && text === wanted) return candidate(screenId, wanted, node, 'strong', `text is ${node.text?.trim()}`)
  if (!generic && ((name && name === wanted) || (component && component === wanted))) {
    const shown = component === wanted ? node.inspect?.componentName : node.name
    return candidate(screenId, wanted, node, 'strong', `name is ${shown?.trim()}`)
  }
  const partial = (text && (text.includes(wanted) || wanted.includes(text))) || (name && (name.includes(wanted) || wanted.includes(name))) || (component && (component.includes(wanted) || wanted.includes(component)))
  if (!partial && !(generic && name === wanted)) return null
  return candidate(screenId, wanted, node, 'weak', generic ? `name is ${node.name}` : `partial match for ${label}`)
}

function candidate(screenId: string, wanted: string, node: DesignNode, strength: 'strong' | 'weak', reason: string): NodeCandidate {
  return { key: `find:${screenId}:${wanted}:${node.id}`, nodeId: node.id, nodeName: node.text?.trim() || node.name, strength, reason }
}

function nodesUnder(file: DesignFile, id: string): DesignNode[] {
  const node = file.nodes[id]
  if (!node) return []
  return [node, ...node.childIds.flatMap((child) => nodesUnder(file, child))]
}

function applyScreenParts(project: AnnotationProject, card: ProposalCard): AnnotationProject {
  if (!card.action && !card.query) return project
  const screen = project.screens.find((item) => item.id === card.screenId)
  if (!screen) return project
  return updateScreen(project, {
    ...screen,
    actions: card.action ? replaceItem(screen.actions, card.action) : screen.actions,
    queries: card.query ? replaceItem(screen.queries, card.query) : screen.queries
  })
}

function replaceItem<T extends { id: string }>(items: T[], item: T): T[] {
  const index = items.findIndex((entry) => entry.id === item.id)
  if (index < 0) return [...items, item]
  return items.map((entry, position) => position === index ? item : entry)
}

function effectFor(project: AnnotationProject, nodeId: string, category: string): 'add' | 'replace' {
  if (category === 'Binding') return project.bindings.some((item) => item.nodeId === nodeId) ? 'replace' : 'add'
  return project.annotations.some((item) => item.nodeId === nodeId && item.category === category) ? 'replace' : 'add'
}

function summaryFor(category: string, data: Record<string, unknown>): string {
  if (typeof data.clarifyingNote === 'string') return data.clarifyingNote
  if (typeof data.role === 'string' && data.role === 'list' && typeof data.note === 'string') return `list from ${data.note}`
  if (typeof data.role === 'string' && data.role === 'text' && typeof data.note === 'string') return `value from ${data.note}`
  if (typeof data.role === 'string') return data.role
  if (typeof data.content === 'string') return data.content
  return category
}

function present(candidate: NodeCandidate): ProposalCandidate {
  return { key: candidate.key, nodeId: candidate.nodeId, nodeName: candidate.nodeName, reason: candidate.reason }
}

function annotationFrom(project: AnnotationProject, card: ProposalCard): NodeAnnotation | null {
  if (!card.nodeId || !card.data || card.category === 'Binding') return null
  const category = card.category as AnnotationCategory
  const existing = project.annotations.find((item) => item.nodeId === card.nodeId && item.category === category)
  const draft = {
    id: existing?.id ?? `ai-${card.nodeId}-${category}`,
    nodeId: card.nodeId,
    screenId: card.screenId,
    category,
    data: card.data,
    customFields: [],
    source: 'ai' as const,
    expanded: false
  }
  return isNodeAnnotation(draft) ? draft : null
}

function bindingFrom(card: ProposalCard): NodeBinding | null {
  if (!card.nodeId || !card.data || typeof card.data.role !== 'string') return null
  const existing = card.nodeId
  return {
    id: `ai-binding-${existing}`,
    nodeId: card.nodeId,
    screenId: card.screenId,
    role: card.data.role as NodeRole,
    ...(typeof card.data.path === 'string' ? { path: card.data.path } : {}),
    ...(typeof card.data.note === 'string' ? { note: card.data.note } : {}),
    ...(typeof card.data.event === 'string' ? { event: card.data.event as NodeBinding['event'] } : {}),
    selectedRuleIds: [],
    ruleOverrides: []
  }
}
