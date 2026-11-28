import type { Bounds, DesignFile, DesignNode } from '../../design.js'

const GENERIC_NAME = /^(rectangle|frame|group|ellipse|line|vector|image)\s+\d+$/i
const STATE_WORDS = new Set(['error', 'empty', 'loading', 'success', 'default'])

export interface ControlCard {
  id: string
  name: string
  type: string
  text: string | null
  childText: string
  variants: string[]
  componentName: string | null
  parentId: string | null
  ancestorNames: string[]
  siblingIds: string[]
  generic: boolean
  bounds: Bounds | null
}

export function controlCards(file: DesignFile, rootIds: string[]): ControlCard[] {
  const cards: ControlCard[] = []
  const seen = new Set<string>()
  const visit = (id: string, ancestors: string[], root: DesignNode | undefined) => {
    if (seen.has(id)) return
    const node = file.nodes[id]
    if (!node) return
    seen.add(id)
    cards.push(cardFor(file, node, ancestors, root))
    for (const child of node.childIds) visit(child, [...ancestors, node.name], root)
  }
  for (const id of rootIds) visit(id, [], file.nodes[id])
  return cards
}

export function pageFrames(file: DesignFile, pageId: string): DesignNode[] {
  const page = file.pages.find((item) => item.id === pageId)
  if (!page) return []
  return page.childIds.flatMap((id) => {
    const node = file.nodes[id]
    return node ? [node] : []
  })
}

export function stemName(name: string): string {
  const parts = nameParts(name)
  while (parts.length > 1 && STATE_WORDS.has(parts[parts.length - 1] ?? '')) parts.pop()
  return parts.join(' ')
}

export function roleWord(name: string): string | null {
  const parts = nameParts(name)
  const last = parts[parts.length - 1]
  return last && STATE_WORDS.has(last) ? last : null
}

export function isGenericName(name: string): boolean {
  return GENERIC_NAME.test(name.trim())
}

function cardFor(file: DesignFile, node: DesignNode, ancestorNames: string[], root: DesignNode | undefined): ControlCard {
  const parent = node.parentId ? file.nodes[node.parentId] : undefined
  return {
    id: node.id,
    name: node.name,
    type: node.type,
    text: node.text,
    childText: node.childIds.map((id) => file.nodes[id]?.text?.trim() ?? '').filter(Boolean).join(' '),
    variants: node.inspect?.variants.map((variant) => variant.value).filter(Boolean) ?? [],
    componentName: node.inspect?.componentName ?? null,
    parentId: node.parentId,
    ancestorNames,
    siblingIds: (parent?.childIds ?? []).filter((id) => id !== node.id),
    generic: isGenericName(node.name),
    bounds: relativeBounds(node, root)
  }
}

function relativeBounds(node: DesignNode, root: DesignNode | undefined): Bounds | null {
  if (!node.bounds) return null
  if (!root?.bounds || root.id === node.id) return node.bounds
  return {
    x: node.bounds.x - root.bounds.x,
    y: node.bounds.y - root.bounds.y,
    width: node.bounds.width,
    height: node.bounds.height
  }
}

function nameParts(name: string): string[] {
  return name
    .split(/[/|\-\s]+/)
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean)
}
