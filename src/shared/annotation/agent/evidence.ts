import type { IntentOperation, RetrievedPassage } from '../../agent.js'
import { normalizePath, operationKey } from '../schema.js'
import type { FieldMention, Intent, Mention } from './intent.js'
import type { HttpMethod } from '../types.js'

const METHODS: readonly HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
const CHUNK_LIMIT = 800
export const PASSAGE_SEND_LIMIT = 4

export function selectScreenPassages(
  documents: { name: string; text: string }[],
  screen: { name: string; route: string | null },
  operations: IntentOperation[]
): RetrievedPassage[] {
  const terms = matchTerms(screen, operations)
  if (terms.length === 0) return []
  const passages: RetrievedPassage[] = []
  for (const document of documents) {
    const documentName = document.name.trim()
    if (!documentName) continue
    for (const text of chunkBlocks(document.text)) {
      if (terms.some((term) => includes(text, term))) passages.push({ documentName, text })
    }
  }
  return passages
}

export function passagesToSend(filtered: RetrievedPassage[], ranked: RetrievedPassage[] | null): RetrievedPassage[] {
  if (filtered.length <= PASSAGE_SEND_LIMIT) return filtered
  if (ranked && ranked.length > 0) return ranked
  return filtered
}

export function screenPassageQuery(
  screen: { name: string; route: string | null },
  operations: IntentOperation[]
): { query: string; labels: string[] } {
  const query = [screen.name.trim(), screen.route?.trim() ?? ''].filter((part) => part.length > 0).join('\n')
  const labels = operations.flatMap((operation) => {
    const method = operation.method.trim().toUpperCase()
    const path = normalizePath(operation.path)
    return method && path.length > 1 ? [`${method} ${path}`] : []
  })
  return { query, labels }
}

export function applyDocumentEvidence(intent: Intent, passages: { text: string }[], operations: IntentOperation[]): Intent {
  const mentions = intent.mentions.map((mention) => enrichField(mention, passages))
  for (const operation of operations) {
    const method = methodOf(operation.method)
    if (!method) continue
    const path = normalizePath(operation.path)
    const phrase = `${method} ${path}`
    for (const passage of passages) {
      if (!includes(passage.text, phrase)) continue
      for (const mention of mentions) {
        if (mention.kind !== 'control' || !includes(passage.text, mention.label)) continue
        const key = operationKey(method, path)
        const exists = mentions.some(
          (item) => item.kind === 'call' && item.controlLabel.toLowerCase() === mention.label.toLowerCase() && operationKey(item.method, item.path) === key
        )
        if (exists) continue
        mentions.push({ kind: 'call', method, path, controlLabel: mention.label })
      }
    }
  }
  return { mentions }
}

function enrichField(mention: Mention, passages: { text: string }[]): Mention {
  if (mention.kind !== 'field') return mention
  const next: FieldMention = { ...mention }
  for (const passage of passages) {
    if (!includes(passage.text, mention.label)) continue
    if (/\brequired\b/i.test(passage.text)) next.required = true
    if (/\bemail format\b|\bvalid email\b|\bmust be an email\b/i.test(passage.text)) next.format = 'email'
  }
  return next
}

function methodOf(value: string): HttpMethod | null {
  const method = value.toUpperCase()
  return METHODS.find((item) => item === method) ?? null
}

function includes(text: string, needle: string): boolean {
  const value = needle.trim().toLowerCase()
  return value.length > 0 && text.toLowerCase().includes(value)
}

function matchTerms(screen: { name: string; route: string | null }, operations: IntentOperation[]): string[] {
  const terms: string[] = []
  const name = screen.name.trim()
  if (name) terms.push(name)
  const route = screen.route?.trim() ?? ''
  if (route.length > 1) terms.push(route)
  for (const operation of operations) {
    const method = operation.method.trim().toUpperCase()
    const path = normalizePath(operation.path)
    if (!method || path.length <= 1) continue
    terms.push(path)
    terms.push(`${method} ${path}`)
  }
  return terms
}

function chunkBlocks(text: string): string[] {
  const blocks = text
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean)
  const chunks: string[] = []
  for (const block of blocks) {
    if (block.length <= CHUNK_LIMIT) {
      chunks.push(block)
      continue
    }
    for (let index = 0; index < block.length; index += CHUNK_LIMIT) {
      const piece = block.slice(index, index + CHUNK_LIMIT).trim()
      if (piece) chunks.push(piece)
    }
  }
  return chunks
}
