import type { DesignContract } from './design-contract.js'
import type { DesignToken } from './types.js'

export function declarationsFromContracts(contracts: DesignContract[]): string[] {
  const colors = new Set<string>()
  const type = new Map<string, DesignContract['tokens']['type'][number]>()
  const space = new Set<number>()
  const radii = new Set<number>()
  const shadows = new Set<string>()
  for (const contract of contracts) {
    for (const color of contract.tokens.colors) colors.add(color.toLowerCase())
    for (const style of contract.tokens.type) type.set(typeKey(style), style)
    for (const value of contract.tokens.space) space.add(value)
    for (const value of contract.tokens.radii) radii.add(value)
    for (const shadow of contract.tokens.shadows) shadows.add(shadow)
  }
  const lines: string[] = []
  for (const color of [...colors].sort()) lines.push(colorDeclaration(color))
  for (const style of [...type.values()]) lines.push(...typeDeclarations(style))
  for (const value of [...space].sort((left, right) => left - right)) lines.push(`--space-${value}: ${value}px;`)
  for (const value of [...radii].sort((left, right) => left - right)) lines.push(`--radius-${value}: ${value}px;`)
  for (const shadow of [...shadows].sort()) lines.push(`--shadow-${slug(shadow)}: ${shadow};`)
  return unique(lines)
}

export function declarationsFromTokens(tokens: DesignToken[]): string[] {
  const lines: string[] = []
  for (const token of tokens) lines.push(...declarationFromToken(token.property, token.value))
  return unique(lines)
}

export function stylesheetForCriteria(criteria: string[]): string {
  const lines = criteria.flatMap((criterion) => declarationFromCriterion(criterion))
  return renderTokenCss(unique(lines))
}

export function renderTokenCss(declarations: string[]): string {
  if (declarations.length === 0) return ''
  return `:root {\n${declarations.map((line) => `  ${line}`).join('\n')}\n}\n`
}

function declarationFromCriterion(criterion: string): string[] {
  const trimmed = criterion.trim()
  if (!trimmed) return []
  if (trimmed.startsWith('--')) return [trimmed.endsWith(';') ? trimmed : `${trimmed};`]
  const [property, value] = trimmed.split(' ')
  if (!property || !value) return []
  return declarationFromToken(property, value)
}

function declarationFromToken(property: string, value: string): string[] {
  if (property === 'fill' || property === 'color') return [colorDeclaration(value)]
  if (property === 'fontSize' || property === 'font-size') return [`--font-size-${value}: ${value}px;`]
  if (property === 'fontWeight' || property === 'font-weight') return [`--font-weight-${value}: ${value};`]
  if (property === 'cornerRadius' || property === 'radius') return [`--radius-${value}: ${value}px;`]
  return []
}

function colorDeclaration(value: string): string {
  const hex = value.toLowerCase()
  return `--color-${hex.replace('#', '')}: ${hex};`
}

function typeDeclarations(style: DesignContract['tokens']['type'][number]): string[] {
  const lines: string[] = []
  if (style.fontFamily) lines.push(`--font-family-${slug(style.fontFamily)}: ${style.fontFamily};`)
  if (style.fontSize != null) lines.push(`--font-size-${style.fontSize}: ${style.fontSize}px;`)
  if (style.fontWeight != null) lines.push(`--font-weight-${style.fontWeight}: ${style.fontWeight};`)
  if (style.lineHeight != null) lines.push(`--line-height-${style.lineHeight}: ${style.lineHeight}px;`)
  if (style.letterSpacing != null) lines.push(`--letter-spacing-${style.letterSpacing}: ${style.letterSpacing}px;`)
  return lines
}

function typeKey(style: DesignContract['tokens']['type'][number]): string {
  return [style.fontFamily ?? '', style.fontSize ?? '', style.fontWeight ?? '', style.lineHeight ?? '', style.letterSpacing ?? ''].join('|')
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'token'
}

function unique(lines: string[]): string[] {
  return [...new Set(lines.filter(Boolean))]
}
