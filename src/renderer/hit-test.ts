import type { Bounds, DesignNode } from '../shared/design.js'

export function hitTest(
  nodes: Record<string, Pick<DesignNode, 'childIds' | 'bounds'>>,
  rootChildIds: string[],
  x: number,
  y: number
): string | null {
  for (let index = rootChildIds.length - 1; index >= 0; index -= 1) {
    const hit = hitNode(nodes, rootChildIds[index]!, x, y)
    if (hit) return hit
  }
  return null
}

function hitNode(
  nodes: Record<string, Pick<DesignNode, 'childIds' | 'bounds'>>,
  id: string,
  x: number,
  y: number
): string | null {
  const node = nodes[id]
  if (!node) return null

  // Figma lists children from back to front, so the last child is painted on top.
  for (let index = node.childIds.length - 1; index >= 0; index -= 1) {
    const hit = hitNode(nodes, node.childIds[index]!, x, y)
    if (hit) return hit
  }

  if (contains(node.bounds, x, y)) return id
  return null
}

function contains(bounds: Bounds | null, x: number, y: number): boolean {
  if (!bounds) return false
  return x >= bounds.x && y >= bounds.y && x <= bounds.x + bounds.width && y <= bounds.y + bounds.height
}
