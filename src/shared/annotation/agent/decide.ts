import type { GroundHit, VisionOffer } from './ground.js'

export interface VisionPick {
  key: string
  nodeId: string
}

export function decide(hits: GroundHit[], offers: VisionOffer[], picks: VisionPick[] | null): GroundHit[] {
  if (!picks) return hits
  return hits.map((hit) => applyPick(hit, offers, picks))
}

export function parseVisionPicks(value: unknown, offers: VisionOffer[]): VisionPick[] {
  if (!isRecord(value) || !Array.isArray(value.picks)) return []
  const picks: VisionPick[] = []
  for (const item of value.picks) {
    if (!isRecord(item) || typeof item.key !== 'string' || typeof item.nodeId !== 'string') continue
    const offer = offers.find((entry) => entry.key === item.key)
    if (!offer?.candidates.some((candidate) => candidate.nodeId === item.nodeId)) continue
    picks.push({ key: item.key, nodeId: item.nodeId })
  }
  return picks
}

function applyPick(hit: GroundHit, offers: VisionOffer[], picks: VisionPick[]): GroundHit {
  if (hit.mention.kind !== 'field' && hit.mention.kind !== 'control') return hit
  if (hit.status === 'outside') return hit
  const offer = offers.find((entry) => entry.key === hit.key)
  if (!offer) return hit
  const pick = picks.find((entry) => entry.key === hit.key)
  const chosen = pick ? offer.candidates.find((candidate) => candidate.nodeId === pick.nodeId) : undefined
  if (!chosen) return hit
  if (hit.status === 'ready' && hit.nodeId === chosen.nodeId) return hit
  if (hit.status === 'ready') {
    return {
      key: hit.key,
      mention: hit.mention,
      status: 'ambiguous',
      candidates: [
        { nodeId: hit.nodeId, nodeName: hit.nodeName },
        { nodeId: chosen.nodeId, nodeName: chosen.nodeName }
      ]
    }
  }
  return { key: hit.key, mention: hit.mention, status: 'ready', nodeId: chosen.nodeId, nodeName: chosen.nodeName }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
