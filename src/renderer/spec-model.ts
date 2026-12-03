import type { DesignFile } from '../shared/design.js'
import { screenCandidates } from '../shared/screen-discovery.js'

export function isScreenNode(file: DesignFile, nodeId: string): boolean {
  return screenCandidates(file).some((node) => node.id === nodeId)
}

export function screenFrames(file: DesignFile): { id: string; name: string }[] {
  return screenCandidates(file).map((node) => ({ id: node.id, name: node.name || node.type }))
}
