import type { Bounds, DesignFile, DesignNode } from '../../shared/design.js'

export interface FigmaNodeJson {
  id: string
  name: string
  type: string
  children?: FigmaNodeJson[]
  visible?: boolean
  absoluteBoundingBox?: Bounds | null
  absoluteRenderBounds?: Bounds | null
  characters?: string
  style?: { fontSize?: number; fontWeight?: number }
  fills?: unknown
  cornerRadius?: number
  opacity?: number
}

export interface FigmaFileJson {
  name: string
  version: string
  document: FigmaNodeJson
}

export function paintTargetIds(file: DesignFile, pageId: string): string[] {
  const page = file.pages.find((item) => item.id === pageId)
  if (!page) return []
  const ids: string[] = []
  for (const id of page.childIds) {
    const node = file.nodes[id]
    if (node?.visible && node.renderBounds) ids.push(id)
  }
  return ids
}

export function fallbackPaintTargetIds(file: DesignFile, failedIds: string[]): { targets: string[]; expandedIds: string[] } {
  const targets: string[] = []
  const expandedIds: string[] = []
  for (const id of failedIds) {
    const node = file.nodes[id]
    if (!node || node.childIds.length === 0) continue
    const before = targets.length
    for (const child of node.childIds) collectPaintTargets(file, child, targets)
    if (targets.length > before) expandedIds.push(id)
  }
  return { targets, expandedIds }
}

function collectPaintTargets(file: DesignFile, id: string, targets: string[]): void {
  const node = file.nodes[id]
  if (!node || !node.visible) return
  if (node.renderBounds) {
    targets.push(id)
    return
  }
  for (const child of node.childIds) collectPaintTargets(file, child, targets)
}

export function buildDesignFile(file: FigmaFileJson, fileKey: string): DesignFile {
  const design: DesignFile = {
    name: file.name,
    fileKey,
    version: file.version,
    pages: [],
    nodes: {},
    warnings: []
  }

  walk(file.document, null, design)

  for (const page of design.pages) {
    for (const id of page.childIds) {
      const node = design.nodes[id]
      if (node?.visible && !node.renderBounds) {
        design.warnings.push(`${node.name || id} has no bounds and was not painted.`)
      }
    }
  }

  return design
}

function walk(node: FigmaNodeJson, parentId: string | null, design: DesignFile): void {
  const childIds = (node.children ?? []).map((child) => child.id)
  for (const child of node.children ?? []) {
    walk(child, node.id, design)
  }

  if (node.type === 'DOCUMENT') return

  if (node.type === 'CANVAS') {
    design.pages.push({ id: node.id, name: node.name, childIds })
    return
  }

  const designNode: DesignNode = {
    id: node.id,
    name: node.name,
    type: node.type,
    parentId,
    childIds,
    bounds: boundsOf(node.absoluteBoundingBox),
    renderBounds: boundsOf(node.absoluteRenderBounds) ?? boundsOf(node.absoluteBoundingBox),
    visible: node.visible !== false,
    imageUrl: null,
    ...appearanceOf(node)
  }
  design.nodes[node.id] = designNode
}

function appearanceOf(node: FigmaNodeJson): Pick<DesignNode, 'imageRef' | 'text' | 'fontSize' | 'fontWeight' | 'fill' | 'cornerRadius' | 'opacity'> {
  const style = node.style
  return {
    imageRef: imageRefOf(node.fills),
    text: node.type === 'TEXT' && typeof node.characters === 'string' ? node.characters : null,
    fontSize: typeof style?.fontSize === 'number' && Number.isFinite(style.fontSize) ? style.fontSize : null,
    fontWeight: typeof style?.fontWeight === 'number' && Number.isFinite(style.fontWeight) ? style.fontWeight : null,
    fill: solidFill(node.fills),
    cornerRadius: typeof node.cornerRadius === 'number' && node.cornerRadius > 0 ? node.cornerRadius : null,
    opacity: typeof node.opacity === 'number' && node.opacity >= 0 && node.opacity < 1 ? node.opacity : 1
  }
}

function solidFill(fills: unknown): string | null {
  if (!Array.isArray(fills)) return null
  let color: string | null = null
  for (const fill of fills) {
    if (!isRecord(fill) || fill.visible === false || fill.type !== 'SOLID' || !isRecord(fill.color)) continue
    const { r, g, b } = fill.color
    const alpha = typeof fill.color.a === 'number' ? fill.color.a : 1
    const opacity = typeof fill.opacity === 'number' ? fill.opacity : 1
    if (typeof r !== 'number' || typeof g !== 'number' || typeof b !== 'number' || opacity <= 0 || alpha <= 0) continue
    color = hex(r, g, b)
  }
  return color
}

function imageRefOf(fills: unknown): string | null {
  if (!Array.isArray(fills)) return null
  let imageRef: string | null = null
  for (const fill of fills) {
    if (!isRecord(fill) || fill.visible === false || fill.type !== 'IMAGE' || typeof fill.imageRef !== 'string') continue
    imageRef = fill.imageRef
  }
  return imageRef
}

function hex(red: number, green: number, blue: number): string {
  const channel = (value: number): string => Math.round(Math.min(1, Math.max(0, value)) * 255).toString(16).padStart(2, '0')
  return `#${channel(red)}${channel(green)}${channel(blue)}`
}

function boundsOf(value: unknown): Bounds | null {
  if (!isRecord(value)) return null
  const { x, y, width, height } = value
  if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number') {
    return null
  }
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) return null
  if (width <= 0 || height <= 0) return null
  return { x, y, width, height }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
