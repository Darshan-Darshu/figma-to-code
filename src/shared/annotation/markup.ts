import type { AnnotationProject, NodeEvent, NodeRole } from './types.js'

const MARKUP: Record<NodeRole, readonly string[]> = {
  text: ['p', 'span', 'h1', 'h2', 'h3', 'label'],
  input: ['input', 'textarea', 'select'],
  button: ['button', 'a'],
  list: ['ul', 'ol'],
  image: ['img'],
  form: ['form'],
  container: ['div'],
  component: ['div']
}

const DEFAULT_MARKUP: Record<NodeRole, string> = {
  text: 'span',
  input: 'input',
  button: 'button',
  list: 'ul',
  image: 'img',
  form: 'form',
  container: 'div',
  component: 'div'
}

export const NODE_EVENTS: readonly NodeEvent[] = ['click', 'change', 'submit', 'select']

export function markupOptions(role: NodeRole): readonly string[] {
  return MARKUP[role]
}

export function defaultMarkup(role: NodeRole): string {
  return DEFAULT_MARKUP[role]
}

export function canonicalMarkup(role: NodeRole, tag: string | undefined): string | undefined {
  if (!tag) return undefined
  return MARKUP[role].includes(tag) ? tag : DEFAULT_MARKUP[role]
}

export function applyMarkup(project: AnnotationProject): string[] {
  const warnings: string[] = []
  for (const binding of project.bindings) {
    if (!binding.tag) continue
    const next = canonicalMarkup(binding.role, binding.tag)
    if (!next || next === binding.tag) continue
    const message = `Layer ${binding.nodeId} markup ${binding.tag} was replaced with ${next}.`
    warnings.push(message)
    binding.tag = next
  }
  if (warnings.length > 0) project.migrationWarnings = [...project.migrationWarnings, ...warnings]
  return warnings
}

export function serverPath(queryId: string, responsePath: string): string {
  return `server.${queryId}.${responsePath.replace(/^\.+/, '')}`
}

export function parseServerPath(path: string | undefined): { queryId: string; responsePath: string } | null {
  if (!path?.startsWith('server.')) return null
  const rest = path.slice('server.'.length)
  const dot = rest.indexOf('.')
  if (dot <= 0 || dot === rest.length - 1) return null
  return { queryId: rest.slice(0, dot), responsePath: rest.slice(dot + 1) }
}

export function formPath(name: string): string {
  return `form.${name.trim()}`
}

export function parseFormField(path: string | undefined): string | null {
  if (!path?.startsWith('form.')) return null
  const name = path.slice('form.'.length)
  if (!name || name.includes('.') || /\s/.test(name)) return null
  return name
}
