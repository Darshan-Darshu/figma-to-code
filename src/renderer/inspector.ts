import type { AlignEdge } from './edit-model.js'

export type InspectorProperty = 'name' | 'x' | 'y' | 'width' | 'height' | 'fill' | 'content' | 'fontSize'

export interface InspectorPaint {
  label: string
  color: string | null
}

export interface InspectorTarget {
  name: string
  x: number
  y: number
  width: number
  height: number
  fill: string | null
  paints: InspectorPaint[]
  content: string | null
  fontSize: number | null
  opacity: string
  cornerRadius: string
  layout: string | null
  stroke: { color: string | null; weight: number | null } | null
  effects: string[]
  canAlign: boolean
}

export interface Inspector {
  show(target: InspectorTarget | null): void
}

export function mountInspector(
  root: HTMLElement,
  onChange: (property: InspectorProperty, value: string) => void,
  onAlign: (edge: AlignEdge) => void
): Inspector {
  const empty = root.querySelector<HTMLElement>('#inspector-empty')
  const form = root.querySelector<HTMLFormElement>('#inspector-form')
  const name = field(root, '#prop-name')
  const x = field(root, '#prop-x')
  const y = field(root, '#prop-y')
  const width = field(root, '#prop-w')
  const height = field(root, '#prop-h')
  const fill = field(root, '#prop-fill')
  const fillHex = required(root, '#prop-fill-hex')
  const fillRow = required(root, '#prop-fill-row')
  const fillNote = required(root, '#prop-fill-note')
  const content = field(root, '#prop-content')
  const fontSize = field(root, '#prop-size')
  const typeRow = required(root, '#prop-type')
  const opacity = required(root, '#prop-opacity')
  const radius = required(root, '#prop-radius')
  const layout = required(root, '#prop-layout')
  const stroke = required(root, '#prop-stroke')
  const strokeEmpty = required(root, '#prop-stroke-empty')
  const effects = required(root, '#prop-effects')
  const effectsEmpty = required(root, '#prop-effects-empty')
  const alignButtons = [...root.querySelectorAll<HTMLButtonElement>('.align-button')]
  if (!empty || !form || alignButtons.length !== 6) {
    throw new Error('The inspector is missing a required element.')
  }

  let applying = false
  const commit = (property: InspectorProperty, input: HTMLInputElement): void => {
    if (applying) return
    onChange(property, input.value)
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault()
  })
  wire(name, 'name', commit)
  wire(x, 'x', commit)
  wire(y, 'y', commit)
  wire(width, 'width', commit)
  wire(height, 'height', commit)
  wire(content, 'content', commit)
  wire(fontSize, 'fontSize', commit)
  fill.addEventListener('input', () => {
    fillHex.textContent = fill.value.toUpperCase()
    commit('fill', fill)
  })
  for (const button of alignButtons) {
    button.addEventListener('click', () => {
      const edge = button.dataset.align
      if (edge === 'left' || edge === 'center' || edge === 'right' || edge === 'top' || edge === 'middle' || edge === 'bottom') {
        onAlign(edge)
      }
    })
  }

  return {
    show(target) {
      applying = true
      const visible = target !== null
      empty.hidden = visible
      form.hidden = !visible
      if (!target) {
        applying = false
        return
      }
      name.value = target.name
      x.value = format(target.x)
      y.value = format(target.y)
      width.value = format(target.width)
      height.value = format(target.height)
      opacity.textContent = target.opacity
      radius.textContent = target.cornerRadius
      layout.hidden = target.layout === null
      layout.textContent = target.layout ?? ''
      for (const button of alignButtons) button.disabled = !target.canAlign
      const editableFill = target.fill !== null
      fillRow.hidden = !editableFill
      if (target.fill) {
        fill.value = target.fill
        fillHex.textContent = target.fill.toUpperCase()
      }
      const extra = target.paints.filter((paint) => paint.color?.toLowerCase() !== target.fill?.toLowerCase())
      fillNote.hidden = extra.length === 0 && editableFill
      fillNote.textContent = extra.length > 0 ? extra.map((paint) => paint.label).join(', ') : 'None'
      typeRow.hidden = target.content === null && target.fontSize === null
      if (target.content !== null) content.value = target.content
      if (target.fontSize !== null) fontSize.value = format(target.fontSize)
      paintRows(stroke, strokeEmpty, strokeLines(target.stroke))
      paintRows(effects, effectsEmpty, target.effects.map((effect) => ({ label: effect, color: null })))
      applying = false
    }
  }
}

function strokeLines(stroke: InspectorTarget['stroke']): InspectorPaint[] {
  if (!stroke || (stroke.color === null && stroke.weight === null)) return []
  const label = [stroke.color, stroke.weight !== null ? `${stroke.weight}px` : null].filter(Boolean).join(' · ')
  return [{ label, color: stroke.color }]
}

function paintRows(host: HTMLElement, empty: HTMLElement, rows: InspectorPaint[]): void {
  host.replaceChildren()
  empty.hidden = rows.length > 0
  for (const row of rows) {
    const line = document.createElement('div')
    line.className = 'paint-line'
    if (row.color) {
      const swatch = document.createElement('span')
      swatch.className = 'color-swatch'
      swatch.style.background = row.color
      line.append(swatch)
    }
    line.append(document.createTextNode(row.label))
    host.append(line)
  }
}

function wire(
  input: HTMLInputElement,
  property: InspectorProperty,
  commit: (property: InspectorProperty, input: HTMLInputElement) => void
): void {
  input.addEventListener('change', () => {
    commit(property, input)
  })
}

function field(root: HTMLElement, selector: string): HTMLInputElement {
  const input = root.querySelector<HTMLInputElement>(selector)
  if (!input) throw new Error('The inspector is missing a required element.')
  return input
}

function required(root: HTMLElement, selector: string): HTMLElement {
  const element = root.querySelector<HTMLElement>(selector)
  if (!element) throw new Error('The inspector is missing a required element.')
  return element
}

function format(value: number): string {
  return String(Math.round(value * 100) / 100)
}
