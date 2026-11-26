import type { CatalogOperation, SchemaNode, SchemaType } from './types.js'

const SCHEMA_TYPES: readonly SchemaType[] = ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null', 'unknown']

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function schemaType(value: unknown): SchemaType {
  return typeof value === 'string' && (SCHEMA_TYPES as readonly string[]).includes(value) ? (value as SchemaType) : 'unknown'
}

export function emptySchema(type: SchemaType = 'unknown'): SchemaNode {
  return { type }
}

export function objectSchema(properties: Record<string, SchemaNode>, required: string[] = []): SchemaNode {
  return { type: 'object', properties, required }
}

export function normalizePath(input: string): string {
  let path = input.trim()
  if (!path) return '/'
  path = path.replace(/\{\{[^}]+\}\}/g, '')
  if (path.startsWith('http://') || path.startsWith('https://')) {
    try {
      path = new URL(path).pathname
    } catch {
      path = path.replace(/^https?:\/\/[^/]+/i, '')
    }
  }
  const query = path.indexOf('?')
  if (query >= 0) path = path.slice(0, query)
  path = path.replace(/:([A-Za-z_][\w]*)/g, '{$1}')
  if (!path.startsWith('/')) path = `/${path}`
  path = path.replace(/\/{2,}/g, '/')
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1)
  return path || '/'
}

export function operationKey(method: string, path: string): string {
  return `${method.toUpperCase()} ${normalizePath(path)}`
}

export function splitSchemaPath(path: string): string[] {
  return path
    .split('.')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => part.replace(/\[\]$/, ''))
}

export function schemaFieldPaths(schema: SchemaNode | undefined, prefix = ''): string[] {
  if (!schema) return []
  const node = schema.type === 'array' ? schema.items : schema
  const own = prefix ? [prefix] : []
  if (node?.type === 'object' && node.properties) {
    const nested = Object.entries(node.properties).flatMap(([key, child]) => schemaFieldPaths(child, prefix ? `${prefix}.${key}` : key))
    return [...own, ...nested]
  }
  return own
}

export function valueFieldPaths(value: unknown, prefix = ''): string[] {
  if (Array.isArray(value)) {
    const own = prefix ? [prefix] : []
    return [...own, ...valueFieldPaths(value[0], prefix)]
  }
  if (isRecord(value)) {
    const own = prefix ? [prefix] : []
    const nested = Object.entries(value).flatMap(([key, child]) => valueFieldPaths(child, prefix ? `${prefix}.${key}` : key))
    return [...new Set([...own, ...nested])]
  }
  return prefix ? [prefix] : []
}

export function schemaHasPath(schema: SchemaNode | undefined, path: string): boolean {
  if (!schema) return false
  const parts = splitSchemaPath(path)
  let current: SchemaNode | undefined = schema
  for (const part of parts) {
    if (!current) return false
    if (current.type === 'array') current = current.items
    if (!current) return false
    if (current.type !== 'object' || !current.properties?.[part]) return false
    current = current.properties[part]
  }
  return parts.length > 0
}

export function operationAccepts(operation: CatalogOperation, target: string): boolean {
  const parts = splitSchemaPath(target)
  const head = parts[0]
  const rest = parts.slice(1).join('.')
  if (!head) return false
  if (head === 'body') return rest ? schemaHasPath(operation.requestBody, rest) : Boolean(operation.requestBody)
  if (head === 'response') {
    const schema = operation.successResponses.find((response) => response.schema)?.schema
    return rest ? schemaHasPath(schema, rest) : Boolean(schema)
  }
  if (head === 'query' || head === 'path' || head === 'header' || head === 'cookie') {
    const name = parts[1]
    return Boolean(name) && operation.parameters.some((parameter) => parameter.in === head && parameter.name === name)
  }
  return false
}

export function fingerprint(value: unknown): string {
  const text = JSON.stringify(value)
  let hash = 0
  for (let index = 0; index < text.length; index += 1) {
    hash = (Math.imul(31, hash) + text.charCodeAt(index)) | 0
  }
  return String(hash)
}

const SECRET_HEADER = /authorization|api[-_]?key|token|secret|password|cookie/i

export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const safe: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) {
    safe[name] = SECRET_HEADER.test(name) || SECRET_HEADER.test(value) ? '{{redacted}}' : value
  }
  return safe
}

export function variableRef(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  const match = value.match(/\{\{[^}]+\}\}/)
  if (match) return match[0]
  return '{{redacted}}'
}
