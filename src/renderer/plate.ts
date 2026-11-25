import { renderableIds } from '../main/figma/model.js'
import type { Bounds, DesignFile, DesignNode } from '../shared/design.js'

export function textIsDetached(file: DesignFile, overrides: Record<string, Bounds>, textId: string): boolean {
  const node = file.nodes[textId]
  if (!node || node.type !== 'TEXT') return false
  const host = paintedAncestor(file, textId)
  if (!host) return false
  const own = moveDelta(node, overrides)
  if (!own) return false
  const hostDelta = moveDelta(host, overrides)
  return (
    own.resized ||
    Math.abs(own.x - (hostDelta?.x ?? 0)) > 0.01 ||
    Math.abs(own.y - (hostDelta?.y ?? 0)) > 0.01
  )
}

export function plateLayerIds(file: DesignFile, textId: string): string[] {
  const node = file.nodes[textId]
  if (!node || node.type !== 'TEXT') return []
  const chain: DesignNode[] = []
  let current: DesignNode | undefined = node
  let host: DesignNode | null = null
  while (current?.parentId) {
    const container: DesignNode | undefined = file.nodes[current.parentId]
    if (!container) break
    chain.push(current)
    if (container.imageUrl) {
      host = container
      break
    }
    current = container
  }
  if (!host) return []
  const ids: string[] = []
  const seen = new Set<string>()
  for (const item of chain) {
    const parent = item.parentId ? file.nodes[item.parentId] : null
    if (!parent) continue
    for (const siblingId of parent.childIds) {
      if (siblingId === item.id) continue
      for (const id of renderableIds(file, siblingId)) {
        if (seen.has(id)) continue
        seen.add(id)
        ids.push(id)
      }
    }
  }
  return ids
}

export function detachedTextIds(file: DesignFile, overrides: Record<string, Bounds>, hostId: string): string[] {
  const host = file.nodes[hostId]
  if (!host) return []
  const found: string[] = []
  const visit = (id: string): void => {
    const node = file.nodes[id]
    if (!node || !node.visible) return
    if (node.type === 'TEXT') {
      if (textIsDetached(file, overrides, id) && paintedAncestor(file, id)?.id === hostId) found.push(id)
      return
    }
    for (const child of node.childIds) visit(child)
  }
  for (const child of host.childIds) visit(child)
  return found
}

function paintedAncestor(file: DesignFile, textId: string): DesignNode | null {
  let current = file.nodes[textId]
  while (current?.parentId) {
    const parent = file.nodes[current.parentId]
    if (!parent) return null
    if (parent.imageUrl) return parent
    current = parent
  }
  return null
}

function moveDelta(node: DesignNode, overrides: Record<string, Bounds>): { x: number; y: number; resized: boolean } | null {
  const override = overrides[node.id]
  if (!override || !node.bounds) return null
  return {
    x: override.x - node.bounds.x,
    y: override.y - node.bounds.y,
    resized: override.width !== node.bounds.width || override.height !== node.bounds.height
  }
}
