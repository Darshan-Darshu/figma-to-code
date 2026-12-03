import { loadProject } from './parse.js'
import { isRecord } from './schema.js'
import type { AnnotationProject } from './types.js'

export interface PortableAnnotations {
  kind: 'figma-to-code.annotations'
  formatVersion: 1
  project: AnnotationProject
}

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact)
  if (!isRecord(value)) return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api[-_]?key|password|secret|access[-_]?token|refresh[-_]?token)$/i.test(key) ? '[redacted]' : redact(item)]))
}

export function portableAnnotations(project: AnnotationProject): PortableAnnotations {
  const copy = structuredClone(project)
  copy.operations = copy.operations.map((operation) => ({ ...operation, examples: operation.examples.map((example) => ({
    ...example,
    ...(example.requestBody !== undefined ? { requestBody: redact(example.requestBody) } : {}),
    ...(example.responseBody !== undefined ? { responseBody: redact(example.responseBody) } : {}),
    ...(example.headers ? { headers: Object.fromEntries(Object.entries(example.headers).map(([key, value]) => [key, /^(content-type|accept)$/i.test(key) ? value : '[redacted]'])) } : {})
  })) }))
  copy.annotations = copy.annotations.map((entry) => {
    if (entry.category !== 'Swagger' || !entry.data.mockData) return entry
    try { return { ...entry, data: { ...entry.data, mockData: JSON.stringify(redact(JSON.parse(entry.data.mockData))) } } } catch { throw new Error(`Annotation ${entry.id} contains invalid mock JSON.`) }
  })
  return { kind: 'figma-to-code.annotations', formatVersion: 1, project: copy }
}

export function importPortableAnnotations(value: unknown, current: AnnotationProject): { project: AnnotationProject; warnings: string[] } {
  if (!isRecord(value) || value.kind !== 'figma-to-code.annotations' || value.formatVersion !== 1 || !isRecord(value.project)) throw new Error('This is not a supported app-native annotation package.')
  const source = value.project
  if (source.fileKey !== current.fileKey) throw new Error('The annotation package belongs to a different Figma file.')
  const required = ['sources', 'authProfiles', 'operations', 'tags', 'rules', 'documents', 'stores', 'screens', 'bindings', 'components', 'migrationWarnings']
  if (source.schemaVersion === 3) required.push('annotations')
  if (required.some((key) => !Array.isArray(source[key])) || !isRecord(source.plan)) throw new Error('The annotation package is incomplete; nothing was replaced.')
  const loaded = loadProject(source, current.fileKey)
  if (loaded.corrupt || loaded.warnings.some((warning) => /skipped|duplicate|deduplicat/i.test(warning))) throw new Error('The annotation package is invalid; nothing was replaced.')
  const verify = (before: unknown, after: unknown, path: string): void => {
    if (before === undefined || path === 'project.schemaVersion') return
    if (Array.isArray(before)) {
      if (!Array.isArray(after) || before.length !== after.length) throw new Error(`Import would discard data at ${path}; nothing was replaced.`)
      before.forEach((item, index) => verify(item, after[index], `${path}[${index}]`))
    } else if (isRecord(before)) {
      if (!isRecord(after)) throw new Error(`Import would discard data at ${path}; nothing was replaced.`)
      for (const [key, item] of Object.entries(before)) verify(item, after[key], `${path}.${key}`)
    } else if (before !== after) throw new Error(`Import would change data at ${path}; nothing was replaced.`)
  }
  verify(source, loaded.project, 'project')
  return { project: { ...loaded.project, revision: current.revision }, warnings: loaded.warnings }
}

export function stableAnnotationJson(value: unknown): string {
  const sorted = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(sorted)
    if (!isRecord(item)) return item
    return Object.fromEntries(Object.keys(item).sort().map((key) => [key, sorted(item[key])]))
  }
  return `${JSON.stringify(sorted(value), null, 2)}\n`
}