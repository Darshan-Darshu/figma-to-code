import type { ScreenFrame } from '../types.js'
import type { DesignFile } from '../../design.js'
import { controlCards, pageFrames, roleWord, stemName, type ControlCard } from './cards.js'
import type { ControlMention, FeatureMention, FieldMention, Mention, NavigateMention, RouteMention, StateMention } from './intent.js'

const STATE_ROLES = new Set(['error', 'empty', 'loading', 'success'])

export interface GroundCandidate {
  nodeId: string
  nodeName: string
}

export type PlacedMention = FieldMention | ControlMention | NavigateMention | FeatureMention | RouteMention | StateMention

export type GroundHit = {
  key: string
  mention: PlacedMention
} & (
  | { status: 'ready'; nodeId: string; nodeName: string }
  | { status: 'ambiguous'; candidates: GroundCandidate[] }
  | { status: 'unresolved' }
  | { status: 'outside'; nodeId: string; nodeName: string }
)

export interface GroundInput {
  file: DesignFile
  pageId: string
  screenFrames: ScreenFrame[]
  selectionId: string | null
  mentions: Mention[]
}

interface ScoredTarget {
  card: ControlCard
  score: number
  reason: 'text' | 'name' | 'weak'
}

export interface VisionCandidate {
  nodeId: string
  nodeName: string
  bounds: ControlCard['bounds']
}

export interface VisionOffer {
  key: string
  label: string
  candidates: VisionCandidate[]
}

export interface VisionBatch {
  frameId: string
  offers: VisionOffer[]
}

const VISION_LIMIT = 5

export function groundMentions(input: GroundInput): GroundHit[] {
  const screenFrames = framesOnPage(input.file, input.pageId, input.screenFrames)
  const roots = controlRoots(input.file, screenFrames)
  const cards = controlCards(input.file, roots)
  const byId = new Map(cards.map((card) => [card.id, card]))
  const screenIds = new Set(cards.map((card) => card.id))
  const selectionIds = input.selectionId ? idsUnder(input.file, input.selectionId) : null
  const frames = pageFrames(input.file, input.pageId)
  const hits: GroundHit[] = []
  input.mentions.forEach((mention, index) => {
    if (mention.kind === 'call') return
    const key = `${mentionKey(mention)}:${index}`
    if (mention.kind === 'navigate' || mention.kind === 'feature' || mention.kind === 'route' || mention.kind === 'state') {
      hits.push(groundFrame(key, mention, frames))
      return
    }
    hits.push(groundControl(key, mention, cards, byId, screenIds, selectionIds))
  })
  return hits
}

export function visionOffers(input: GroundInput): VisionBatch | null {
  const frameId = controlRoots(input.file, framesOnPage(input.file, input.pageId, input.screenFrames))[0]
  if (!frameId) return null
  const cards = controlCards(input.file, [frameId])
  const byId = new Map(cards.map((card) => [card.id, card]))
  const screenIds = new Set(cards.map((card) => card.id))
  const selectionIds = input.selectionId ? idsUnder(input.file, input.selectionId) : null
  const offers: VisionOffer[] = []
  input.mentions.forEach((mention, index) => {
    if (mention.kind !== 'field' && mention.kind !== 'control') return
    const ranked = preferDescendant(rankTargets(cards, byId, mention.label), byId)
      .filter((item) => screenIds.has(item.card.id) && (!selectionIds || selectionIds.has(item.card.id)))
      .slice(0, VISION_LIMIT)
    if (ranked.length === 0) return
    offers.push({
      key: `${mentionKey(mention)}:${index}`,
      label: mention.label,
      candidates: ranked.map((item) => ({
        nodeId: item.card.id,
        nodeName: visibleName(item.card, byId),
        bounds: item.card.bounds
      }))
    })
  })
  if (offers.length === 0) return null
  return { frameId, offers }
}

export function chooseGrounding(hits: GroundHit[], key: string, nodeId: string): GroundHit[] {
  return hits.map((hit) => {
    if (hit.key !== key || hit.status !== 'ambiguous') return hit
    const candidate = hit.candidates.find((item) => item.nodeId === nodeId)
    if (!candidate) return hit
    return { key: hit.key, mention: hit.mention, status: 'ready', nodeId: candidate.nodeId, nodeName: candidate.nodeName }
  })
}

export function skipGrounding(hits: GroundHit[], key: string): GroundHit[] {
  return hits.map((hit) => (hit.key === key ? { key: hit.key, mention: hit.mention, status: 'unresolved' } : hit))
}

export function mentionKey(mention: Mention): string {
  if (mention.kind === 'field' || mention.kind === 'control' || mention.kind === 'navigate') return `${mention.kind}:${mention.label.toLowerCase()}`
  if (mention.kind === 'route' || mention.kind === 'state') return `${mention.kind}:${mention.label.toLowerCase()}:${mention.controlLabel.toLowerCase()}`
  if (mention.kind === 'feature') return `feature:${mention.role}:${mention.when}`
  return `call:${mention.method}:${mention.path}:${mention.controlLabel.toLowerCase()}`
}

function groundControl(
  key: string,
  mention: FieldMention | ControlMention,
  cards: ControlCard[],
  byId: Map<string, ControlCard>,
  screenIds: Set<string>,
  selectionIds: Set<string> | null
): GroundHit {
  const ranked = preferDescendant(rankTargets(cards, byId, mention.label), byId)
  if (ranked.length === 0) return { key, mention, status: 'unresolved' }
  const best = ranked[0]!
  const tied = ranked.filter((item) => item.score === best.score)
  const unlabeled = best.card.generic && best.reason !== 'text'
  if (tied.length > 1 || unlabeled) {
    return {
      key,
      mention,
      status: 'ambiguous',
      candidates: tied.slice(0, 3).map((item) => ({ nodeId: item.card.id, nodeName: visibleName(item.card, byId) }))
    }
  }
  if (!screenIds.has(best.card.id)) return { key, mention, status: 'unresolved' }
  if (selectionIds && !selectionIds.has(best.card.id)) {
    return { key, mention, status: 'outside', nodeId: best.card.id, nodeName: visibleName(best.card, byId) }
  }
  return { key, mention, status: 'ready', nodeId: best.card.id, nodeName: visibleName(best.card, byId) }
}

function groundFrame(key: string, mention: NavigateMention | FeatureMention | RouteMention | StateMention, frames: DesignNodeLike[]): GroundHit {
  const ranked = frames
    .map((frame) => ({ frame, score: frameScore(frame.name, mention) }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score)
  if (ranked.length === 0) {
    if ((mention.kind === 'route' || mention.kind === 'state') && frames.length > 0) {
      return {
        key,
        mention,
        status: 'ambiguous',
        candidates: frames.map((frame) => ({ nodeId: frame.id, nodeName: frame.name }))
      }
    }
    return { key, mention, status: 'unresolved' }
  }
  const best = ranked[0]!
  if (ranked[1] && ranked[1].score === best.score) {
    return {
      key,
      mention,
      status: 'ambiguous',
      candidates: ranked.slice(0, 3).map((item) => ({ nodeId: item.frame.id, nodeName: item.frame.name }))
    }
  }
  return { key, mention, status: 'ready', nodeId: best.frame.id, nodeName: best.frame.name }
}

function rankTargets(cards: ControlCard[], byId: Map<string, ControlCard>, label: string): ScoredTarget[] {
  const totals = new Map<string, ScoredTarget>()
  for (const card of cards) {
    const scored = scoreCard(card, byId, label)
    if (scored.score <= 0) continue
    const target = handoff(card, byId)
    const previous = totals.get(target.id)
    if (!previous || scored.score > previous.score || (scored.score === previous.score && scored.reason === 'text')) {
      totals.set(target.id, { card: target, score: scored.score, reason: scored.reason })
    }
  }
  return [...totals.values()].sort((left, right) => right.score - left.score)
}

function scoreCard(card: ControlCard, byId: Map<string, ControlCard>, label: string): { score: number; reason: 'text' | 'name' | 'weak' } {
  const needle = normalize(label)
  if (!needle) return { score: 0, reason: 'weak' }
  const texts = [card.text, card.childText, ...card.variants]
  if (texts.some((value) => value && normalize(value) === needle)) return { score: 100, reason: 'text' }
  if (card.siblingIds.some((id) => textEquals(byId.get(id), needle))) return { score: 90, reason: 'text' }
  if (normalize(card.name) === needle || (card.componentName && normalize(card.componentName) === needle)) return { score: 80, reason: 'name' }
  const parent = card.parentId ? byId.get(card.parentId) : undefined
  if ((parent && normalize(parent.name) === needle) || card.ancestorNames.some((name) => normalize(name) === needle)) return { score: 70, reason: 'name' }
  const haystack = [card.name, card.text, card.childText, card.componentName, ...card.variants]
  if (haystack.some((value) => value && normalize(value).includes(needle))) return { score: 40, reason: 'weak' }
  return { score: 0, reason: 'weak' }
}

function handoff(card: ControlCard, byId: Map<string, ControlCard>): ControlCard {
  if (!isText(card)) return card
  const siblings = card.siblingIds.flatMap((id) => {
    const sibling = byId.get(id)
    return sibling ? [sibling] : []
  })
  const children = [card, ...siblings]
  const texts = children.filter(isText)
  const generics = children.filter((item) => item.generic && !isText(item))
  if (texts.length === 1 && generics.length === 1) return generics[0]!
  const nonText = siblings.filter((item) => !isText(item))
  if (nonText.length === 1) return nonText[0]!
  const host = componentHost(card, byId)
  if (host) return host
  const parent = card.parentId ? byId.get(card.parentId) : undefined
  if (parent && texts.length === 1 && nonText.length === 0) return parent
  return card
}

function componentHost(card: ControlCard, byId: Map<string, ControlCard>): ControlCard | null {
  let current: ControlCard | undefined = card
  const seen = new Set<string>()
  while (current?.parentId && !seen.has(current.id)) {
    seen.add(current.id)
    const parent = byId.get(current.parentId)
    if (!parent) return null
    if (isComponent(parent)) return parent
    current = parent
  }
  return null
}

function isComponent(card: ControlCard): boolean {
  const type = card.type.toUpperCase()
  return type === 'INSTANCE' || type === 'COMPONENT' || type === 'COMPONENT_SET'
}

function preferDescendant(ranked: ScoredTarget[], byId: Map<string, ControlCard>): ScoredTarget[] {
  return ranked.filter((item) => !ranked.some((other) => other.card.id !== item.card.id && other.score === item.score && isAncestor(item.card, other.card, byId)))
}

function isAncestor(ancestor: ControlCard, child: ControlCard, byId: Map<string, ControlCard>): boolean {
  let current = child.parentId
  const seen = new Set<string>()
  while (current && !seen.has(current)) {
    if (current === ancestor.id) return true
    seen.add(current)
    current = byId.get(current)?.parentId ?? null
  }
  return false
}

function frameScore(name: string, mention: NavigateMention | FeatureMention | RouteMention | StateMention): number {
  if (mention.kind === 'feature') {
    if (roleWord(name) === mention.role) return 100
    if (normalize(name) === mention.role) return 100
    if (normalize(name).includes(mention.role)) return 40
    return 0
  }
  if (normalize(name) === normalize(mention.label) || stemName(name) === stemName(mention.label)) return 100
  if (normalize(name).includes(normalize(mention.label))) return 40
  return 0
}

export function framesOnPage(file: DesignFile, pageId: string, frames: ScreenFrame[]): ScreenFrame[] {
  return frames.filter((frame) => pageOf(file, frame.nodeId) === pageId)
}

function pageOf(file: DesignFile, nodeId: string): string | null {
  const pageIds = new Set(file.pages.map((page) => page.id))
  let current = nodeId
  const seen = new Set<string>()
  while (!seen.has(current)) {
    seen.add(current)
    if (pageIds.has(current)) return current
    const parentId = file.nodes[current]?.parentId
    if (!parentId) return null
    if (pageIds.has(parentId)) return parentId
    current = parentId
  }
  return null
}

function controlRoots(file: DesignFile, frames: ScreenFrame[]): string[] {
  const usable = frames.filter((frame) => {
    if (STATE_ROLES.has(frame.role)) return false
    const name = file.nodes[frame.nodeId]?.name ?? ''
    const role = roleWord(name)
    return role === null || role === 'default'
  })
  const chosen = usable.length > 0 ? usable : frames
  return chosen.map((frame) => frame.nodeId)
}

function idsUnder(file: DesignFile, id: string): Set<string> {
  const ids = new Set<string>()
  const visit = (current: string) => {
    if (ids.has(current)) return
    ids.add(current)
    for (const child of file.nodes[current]?.childIds ?? []) visit(child)
  }
  visit(id)
  return ids
}

function textEquals(card: ControlCard | undefined, needle: string): boolean {
  if (!card) return false
  return [card.text, card.childText].some((value) => value && normalize(value) === needle)
}

function visibleName(card: ControlCard, byId: Map<string, ControlCard>): string {
  const label = card.text || card.childText
  const place = placeName(card, byId)
  if (label && place && normalize(place) !== normalize(label)) return `${place} · ${label}`
  if (label && normalize(label) !== normalize(card.name)) return `${card.name} — ${label}`
  return card.name
}

function placeName(card: ControlCard, byId: Map<string, ControlCard>): string | null {
  const label = normalize(card.text || card.childText || '')
  let current = card.parentId ? byId.get(card.parentId) : undefined
  const seen = new Set<string>()
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    const title = childTitle(current, byId, label)
    if (current.generic && title) return title
    if (!current.generic && !/^master\b/i.test(current.name) && !/^frame\s+\d+/i.test(current.name)) return current.name
    current = current.parentId ? byId.get(current.parentId) : undefined
  }
  return null
}

function childTitle(parent: ControlCard, byId: Map<string, ControlCard>, label: string): string | null {
  for (const card of byId.values()) {
    if (card.parentId !== parent.id || !card.text) continue
    const text = card.text.trim()
    if (text && normalize(text) !== label && text.length <= 48) return text
  }
  return null
}

function isText(card: ControlCard): boolean {
  return card.type.toUpperCase() === 'TEXT'
}

function normalize(value: string): string {
  return value.trim().toLowerCase()
}

interface DesignNodeLike {
  id: string
  name: string
}
