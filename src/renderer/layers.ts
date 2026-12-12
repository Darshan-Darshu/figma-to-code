import type { DesignFile, DesignNode } from '../shared/design.js'
import type { EditDocument, EditNode } from '../shared/edit.js'

const expanded = new Set<string>()

export function resetLayerState(): void {
  expanded.clear()
}

export function expandLayerAncestors(nodes: Record<string, DesignNode>, nodeId: string): boolean {
  let changed = false
  const seen = new Set<string>()
  let current: string | null = nodes[nodeId]?.parentId ?? null
  while (current && !seen.has(current)) {
    seen.add(current)
    if (!expanded.has(current)) {
      expanded.add(current)
      changed = true
    }
    current = nodes[current]?.parentId ?? null
  }
  return changed
}

export function renderLayerTree(
  list: HTMLElement,
  file: DesignFile,
  pageId: string,
  selectedId: string | null,
  onSelect: (id: string) => void,
  edits: EditDocument,
  annotated: ReadonlySet<string>
): void {
  list.replaceChildren()
  const page = file.pages.find((item) => item.id === pageId)
  if (!page) return

  const tree = document.createElement('ul')
  tree.className = 'layer-tree'
  const refresh = (): void => {
    const current = list.querySelector<HTMLElement>('.layer-row.is-selected')
    renderLayerTree(list, file, pageId, current?.dataset.nodeId ?? selectedId, onSelect, edits, annotated)
  }
  const roots = edits.roots[pageId] ?? []
  for (let index = roots.length - 1; index >= 0; index -= 1) {
    const row = renderEditNode(edits, roots[index]!, 0, selectedId, onSelect, refresh, annotated)
    if (row) tree.append(row)
  }
  for (let index = page.childIds.length - 1; index >= 0; index -= 1) {
    const id = page.childIds[index]!
    const row = renderNode(file.nodes, id, 0, selectedId, onSelect, refresh, edits.names, annotated)
    if (row) tree.append(row)
  }
  list.append(tree)
  if (selectedId) markSelected(list, selectedId)
}

function renderEditNode(
  edits: EditDocument,
  id: string,
  depth: number,
  selectedId: string | null,
  onSelect: (id: string) => void,
  rerender: () => void,
  annotated: ReadonlySet<string>
): HTMLLIElement | null {
  const node = edits.nodes[id]
  if (!node) return null
  const childIds = node.kind === 'text' ? [] : node.childIds
  return renderRow(
    id,
    depth,
    node.name || node.kind,
    editType(node),
    childIds,
    selectedId,
    onSelect,
    rerender,
    (childId, childDepth) => renderEditNode(edits, childId, childDepth, selectedId, onSelect, rerender, annotated),
    annotated.has(id)
  )
}

function renderNode(
  nodes: Record<string, DesignNode>,
  id: string,
  depth: number,
  selectedId: string | null,
  onSelect: (id: string) => void,
  rerender: () => void,
  names: EditDocument['names'],
  annotated: ReadonlySet<string>
): HTMLLIElement | null {
  const node = nodes[id]
  if (!node) return null

  return renderRow(
    id,
    depth,
    names[id] || node.name || node.type,
    node.type,
    node.childIds,
    selectedId,
    onSelect,
    rerender,
    (childId, childDepth) => renderNode(nodes, childId, childDepth, selectedId, onSelect, rerender, names, annotated),
    annotated.has(id)
  )
}

function renderRow(
  id: string,
  depth: number,
  label: string,
  type: string,
  childIds: string[],
  selectedId: string | null,
  onSelect: (id: string) => void,
  rerender: () => void,
  renderChild: (id: string, depth: number) => HTMLLIElement | null,
  annotated: boolean
): HTMLLIElement {
  const item = document.createElement('li')
  const hasChildren = childIds.length > 0
  const isCollapsed = !expanded.has(id)

  const row = document.createElement('div')
  row.className = 'layer-row'
  row.dataset.nodeId = id
  row.style.paddingLeft = `${8 + depth * 16}px`
  row.classList.toggle('is-selected', id === selectedId)
  row.addEventListener('click', (event) => {
    const target = event.target
    if (!(target instanceof Element)) return
    if (target.closest('.chevron, .layer-actions')) return
    onSelect(id)
  })

  const chevron = document.createElement('button')
  chevron.type = 'button'
  chevron.className = 'chevron'
  chevron.setAttribute('aria-label', isCollapsed ? 'Expand' : 'Collapse')
  chevron.setAttribute('aria-expanded', String(hasChildren && !isCollapsed))
  if (!hasChildren) chevron.classList.add('is-empty')
  chevron.append(chevronIcon(hasChildren && !isCollapsed))
  chevron.addEventListener('click', () => {
    if (!hasChildren) return
    if (expanded.has(id)) expanded.delete(id)
    else expanded.add(id)
    rerender()
  })

  const icon = document.createElement('span')
  icon.className = 'layer-icon'
  icon.append(typeIcon(type))

  const name = document.createElement('span')
  name.className = 'layer-name'
  name.textContent = label

  const actions = document.createElement('span')
  actions.className = 'layer-actions'
  actions.append(actionIcon('lock'), actionIcon('eye'))

  if (annotated) {
    const mark = document.createElement('span')
    mark.className = 'layer-mark'
    mark.title = 'Annotated'
    row.append(chevron, icon, mark, name, actions)
  } else {
    row.append(chevron, icon, name, actions)
  }
  item.append(row)

  if (hasChildren && !isCollapsed) {
    const children = document.createElement('ul')
    for (let index = childIds.length - 1; index >= 0; index -= 1) {
      const child = renderChild(childIds[index]!, depth + 1)
      if (child) children.append(child)
    }
    item.append(children)
  }

  return item
}

function editType(node: EditNode): string {
  if (node.kind === 'text') return node.pathId ? 'TEXT_PATH' : 'TEXT'
  if (node.kind === 'rectangle') return 'RECTANGLE'
  if (node.kind === 'ellipse') return 'ELLIPSE'
  if (node.kind === 'line' || node.kind === 'arrow') return 'LINE'
  if (node.kind === 'star') return 'STAR'
  if (node.kind === 'polygon') return 'REGULAR_POLYGON'
  if (node.kind === 'slice') return 'SLICE'
  if (node.kind === 'section') return 'SECTION'
  if (node.kind === 'image' || node.kind === 'video') return 'IMAGE'
  return 'FRAME'
}

export function markSelected(list: HTMLElement, id: string | null): void {
  for (const row of list.querySelectorAll<HTMLElement>('.layer-row')) {
    row.classList.toggle('is-selected', row.dataset.nodeId === id)
  }
  if (!id) return
  const selected = list.querySelector(`.layer-row[data-node-id="${CSS.escape(id)}"]`)
  if (selected instanceof HTMLElement) selected.scrollIntoView({ block: 'nearest' })
}

function chevronIcon(expanded: boolean): SVGSVGElement {
  const svg = svgEl()
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', expanded ? 'M4.2 6.2 L8 10.2 L11.8 6.2' : 'M6.2 4.2 L10.2 8 L6.2 11.8')
  path.setAttribute('fill', 'none')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', '1.4')
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('stroke-linejoin', 'round')
  svg.append(path)
  return svg
}

function actionIcon(kind: 'lock' | 'eye'): SVGSVGElement {
  const svg = svgEl()
  svg.classList.add('action-icon')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('fill', 'none')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', '1.2')
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('stroke-linejoin', 'round')
  path.setAttribute(
    'd',
    kind === 'eye'
      ? 'M2.5 8s2.2-3.2 5.5-3.2S13.5 8 13.5 8 11.3 11.2 8 11.2 2.5 8 2.5 8z M8 9.4a1.4 1.4 0 1 0 0-2.8 1.4 1.4 0 0 0 0 2.8z'
      : 'M5 7.2V5.6a3 3 0 0 1 6 0V7.2 M4 7.2h8v5.2H4z'
  )
  svg.append(path)
  return svg
}

function typeIcon(type: string): SVGSVGElement {
  const svg = svgEl()
  const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  shape.setAttribute('fill', 'none')
  shape.setAttribute('stroke', 'currentColor')
  shape.setAttribute('stroke-width', '1.2')
  shape.setAttribute('stroke-linecap', 'round')
  shape.setAttribute('stroke-linejoin', 'round')

  if (type === 'TEXT' || type === 'TEXT_PATH') {
    shape.setAttribute('d', 'M4 4.2h8 M8 4.2v7.6')
  } else if (type === 'ELLIPSE') {
    shape.setAttribute('d', 'M8 3.6a4.4 4.4 0 1 0 0.01 0z')
  } else if (type === 'STAR') {
    shape.setAttribute('d', 'M8 2.4 L9.2 6.1 L13 6.3 L10.2 8.6 L11.2 12.2 L8 10.3 L4.8 12.2 L5.8 8.6 L3 6.3 L6.8 6.1 Z')
  } else if (type === 'REGULAR_POLYGON') {
    shape.setAttribute('d', 'M8 2.8 L13.2 12.4 H2.8 Z')
  } else if (type === 'LINE' || type === 'VECTOR') {
    shape.setAttribute('d', 'M3.2 12.4 L12.8 3.6')
  } else if (type === 'SLICE') {
    shape.setAttribute('stroke-dasharray', '1.8 1.4')
    shape.setAttribute('d', 'M3.6 3.6h8.8v8.8H3.6z')
  } else if (type === 'SECTION') {
    shape.setAttribute('d', 'M3.2 6.2h9.6V13H3.2z M3.2 6.2V3.6h4.2')
  } else if (type === 'IMAGE') {
    shape.setAttribute('d', 'M3.4 3.6h9.2v8.8H3.4z M3.4 10.2l2.4-2 1.6 1.2 1.8-2.2 2 2.6')
  } else if (type === 'GROUP' || type === 'BOOLEAN_OPERATION') {
    shape.setAttribute('stroke-dasharray', '1.8 1.4')
    shape.setAttribute('d', 'M3.6 3.6h8.8v8.8H3.6z')
  } else if (type === 'RECTANGLE') {
    shape.setAttribute('d', 'M3.6 3.6h8.8v8.8H3.6z')
  } else if (type === 'INSTANCE' || type === 'COMPONENT' || type === 'COMPONENT_SET') {
    shape.setAttribute('d', 'M8 2.8 L13.2 8 L8 13.2 L2.8 8z')
  } else {
    shape.setAttribute(
      'd',
      'M3.2 5.2V3.2H5.2 M10.8 3.2h2v2 M12.8 10.8v2h-2 M5.2 12.8h-2v-2'
    )
  }

  svg.append(shape)
  return svg
}

function svgEl(): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('width', '16')
  svg.setAttribute('height', '16')
  svg.setAttribute('aria-hidden', 'true')
  return svg
}
