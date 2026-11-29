import type { KnowledgeEntry, KnowledgeFile } from './types.js'

export function emptyKnowledge(): KnowledgeFile {
  return { schemaVersion: 1, entries: [] }
}

export function knowledgeText(store: KnowledgeFile): string {
  return `${JSON.stringify(store, null, 2)}\n`
}

export function readKnowledge(value: unknown): KnowledgeFile | null {
  if (!isRecord(value) || value.schemaVersion !== 1 || !Array.isArray(value.entries)) return null
  return { schemaVersion: 1, entries: value.entries.filter(isEntry) }
}

export function remember(store: KnowledgeFile, entry: Omit<KnowledgeEntry, 'id'> & { id?: string }): KnowledgeFile {
  const id = entry.id ?? nextId(store.entries, entry.category)
  const next: KnowledgeEntry = { ...entry, id }
  const without = store.entries.filter((item) => item.gapId !== next.gapId || !next.gapId)
  return { schemaVersion: 1, entries: [...without.filter((item) => item.id !== id), next] }
}

export function decisionFor(store: KnowledgeFile, topic: string): KnowledgeEntry | undefined {
  return store.entries.find((entry) => entry.topic === topic && entry.category === 'decision' && entry.approved)
}

export function answerSource(entry: { id: string; gapId?: string }): string {
  return `answer:${entry.gapId || entry.id}`
}

export function gapAnswer(store: KnowledgeFile, gapId: string): KnowledgeEntry | undefined {
  return store.entries.find((entry) => entry.gapId === gapId && entry.approved && (entry.category === 'decision' || entry.category === 'assumption'))
}

export function compatibleKnowledge(store: KnowledgeFile, allowed: ReadonlySet<string>): KnowledgeFile {
  return {
    schemaVersion: 1,
    entries: store.entries.filter((entry) => entry.evidence.every((id) => allowed.has(id)))
  }
}

function nextId(entries: KnowledgeEntry[], category: KnowledgeEntry['category']): string {
  const prefix = category === 'fact' ? 'FACT' : category === 'assumption' ? 'ASM' : category === 'decision' ? 'DEC' : 'UNK'
  const numbers = entries.map((entry) => {
    const match = new RegExp(`^${prefix}-(\\d+)$`).exec(entry.id)
    return match ? Number(match[1]) : 0
  })
  const next = Math.max(0, ...numbers) + 1
  return `${prefix}-${String(next).padStart(3, '0')}`
}

function isEntry(value: unknown): value is KnowledgeEntry {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.topic !== 'string' || typeof value.value !== 'string') return false
  if (value.category !== 'fact' && value.category !== 'assumption' && value.category !== 'decision' && value.category !== 'unknown') return false
  return typeof value.source === 'string' && typeof value.approved === 'boolean' && Array.isArray(value.evidence)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
