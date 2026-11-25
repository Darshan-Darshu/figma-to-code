export type ToolName =
  | 'move'
  | 'hand'
  | 'scale'
  | 'frame'
  | 'section'
  | 'slice'
  | 'rectangle'
  | 'line'
  | 'arrow'
  | 'ellipse'
  | 'polygon'
  | 'star'
  | 'image'
  | 'text'
  | 'text-path'

export interface ToolShortcut {
  key: string
  shift?: boolean
  meta?: boolean
}

interface ToolDef {
  id: ToolName
  name: string
  shortcutLabel: string
  shortcut: ToolShortcut | null
  icon: string
  filled?: boolean
}

const GROUPS: ToolDef[][] = [
  [
    { id: 'move', name: 'Move', shortcutLabel: 'V', shortcut: { key: 'v' }, icon: 'M6 4.5l11 6.2-4.6.8 2.7 5.2-2.2 1.1-2.8-5.3-4.1 3.2z', filled: true },
    { id: 'hand', name: 'Hand tool', shortcutLabel: 'H', shortcut: { key: 'h' }, icon: 'M9 11.2V6.8a1.1 1.1 0 0 1 2.2 0v4.4M11.2 10.4V5.4a1.1 1.1 0 0 1 2.2 0v5.4M13.4 10.8V7a1.1 1.1 0 0 1 2.2 0v6.2c0 2.6-1.4 4.4-3.8 4.4h-.4c-2.2 0-3.6-1.2-4.2-2.8L6.2 12a1.2 1.2 0 0 1 2.1-1.1L9 11.2' },
    { id: 'scale', name: 'Scale', shortcutLabel: 'K', shortcut: { key: 'k' }, icon: 'M5 19 L19 5 M14.5 5H19v4.5 M9.5 19H5v-4.5' }
  ],
  [
    { id: 'frame', name: 'Frame', shortcutLabel: 'F', shortcut: { key: 'f' }, icon: 'M5 9V5h4M15 5h4v4M19 15v4h-4M9 19H5v-4' },
    { id: 'section', name: 'Section', shortcutLabel: '⇧S', shortcut: { key: 's', shift: true }, icon: 'M4 9h16v10H4z M4 9V6.5h7' },
    { id: 'slice', name: 'Slice', shortcutLabel: 'S', shortcut: { key: 's' }, icon: 'M6 6h12v12H6z' }
  ],
  [
    { id: 'rectangle', name: 'Rectangle', shortcutLabel: 'R', shortcut: { key: 'r' }, icon: 'M5 6h14v12H5z' },
    { id: 'line', name: 'Line', shortcutLabel: 'L', shortcut: { key: 'l' }, icon: 'M6 18 L18 6' },
    { id: 'arrow', name: 'Arrow', shortcutLabel: '⇧L', shortcut: { key: 'l', shift: true }, icon: 'M6 18 L18 6 M18 6 l-5.2 1.2 M18 6 l-1.2 5.2' },
    { id: 'ellipse', name: 'Ellipse', shortcutLabel: 'O', shortcut: { key: 'o' }, icon: 'M12 5.2a6.8 6.8 0 1 0 0.01 0z' },
    { id: 'polygon', name: 'Polygon', shortcutLabel: '', shortcut: null, icon: 'M12 4.5 L20 19 H4 Z' },
    { id: 'star', name: 'Star', shortcutLabel: '', shortcut: null, icon: 'M12 3.6 L14.3 9.1 L20.2 9.4 L15.7 13.2 L17.4 19 L12 15.8 L6.6 19 L8.3 13.2 L3.8 9.4 L9.7 9.1 Z' },
    { id: 'image', name: 'Image/video…', shortcutLabel: '⇧⌘K', shortcut: { key: 'k', shift: true, meta: true }, icon: 'M5 6h14v12H5z M5 15.2l3.6-3 2.6 2 2.8-3.6L19 15.2' }
  ],
  [
    { id: 'text', name: 'Text', shortcutLabel: 'T', shortcut: { key: 't' }, icon: 'M6 6h12M12 6v12' },
    { id: 'text-path', name: 'Text on path', shortcutLabel: '', shortcut: null, icon: 'M7 5h10 M12 5v6.2 M5.2 16.2c2.2-2.6 4.2-2.6 6.8.2 2.6 2.8 4.6 2.8 6.8.2' }
  ]
]

const BY_ID = new Map(GROUPS.flat().map((tool) => [tool.id, tool]))

export interface ShortcutInput {
  key: string
  shiftKey?: boolean
  metaKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
}

export function toolFromShortcut(input: ShortcutInput): ToolName | null {
  const key = input.key.toLowerCase()
  if (key.length !== 1) return null
  const meta = Boolean(input.metaKey || input.ctrlKey)
  if (input.altKey) return null
  if (meta && input.shiftKey && key === 'k') return 'image'
  if (meta) return null
  if (input.shiftKey && key === 's') return 'section'
  if (input.shiftKey && key === 'l') return 'arrow'
  if (input.shiftKey) return null
  if (key === 'v') return 'move'
  if (key === 'h') return 'hand'
  if (key === 'k') return 'scale'
  if (key === 'f') return 'frame'
  if (key === 's') return 'slice'
  if (key === 'r') return 'rectangle'
  if (key === 'l') return 'line'
  if (key === 'o') return 'ellipse'
  if (key === 't') return 'text'
  return null
}

export interface ToolbarController {
  setActive(tool: ToolName): void
  close(): void
  isOpen(): boolean
}

export function mountToolbar(root: HTMLElement, onSelect: (tool: ToolName) => void): ToolbarController {
  const chosen = GROUPS.map((group) => group[0]!.id)
  let active: ToolName = 'move'
  let openIndex: number | null = null
  root.replaceChildren()

  const groups = GROUPS.map((group, index) => {
    const wrap = document.createElement('div')
    wrap.className = 'tool-group'
    const main = document.createElement('button')
    main.type = 'button'
    main.className = 'tool-main'
    main.append(toolIcon(group[0]!))
    const chevron = document.createElement('button')
    chevron.type = 'button'
    chevron.className = 'tool-chevron'
    chevron.setAttribute('aria-label', `${group[0]!.name} options`)
    chevron.append(caretIcon())
    const menu = document.createElement('div')
    menu.className = 'tool-menu'
    menu.hidden = true
    menu.setAttribute('role', 'menu')
    const options = group.map((tool) => {
      const option = document.createElement('button')
      option.type = 'button'
      option.className = 'tool-option'
      option.dataset.tool = tool.id
      option.setAttribute('role', 'menuitemradio')
      const check = document.createElement('span')
      check.className = 'tool-check'
      check.append(checkIcon())
      const name = document.createElement('span')
      name.className = 'tool-option-name'
      name.textContent = tool.name
      const shortcut = document.createElement('span')
      shortcut.className = 'tool-option-key'
      shortcut.textContent = tool.shortcutLabel
      option.append(check, toolIcon(tool), name, shortcut)
      option.addEventListener('click', (event) => {
        event.stopPropagation()
        chosen[index] = tool.id
        close()
        paint()
        onSelect(tool.id)
      })
      menu.append(option)
      return option
    })
    main.addEventListener('click', () => {
      close()
      onSelect(chosen[index]!)
    })
    chevron.addEventListener('click', (event) => {
      event.stopPropagation()
      const next = openIndex === index ? null : index
      close()
      openIndex = next
      paint()
    })
    wrap.append(main, chevron, menu)
    root.append(wrap)
    return { main, chevron, menu, options }
  })

  const paint = (): void => {
    groups.forEach((group, index) => {
      const current = BY_ID.get(chosen[index]!)!
      group.main.replaceChildren(toolIcon(current))
      group.main.title = current.shortcutLabel ? `${current.name} (${current.shortcutLabel})` : current.name
      group.main.setAttribute('aria-pressed', String(chosen[index] === active))
      group.chevron.setAttribute('aria-expanded', String(openIndex === index))
      group.menu.hidden = openIndex !== index
      group.options.forEach((option, optionIndex) => {
        const tool = GROUPS[index]![optionIndex]!
        const selected = tool.id === active
        option.classList.toggle('is-selected', selected)
        option.setAttribute('aria-checked', String(selected))
      })
    })
  }

  const close = (): void => {
    openIndex = null
    for (const group of groups) group.menu.hidden = true
    groups.forEach((group) => group.chevron.setAttribute('aria-expanded', 'false'))
  }

  window.addEventListener('pointerdown', (event) => {
    if (openIndex === null) return
    const target = event.target
    if (target instanceof Node && root.contains(target)) return
    close()
  })
  paint()

  return {
    setActive(tool) {
      active = tool
      const index = GROUPS.findIndex((group) => group.some((item) => item.id === tool))
      if (index >= 0) chosen[index] = tool
      paint()
    },
    close,
    isOpen() {
      return openIndex !== null
    }
  }
}

function toolIcon(tool: ToolDef): SVGSVGElement {
  const svg = svgEl('0 0 24 24', 18)
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', tool.icon)
  path.setAttribute('fill', tool.filled ? 'currentColor' : 'none')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', tool.filled ? '0' : '1.6')
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('stroke-linejoin', 'round')
  if (tool.id === 'slice') path.setAttribute('stroke-dasharray', '2.2 1.8')
  svg.append(path)
  return svg
}

function caretIcon(): SVGSVGElement {
  const svg = svgEl('0 0 12 12', 10)
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', 'M2.2 4.2 L6 8 L9.8 4.2')
  path.setAttribute('fill', 'none')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', '1.4')
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('stroke-linejoin', 'round')
  svg.append(path)
  return svg
}

function checkIcon(): SVGSVGElement {
  const svg = svgEl('0 0 16 16', 14)
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', 'M3.2 8.2 L6.4 11.4 L12.8 4.6')
  path.setAttribute('fill', 'none')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', '1.6')
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('stroke-linejoin', 'round')
  svg.append(path)
  return svg
}

function svgEl(viewBox: string, size: number): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', viewBox)
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('aria-hidden', 'true')
  return svg
}
