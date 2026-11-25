import type { DesignEffect, DesignNode, DesignPaint, FileStyle } from '../shared/design.js'

export function renderStyleLibrary(host: HTMLElement, styles: FileStyle[] | undefined): void {
  host.replaceChildren()
  const groups: { title: string; kind: FileStyle['kind'] }[] = [
    { title: 'Text styles', kind: 'text' },
    { title: 'Color styles', kind: 'color' },
    { title: 'Effect styles', kind: 'effect' }
  ]
  let shown = 0
  for (const group of groups) {
    const items = (styles ?? []).filter((style) => style.kind === group.kind)
    if (items.length === 0) continue
    shown += items.length
    const section = document.createElement('section')
    section.className = 'style-group'
    const heading = document.createElement('h3')
    heading.textContent = group.title
    const list = document.createElement('ul')
    for (const style of items) {
      const item = document.createElement('li')
      const name = document.createElement('span')
      name.className = 'style-name'
      name.textContent = style.name
      const detail = document.createElement('span')
      detail.className = 'style-detail'
      const text = styleDetail(style)
      const swatch = colorSwatch(text)
      if (swatch) detail.append(swatch)
      detail.append(document.createTextNode(text))
      item.append(name, detail)
      list.append(item)
    }
    section.append(heading, list)
    host.append(section)
  }
  if (shown === 0) {
    const empty = document.createElement('p')
    empty.className = 'inspector-note'
    empty.textContent = 'This file has no color, text, or effect styles.'
    host.append(empty)
  }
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

function colorSwatch(text: string): HTMLSpanElement | null {
  const match = text.match(/#[0-9A-Fa-f]{3,8}/)
  if (!match) return null
  const swatch = document.createElement('span')
  swatch.className = 'color-swatch'
  swatch.style.background = match[0]
  return swatch
}

function styleDetail(style: FileStyle): string {
  if (style.kind === 'color') return style.paints.map(paintText).join(', ') || 'No paint'
  if (style.kind === 'text') {
    return [style.fontFamily, numberText(style.fontSize), style.fontWeight ? String(style.fontWeight) : null].filter(Boolean).join(' ') || 'Text'
  }
  return style.effects.map(effectText).join(', ') || 'Effect'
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
