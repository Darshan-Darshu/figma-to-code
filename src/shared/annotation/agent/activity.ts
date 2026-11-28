import type { RetrievedPassage } from '../../agent.js'
import type { GroundHit } from './ground.js'
import type { Mention } from './intent.js'

export function briefLine(count: number): string {
  return `Found ${count} ${count === 1 ? 'mention' : 'mentions'}.`
}

export function pageLine(pageName: string): string {
  return `Page ${pageName}`
}

export const NO_SCREEN_PASSAGE = 'No document passage matched this screen or the selected APIs.'

export function passageLine(passages: Pick<RetrievedPassage, 'documentName'>[], note: string | null): string {
  if (note) return note
  if (passages.length === 0) return 'No documents in the Document tab.'
  const names = [...new Set(passages.map((passage) => passage.documentName))]
  const word = passages.length === 1 ? 'passage' : 'passages'
  return `Used ${passages.length} ${word} from ${names.join(', ')}.`
}

export function layerLines(hits: GroundHit[]): string[] {
  return hits.map((hit) => {
    const label = mentionLabel(hit.mention)
    if (hit.status === 'ready' || hit.status === 'outside') return `${label} matched ${hit.nodeName}.`
    if (hit.status === 'ambiguous') return `${label} needs a choice.`
    return `No layer matched ${label}.`
  })
}

export function imageLine(note: string | null, disagreed: boolean): string {
  if (note) return note
  return disagreed ? 'Image suggests another layer.' : 'Image agrees.'
}

export function imageDisagreed(before: GroundHit[], after: GroundHit[]): boolean {
  return after.some((hit) => {
    if (hit.status !== 'ambiguous') return false
    return before.find((item) => item.key === hit.key)?.status === 'ready'
  })
}

function mentionLabel(mention: Mention): string {
  if (mention.kind === 'feature') return mention.role
  if (mention.kind === 'call') return `${mention.method} ${mention.path}`
  return mention.label
}
