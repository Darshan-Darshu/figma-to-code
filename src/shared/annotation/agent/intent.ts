import type { IntentInput } from '../../agent.js'
import { normalizePath, operationKey } from '../schema.js'
import type { HttpMethod, NodeEvent } from '../types.js'

const METHODS: readonly HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
const EVENTS: readonly NodeEvent[] = ['click', 'change', 'submit', 'select']
const FEATURE_ROLES = ['error', 'empty', 'loading', 'success'] as const
const WHEN = ['success', 'failure'] as const
const FORBIDDEN = new Set(['nodeId', 'node_id', 'requestMap', 'binding', 'bindings', 'rules'])

export type FieldMention = { kind: 'field'; label: string; required?: boolean; format?: 'email' }
export type ControlMention = { kind: 'control'; label: string; event: NodeEvent }
export type CallMention = { kind: 'call'; method: HttpMethod; path: string; controlLabel: string }
export type NavigateMention = { kind: 'navigate'; label: string; when: 'success' | 'failure' }
export type FeatureMention = { kind: 'feature'; role: (typeof FEATURE_ROLES)[number]; when: 'success' | 'failure' }
export type RouteMention = { kind: 'route'; label: string; controlLabel: string }
export type StateMention = { kind: 'state'; label: string; controlLabel: string }
export type Mention = FieldMention | ControlMention | CallMention | NavigateMention | FeatureMention | RouteMention | StateMention

export interface Intent {
  mentions: Mention[]
}

export interface ParsedIntent {
  intent: Intent
  warnings: string[]
  error: string | null
}

export function parseIntent(value: unknown, input: Pick<IntentInput, 'brief' | 'operations' | 'notes'>): ParsedIntent {
  const empty: Intent = { mentions: [] }
  if (!isRecord(value) || !Array.isArray(value.mentions)) {
    return { intent: empty, warnings: [], error: 'Expected one JSON object with a mentions array.' }
  }
  if (FORBIDDEN.has(Object.keys(value).find((key) => FORBIDDEN.has(key)) ?? '')) {
    return { intent: empty, warnings: [], error: 'Remove node ids, request maps, and bindings. Return mentions only.' }
  }

  const warnings: string[] = []
  const kept: Mention[] = []
  const calls: Record<string, unknown>[] = []
  const linked: Record<string, unknown>[] = []
  for (const item of value.mentions) {
    if (!isRecord(item)) continue
    if (forbidden(item)) {
      if (item.kind === 'call') warnings.push(callWarning(item, 'It included a node id or a binding.'))
      continue
    }
    if (item.kind === 'call' || (item.kind == null && typeof item.method === 'string' && typeof item.path === 'string')) {
      calls.push(withControlLabel(item))
      continue
    }
    if (item.kind === 'route' || item.kind === 'state') {
      linked.push(withControlLabel(item))
      continue
    }
    const source = sourceText(input)
    const mention = readMention(item, source)
    if (mention) kept.push(mention)
    else warnings.push('Dropped a mention that is not a field, control, navigation, or API call.')
  }

  const controls = kept.filter((mention): mention is ControlMention => mention.kind === 'control')
  for (const item of calls) {
    const controlLabel = typeof item.controlLabel === 'string' ? item.controlLabel.trim() : ''
    if (controlLabel && inBrief(sourceText(input), controlLabel) && !controls.some((mention) => mention.label.toLowerCase() === controlLabel.toLowerCase())) {
      const control: ControlMention = { kind: 'control', label: controlLabel, event: isEvent(item.event) ? item.event : 'click' }
      kept.push(control)
      controls.push(control)
    }
    const call = readCall(item, input, controls)
    if (call.mention) kept.push(call.mention)
    if (call.warning) warnings.push(call.warning)
  }
  for (const item of linked) {
    const mention = readLinked(item, sourceText(input))
    if (!mention) {
      warnings.push(`Dropped ${item.kind === 'state' ? 'a screen change' : 'a route'} because the screen and the control must both be named in the brief.`)
      continue
    }
    if (!controls.some((control) => control.label.toLowerCase() === mention.controlLabel.toLowerCase())) {
      const control: ControlMention = { kind: 'control', label: mention.controlLabel, event: 'click' }
      kept.push(control)
      controls.push(control)
    }
    kept.push(mention)
  }
  return { intent: { mentions: kept }, warnings, error: null }
}

function readLinked(item: Record<string, unknown>, brief: string): RouteMention | StateMention | null {
  if ((item.kind !== 'route' && item.kind !== 'state') || typeof item.label !== 'string' || typeof item.controlLabel !== 'string') return null
  const label = item.label.trim()
  const controlLabel = item.controlLabel.trim()
  if (!label || !controlLabel || isSchemaPath(label) || !inBrief(brief, label) || !inBrief(brief, controlLabel)) return null
  if (item.kind === 'route') return { kind: 'route', label, controlLabel }
  return { kind: 'state', label, controlLabel }
}

function readMention(item: Record<string, unknown>, brief: string): Mention | null {
  if (item.kind === 'field' && typeof item.label === 'string' && inBrief(brief, item.label) && !isSchemaPath(item.label)) {
    const mention: FieldMention = { kind: 'field', label: item.label.trim() }
    if (item.required === true) mention.required = true
    if (item.format === 'email') mention.format = 'email'
    return mention
  }
  if (item.kind === 'control' && typeof item.label === 'string' && inBrief(brief, item.label) && !isSchemaPath(item.label)) {
    const event = isEvent(item.event) ? item.event : clickEvent(brief)
    if (event) return { kind: 'control', label: item.label.trim(), event }
  }
  if (item.kind === 'navigate' && typeof item.label === 'string' && inBrief(brief, item.label) && isWhen(item.when)) {
    return { kind: 'navigate', label: item.label.trim(), when: item.when }
  }
  if (item.kind === 'feature' && isFeatureRole(item.role) && inBrief(brief, item.role) && isWhen(item.when)) {
    return { kind: 'feature', role: item.role, when: item.when }
  }
  return null
}

function readCall(
  item: Record<string, unknown>,
  input: Pick<IntentInput, 'brief' | 'operations' | 'notes'>,
  controls: ControlMention[]
): { mention: CallMention | null; warning: string | null } {
  if (typeof item.method !== 'string' || typeof item.path !== 'string' || typeof item.controlLabel !== 'string' || isSchemaPath(item.path)) {
    return { mention: null, warning: callWarning(item, 'The call was incomplete.') }
  }
  const method = methodOf(item.method)
  if (!method) return { mention: null, warning: callWarning(item, 'The method is not an HTTP method.') }
  const path = normalizePath(item.path)
  const controlLabel = item.controlLabel.trim()
  const key = operationKey(method, path)
  const selected = input.operations.some((operation) => operationKey(operation.method, operation.path) === key)
  const source = sourceText(input)
  const written = inBrief(source, `${method} ${path}`) || inBrief(source, key)
  if (!selected && !written) {
    return { mention: null, warning: `Dropped ${key} because it is not one of the selected APIs or named in the brief.` }
  }
  const control = controls.find((mention) => mention.label.toLowerCase() === controlLabel.toLowerCase())
  if (!control) {
    return { mention: null, warning: `Dropped ${key} because it is not tied to a control named in the brief.` }
  }
  return { mention: { kind: 'call', method, path, controlLabel: control.label }, warning: null }
}

function callWarning(item: Record<string, unknown>, reason: string): string {
  const method = typeof item.method === 'string' ? item.method.toUpperCase() : 'CALL'
  const path = typeof item.path === 'string' ? item.path : ''
  return `Dropped ${method}${path ? ` ${path}` : ''} because ${reason.charAt(0).toLowerCase()}${reason.slice(1)}`
}

function forbidden(item: Record<string, unknown>): boolean {
  return Object.keys(item).some((key) => FORBIDDEN.has(key)) || Object.values(item).some((value) => typeof value === 'string' && isSchemaPath(value))
}

function isSchemaPath(value: string): boolean {
  const trimmed = value.trim()
  return trimmed.startsWith('form.') || trimmed.startsWith('server.')
}

function withControlLabel(item: Record<string, unknown>): Record<string, unknown> {
  if (typeof item.controlLabel === 'string' && item.controlLabel.trim()) return item
  const label = text(item['control label']) ?? text(item.label)
  return label ? { ...item, controlLabel: label } : item
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function clickEvent(brief: string): NodeEvent | null {
  return /click/i.test(brief) ? 'click' : null
}

function sourceText(input: Pick<IntentInput, 'brief' | 'notes'>): string {
  return [input.brief, input.notes].filter((part) => part?.trim()).join('\n')
}

function inBrief(brief: string, label: string): boolean {
  const needle = label.trim().toLowerCase()
  return needle.length > 0 && brief.toLowerCase().includes(needle)
}

function methodOf(value: string): HttpMethod | null {
  const method = value.toUpperCase()
  return METHODS.find((item) => item === method) ?? null
}

function isEvent(value: unknown): value is NodeEvent {
  return typeof value === 'string' && (EVENTS as readonly string[]).includes(value)
}

function isWhen(value: unknown): value is 'success' | 'failure' {
  return typeof value === 'string' && (WHEN as readonly string[]).includes(value)
}

function isFeatureRole(value: unknown): value is FeatureMention['role'] {
  return typeof value === 'string' && (FEATURE_ROLES as readonly string[]).includes(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
