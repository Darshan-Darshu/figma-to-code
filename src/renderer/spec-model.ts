import type { DesignFile } from '../shared/design.js'

export function isScreenNode(file: DesignFile, nodeId: string): boolean {
  return file.pages.some((page) => page.childIds.includes(nodeId))
}

export function screenFrames(file: DesignFile): { id: string; name: string }[] {
  const frames: { id: string; name: string }[] = []
  for (const page of file.pages) {
    for (const id of page.childIds) {
      const node = file.nodes[id]
      if (!node) continue
      frames.push({ id, name: node.name || node.type })
    }
  }
  return frames
}
