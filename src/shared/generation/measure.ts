import type { ContractNode } from './design-contract.js'

export const BOX_TOLERANCE = 4
export const SPACE_TOLERANCE = 2

export interface MeasuredBox {
  nodeId: string
  x: number
  y: number
  width: number
  height: number
  fontSize?: string
  color?: string
  backgroundColor?: string
  text?: string
  fontFamily?: string
  fontWeight?: string
  paddingTop?: string
  paddingRight?: string
  paddingBottom?: string
  paddingLeft?: string
  gap?: string
}

export interface VisualIssue {
  node: string
  property: string
  expected: string
  actual: string
  delta: string
}

export function parseMeasurement(text: string): MeasuredBox[] | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith('[')) return null
  try {
    const value = JSON.parse(trimmed) as unknown
    if (!Array.isArray(value)) return null
    return value.flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const record = item as Record<string, unknown>
      if (typeof record.nodeId !== 'string') return []
      return [{
        nodeId: record.nodeId,
        x: numberOf(record.x),
        y: numberOf(record.y),
        width: numberOf(record.width),
        height: numberOf(record.height),
        fontSize: stringOf(record.fontSize),
        color: stringOf(record.color),
        backgroundColor: stringOf(record.backgroundColor),
        text: stringOf(record.text),
        fontFamily: stringOf(record.fontFamily),
        fontWeight: stringOf(record.fontWeight),
        paddingTop: stringOf(record.paddingTop),
        paddingRight: stringOf(record.paddingRight),
        paddingBottom: stringOf(record.paddingBottom),
        paddingLeft: stringOf(record.paddingLeft),
        gap: stringOf(record.gap)
      }]
    })
  } catch {
    return null
  }
}

export function compareMeasurement(expected: ContractNode[], actual: MeasuredBox[]): VisualIssue[] {
  const issues: VisualIssue[] = []
  for (const node of expected) {
    if (actual.filter((item) => item.nodeId === node.nodeId).length > 1) {
      issues.push({ node: node.name, property: 'identity', expected: 'one data-node element', actual: 'duplicate', delta: 'duplicate' })
      continue
    }
    const found = actual.find((item) => item.nodeId === node.nodeId)
    if (!found) {
      issues.push({ node: node.name, property: 'presence', expected: node.nodeId, actual: 'missing', delta: 'missing' })
      continue
    }
    issues.push(...boxIssues(node, found))
    issues.push(...styleIssues(node, found))
  }
  return issues
}

export function formatIssue(issue: VisualIssue): string {
  return `${issue.node} ${issue.property}: expected ${issue.expected}, actual ${issue.actual}, delta ${issue.delta}.`
}

function boxIssues(node: ContractNode, found: MeasuredBox): VisualIssue[] {
  const issues: VisualIssue[] = []
  const pairs: [string, number, number][] = [
    ['x', node.box.x, found.x],
    ['y', node.box.y, found.y],
    ['width', node.box.width, found.width],
    ['height', node.box.height, found.height]
  ]
  for (const [property, expected, actual] of pairs) {
    const delta = Math.round(actual - expected)
    if (Math.abs(delta) > BOX_TOLERANCE) {
      issues.push({ node: node.name, property, expected: String(expected), actual: String(Math.round(actual)), delta: `${delta}px` })
    }
  }
  return issues
}

function styleIssues(node: ContractNode, found: MeasuredBox): VisualIssue[] {
  const issues: VisualIssue[] = []
  const size = node.typeStyle?.fontSize
  if (size != null) {
    const actual = parseFloat(found.fontSize ?? '')
    if (actual !== size) {
      issues.push({ node: node.name, property: 'fontSize', expected: `${size}px`, actual: found.fontSize || 'missing', delta: Number.isFinite(actual) ? `${actual - size}px` : 'missing' })
    }
  }
  const paint = node.kind === 'text' ? found.color : found.backgroundColor
  if (node.fill && paint && normalizeColor(paint) !== normalizeColor(node.fill)) {
    issues.push({ node: node.name, property: node.kind === 'text' ? 'color' : 'backgroundColor', expected: node.fill, actual: paint, delta: 'color' })
  }
  if (node.kind === 'text' && node.text != null && found.text != null && node.text !== found.text) {
    issues.push({ node: node.name, property: 'text', expected: node.text, actual: found.text, delta: 'text' })
  }
  if (node.typeStyle?.fontFamily && found.fontFamily && node.typeStyle.fontFamily.toLowerCase() !== found.fontFamily.split(',')[0]!.replace(/["']/g, '').trim().toLowerCase()) {
    issues.push({ node: node.name, property: 'fontFamily', expected: node.typeStyle.fontFamily, actual: found.fontFamily, delta: 'font' })
  }
  if (node.typeStyle?.fontWeight != null && found.fontWeight && node.typeStyle.fontWeight !== Number(found.fontWeight)) {
    issues.push({ node: node.name, property: 'fontWeight', expected: String(node.typeStyle.fontWeight), actual: found.fontWeight, delta: 'font' })
  }
  if (node.layout) {
    const spaces: [string, number, string | undefined][] = [
      ['gap', node.layout.gap, found.gap],
      ['paddingTop', node.layout.paddingTop, found.paddingTop],
      ['paddingRight', node.layout.paddingRight, found.paddingRight],
      ['paddingBottom', node.layout.paddingBottom, found.paddingBottom],
      ['paddingLeft', node.layout.paddingLeft, found.paddingLeft]
    ]
    for (const [property, expected, raw] of spaces) {
      if (!raw) continue
      const actual = parseFloat(raw)
      if (!Number.isFinite(actual)) continue
      const delta = Math.round(actual - expected)
      if (Math.abs(delta) > SPACE_TOLERANCE) {
        issues.push({ node: node.name, property, expected: `${expected}px`, actual: `${actual}px`, delta: `${delta}px` })
      }
    }
  }
  return issues
}

function normalizeColor(value: string): string {
  const text = value.trim().toLowerCase()
  const hex = text.match(/^#([0-9a-f]{6})$/)
  if (hex?.[1]) {
    const digits = hex[1]
    return `${parseInt(digits.slice(0, 2), 16)},${parseInt(digits.slice(2, 4), 16)},${parseInt(digits.slice(4, 6), 16)}`
  }
  const rgb = text.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/)
  if (rgb) return `${rgb[1]},${rgb[2]},${rgb[3]}`
  return text
}

function numberOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}
