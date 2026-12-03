import type { DesignEffect, DesignNode, FileStyle } from '../design.js'

export interface ContractBox {
  nodeId: string
  name: string
  x: number
  y: number
  width: number
  height: number
}

export interface ContractType {
  fontFamily: string | null
  fontSize: number | null
  fontWeight: number | null
  lineHeight: number | null
  letterSpacing: number | null
}

export interface ContractLayout {
  direction: 'horizontal' | 'vertical'
  gap: number
  paddingTop: number
  paddingRight: number
  paddingBottom: number
  paddingLeft: number
  primaryAlign: string
  counterAlign: string
}

export interface ContractNode {
  nodeId: string
  name: string
  parentId?: string | null
  childIds?: string[]
  text?: string | null
  className: string
  kind: 'frame' | 'section' | 'text' | 'component' | 'image'
  box: ContractBox
  fill: string | null
  typeStyle: ContractType | null
  layout: ContractLayout | null
  componentName: string | null
  variants: { name: string; value: string }[]
  asset: { kind: 'image' | 'svg'; width: number; height: number } | null
  positioned: boolean
  radius: number | null
  shadows: string[]
}

export interface DesignContract {
  screenId: string
  frame: { nodeId: string; width: number; height: number; fill: string | null }
  tokens: {
    colors: string[]
    type: ContractType[]
    space: number[]
    radii: number[]
    shadows: string[]
  }
  nodes: ContractNode[]
  sections: ContractNode[]
}

export function compileDesignContract(
  nodes: Record<string, DesignNode> | undefined,
  rootId: string,
  screenId: string,
  styles: FileStyle[] = []
): DesignContract | null {
  const root = rootId ? nodes?.[rootId] : undefined
  const bounds = root?.bounds
  if (!nodes || !root || !bounds || bounds.width <= 0 || bounds.height <= 0) return null
  const collected: ContractNode[] = []
  const visited = new Set<string>()
  const walk = (id: string, inFlow: boolean) => {
    const node = nodes[id]
    if (!node || node.visible === false || !node.bounds || visited.has(id)) return
    visited.add(id)
    collected.push({ ...toNode(node, bounds, id !== rootId && !inFlow), parentId: id === rootId ? null : node.parentId })
    const childrenInFlow = Boolean(node.inspect?.layout)
    for (const child of node.childIds ?? []) walk(child, childrenInFlow)
  }
  walk(rootId, true)
  for (const node of collected) node.childIds = node.childIds?.filter((id) => visited.has(id))
  const childIds = new Set(root.childIds ?? [])
  const sections = collected.filter((node) => childIds.has(node.nodeId))
  return {
    screenId,
    frame: { nodeId: root.id, width: bounds.width, height: bounds.height, fill: root.fill },
    tokens: tokensFrom(collected, styles),
    nodes: collected,
    sections
  }
}

export function contractPrompt(contract: DesignContract, focusClass = '', audience: 'task' | 'agent' = 'task'): string {
  const focus = focusClass ? contract.sections.filter((section) => section.className === focusClass || section.nodeId === focusClass) : []
  const selected = new Set(focus.map((node) => node.nodeId))
  for (const node of contract.nodes) {
    if (node.parentId && selected.has(node.parentId)) selected.add(node.nodeId)
  }
  const listed = focus.length > 0
    ? contract.nodes.filter((node) => node.nodeId === contract.frame.nodeId || selected.has(node.nodeId))
    : contract.nodes
  const roots = new Set(focus.length > 0 ? focus.map((node) => node.nodeId) : listed.map((node) => node.nodeId))
  const shown = audience === 'agent' ? listed.filter((node) => roots.has(node.nodeId) || affectsScreen(node)) : listed
  const lines = [
    `Frame ${contract.frame.width}x${contract.frame.height}${contract.frame.fill ? ` fill ${contract.frame.fill}` : ''}.`,
    `Colors: ${contract.tokens.colors.join(', ') || 'none'}.`,
    `Type sizes: ${contract.tokens.type.map((style) => style.fontSize).filter((size) => size != null).join(', ') || 'none'}.`,
    `Space: ${contract.tokens.space.join(', ') || 'none'}.`,
    `Radii: ${contract.tokens.radii.join(', ') || 'none'}.`,
    `Shadows: ${contract.tokens.shadows.join(', ') || 'none'}.`
  ]
  if (focus.length > 0) lines.push('Implement this section before the later ones. Keep its root layout constraints.')
  else if (contract.sections.length > 1) lines.push('Implement the first section, then the next.')
  for (const node of shown) lines.push(nodeLine(node))
  lines.push('Use the custom properties in src/lib/tokens/tokens.css for color, type, space, radius, and shadow.')
  lines.push('Use flex when the node has auto-layout. Position a node only when the contract says it is positioned.')
  if (audience === 'agent') lines.push('Set position with [data-node="the node id"]. Use the shared class only for the repeated look.')
  lines.push('Coordinates are relative to the frame. Preserve the parent hierarchy and exact text, including repeated labels.')
  lines.push('Put data-node on each contract node, using its node id.')
  return lines.join('\n')
}

function affectsScreen(node: ContractNode): boolean {
  if (node.kind === 'text' || (node.text != null && node.text !== '')) return true
  if (node.layout) return true
  return node.positioned
}

export function contractNodeText(contract: DesignContract, nodeId: string): string | null {
  const node = contract.nodes.find((item) => item.nodeId === nodeId || item.className === nodeId)
  if (!node) return null
  return nodeLine(node)
}

export function contractQuery(contract: DesignContract, parentId = ''): string | null {
  if (!parentId) {
    const sections = contract.sections.length > 0 ? contract.sections : contract.nodes.filter((node) => !node.parentId)
    return contractPrompt({ ...contract, nodes: sections, sections: contract.sections.length > 0 ? contract.sections : sections }, '', 'agent')
  }
  const root = contract.nodes.find((node) => node.nodeId === parentId || node.className === parentId)
  if (!root) return null
  const section = contract.sections.find((node) => node.nodeId === root.nodeId || node.className === parentId)
  if (section) return contractPrompt(contract, parentId, 'agent')
  const selected = new Set<string>([root.nodeId])
  let grew = true
  while (grew) {
    grew = false
    for (const node of contract.nodes) {
      if (node.parentId && selected.has(node.parentId) && !selected.has(node.nodeId)) {
        selected.add(node.nodeId)
        grew = true
      }
    }
  }
  const nodes = contract.nodes.filter((node) => selected.has(node.nodeId))
  return contractPrompt({ ...contract, sections: [root], nodes }, root.nodeId, 'agent')
}

export function sectionClassOf(taskId: string): string {
  const marker = '-section-region-'
  const index = taskId.lastIndexOf(marker)
  if (index < 0) return ''
  return `region-${taskId.slice(index + marker.length)}`
}

function toNode(node: DesignNode, frame: { x: number; y: number }, positioned: boolean): ContractNode {
  const layout = node.inspect?.layout
  const typeStyle = typeOf(node)
  return {
    nodeId: node.id,
    name: node.name,
    parentId: node.parentId,
    childIds: [...node.childIds],
    text: node.text,
    className: className(node.name),
    kind: kindOf(node),
    box: {
      nodeId: node.id,
      name: node.name,
      x: (node.bounds?.x ?? frame.x) - frame.x,
      y: (node.bounds?.y ?? frame.y) - frame.y,
      width: node.bounds?.width ?? 0,
      height: node.bounds?.height ?? 0
    },
    fill: node.fill,
    typeStyle,
    layout: layout
      ? {
        direction: layout.direction,
        gap: layout.gap,
        paddingTop: layout.paddingTop,
        paddingRight: layout.paddingRight,
        paddingBottom: layout.paddingBottom,
        paddingLeft: layout.paddingLeft,
        primaryAlign: layout.primaryAlign,
        counterAlign: layout.counterAlign
      }
      : null,
    componentName: node.inspect?.componentName ?? null,
    variants: node.inspect?.variants ?? [],
    asset: assetOf(node),
    positioned,
    radius: node.cornerRadius,
    shadows: (node.inspect?.effects ?? []).flatMap((effect) => effect.type === 'shadow' ? [shadowValue(effect)].filter((value): value is string => value !== null) : [])
  }
}

function kindOf(node: DesignNode): ContractNode['kind'] {
  if (node.imageRef || node.type === 'IMAGE' || node.svgUrl) return 'image'
  if (node.inspect?.componentName || node.type === 'INSTANCE') return 'component'
  if (node.text) return 'text'
  if ((node.childIds ?? []).length > 0) return 'frame'
  return 'section'
}

function typeOf(node: DesignNode): ContractType | null {
  const inspect = node.inspect
  if (node.fontSize == null && node.fontWeight == null && !inspect?.fontFamily && inspect?.lineHeight == null && inspect?.letterSpacing == null) return null
  return {
    fontFamily: inspect?.fontFamily ?? null,
    fontSize: node.fontSize,
    fontWeight: node.fontWeight,
    lineHeight: inspect?.lineHeight ?? null,
    letterSpacing: inspect?.letterSpacing ?? null
  }
}

function assetOf(node: DesignNode): ContractNode['asset'] {
  if (!node.bounds) return null
  if (node.svgUrl) return { kind: 'svg', width: node.bounds.width, height: node.bounds.height }
  if (node.imageRef || node.type === 'IMAGE') return { kind: 'image', width: node.bounds.width, height: node.bounds.height }
  return null
}

function tokensFrom(nodes: ContractNode[], styles: FileStyle[]): DesignContract['tokens'] {
  const colors = new Set<string>()
  const type = new Map<string, ContractType>()
  const space = new Set<number>()
  const radii = new Set<number>()
  const shadows = new Set<string>()
  for (const node of nodes) {
    if (node.fill) colors.add(node.fill.toLowerCase())
    if (node.typeStyle) type.set(typeKey(node.typeStyle), node.typeStyle)
    if (node.layout) {
      for (const value of [node.layout.gap, node.layout.paddingTop, node.layout.paddingRight, node.layout.paddingBottom, node.layout.paddingLeft]) {
        if (value > 0) space.add(value)
      }
    }
    if (node.radius != null && node.radius > 0) radii.add(node.radius)
    for (const shadow of node.shadows) shadows.add(shadow)
  }
  for (const style of styles) {
    if (style.kind === 'color') {
      for (const paint of style.paints) {
        if (paint.type === 'solid') colors.add(paint.color.toLowerCase())
      }
    }
    if (style.kind === 'text') {
      const face: ContractType = {
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        lineHeight: style.lineHeight,
        letterSpacing: style.letterSpacing
      }
      type.set(typeKey(face), face)
    }
    if (style.kind === 'effect') {
      for (const effect of style.effects) {
        if (effect.type === 'shadow') {
          const value = shadowValue(effect)
          if (value) shadows.add(value)
        }
      }
    }
  }
  return {
    colors: [...colors].sort(),
    type: [...type.values()],
    space: [...space].sort((left, right) => left - right),
    radii: [...radii].sort((left, right) => left - right),
    shadows: [...shadows].sort()
  }
}

function shadowValue(effect: Extract<DesignEffect, { type: 'shadow' }>): string | null {
  if (!effect.color) return null
  return `${effect.offsetX}px ${effect.offsetY}px ${effect.blur}px ${effect.spread}px ${effect.color}`
}

function typeKey(style: ContractType): string {
  return [style.fontFamily ?? '', style.fontSize ?? '', style.fontWeight ?? '', style.lineHeight ?? '', style.letterSpacing ?? ''].join('|')
}

function className(name: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'region'
  return `region-${base}`
}

function nodeLine(node: ContractNode): string {
  const layout = node.layout
    ? ` layout ${node.layout.direction} gap ${node.layout.gap} padding ${node.layout.paddingTop} ${node.layout.paddingRight} ${node.layout.paddingBottom} ${node.layout.paddingLeft} primaryAlign=${node.layout.primaryAlign} counterAlign=${node.layout.counterAlign}`
    : ''
  const placed = node.positioned ? ' positioned' : ''
  const type = node.typeStyle
    ? ` typography ${Object.entries(node.typeStyle).filter(([, value]) => value != null).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(' ')}`
    : ''
  const fill = node.fill ? ` fill ${node.fill}` : ''
  const parent = node.parentId ? ` parent=${JSON.stringify(node.parentId)}` : ''
  const text = node.text != null ? ` text=${JSON.stringify(node.text)}` : ''
  const component = node.componentName ? ` component=${JSON.stringify(node.componentName)} variants=${JSON.stringify(node.variants)}` : ''
  const radius = node.radius != null ? ` radius=${node.radius}` : ''
  return `${node.className} ${node.kind} ${JSON.stringify(node.name)} data-node="${node.nodeId}"${parent} ${node.box.width}x${node.box.height} at ${node.box.x},${node.box.y}${text}${fill}${type}${layout}${component}${radius}${placed}.`
}
