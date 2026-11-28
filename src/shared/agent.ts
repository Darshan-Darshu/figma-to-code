import type { Intent } from './annotation/agent/intent.js'

export interface IntentOperation {
  id: string
  method: string
  path: string
  name: string
}

export const NOTES_LIMIT = 16_000

export interface IntentInput {
  brief: string
  operations: IntentOperation[]
  screenName: string
  notes?: string
}

export function notesForPrompt(notes: string | undefined): { text: string; truncated: boolean } {
  const trimmed = notes?.trim() ?? ''
  if (trimmed.length <= NOTES_LIMIT) return { text: trimmed, truncated: false }
  return { text: trimmed.slice(0, NOTES_LIMIT), truncated: true }
}

export type IntentResult = { ok: true; intent: Intent; warnings: string[] } | { ok: false; message: string }

export interface VisionCandidateInput {
  nodeId: string
  nodeName: string
  bounds: { x: number; y: number; width: number; height: number } | null
}

export interface VisionOfferInput {
  key: string
  label: string
  candidates: VisionCandidateInput[]
}

export interface VisionInput {
  imageUrl: string
  offers: VisionOfferInput[]
}

export interface VisionPickResult {
  key: string
  nodeId: string
}

export type VisionResult = { ok: true; picks: VisionPickResult[]; note: string | null } | { ok: false; message: string }

export interface RetrieveDocument {
  name: string
  text: string
}

export interface RetrieveInput {
  query: string
  labels: string[]
  documents: RetrieveDocument[]
}

export interface RetrievedPassage {
  documentName: string
  text: string
}

export type RetrieveResult = { ok: true; passages: RetrievedPassage[]; note: string | null } | { ok: false; message: string }

export function isRetrieveInput(value: unknown): value is RetrieveInput {
  if (!isRecord(value) || typeof value.query !== 'string') return false
  if (!Array.isArray(value.labels) || !value.labels.every((label) => typeof label === 'string')) return false
  if (!Array.isArray(value.documents)) return false
  return value.documents.every((document) => isRecord(document) && typeof document.name === 'string' && typeof document.text === 'string')
}

export function isVisionInput(value: unknown): value is VisionInput {
  if (!isRecord(value) || typeof value.imageUrl !== 'string' || !value.imageUrl.trim()) return false
  if (!Array.isArray(value.offers)) return false
  return value.offers.every((offer) => isVisionOffer(offer))
}

function isVisionOffer(value: unknown): value is VisionOfferInput {
  if (!isRecord(value) || typeof value.key !== 'string' || !value.key.trim()) return false
  if (typeof value.label !== 'string' || !value.label.trim()) return false
  if (!Array.isArray(value.candidates) || value.candidates.length === 0) return false
  return value.candidates.every((candidate) => isVisionCandidate(candidate))
}

function isVisionCandidate(value: unknown): value is VisionCandidateInput {
  if (!isRecord(value) || typeof value.nodeId !== 'string' || !value.nodeId.trim()) return false
  if (typeof value.nodeName !== 'string') return false
  const bounds = value.bounds
  if (bounds === null) return true
  if (!isRecord(bounds)) return false
  return ['x', 'y', 'width', 'height'].every((key) => typeof bounds[key] === 'number')
}

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])

export function isIntentInput(value: unknown): value is IntentInput {
  if (!isRecord(value)) return false
  if (typeof value.brief !== 'string' || value.brief.trim().length === 0) return false
  if (typeof value.screenName !== 'string' || value.screenName.trim().length === 0) return false
  if (!Array.isArray(value.operations)) return false
  if (value.notes !== undefined && typeof value.notes !== 'string') return false
  return value.operations.every((item) => isOperation(item))
}

function isOperation(value: unknown): value is IntentOperation {
  if (!isRecord(value)) return false
  return (
    typeof value.id === 'string' &&
    value.id.trim().length > 0 &&
    typeof value.method === 'string' &&
    METHODS.has(value.method.toUpperCase()) &&
    typeof value.path === 'string' &&
    value.path.trim().length > 0 &&
    typeof value.name === 'string' &&
    value.name.trim().length > 0
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
