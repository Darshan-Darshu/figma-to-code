export type InspectorProperty = 'name' | 'x' | 'y' | 'width' | 'height' | 'fill' | 'content' | 'fontSize'

export interface InspectorTarget {
  name: string
  x: number
  y: number
  width: number
  height: number
  fill: string | null
  content: string | null
  fontSize: number | null
}

export interface Inspector {
  show(target: InspectorTarget | null): void
}

export function mountInspector(
  root: HTMLElement,
  onChange: (property: InspectorProperty, value: string) => void
): Inspector {
  const empty = root.querySelector<HTMLElement>('#inspector-empty')
  const form = root.querySelector<HTMLFormElement>('#inspector-form')
  const name = field(root, '#prop-name')
  const x = field(root, '#prop-x')
  const y = field(root, '#prop-y')
  const width = field(root, '#prop-w')
  const height = field(root, '#prop-h')
  const fill = field(root, '#prop-fill')
  const content = field(root, '#prop-content')
  const fontSize = field(root, '#prop-size')
  const fillRow = root.querySelector<HTMLElement>('#prop-fill-row')
  const contentRow = root.querySelector<HTMLElement>('#prop-content-row')
  const sizeRow = root.querySelector<HTMLElement>('#prop-size-row')
  if (!empty || !form || !fillRow || !contentRow || !sizeRow) {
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
    commit('fill', fill)
  })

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
      fillRow.hidden = target.fill === null
      contentRow.hidden = target.content === null
      sizeRow.hidden = target.fontSize === null
      if (target.fill) fill.value = target.fill
      if (target.content !== null) content.value = target.content
      if (target.fontSize !== null) fontSize.value = format(target.fontSize)
      applying = false
    }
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

function format(value: number): string {
  return String(Math.round(value * 100) / 100)
}
