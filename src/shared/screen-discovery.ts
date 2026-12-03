import type { DesignFile, DesignNode } from './design.js'

export interface ScreenDiscoveryOptions {
  pageId?: string
  excludedIds?: ReadonlySet<string>
}

export function screenCandidates(file: DesignFile, options: ScreenDiscoveryOptions = {}): DesignNode[] {
  const candidates: DesignNode[] = []
  const visited = new Set<string>()
  const visit = (id: string): void => {
    if (visited.has(id) || options.excludedIds?.has(id)) return
    visited.add(id)
    const node = file.nodes[id]
    if (!node || node.visible === false) return
    if (node.type === 'SECTION') {
      for (const childId of node.childIds) visit(childId)
    } else if (node.type === 'FRAME') {
      candidates.push(node)
    }
  }
  for (const page of file.pages) {
    if (options.pageId !== undefined && page.id !== options.pageId) continue
    if (options.excludedIds?.has(page.id)) continue
    for (const childId of page.childIds) visit(childId)
  }
  return candidates
}