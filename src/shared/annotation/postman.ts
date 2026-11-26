import { createId } from './project.js'
import { fingerprint, isRecord, normalizePath, operationKey, redactHeaders, variableRef } from './schema.js'
import type { AnnotationProject, AuthProfile, ImportReport } from './types.js'

export function importPostman(project: AnnotationProject, document: unknown, importedAt = new Date().toISOString()): { project: AnnotationProject; report: ImportReport } {
  if (!isRecord(document) || !isRecord(document.info) || typeof document.info.schema !== 'string' || !document.info.schema.includes('v2.1.0')) {
    throw new Error('Import a Postman Collection 2.1 JSON file. It enriches OpenAPI operations and does not create a second API list.')
  }
  const requests = flattenItems(document.item)
  const sourceId = project.sources.find((source) => source.kind === 'postman')?.id ?? createId('source')
  const name = typeof document.info.name === 'string' ? document.info.name : 'Postman'
  const next: AnnotationProject = {
    ...project,
    sources: project.sources.some((source) => source.id === sourceId)
      ? project.sources.map((source) => (source.id === sourceId ? { ...source, name, importedAt, fingerprint: fingerprint(requests.map((request) => request.key)) } : source))
      : [...project.sources, { id: sourceId, kind: 'postman', name, importedAt, fingerprint: fingerprint(requests.map((request) => request.key)) }]
  }
  const report: ImportReport = { changes: [] }
  for (const request of requests) {
    const matches = next.operations.filter((operation) => operationKey(operation.method, operation.path) === request.key && operation.availability === 'active')
    if (matches.length === 0) {
      report.changes.push({ key: request.key, status: 'unmatched', detail: `${request.key} has no OpenAPI operation. Add it to the contract before using it.` })
      continue
    }
    if (matches.length > 1) {
      report.changes.push({ key: request.key, status: 'ambiguous', detail: `${request.key} matches more than one operation.` })
      continue
    }
    const match = matches[0]
    if (!match) continue
    const profile = request.auth ? ensureProfile(next, request.auth) : undefined
    next.operations = next.operations.map((operation) =>
      operation.id === match.id
        ? {
            ...operation,
            authProfileId: profile?.id ?? operation.authProfileId,
            examples: [...operation.examples.filter((example) => example.name !== request.name), request.example]
          }
        : operation
    )
    report.changes.push({ key: request.key, status: 'updated', detail: `${request.key} example attached to ${match.name}.` })
  }
  return { project: next, report }
}

interface FlatRequest {
  key: string
  name: string
  auth?: AuthProfile
  example: { name: string; requestBody?: unknown; headers?: Record<string, string> }
}

function flattenItems(value: unknown, prefix = ''): FlatRequest[] {
  if (!Array.isArray(value)) return []
  const requests: FlatRequest[] = []
  for (const item of value) {
    if (!isRecord(item)) continue
    if (Array.isArray(item.item)) {
      requests.push(...flattenItems(item.item, typeof item.name === 'string' ? item.name : prefix))
      continue
    }
    const request = isRecord(item.request) ? item.request : null
    if (!request || typeof request.method !== 'string') continue
    const rawUrl = typeof request.url === 'string' ? request.url : isRecord(request.url) && typeof request.url.raw === 'string' ? request.url.raw : ''
    if (!rawUrl) continue
    const headers = readHeaders(request.header)
    const body = readBody(request.body)
    requests.push({
      key: operationKey(request.method, normalizePath(rawUrl)),
      name: typeof item.name === 'string' ? item.name : request.method,
      auth: readAuth(request.auth),
      example: { name: typeof item.name === 'string' ? item.name : 'Example', requestBody: body, headers }
    })
  }
  return requests
}

function readHeaders(value: unknown): Record<string, string> | undefined {
  if (!Array.isArray(value)) return undefined
  const headers: Record<string, string> = {}
  for (const header of value) {
    if (!isRecord(header) || typeof header.key !== 'string' || typeof header.value !== 'string' || header.disabled === true) continue
    headers[header.key] = header.value
  }
  return Object.keys(headers).length > 0 ? redactHeaders(headers) : undefined
}

function readBody(value: unknown): unknown {
  if (!isRecord(value) || value.mode !== 'raw' || typeof value.raw !== 'string') return undefined
  try {
    return JSON.parse(value.raw) as unknown
  } catch {
    return undefined
  }
}

function readAuth(value: unknown): AuthProfile | undefined {
  if (!isRecord(value) || typeof value.type !== 'string' || value.type === 'noauth') return undefined
  if (value.type === 'bearer') {
    const token = Array.isArray(value.bearer) ? value.bearer.find((item) => isRecord(item) && item.key === 'token') : undefined
    return { id: 'auth-postman-bearer', name: 'Bearer', kind: 'bearer', variableRef: variableRef(isRecord(token) ? token.value : undefined) }
  }
  if (value.type === 'apikey') {
    return { id: 'auth-postman-api-key', name: 'API key', kind: 'apiKey', variableRef: '{{apiKey}}' }
  }
  if (value.type === 'basic') return { id: 'auth-postman-basic', name: 'Basic', kind: 'basic', variableRef: '{{basic}}' }
  return { id: `auth-postman-${value.type}`, name: value.type, kind: 'unknown', variableRef: '{{redacted}}' }
}

function ensureProfile(project: AnnotationProject, profile: AuthProfile): AuthProfile {
  const existing = project.authProfiles.find((item) => item.id === profile.id)
  if (existing) return existing
  project.authProfiles = [...project.authProfiles, profile]
  return profile
}
