import type { DesignFile, DesignNode } from '../design.js'
import type { EditDocument } from '../edit.js'

export function effectiveDesign(design: DesignFile | null | undefined, edits: EditDocument | null | undefined): DesignFile | null {
  if (!design) return null
  if (!edits || edits.fileKey !== design.fileKey) return design
  const nodes: Record<string, DesignNode> = {}
  for (const node of Object.values(design.nodes)) {
    nodes[node.id] = {
      ...node,
      name: edits.names[node.id] ?? node.name,
      text: edits.content[node.id] ?? node.text,
      bounds: edits.overrides[node.id] ?? node.bounds,
      fontSize: edits.fontSizes[node.id] ?? node.fontSize,
      fill: edits.fills[node.id] ?? node.fill,
      childIds: [...new Set([...node.childIds, ...(edits.roots[node.id] ?? [])])]
    }
  }
  for (const node of Object.values(edits.nodes)) {
    nodes[node.id] = {
      id: node.id, name: edits.names[node.id] ?? node.name, type: node.kind.toUpperCase(), parentId: node.parentId,
      childIds: 'childIds' in node ? [...node.childIds] : [],
      bounds: edits.overrides[node.id] ?? node.bounds, renderBounds: null, visible: true,
      imageUrl: 'src' in node ? node.src : null, imageRef: null,
      text: edits.content[node.id] ?? ('content' in node ? node.content : null),
      fontSize: edits.fontSizes[node.id] ?? ('fontSize' in node ? node.fontSize : null),
      fontWeight: null, fill: edits.fills[node.id] ?? node.fill, cornerRadius: null, opacity: 1
    }
  }
  return { ...design, nodes, pages: design.pages.map((page) => ({ ...page, childIds: [...new Set([...page.childIds, ...(edits.roots[page.id] ?? [])])] })) }
}