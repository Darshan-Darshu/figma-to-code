import type { DesignNode } from '../design.js'
import type { SpecRegion, SpecRegionKind, SpecRegionLayout, SpecRegionText, SpecScreen } from './types.js'

const REGION_LIMIT = 12
const TEXT_LIMIT = 6
const MIN_AREA = 0.015
const WRAPPER_AREA = 0.9
const SIDEBAR_WIDTH = 0.32
const SIDEBAR_HEIGHT = 0.6
const SIDEBAR_X = 0.4
const HEADER_Y = 0.2
const HEADER_HEIGHT = 0.18
const HEADER_WIDTH = 0.5
const CHART_AREA = 0.12
const CHART_TEXT_LIMIT = 4
const CHART_LIMIT = 3
const ROW_HEIGHT = 0.4
const CHART_NAME = /chart|graph|analytic/i

interface Box {
  node: DesignNode
  x: number
  y: number
  width: number
  height: number
  area: number
}

interface Piece {
  kind: SpecRegionKind
  name: string
  boxes: Box[]
}

export function screenRegions(nodes: Record<string, DesignNode> | undefined, rootId: string): SpecRegion[] {
  const root = rootId ? nodes?.[rootId] : undefined
  const frame = root?.bounds
  if (!nodes || !root || !frame || frame.width <= 0 || frame.height <= 0) return []
  const frameArea = frame.width * frame.height
  let boxes = childBoxes(nodes, rootId, frame)
  const dominant = boxes.filter((box) => box.area >= frameArea * WRAPPER_AREA)
  if (dominant.length === 1) {
    const wrapper = dominant[0]
    if (wrapper) {
      const inner = childBoxes(nodes, wrapper.node.id, frame)
      const siblings = boxes.filter((box) => box.node.id !== wrapper.node.id)
      boxes = [...inner, ...siblings]
    }
  }
  const minArea = frameArea * MIN_AREA
  return classify(nodes, frame, boxes.filter((box) => box.area >= minArea), frameArea)
}

export function regionBrief(screen: SpecScreen): string {
  const lines = [
    'Style the screen in its CSS file. Import that file. Use flex, gap, and padding. Do not use absolute positions.',
    'A chart region is a styled block with its title and labels. Do not add a chart library.'
  ]
  const regions = screen.regions ?? []
  if (regions.length === 0) {
    lines.push('Write a stylesheet for the frame fill and type.')
    return lines.join('\n')
  }
  lines.push('Style each region class:')
  for (const region of regions) lines.push(regionLine(region))
  return lines.join('\n')
}

export function regionNames(screen: SpecScreen): string {
  return (screen.regions ?? []).map((region) => `${region.className} ${region.kind}`).join(', ')
}

function classify(nodes: Record<string, DesignNode>, frame: { width: number; height: number }, boxes: Box[], frameArea: number): SpecRegion[] {
  const sidebar = leftmost(boxes.filter((box) => box.width <= frame.width * SIDEBAR_WIDTH && box.height >= frame.height * SIDEBAR_HEIGHT && box.x <= frame.width * SIDEBAR_X))
  let rest = boxes.filter((box) => box !== sidebar)
  const remainingWidth = frame.width - (sidebar?.width ?? 0)
  const header = topmost(rest.filter((box) => box.y <= frame.height * HEADER_Y && box.height <= frame.height * HEADER_HEIGHT && box.width >= remainingWidth * HEADER_WIDTH))
  rest = rest.filter((box) => box !== header)
  const rows = cardRows(rest)
  const rowIds = new Set(rows.flat().map((box) => box.node.id))
  rest = rest.filter((box) => !rowIds.has(box.node.id))
  const chartBoxes = rest.filter((box) => isChart(nodes, box, frameArea)).sort((left, right) => right.area - left.area || left.y - right.y || left.x - right.x)
  const charts = chartBoxes.slice(0, CHART_LIMIT)
  const chartIds = new Set(charts.map((box) => box.node.id))
  const sections = rest.filter((box) => !chartIds.has(box.node.id)).sort((left, right) => left.y - right.y || left.x - right.x || left.node.name.localeCompare(right.node.name))
  const pieces: Piece[] = []
  if (sidebar) pieces.push({ kind: 'sidebar', name: sidebar.node.name, boxes: [sidebar] })
  if (header) pieces.push({ kind: 'header', name: header.node.name, boxes: [header] })
  rows.forEach((row, index) => pieces.push({ kind: 'cards', name: index === 0 ? 'Cards' : `Cards ${index + 1}`, boxes: row }))
  for (const chart of charts) pieces.push({ kind: 'chart', name: chart.node.name, boxes: [chart] })
  for (const section of sections) pieces.push({ kind: 'section', name: section.node.name, boxes: [section] })
  const head = pieces.filter((piece) => piece.kind === 'sidebar' || piece.kind === 'header')
  const tail = pieces.filter((piece) => piece.kind !== 'sidebar' && piece.kind !== 'header')
  const kept = [...head, ...tail.slice(0, Math.max(0, REGION_LIMIT - head.length))]
  const used = new Set<string>()
  return kept.map((piece) => toRegion(nodes, piece, used))
}

function isChart(nodes: Record<string, DesignNode>, box: Box, frameArea: number): boolean {
  if (CHART_NAME.test(box.node.name)) return true
  return box.area >= frameArea * CHART_AREA && collectTexts(nodes, [box]).length < CHART_TEXT_LIMIT
}

function toRegion(nodes: Record<string, DesignNode>, piece: Piece, used: Set<string>): SpecRegion {
  const primary = piece.boxes[0]
  return {
    className: uniqueClass(piece.name, used),
    name: piece.name,
    kind: piece.kind,
    fill: primary?.node.fill ?? null,
    layout: primary ? layoutOf(primary.node) : null,
    texts: collectTexts(nodes, piece.boxes)
  }
}

function regionLine(region: SpecRegion): string {
  const fill = region.fill ? ` fill ${region.fill}` : ''
  const layout = region.layout
    ? ` layout ${region.layout.direction} gap ${region.layout.gap} padding ${region.layout.paddingTop} ${region.layout.paddingRight} ${region.layout.paddingBottom} ${region.layout.paddingLeft}`
    : ''
  const texts = region.texts.map(textLabel).join(', ')
  return `- ${region.className} ${region.kind} "${region.name}"${fill}${layout}.${texts ? ` Texts: ${texts}.` : ''}`
}

function textLabel(text: SpecRegionText): string {
  const face = [text.fontSize, text.fontWeight].filter((value) => value != null).join('/')
  const bits = [face, text.fill ?? ''].filter(Boolean)
  return bits.length > 0 ? `${text.text} (${bits.join(' ')})` : text.text
}

function childBoxes(nodes: Record<string, DesignNode>, parentId: string, frame: { x: number; y: number }): Box[] {
  const parent = nodes[parentId]
  if (!parent) return []
  const boxes: Box[] = []
  for (const id of parent.childIds ?? []) {
    const node = nodes[id]
    if (!node || node.visible === false || node.type === 'TEXT' || !node.bounds) continue
    const width = node.bounds.width
    const height = node.bounds.height
    if (width <= 0 || height <= 0) continue
    boxes.push({
      node,
      x: node.bounds.x - frame.x,
      y: node.bounds.y - frame.y,
      width,
      height,
      area: width * height
    })
  }
  return boxes
}

function cardRows(boxes: Box[]): Box[][] {
  const sorted = [...boxes].sort((left, right) => centerY(left) - centerY(right) || left.x - right.x)
  const rows: Box[][] = []
  for (const box of sorted) {
    const row = rows.find((group) => group.every((member) => aligned(member, box)))
    if (row) row.push(box)
    else rows.push([box])
  }
  return rows.filter((row) => row.length >= 2).sort((left, right) => minY(left) - minY(right))
}

function aligned(left: Box, right: Box): boolean {
  const span = Math.max(left.height, right.height)
  if (span <= 0) return false
  if (Math.abs(left.height - right.height) / span > ROW_HEIGHT) return false
  return Math.abs(centerY(left) - centerY(right)) <= Math.min(left.height, right.height) * 0.5
}

function collectTexts(nodes: Record<string, DesignNode>, boxes: Box[]): SpecRegionText[] {
  const found: Array<SpecRegionText & { x: number; y: number }> = []
  const seen = new Set<string>()
  const walk = (id: string) => {
    if (seen.has(id)) return
    seen.add(id)
    const node = nodes[id]
    if (!node || node.visible === false) return
    const text = node.text?.trim() ?? ''
    if (text) found.push({ text, fontSize: node.fontSize, fontWeight: node.fontWeight, fill: node.fill, x: node.bounds?.x ?? 0, y: node.bounds?.y ?? 0 })
    for (const child of node.childIds ?? []) walk(child)
  }
  for (const box of boxes) walk(box.node.id)
  found.sort((left, right) => left.y - right.y || left.x - right.x || left.text.localeCompare(right.text))
  return found.slice(0, TEXT_LIMIT).map(({ text, fontSize, fontWeight, fill }) => ({ text, fontSize, fontWeight, fill }))
}

function layoutOf(node: DesignNode): SpecRegionLayout | null {
  const layout = node.inspect?.layout
  if (!layout) return null
  return {
    direction: layout.direction,
    gap: layout.gap,
    paddingTop: layout.paddingTop,
    paddingRight: layout.paddingRight,
    paddingBottom: layout.paddingBottom,
    paddingLeft: layout.paddingLeft
  }
}

function uniqueClass(name: string, used: Set<string>): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'region'
  let suffix = base
  let index = 2
  while (used.has(`region-${suffix}`)) {
    suffix = `${base}-${index}`
    index += 1
  }
  const className = `region-${suffix}`
  used.add(className)
  return className
}

function leftmost(boxes: Box[]): Box | null {
  return [...boxes].sort((left, right) => left.x - right.x || left.y - right.y)[0] ?? null
}

function topmost(boxes: Box[]): Box | null {
  return [...boxes].sort((left, right) => left.y - right.y || left.x - right.x)[0] ?? null
}

function centerY(box: Box): number {
  return box.y + box.height / 2
}

function minY(boxes: Box[]): number {
  return Math.min(...boxes.map((box) => box.y))
}
