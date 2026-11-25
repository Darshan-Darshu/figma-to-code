import type { Bounds, DesignNode } from '../shared/design.js'
import type { EditDocument, EditNode, EditShape, LineFlow } from '../shared/edit.js'

export type ResizeHandle = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw'
export type EditProperty = 'name' | 'x' | 'y' | 'width' | 'height' | 'fill' | 'content' | 'fontSize'

export interface ImportedScene {
  nodes: Record<string, Pick<DesignNode, 'childIds' | 'bounds'>>
  rootChildIds: string[]
}

export interface EditHistory {
  past: EditDocument[]
  present: EditDocument
  future: EditDocument[]
}

const FILL: Record<Exclude<EditNode['kind'], 'text'>, string> = {
  frame: '#ffffff',
  section: '#ffffff',
  rectangle: '#d9d9d9',
  ellipse: '#d9d9d9',
  polygon: '#d9d9d9',
  star: '#d9d9d9',
  slice: '#ffffff',
  line: '#1e1e1e',
  arrow: '#1e1e1e',
  image: '#000000',
  video: '#000000'
}

const NAME: Record<EditNode['kind'], string> = {
  frame: 'Frame',
  section: 'Section',
  rectangle: 'Rectangle',
  ellipse: 'Ellipse',
  polygon: 'Polygon',
  star: 'Star',
  slice: 'Slice',
  line: 'Line',
  arrow: 'Arrow',
  image: 'Image',
  video: 'Video',
  text: 'Text'
}

const SHAPE_KINDS = new Set<EditNode['kind']>([
  'frame',
  'section',
  'rectangle',
  'ellipse',
  'polygon',
  'star',
  'slice',
  'line',
  'arrow'
])

export function isContainer(kind: EditNode['kind']): kind is 'frame' | 'section' {
  return kind === 'frame' || kind === 'section'
}

export function isPathKind(kind: EditNode['kind']): kind is 'line' | 'arrow' | 'ellipse' | 'polygon' | 'star' {
  return kind === 'line' || kind === 'arrow' || kind === 'ellipse' || kind === 'polygon' || kind === 'star'
}

export function lineFlow(x0: number, y0: number, x1: number, y1: number): LineFlow {
  const east = x1 >= x0
  const south = y1 >= y0
  if (east && south) return 'se'
  if (!east && south) return 'sw'
  if (east && !south) return 'ne'
  return 'nw'
}

export function lineEndpoints(
  width: number,
  height: number,
  flow: LineFlow
): { x1: number; y1: number; x2: number; y2: number } {
  const right = Math.max(width - 1, 0)
  const bottom = Math.max(height - 1, 0)
  if (flow === 'sw') return { x1: right, y1: 0, x2: 0, y2: bottom }
  if (flow === 'ne') return { x1: 0, y1: bottom, x2: right, y2: 0 }
  if (flow === 'nw') return { x1: right, y1: bottom, x2: 0, y2: 0 }
  return { x1: 0, y1: 0, x2: right, y2: bottom }
}

export function emptyEditDocument(fileKey: string): EditDocument {
  return { fileKey, overrides: {}, names: {}, content: {}, fontSizes: {}, fills: {}, nodes: {}, roots: {} }
}

export function effectiveBounds(bounds: Bounds | null, override: Bounds | undefined): Bounds | null {
  return override ?? bounds
}

export type AlignEdge = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom'

export function shiftedBounds(visual: Bounds, layout: Bounds | null, override: Bounds | undefined): Bounds {
  if (!override || !layout) return visual
  return {
    x: visual.x + override.x - layout.x,
    y: visual.y + override.y - layout.y,
    width: visual.width + override.width - layout.width,
    height: visual.height + override.height - layout.height
  }
}

export function alignedPosition(bounds: Bounds, parent: Bounds, edge: AlignEdge): Pick<Bounds, 'x' | 'y'> {
  if (edge === 'left') return { x: parent.x, y: bounds.y }
  if (edge === 'center') return { x: parent.x + (parent.width - bounds.width) / 2, y: bounds.y }
  if (edge === 'right') return { x: parent.x + parent.width - bounds.width, y: bounds.y }
  if (edge === 'top') return { x: bounds.x, y: parent.y }
  if (edge === 'middle') return { x: bounds.x, y: parent.y + (parent.height - bounds.height) / 2 }
  return { x: bounds.x, y: parent.y + parent.height - bounds.height }
}

export interface CreateNodeInput {
  pageId: string
  kind: EditNode['kind']
  bounds: Bounds
  flow?: LineFlow
  src?: string
  pathId?: string
}

export function createNode(document: EditDocument, input: CreateNodeInput): EditDocument {
  if ((input.kind === 'image' || input.kind === 'video') && !input.src?.startsWith('data:')) return document
  const bounds = normalizeBounds(input.bounds)
  const parentId = parentForNewNode(
    document,
    input.pageId,
    bounds.x + bounds.width / 2,
    bounds.y + bounds.height / 2
  )
  const id = nextId(document)
  const node = nodeOf(id, input.kind, parentId, bounds, input)
  const nodes = { ...document.nodes, [id]: node }
  const parent = document.nodes[parentId]
  if (parent && (parent.kind === 'frame' || parent.kind === 'section')) {
    nodes[parentId] = { ...parent, childIds: [...parent.childIds, id] }
    return { ...document, nodes }
  }
  const roots = { ...document.roots, [parentId]: [...(document.roots[parentId] ?? []), id] }
  return { ...document, nodes, roots }
}

export function parentForNewNode(document: EditDocument, pageId: string, x: number, y: number): string {
  const hit = hitEdit(document, pageId, x, y)
  if (!hit) return pageId
  let current: EditNode | undefined = document.nodes[hit]
  if (current && isContainer(current.kind)) return current.id
  while (current && current.parentId !== pageId) {
    const parent: EditNode | undefined = document.nodes[current.parentId]
    if (!parent) break
    if (isContainer(parent.kind)) return parent.id
    current = parent
  }
  return pageId
}

export function moveBy(
  document: EditDocument,
  id: string,
  dx: number,
  dy: number,
  origin?: Bounds
): EditDocument {
  if (document.nodes[id]) return translate(document, id, dx, dy)
  const current = document.overrides[id] ?? origin
  if (!current) return document
  return {
    ...document,
    overrides: {
      ...document.overrides,
      [id]: { ...current, x: current.x + dx, y: current.y + dy }
    }
  }
}

export function resizeBounds(bounds: Bounds, handle: ResizeHandle, dx: number, dy: number): Bounds {
  let { x, y, width, height } = bounds
  const right = x + width
  const bottom = y + height
  if (handle.includes('e')) width += dx
  if (handle.includes('s')) height += dy
  if (handle.includes('w')) {
    x += dx
    width -= dx
  }
  if (handle.includes('n')) {
    y += dy
    height -= dy
  }
  if (width < 1) {
    if (handle.includes('w')) x = right - 1
    width = 1
  }
  if (height < 1) {
    if (handle.includes('n')) y = bottom - 1
    height = 1
  }
  return { x, y, width, height }
}

export function resizeEdit(document: EditDocument, id: string, handle: ResizeHandle, dx: number, dy: number): EditDocument {
  const node = document.nodes[id]
  if (!node) return document
  const nodes = { ...document.nodes, [id]: { ...node, bounds: resizeBounds(node.bounds, handle, dx, dy) } }
  syncTextPaths(nodes)
  return { ...document, nodes }
}

export function scaleNode(document: EditDocument, id: string, factor: number, importedOrigin?: Bounds): EditDocument {
  if (!Number.isFinite(factor) || factor <= 0) return document
  const node = document.nodes[id]
  if (node) {
    const nodes = { ...document.nodes }
    const pivotX = node.bounds.x + node.bounds.width / 2
    const pivotY = node.bounds.y + node.bounds.height / 2
    scaleLocal(nodes, id, pivotX, pivotY, factor, new Set())
    syncTextPaths(nodes)
    return { ...document, nodes }
  }
  if (!importedOrigin) return document
  const current = document.overrides[id] ?? importedOrigin
  const pivotX = current.x + current.width / 2
  const pivotY = current.y + current.height / 2
  return { ...document, overrides: { ...document.overrides, [id]: scaleBox(current, pivotX, pivotY, factor) } }
}

export function resizeImported(
  document: EditDocument,
  id: string,
  origin: Bounds,
  handle: ResizeHandle,
  dx: number,
  dy: number
): EditDocument {
  const current = document.overrides[id] ?? origin
  return {
    ...document,
    overrides: { ...document.overrides, [id]: resizeBounds(current, handle, dx, dy) }
  }
}

export function deleteEdit(document: EditDocument, id: string): EditDocument | null {
  const node = document.nodes[id]
  if (!node) return null
  const nodes = { ...document.nodes }
  removeTree(nodes, id)
  const parent = nodes[node.parentId]
  if (parent && parent.kind !== 'text') {
    nodes[node.parentId] = { ...parent, childIds: parent.childIds.filter((child) => child !== id) }
  }
  const roots = { ...document.roots }
  if (roots[node.parentId]) roots[node.parentId] = roots[node.parentId].filter((child) => child !== id)
  for (const item of Object.values(nodes)) {
    if (item.kind === 'text' && item.pathId && !nodes[item.pathId]) {
      const { pathId: _pathId, ...rest } = item
      nodes[item.id] = rest
    }
  }
  return { ...document, nodes, roots }
}

export function hitTestScene(
  document: EditDocument,
  pageId: string,
  imported: ImportedScene,
  x: number,
  y: number
): string | null {
  const editHit = hitEdit(document, pageId, x, y)
  if (editHit) return editHit
  const nodes: ImportedScene['nodes'] = {}
  for (const [id, node] of Object.entries(imported.nodes)) {
    nodes[id] = {
      childIds: node.childIds,
      bounds: node.bounds ? shiftedBounds(node.bounds, node.bounds, document.overrides[id]) : null
    }
  }
  return hitImported(nodes, imported.rootChildIds, x, y)
}

export function reconcileEdits(document: EditDocument, importedIds: Set<string>): EditDocument {
  const overrides: EditDocument['overrides'] = {}
  const names: EditDocument['names'] = {}
  const content: EditDocument['content'] = {}
  const fontSizes: EditDocument['fontSizes'] = {}
  const fills: EditDocument['fills'] = {}
  for (const [id, bounds] of Object.entries(document.overrides)) {
    if (importedIds.has(id)) overrides[id] = bounds
  }
  for (const [id, name] of Object.entries(document.names)) {
    if (importedIds.has(id)) names[id] = name
  }
  for (const [id, value] of Object.entries(document.content)) {
    if (importedIds.has(id)) content[id] = value
  }
  for (const [id, value] of Object.entries(document.fontSizes)) {
    if (importedIds.has(id)) fontSizes[id] = value
  }
  for (const [id, value] of Object.entries(document.fills)) {
    if (importedIds.has(id)) fills[id] = value
  }
  return { ...document, overrides, names, content, fontSizes, fills }
}

export function parseEditDocument(value: unknown, fileKey: string): { document: EditDocument; corrupt: boolean } {
  const empty = emptyEditDocument(fileKey)
  if (!isRecord(value) || value.fileKey !== fileKey) return { document: empty, corrupt: true }
  const document = readDocument(value, fileKey)
  if (!document) return { document: empty, corrupt: true }
  return { document, corrupt: false }
}

export function setEditProperty(
  document: EditDocument,
  id: string,
  property: EditProperty,
  value: string | number
): EditDocument {
  const node = document.nodes[id]
  if (!node) return document
  const next = applyProperty(node, property, value)
  if (!next) return document
  return { ...document, nodes: { ...document.nodes, [id]: next } }
}

export function setImportedBounds(
  document: EditDocument,
  id: string,
  origin: Bounds,
  patch: Partial<Bounds>
): EditDocument {
  const current = { ...(document.overrides[id] ?? origin), ...patch }
  return { ...document, overrides: { ...document.overrides, [id]: normalizeBounds(current) } }
}

export function setImportedName(document: EditDocument, id: string, name: string): EditDocument {
  return { ...document, names: { ...document.names, [id]: name } }
}

export function setImportedContent(document: EditDocument, id: string, content: string): EditDocument {
  return { ...document, content: { ...document.content, [id]: content } }
}

export function setImportedFontSize(document: EditDocument, id: string, fontSize: number): EditDocument {
  if (!Number.isFinite(fontSize)) return document
  return { ...document, fontSizes: { ...document.fontSizes, [id]: Math.max(1, fontSize) } }
}

export function setImportedFill(document: EditDocument, id: string, fill: string): EditDocument {
  if (!/^#[0-9a-fA-F]{6}$/.test(fill)) return document
  return { ...document, fills: { ...document.fills, [id]: fill.toLowerCase() } }
}

export function moveWithDescendants(
  document: EditDocument,
  id: string,
  dx: number,
  dy: number,
  boundsFor: (id: string) => Bounds | null,
  childIdsFor: (id: string) => string[]
): EditDocument {
  if (document.nodes[id]) return moveBy(document, id, dx, dy)
  let next = document
  const visit = (nodeId: string): void => {
    const bounds = boundsFor(nodeId)
    if (bounds) next = moveBy(next, nodeId, dx, dy, bounds)
    for (const child of childIdsFor(nodeId)) visit(child)
  }
  visit(id)
  return next
}

export function boundsFromDrag(x0: number, y0: number, x1: number, y1: number): Bounds {
  return normalizeBounds({
    x: Math.min(x0, x1),
    y: Math.min(y0, y1),
    width: Math.abs(x1 - x0),
    height: Math.abs(y1 - y0)
  })
}

export function historyOf(document: EditDocument): EditHistory {
  return { past: [], present: document, future: [] }
}

export function commitEdit(history: EditHistory, next: EditDocument): EditHistory {
  if (JSON.stringify(history.present) === JSON.stringify(next)) return history
  return { past: [...history.past, history.present], present: next, future: [] }
}

export function undoEdit(history: EditHistory): EditHistory {
  const previous = history.past.at(-1)
  if (!previous) return history
  return { past: history.past.slice(0, -1), present: previous, future: [history.present, ...history.future] }
}

export function redoEdit(history: EditHistory): EditHistory {
  const next = history.future[0]
  if (!next) return history
  return { past: [...history.past, history.present], present: next, future: history.future.slice(1) }
}

function nodeOf(id: string, kind: EditNode['kind'], parentId: string, bounds: Bounds, input: CreateNodeInput): EditNode {
  if (kind === 'text') {
    return {
      id,
      kind,
      name: 'Text',
      parentId,
      bounds,
      fill: '#000000',
      content: 'Text',
      fontSize: 16,
      ...(input.pathId ? { pathId: input.pathId } : {})
    }
  }
  if (kind === 'image' || kind === 'video') {
    return { id, kind, name: NAME[kind], parentId, childIds: [], bounds, fill: FILL[kind], src: input.src ?? '' }
  }
  const shape: EditShape = {
    id,
    kind,
    name: NAME[kind],
    parentId,
    childIds: [],
    bounds,
    fill: FILL[kind]
  }
  if (kind === 'line' || kind === 'arrow') shape.flow = input.flow ?? 'se'
  return shape
}

function scaleLocal(
  nodes: Record<string, EditNode>,
  id: string,
  pivotX: number,
  pivotY: number,
  factor: number,
  seen: Set<string>
): void {
  if (seen.has(id)) return
  const node = nodes[id]
  if (!node) return
  seen.add(id)
  const bounds = scaleBox(node.bounds, pivotX, pivotY, factor)
  if (node.kind === 'text') {
    nodes[id] = { ...node, bounds, fontSize: Math.max(1, node.fontSize * factor) }
    if (node.pathId) scaleLocal(nodes, node.pathId, pivotX, pivotY, factor, seen)
    return
  }
  nodes[id] = { ...node, bounds }
  for (const child of node.childIds) scaleLocal(nodes, child, pivotX, pivotY, factor, seen)
  for (const other of Object.values(nodes)) {
    if (other.kind === 'text' && other.pathId === id) scaleLocal(nodes, other.id, pivotX, pivotY, factor, seen)
  }
}

function scaleBox(bounds: Bounds, pivotX: number, pivotY: number, factor: number): Bounds {
  const centerX = bounds.x + bounds.width / 2
  const centerY = bounds.y + bounds.height / 2
  const width = Math.max(1, bounds.width * factor)
  const height = Math.max(1, bounds.height * factor)
  const nextX = pivotX + (centerX - pivotX) * factor
  const nextY = pivotY + (centerY - pivotY) * factor
  return { x: nextX - width / 2, y: nextY - height / 2, width, height }
}

function syncTextPaths(nodes: Record<string, EditNode>): void {
  for (const node of Object.values(nodes)) {
    if (node.kind !== 'text' || !node.pathId) continue
    const path = nodes[node.pathId]
    if (!path || path.kind === 'text' || path.kind === 'image' || path.kind === 'video') continue
    nodes[node.id] = { ...node, bounds: { ...path.bounds } }
  }
}

function nextId(document: EditDocument): string {
  let index = Object.keys(document.nodes).length + 1
  while (document.nodes[`local:${index}`]) index += 1
  return `local:${index}`
}

function translate(document: EditDocument, id: string, dx: number, dy: number): EditDocument {
  const nodes = { ...document.nodes }
  shift(nodes, id, dx, dy)
  return { ...document, nodes }
}

function shift(nodes: Record<string, EditNode>, id: string, dx: number, dy: number, seen = new Set<string>()): void {
  if (seen.has(id)) return
  const node = nodes[id]
  if (!node) return
  seen.add(id)
  const moved = { ...node, bounds: { ...node.bounds, x: node.bounds.x + dx, y: node.bounds.y + dy } }
  nodes[id] = moved
  if (moved.kind !== 'text') {
    for (const child of moved.childIds) shift(nodes, child, dx, dy, seen)
  }
  if (moved.kind === 'text' && moved.pathId) shift(nodes, moved.pathId, dx, dy, seen)
  for (const other of Object.values(nodes)) {
    if (other.kind === 'text' && other.pathId === id) shift(nodes, other.id, dx, dy, seen)
  }
}

function removeTree(nodes: Record<string, EditNode>, id: string): void {
  const node = nodes[id]
  if (!node) return
  if (node.kind !== 'text') {
    for (const child of node.childIds) removeTree(nodes, child)
  }
  delete nodes[id]
}

function hitEdit(document: EditDocument, pageId: string, x: number, y: number): string | null {
  const roots = document.roots[pageId] ?? []
  for (let index = roots.length - 1; index >= 0; index -= 1) {
    const hit = hitEditNode(document, roots[index]!, x, y)
    if (hit) return hit
  }
  return null
}

function hitEditNode(document: EditDocument, id: string, x: number, y: number): string | null {
  const node = document.nodes[id]
  if (!node) return null
  if (node.kind !== 'text') {
    for (let index = node.childIds.length - 1; index >= 0; index -= 1) {
      const hit = hitEditNode(document, node.childIds[index]!, x, y)
      if (hit) return hit
    }
  }
  if (contains(node.bounds, x, y)) return id
  return null
}

function hitImported(
  nodes: ImportedScene['nodes'],
  rootChildIds: string[],
  x: number,
  y: number
): string | null {
  for (let index = rootChildIds.length - 1; index >= 0; index -= 1) {
    const hit = hitImportedNode(nodes, rootChildIds[index]!, x, y)
    if (hit) return hit
  }
  return null
}

function hitImportedNode(nodes: ImportedScene['nodes'], id: string, x: number, y: number): string | null {
  const node = nodes[id]
  if (!node) return null
  for (let index = node.childIds.length - 1; index >= 0; index -= 1) {
    const hit = hitImportedNode(nodes, node.childIds[index]!, x, y)
    if (hit) return hit
  }
  if (node.bounds && contains(node.bounds, x, y)) return id
  return null
}

function contains(bounds: Bounds, x: number, y: number): boolean {
  return x >= bounds.x && y >= bounds.y && x <= bounds.x + bounds.width && y <= bounds.y + bounds.height
}

function applyProperty(node: EditNode, property: EditProperty, value: string | number): EditNode | null {
  if (property === 'name' && typeof value === 'string') return { ...node, name: value }
  if (property === 'fill' && typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) {
    return { ...node, fill: value.toLowerCase() }
  }
  if ((property === 'x' || property === 'y' || property === 'width' || property === 'height') && typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    const bounds = { ...node.bounds, [property]: property === 'width' || property === 'height' ? Math.max(1, value) : value }
    return { ...node, bounds }
  }
  if (node.kind !== 'text') return null
  if (property === 'content' && typeof value === 'string') return { ...node, content: value }
  if (property === 'fontSize' && typeof value === 'number' && Number.isFinite(value)) {
    return { ...node, fontSize: Math.max(1, value) }
  }
  return null
}

function normalizeBounds(bounds: Bounds): Bounds {
  return {
    x: bounds.x,
    y: bounds.y,
    width: Math.max(1, bounds.width),
    height: Math.max(1, bounds.height)
  }
}

function readDocument(value: Record<string, unknown>, fileKey: string): EditDocument | null {
  if (!isRecord(value.overrides) || !isRecord(value.names) || !isRecord(value.nodes) || !isRecord(value.roots)) {
    return null
  }
  const overrides: EditDocument['overrides'] = {}
  for (const [id, bounds] of Object.entries(value.overrides)) {
    const parsed = readBounds(bounds)
    if (!parsed) return null
    overrides[id] = parsed
  }
  const names: EditDocument['names'] = {}
  for (const [id, name] of Object.entries(value.names)) {
    if (typeof name !== 'string') return null
    names[id] = name
  }
  const content = readStringMap(value.content)
  const fontSizes = readNumberMap(value.fontSizes)
  const fills = readStringMap(value.fills)
  if (!content || !fontSizes || !fills) return null
  const nodes: EditDocument['nodes'] = {}
  for (const [id, node] of Object.entries(value.nodes)) {
    const parsed = readNode(id, node)
    if (!parsed) return null
    nodes[id] = parsed
  }
  const roots: EditDocument['roots'] = {}
  for (const [pageId, ids] of Object.entries(value.roots)) {
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string' && nodes[id])) return null
    roots[pageId] = ids
  }
  for (const node of Object.values(nodes)) {
    if (node.kind !== 'text') {
      if (!node.childIds.every((id) => nodes[id]?.parentId === node.id)) return null
    }
    const listed = roots[node.parentId]?.includes(node.id) || isContainer(nodes[node.parentId]?.kind ?? 'text')
    if (!listed) return null
  }
  return { fileKey, overrides, names, content, fontSizes, fills, nodes, roots }
}

function readNode(id: string, value: unknown): EditNode | null {
  if (!isRecord(value) || value.id !== id || typeof value.name !== 'string' || typeof value.parentId !== 'string') {
    return null
  }
  const bounds = readBounds(value.bounds)
  if (!bounds || typeof value.fill !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value.fill)) return null
  if (value.kind === 'text') {
    if (typeof value.content !== 'string' || typeof value.fontSize !== 'number' || value.fontSize < 1) return null
    if (value.pathId !== undefined && (typeof value.pathId !== 'string' || value.pathId.length === 0)) return null
    return {
      id,
      kind: 'text',
      name: value.name,
      parentId: value.parentId,
      bounds,
      fill: value.fill,
      content: value.content,
      fontSize: value.fontSize,
      ...(typeof value.pathId === 'string' ? { pathId: value.pathId } : {})
    }
  }
  if (value.kind === 'image' || value.kind === 'video') {
    if (typeof value.src !== 'string' || !value.src.startsWith(value.kind === 'image' ? 'data:image/' : 'data:video/')) return null
    if (!Array.isArray(value.childIds)) return null
    return {
      id,
      kind: value.kind,
      name: value.name,
      parentId: value.parentId,
      childIds: [],
      bounds,
      fill: value.fill,
      src: value.src
    }
  }
  if (!SHAPE_KINDS.has(value.kind as EditNode['kind'])) return null
  if (!Array.isArray(value.childIds) || !value.childIds.every((child) => typeof child === 'string')) return null
  const kind = value.kind as EditShape['kind']
  const shape: EditShape = {
    id,
    kind,
    name: value.name,
    parentId: value.parentId,
    childIds: value.childIds,
    bounds,
    fill: value.fill
  }
  if (kind === 'line' || kind === 'arrow') {
    shape.flow = value.flow === 'sw' || value.flow === 'ne' || value.flow === 'nw' || value.flow === 'se' ? value.flow : 'se'
  }
  return shape
}

function readBounds(value: unknown): Bounds | null {
  if (!isRecord(value)) return null
  const { x, y, width, height } = value
  if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number') return null
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) return null
  if (width < 1 || height < 1) return null
  return { x, y, width, height }
}

function readStringMap(value: unknown): Record<string, string> | null {
  if (value === undefined) return {}
  if (!isRecord(value)) return null
  const map: Record<string, string> = {}
  for (const [id, item] of Object.entries(value)) {
    if (typeof item !== 'string') return null
    map[id] = item
  }
  return map
}

function readNumberMap(value: unknown): Record<string, number> | null {
  if (value === undefined) return {}
  if (!isRecord(value)) return null
  const map: Record<string, number> = {}
  for (const [id, item] of Object.entries(value)) {
    if (typeof item !== 'number' || !Number.isFinite(item) || item < 1) return null
    map[id] = item
  }
  return map
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
