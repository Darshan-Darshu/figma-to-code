import type { DesignEffect, DesignNode, DesignPaint, FileStyle, NodeLayout } from '../shared/design.js'

export interface InspectPadding {
  top: number
  right: number
  bottom: number
  left: number
}

export interface InspectView {
  width: number | null
  height: number | null
  padding: InspectPadding | null
  border: number | null
  css: string
}

export interface StyleFolder {
  name: string
  path: string
  style: FileStyle | null
  children: StyleFolder[]
}

const expandedFolders = new WeakMap<HTMLElement, Set<string>>()

export function styleFolders(styles: FileStyle[]): StyleFolder[] {
  const roots: StyleFolder[] = []
  const byPath = new Map<string, StyleFolder>()
  for (const style of styles) {
    const parts = style.name.split('/').map((part) => part.trim()).filter(Boolean)
    const segments = parts.length > 0 ? parts : [style.name]
    let parent = roots
    let path = ''
    for (let index = 0; index < segments.length; index += 1) {
      const name = segments[index]!
      path = path ? `${path}/${name}` : name
      const key = `${style.kind}:${path}`
      let node = byPath.get(key)
      if (!node) {
        node = { name, path, style: null, children: [] }
        byPath.set(key, node)
        parent.push(node)
      }
      if (index === segments.length - 1) node.style = style
      parent = node.children
    }
  }
  return roots
}

export function renderStyleLibrary(host: HTMLElement, styles: FileStyle[] | undefined): void {
  host.replaceChildren()
  const groups: { title: string; kind: FileStyle['kind'] }[] = [
    { title: 'Text styles', kind: 'text' },
    { title: 'Color styles', kind: 'color' },
    { title: 'Effect styles', kind: 'effect' }
  ]
  const expanded = expandedFolders.get(host) ?? new Set<string>()
  expandedFolders.set(host, expanded)
  const library = document.createElement('div')
  library.className = 'styles-library'
  const title = document.createElement('header')
  title.className = 'styles-library-title'
  const heading = document.createElement('h2')
  heading.textContent = 'Styles'
  title.append(heading)
  library.append(title)

  let shown = 0
  for (const group of groups) {
    const items = (styles ?? []).filter((style) => style.kind === group.kind)
    if (items.length === 0) continue
    shown += items.length
    const section = document.createElement('section')
    section.className = 'style-group'
    const label = document.createElement('h3')
    label.textContent = group.title
    const list = document.createElement('ul')
    list.className = 'style-tree'
    renderStyleBranch(list, styleFolders(items), group.kind, 0, expanded, () => renderStyleLibrary(host, styles))
    section.append(label, list)
    library.append(section)
  }
  if (shown === 0) {
    const empty = document.createElement('p')
    empty.className = 'inspector-note'
    empty.textContent = 'This file has no color, text, or effect styles.'
    host.append(empty)
    return
  }
  host.append(library)
}

function renderStyleBranch(
  list: HTMLElement,
  nodes: StyleFolder[],
  kind: FileStyle['kind'],
  depth: number,
  expanded: Set<string>,
  rerender: () => void
): void {
  for (const node of nodes) {
    const item = document.createElement('li')
    const hasChildren = node.children.length > 0
    const key = `${kind}:${node.path}`
    const open = hasChildren && expanded.has(key)
    const row = document.createElement('div')
    row.className = 'style-row'
    if (hasChildren) row.classList.add('is-folder')
    row.style.paddingLeft = `${8 + depth * 16}px`

    const toggle = (): void => {
      if (!hasChildren) return
      if (expanded.has(key)) expanded.delete(key)
      else expanded.add(key)
      rerender()
    }
    if (hasChildren) {
      const chevron = document.createElement('button')
      chevron.type = 'button'
      chevron.className = 'chevron'
      chevron.setAttribute('aria-label', open ? 'Collapse' : 'Expand')
      chevron.setAttribute('aria-expanded', String(open))
      chevron.append(styleChevron(open))
      chevron.addEventListener('click', (event) => {
        event.stopPropagation()
        toggle()
      })
      row.addEventListener('click', toggle)
      row.append(chevron)
    } else {
      const fill = node.style ? paintFill(node.style) : null
      if (fill) {
        const swatch = document.createElement('span')
        swatch.className = 'style-swatch'
        swatch.style.background = fill
        row.append(swatch)
      } else {
        const spacer = document.createElement('span')
        spacer.className = 'chevron is-empty'
        row.append(spacer)
      }
    }

    const name = document.createElement('span')
    name.className = 'style-name'
    name.textContent = node.name
    row.append(name)
    item.append(row)
    if (open) {
      const children = document.createElement('ul')
      renderStyleBranch(children, node.children, kind, depth + 1, expanded, rerender)
      item.append(children)
    }
    list.append(item)
  }
}

function styleChevron(open: boolean): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('width', '16')
  svg.setAttribute('height', '16')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', open ? 'M4.2 6.2 L8 10.2 L11.8 6.2' : 'M6.2 4.2 L10.2 8 L6.2 11.8')
  path.setAttribute('fill', 'none')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', '1.4')
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('stroke-linejoin', 'round')
  svg.append(path)
  return svg
}

function paintFill(style: FileStyle): string | null {
  if (style.kind !== 'color') return null
  const paint = style.paints[0]
  if (!paint || paint.type === 'image') return null
  if (paint.type === 'solid') return paint.color
  if (paint.stops.length === 0) return null
  const stops = paint.stops.map((stop) => `${stop.color} ${Math.round(stop.position * 100)}%`).join(', ')
  return `linear-gradient(135deg, ${stops})`
}

export function inspectView(node: DesignNode): InspectView {
  const width = node.bounds?.width ?? null
  const height = node.bounds?.height ?? null
  const inspect = node.inspect
  const hasBox = width !== null && height !== null
  const layout = inspect?.layout ?? null
  const padding = hasBox ? paddingOf(layout) : null
  const border = inspect?.stroke?.weight ?? null
  return { width, height, padding, border, css: cssOf(node, width, height, layout) }
}

export function renderInspectView(host: HTMLElement, node: DesignNode | null): void {
  host.replaceChildren()
  if (!node) {
    const empty = document.createElement('p')
    empty.className = 'inspector-note'
    empty.textContent = 'Select a layer to inspect it.'
    host.append(empty)
    return
  }

  const view = inspectView(node)
  const heading = document.createElement('header')
  heading.className = 'inspect-heading'
  const name = document.createElement('h2')
  name.textContent = node.name
  const type = document.createElement('p')
  type.className = 'inspect-type'
  type.textContent = node.type
  heading.append(name, type)
  host.append(heading)

  if (view.width === null || view.height === null || !view.padding) {
    const note = document.createElement('p')
    note.className = 'inspector-note'
    note.textContent = 'This layer has no size.'
    host.append(note)
  } else {
    host.append(boxDiagram(view.width, view.height, view.padding, view.border))
  }

  const section = document.createElement('section')
  section.className = 'inspect-code-section'
  const bar = document.createElement('div')
  bar.className = 'inspect-code-bar'
  const label = document.createElement('h3')
  label.textContent = 'CSS'
  const copy = document.createElement('button')
  copy.type = 'button'
  copy.className = 'inspect-copy'
  copy.textContent = 'Copy'
  copy.disabled = view.css === ''
  copy.addEventListener('click', () => {
    void navigator.clipboard?.writeText(view.css)
  })
  bar.append(label, copy)
  const code = document.createElement('pre')
  code.className = 'inspect-code'
  code.textContent = view.css === '' ? '/* No CSS for this layer */' : view.css
  section.append(bar, code)
  host.append(section)
}

function boxDiagram(width: number, height: number, padding: InspectPadding, border: number | null): HTMLElement {
  const box = document.createElement('div')
  box.className = 'inspect-box'
  box.setAttribute('aria-label', 'Box size')
  const top = padLabel(padding.top)
  const left = padLabel(padding.left)
  const right = padLabel(padding.right)
  const bottom = padLabel(padding.bottom)
  top.classList.add('inspect-pad-top')
  left.classList.add('inspect-pad-left')
  right.classList.add('inspect-pad-right')
  bottom.classList.add('inspect-pad-bottom')
  const frame = document.createElement('div')
  frame.className = 'inspect-box-frame'
  if (border !== null) {
    const weight = document.createElement('span')
    weight.className = 'inspect-border'
    weight.textContent = cssNumber(border)
    frame.append(weight)
  }
  const size = document.createElement('div')
  size.className = 'inspect-box-size'
  size.textContent = `${cssNumber(width)} × ${cssNumber(height)}`
  frame.append(size)
  box.append(top, left, frame, right, bottom)
  return box
}

function padLabel(value: number): HTMLElement {
  const label = document.createElement('span')
  label.className = 'inspect-pad'
  label.textContent = cssNumber(value)
  return label
}

function paddingOf(layout: NodeLayout | null): InspectPadding {
  if (!layout) return { top: 0, right: 0, bottom: 0, left: 0 }
  return {
    top: layout.paddingTop,
    right: layout.paddingRight,
    bottom: layout.paddingBottom,
    left: layout.paddingLeft
  }
}

function cssOf(node: DesignNode, width: number | null, height: number | null, layout: NodeLayout | null): string {
  const lines: string[] = []
  const inspect = node.inspect
  comment(lines, 'Fill style', inspect?.fillStyle ?? null)
  comment(lines, 'Text style', inspect?.textStyle ?? null)
  comment(lines, 'Effect style', inspect?.effectStyle ?? null)
  comment(lines, 'Component', inspect?.componentName ?? null)
  for (const variant of inspect?.variants ?? []) comment(lines, 'Variant', `${variant.name}=${variant.value}`)
  if (width !== null) lines.push(`width: ${cssPx(width)};`)
  if (height !== null) lines.push(`height: ${cssPx(height)};`)
  if (layout) {
    lines.push(`padding: ${paddingCss(layout)};`)
    lines.push('display: flex;')
    lines.push(`flex-direction: ${layout.direction === 'horizontal' ? 'row' : 'column'};`)
    lines.push(`gap: ${cssPx(layout.gap)};`)
    lines.push(`justify-content: ${flexAlign(layout.primaryAlign)};`)
    lines.push(`align-items: ${flexAlign(layout.counterAlign)};`)
  }
  const text = node.type === 'TEXT'
  const fills = inspect?.fills ?? []
  if (fills.some((paint) => paint.type === 'image')) lines.push('/* image */')
  const background = fills.filter((paint) => paint.type !== 'image').map(backgroundValue).filter((value): value is string => value !== null)
  if (!text && background.length > 0) lines.push(`background: ${background.join(', ')};`)
  else if (!text && background.length === 0 && node.fill) lines.push(`background: ${node.fill};`)
  const stroke = inspect?.stroke
  if (stroke && (stroke.color || stroke.weight !== null)) {
    const weight = stroke.weight ?? 0
    lines.push(stroke.color ? `border: ${cssPx(weight)} solid ${stroke.color};` : `border-width: ${cssPx(weight)};`)
  }
  const radius = radiusCss(node)
  if (radius) lines.push(`border-radius: ${radius};`)
  const shadows = (inspect?.effects ?? []).filter((effect) => effect.type === 'shadow')
  if (shadows.length > 0) lines.push(`box-shadow: ${shadows.map(shadowCss).join(', ')};`)
  const blurs = (inspect?.effects ?? []).filter((effect) => effect.type === 'blur')
  if (blurs.length > 0) lines.push(`filter: ${blurs.map((effect) => `blur(${cssPx(effect.blur)})`).join(' ')};`)
  if (node.opacity !== 1) lines.push(`opacity: ${cssNumber(node.opacity)};`)
  if (text) {
    if (inspect?.fontFamily) lines.push(`font-family: ${fontFamilyCss(inspect.fontFamily)};`)
    if (node.fontSize !== null) lines.push(`font-size: ${cssPx(node.fontSize)};`)
    if (node.fontWeight !== null) lines.push(`font-weight: ${cssNumber(node.fontWeight)};`)
    if (inspect?.lineHeight !== null && inspect?.lineHeight !== undefined) lines.push(`line-height: ${cssPx(inspect.lineHeight)};`)
    if (inspect?.letterSpacing !== null && inspect?.letterSpacing !== undefined) lines.push(`letter-spacing: ${cssPx(inspect.letterSpacing)};`)
    const align = textAlignCss(inspect?.textAlign ?? null)
    if (align) lines.push(`text-align: ${align};`)
    const color = solidColor(fills) ?? node.fill
    if (color) lines.push(`color: ${color};`)
  }
  return lines.join('\n')
}

function comment(lines: string[], label: string, value: string | null): void {
  if (value) lines.push(`/* ${label}: ${value} */`)
}

function paddingCss(layout: NodeLayout): string {
  const top = cssPx(layout.paddingTop)
  const right = cssPx(layout.paddingRight)
  const bottom = cssPx(layout.paddingBottom)
  const left = cssPx(layout.paddingLeft)
  if (top === right && right === bottom && bottom === left) return top
  if (top === bottom && left === right) return `${top} ${right}`
  return `${top} ${right} ${bottom} ${left}`
}

function flexAlign(value: string): string {
  switch (value.toUpperCase()) {
    case 'CENTER':
      return 'center'
    case 'MAX':
      return 'flex-end'
    case 'SPACE_BETWEEN':
      return 'space-between'
    case 'BASELINE':
      return 'baseline'
    default:
      return 'flex-start'
  }
}

function backgroundValue(paint: DesignPaint): string | null {
  if (paint.type === 'solid') return paint.color
  if (paint.type === 'image') return null
  if (paint.stops.length === 0) return null
  const stops = paint.stops.map((stop) => `${stop.color} ${Math.round(stop.position * 100)}%`).join(', ')
  return `linear-gradient(${stops})`
}

function solidColor(fills: DesignPaint[]): string | null {
  const solid = fills.find((paint) => paint.type === 'solid')
  return solid && solid.type === 'solid' ? solid.color : null
}

function radiusCss(node: DesignNode): string | null {
  const corners = node.inspect?.corners
  if (corners) {
    if (corners.every((value) => value === 0)) return null
    const [topLeft, topRight, bottomRight, bottomLeft] = corners
    if (topLeft === topRight && topRight === bottomRight && bottomRight === bottomLeft) return cssPx(topLeft)
    return `${cssPx(topLeft)} ${cssPx(topRight)} ${cssPx(bottomRight)} ${cssPx(bottomLeft)}`
  }
  if (node.cornerRadius === null || node.cornerRadius <= 0) return null
  return cssPx(node.cornerRadius)
}

function shadowCss(effect: DesignEffect): string {
  if (effect.type !== 'shadow') return ''
  const parts = [cssPx(effect.offsetX), cssPx(effect.offsetY), cssPx(effect.blur), cssPx(effect.spread)]
  if (effect.color) parts.push(effect.color)
  return parts.join(' ')
}

function textAlignCss(value: string | null): string | null {
  if (!value) return null
  switch (value.toUpperCase()) {
    case 'LEFT':
      return 'left'
    case 'RIGHT':
      return 'right'
    case 'CENTER':
      return 'center'
    case 'JUSTIFIED':
      return 'justify'
    default:
      return value.toLowerCase()
  }
}

function fontFamilyCss(value: string): string {
  return /^[A-Za-z-]+$/.test(value) ? value : `"${value.replaceAll('"', '\\"')}"`
}

function cssPx(value: number): string {
  return `${cssNumber(value)}px`
}

function cssNumber(value: number): string {
  return String(Math.round(value * 100) / 100)
}

export function renderInspect(host: HTMLElement, node: DesignNode | null): void {
  host.replaceChildren()
  const inspect = node?.inspect
  if (!node || !inspect) return
  const rows: { label: string; value: string }[] = []
  push(rows, 'Fill style', inspect.fillStyle)
  push(rows, 'Text style', inspect.textStyle)
  push(rows, 'Effect style', inspect.effectStyle)
  push(rows, 'Font', inspect.fontFamily)
  push(rows, 'Line height', numberText(inspect.lineHeight))
  push(rows, 'Letter spacing', numberText(inspect.letterSpacing))
  push(rows, 'Align', inspect.textAlign)
  push(rows, 'Case', inspect.textCase)
  if (inspect.fills.length > 0) push(rows, 'Fills', inspect.fills.map(paintText).join(', '))
  if (inspect.stroke && (inspect.stroke.color || inspect.stroke.weight !== null)) {
    push(rows, 'Stroke', [inspect.stroke.color, inspect.stroke.weight !== null ? `${inspect.stroke.weight}px` : null].filter(Boolean).join(' '))
  }
  if (inspect.effects.length > 0) push(rows, 'Effects', inspect.effects.map(effectText).join(', '))
  if (inspect.corners) push(rows, 'Corners', inspect.corners.join(' '))
  if (inspect.layout) {
    const layout = inspect.layout
    push(
      rows,
      'Auto-layout',
      `${layout.direction}, gap ${layout.gap}, padding ${layout.paddingTop} ${layout.paddingRight} ${layout.paddingBottom} ${layout.paddingLeft}, ${layout.horizontal ?? 'fixed'} × ${layout.vertical ?? 'fixed'}`
    )
  }
  push(rows, 'Component', inspect.componentName)
  if (inspect.variants.length > 0) {
    push(rows, 'Variants', inspect.variants.map((variant) => `${variant.name}=${variant.value}`).join(', '))
  }
  if (rows.length === 0) return
  const list = document.createElement('dl')
  list.className = 'inspect-list'
  for (const row of rows) {
    const term = document.createElement('dt')
    term.textContent = row.label
    const value = document.createElement('dd')
    value.textContent = row.value
    list.append(term, value)
  }
  host.append(list)
}

function paintText(paint: DesignPaint): string {
  if (paint.type === 'solid') return paint.color
  if (paint.type === 'image') return 'Image'
  return paint.stops.map((stop) => stop.color).join(' → ')
}

function effectText(effect: DesignEffect): string {
  if (effect.type === 'blur') return `Blur ${effect.blur}`
  return `Shadow ${effect.offsetX},${effect.offsetY} blur ${effect.blur}`
}

function push(rows: { label: string; value: string }[], label: string, value: string | null): void {
  if (value) rows.push({ label, value })
}

function numberText(value: number | null): string | null {
  return value === null ? null : String(value)
}
