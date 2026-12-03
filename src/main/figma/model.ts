import type {
  Bounds,
  DesignEffect,
  DesignFile,
  DesignNode,
  DesignPaint,
  FileStyle,
  NodeInspect
} from '../../shared/design.js'

export interface FigmaNodeJson {
  id: string
  name: string
  type: string
  children?: FigmaNodeJson[]
  visible?: boolean
  absoluteBoundingBox?: Bounds | null
  absoluteRenderBounds?: Bounds | null
  characters?: string
  style?: {
    fontSize?: number
    fontWeight?: number
    fontFamily?: string
    lineHeightPx?: number
    letterSpacing?: number
    textAlignHorizontal?: string
    textCase?: string
  }
  fills?: unknown
  strokes?: unknown
  strokeWeight?: number
  effects?: unknown
  cornerRadius?: number
  rectangleCornerRadii?: unknown
  opacity?: number
  styles?: { fill?: string; text?: string; effect?: string }
  layoutMode?: string
  itemSpacing?: number
  paddingTop?: number
  paddingRight?: number
  paddingBottom?: number
  paddingLeft?: number
  primaryAxisAlignItems?: string
  counterAxisAlignItems?: string
  layoutSizingHorizontal?: string
  layoutSizingVertical?: string
  componentId?: string
  componentProperties?: Record<string, { type?: string; value?: unknown }>
  componentPropertyDefinitions?: Record<string, { type?: string; defaultValue?: unknown; variantOptions?: string[] }>
  exportSettings?: { format: string; suffix?: string; constraint?: { type: string; value: number } }[]
  transitionNodeID?: string
  transitionDuration?: number
  transitionEasing?: string
  reactions?: unknown[]
}

export interface FigmaFileJson {
  name: string
  version: string
  document: FigmaNodeJson
  styles?: Record<string, unknown>
  components?: Record<string, unknown>
  componentSets?: Record<string, unknown>
}

const MAX_PAINT_EDGE = 4096
export const DESIGN_METADATA_VERSION = 1
const MAX_PAINT_PIXELS = 8_000_000

export function paintTargetIds(file: DesignFile, pageId: string): string[] {
  const page = file.pages.find((item) => item.id === pageId)
  if (!page) return []
  const ids: string[] = []
  for (const id of page.childIds) collectRenderable(file, id, ids)
  return ids
}

export function renderableIds(file: DesignFile, id: string): string[] {
  const ids: string[] = []
  collectRenderable(file, id, ids)
  return ids
}

export function fallbackPaintTargetIds(file: DesignFile, failedIds: string[]): { targets: string[]; expandedIds: string[] } {
  const targets: string[] = []
  const expandedIds: string[] = []
  for (const id of failedIds) {
    const node = file.nodes[id]
    if (!node || node.childIds.length === 0) continue
    const before = targets.length
    for (const child of node.childIds) collectRenderable(file, child, targets)
    if (targets.length > before) expandedIds.push(id)
  }
  return { targets, expandedIds }
}

function collectRenderable(file: DesignFile, id: string, targets: string[]): void {
  const node = file.nodes[id]
  if (!node || !node.visible) return
  const bounds = node.renderBounds
  if (bounds && !isTooLarge(bounds)) {
    targets.push(id)
    return
  }
  if (node.childIds.length === 0) {
    if (bounds) targets.push(id)
    return
  }
  const before = targets.length
  for (const child of node.childIds) collectRenderable(file, child, targets)
  if (targets.length === before && bounds) targets.push(id)
}

function isTooLarge(bounds: Bounds): boolean {
  return bounds.width > MAX_PAINT_EDGE || bounds.height > MAX_PAINT_EDGE || bounds.width * bounds.height > MAX_PAINT_PIXELS
}

export function buildDesignFile(file: FigmaFileJson, fileKey: string): DesignFile {
  const design: DesignFile = {
    name: file.name,
    fileKey,
    version: file.version,
    pages: [],
    nodes: {},
    warnings: [],
    styles: [],
    metadataVersion: DESIGN_METADATA_VERSION
  }
  const raw: FigmaNodeJson[] = []

  walk(file.document, null, design, raw)
  const styleNames = styleNameMap(file.styles)
  design.styles = collectStyles(file.styles, raw)
  for (const node of raw) {
    const designNode = design.nodes[node.id]
    if (!designNode) continue
    designNode.inspect = inspectOf(node, styleNames, file, design)
  }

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

function walk(node: FigmaNodeJson, parentId: string | null, design: DesignFile, raw: FigmaNodeJson[]): void {
  raw.push(node)
  const childIds = (node.children ?? []).map((child) => child.id)
  for (const child of node.children ?? []) {
    walk(child, node.id, design, raw)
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
    svgUrl: null,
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

function styleNameMap(styles: Record<string, unknown> | undefined): Map<string, string> {
  const names = new Map<string, string>()
  if (!styles) return names
  for (const [id, raw] of Object.entries(styles)) {
    if (isRecord(raw) && typeof raw.name === 'string') names.set(id, raw.name)
  }
  return names
}

export function fileStylesFromSources(styles: Record<string, unknown> | undefined, nodes: FigmaNodeJson[]): FileStyle[] {
  return collectStyles(styles, nodes)
}

function collectStyles(styles: Record<string, unknown> | undefined, nodes: FigmaNodeJson[]): FileStyle[] {
  if (!styles) return []
  const list: FileStyle[] = []
  for (const [id, raw] of Object.entries(styles)) {
    if (!isRecord(raw) || typeof raw.name !== 'string') continue
    if (raw.styleType === 'FILL') {
      list.push({ id, name: raw.name, kind: 'color', paints: paintsOf(nodeWith(nodes, 'fill', id)?.fills) })
    } else if (raw.styleType === 'TEXT') {
      const style = nodeWith(nodes, 'text', id, 'TEXT')?.style
      list.push({
        id,
        name: raw.name,
        kind: 'text',
        fontFamily: textOf(style?.fontFamily),
        fontSize: numberOf(style?.fontSize),
        fontWeight: numberOf(style?.fontWeight),
        lineHeight: numberOf(style?.lineHeightPx),
        letterSpacing: numberOf(style?.letterSpacing)
      })
    } else if (raw.styleType === 'EFFECT') {
      list.push({ id, name: raw.name, kind: 'effect', effects: effectsOf(nodeWith(nodes, 'effect', id)?.effects) })
    }
  }
  return list
}

function nodeWith(nodes: FigmaNodeJson[], slot: 'fill' | 'text' | 'effect', styleId: string, type?: string): FigmaNodeJson | undefined {
  const matches = nodes.filter((node) => node.id === styleId || node.styles?.[slot] === styleId)
  return matches.find((node) => node.type === type) ?? matches.find((node) => node.id === styleId) ?? matches[0]
}

function inspectOf(node: FigmaNodeJson, names: Map<string, string>, file: FigmaFileJson, design: DesignFile): NodeInspect {
  const style = node.style
  const corners = cornersOf(node)
  return {
    fillStyle: names.get(node.styles?.fill ?? '') ?? null,
    textStyle: names.get(node.styles?.text ?? '') ?? null,
    effectStyle: names.get(node.styles?.effect ?? '') ?? null,
    fontFamily: textOf(style?.fontFamily),
    lineHeight: numberOf(style?.lineHeightPx),
    letterSpacing: numberOf(style?.letterSpacing),
    textAlign: textOf(style?.textAlignHorizontal),
    textCase: textOf(style?.textCase),
    fills: paintsOf(node.fills),
    stroke: strokeOf(node),
    effects: effectsOf(node.effects),
    corners,
    layout: layoutOf(node),
    componentName: node.type === 'INSTANCE' ? node.name : null,
    variants: variantsOf(node.componentProperties),
    ...componentMetadata(node, file, design),
    ...(node.exportSettings ? { exportSettings: structuredClone(node.exportSettings).map((setting) => ({ ...setting, suffix: setting.suffix ?? '' })) } : {}),
    ...(node.transitionNodeID !== undefined || node.reactions !== undefined ? { prototype: {
      ...(node.transitionNodeID !== undefined ? { transitionNodeId: node.transitionNodeID } : {}),
      ...(node.transitionDuration !== undefined ? { transitionDuration: node.transitionDuration } : {}),
      ...(node.transitionEasing !== undefined ? { transitionEasing: node.transitionEasing } : {}),
      ...(node.reactions !== undefined ? { reactions: structuredClone(node.reactions) } : {})
    } } : {})
  }
}

function componentMetadata(node: FigmaNodeJson, file: FigmaFileJson, design: DesignFile): Pick<NodeInspect, 'component'> {
  if (!['INSTANCE', 'COMPONENT', 'COMPONENT_SET'].includes(node.type)) return {}
  const id = node.componentId ?? (node.type === 'INSTANCE' ? null : node.id)
  const raw = id ? file.components?.[id] ?? file.componentSets?.[id] : undefined
  const metadata = isRecord(raw) ? raw : {}
  const parentId = design.nodes[node.id]?.parentId
  const parentSet = parentId && design.nodes[parentId]?.type === 'COMPONENT_SET' ? parentId : null
  return { component: {
    id,
    key: textOf(metadata.key),
    setId: textOf(metadata.componentSetId) ?? parentSet,
    remote: typeof metadata.remote === 'boolean' ? metadata.remote : null,
    properties: Object.entries(node.componentProperties ?? {}).map(([name, property]) => ({ name, type: property.type ?? null, value: structuredClone(property.value) })),
    definitions: node.componentPropertyDefinitions ? Object.entries(node.componentPropertyDefinitions).map(([name, definition]) => ({ name, type: definition.type ?? null, ...(definition.defaultValue !== undefined ? { defaultValue: structuredClone(definition.defaultValue) } : {}), ...(definition.variantOptions ? { variantOptions: [...definition.variantOptions] } : {}) })) : null
  } }
}

function paintsOf(value: unknown): DesignPaint[] {
  if (!Array.isArray(value)) return []
  const paints: DesignPaint[] = []
  for (const fill of value) {
    if (!isRecord(fill) || fill.visible === false) continue
    if (fill.type === 'SOLID' && isRecord(fill.color)) {
      const color = colorOf(fill.color)
      if (color) paints.push({ type: 'solid', color })
    } else if (typeof fill.type === 'string' && fill.type.startsWith('GRADIENT_') && Array.isArray(fill.gradientStops)) {
      const stops: { color: string; position: number }[] = []
      for (const stop of fill.gradientStops) {
        if (!isRecord(stop) || !isRecord(stop.color) || typeof stop.position !== 'number') continue
        const color = colorOf(stop.color)
        if (color) stops.push({ color, position: stop.position })
      }
      if (stops.length > 0) paints.push({ type: 'gradient', stops })
    } else if (fill.type === 'IMAGE') {
      paints.push({ type: 'image' })
    }
  }
  return paints
}

function effectsOf(value: unknown): DesignEffect[] {
  if (!Array.isArray(value)) return []
  const effects: DesignEffect[] = []
  for (const effect of value) {
    if (!isRecord(effect) || effect.visible === false) continue
    if (effect.type === 'DROP_SHADOW' || effect.type === 'INNER_SHADOW') {
      const offset = isRecord(effect.offset) ? effect.offset : {}
      effects.push({
        type: 'shadow',
        color: isRecord(effect.color) ? colorOf(effect.color) : null,
        offsetX: numberOf(offset.x) ?? 0,
        offsetY: numberOf(offset.y) ?? 0,
        blur: numberOf(effect.radius) ?? 0,
        spread: numberOf(effect.spread) ?? 0
      })
    } else if (effect.type === 'LAYER_BLUR' || effect.type === 'BACKGROUND_BLUR') {
      const blur = numberOf(effect.radius)
      if (blur !== null) effects.push({ type: 'blur', blur })
    }
  }
  return effects
}

function strokeOf(node: FigmaNodeJson): NodeInspect['stroke'] {
  const paints = paintsOf(node.strokes)
  const solid = paints.find((paint) => paint.type === 'solid')
  const weight = numberOf(node.strokeWeight)
  if (!solid && weight === null) return null
  return { color: solid && solid.type === 'solid' ? solid.color : null, weight }
}

function cornersOf(node: FigmaNodeJson): NodeInspect['corners'] {
  if (Array.isArray(node.rectangleCornerRadii) && node.rectangleCornerRadii.length === 4) {
    const radii = node.rectangleCornerRadii.map((value) => numberOf(value))
    if (radii.every((value) => value !== null)) return radii as [number, number, number, number]
  }
  const radius = numberOf(node.cornerRadius)
  if (radius === null || radius <= 0) return null
  return [radius, radius, radius, radius]
}

function layoutOf(node: FigmaNodeJson): NodeInspect['layout'] {
  if (node.layoutMode !== 'HORIZONTAL' && node.layoutMode !== 'VERTICAL') return null
  return {
    direction: node.layoutMode === 'HORIZONTAL' ? 'horizontal' : 'vertical',
    gap: numberOf(node.itemSpacing) ?? 0,
    paddingTop: numberOf(node.paddingTop) ?? 0,
    paddingRight: numberOf(node.paddingRight) ?? 0,
    paddingBottom: numberOf(node.paddingBottom) ?? 0,
    paddingLeft: numberOf(node.paddingLeft) ?? 0,
    primaryAlign: textOf(node.primaryAxisAlignItems) ?? 'MIN',
    counterAlign: textOf(node.counterAxisAlignItems) ?? 'MIN',
    horizontal: textOf(node.layoutSizingHorizontal),
    vertical: textOf(node.layoutSizingVertical)
  }
}

function variantsOf(value: FigmaNodeJson['componentProperties']): { name: string; value: string }[] {
  if (!value) return []
  const variants: { name: string; value: string }[] = []
  for (const [name, property] of Object.entries(value)) {
    const raw = property?.value
    if (typeof raw === 'string' || typeof raw === 'boolean') variants.push({ name, value: String(raw) })
  }
  return variants
}

function colorOf(value: Record<string, unknown>): string | null {
  const { r, g, b } = value
  if (typeof r !== 'number' || typeof g !== 'number' || typeof b !== 'number') return null
  return hex(r, g, b)
}

function numberOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}
