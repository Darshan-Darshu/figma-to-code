import { createId } from './project.js'
import { fingerprint, isRecord, normalizePath, operationKey } from './schema.js'
import type { AnnotationProject, AuthProfile, CatalogOperation, HttpMethod, ImportReport, OperationParameter, SchemaNode, SchemaType } from './types.js'

const METHODS: readonly HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']

export function importOpenApi(project: AnnotationProject, document: unknown, importedAt = new Date().toISOString()): { project: AnnotationProject; report: ImportReport } {
  if (!isRecord(document) || typeof document.openapi !== 'string' || !document.openapi.startsWith('3.')) {
    throw new Error('Import an OpenAPI 3.x JSON document. Swagger 2 and other formats stay out of the catalog.')
  }
  if (!isRecord(document.paths)) throw new Error('The OpenAPI document has no paths.')
  const sourceId = project.sources.find((source) => source.kind === 'openapi')?.id ?? createId('source')
  const title = isRecord(document.info) && typeof document.info.title === 'string' ? document.info.title : 'OpenAPI'
  const schemas = isRecord(document.components) && isRecord(document.components.schemas) ? document.components.schemas : {}
  const operations = collectOperations(document.paths, schemas)
  const security = securitySchemes(document)
  const next: AnnotationProject = {
    ...project,
    sources: project.sources.some((source) => source.id === sourceId)
      ? project.sources.map((source) => (source.id === sourceId ? { ...source, name: title, importedAt, fingerprint: fingerprint(document.paths) } : source))
      : [...project.sources, { id: sourceId, kind: 'openapi', name: title, importedAt, fingerprint: fingerprint(document.paths) }],
    authProfiles: mergeProfiles(project.authProfiles, security)
  }
  const report: ImportReport = { changes: [] }
  const seen = new Set<string>()
  for (const operation of operations) {
    const key = operationKey(operation.method, operation.path)
    seen.add(key)
    const byOperationId = operation.operationId
      ? next.operations.find((item) => item.operationId === operation.operationId)
      : undefined
    const byPath = next.operations.find((item) => operationKey(item.method, item.path) === key)
    const current = byPath ?? byOperationId
    if (current && byOperationId && byPath && byOperationId.id !== byPath.id) {
      report.changes.push({ key, status: 'ambiguous', detail: `${operation.name} matches more than one catalog entry.` })
      continue
    }
    if (!current) {
      next.operations = [...next.operations, { ...operation, id: createId('op'), sourceId, authProfileId: defaultProfile(next, document) }]
      report.changes.push({ key, status: 'added', detail: `${operation.method} ${operation.path} added.` })
      continue
    }
    const changed = current.path !== operation.path || current.name !== operation.name || JSON.stringify(current.requestBody) !== JSON.stringify(operation.requestBody)
    next.operations = next.operations.map((item) =>
      item.id === current.id
        ? {
            ...item,
            ...operation,
            id: current.id,
            source: 'openapi',
            sourceId,
            examples: current.examples,
            authProfileId: current.authProfileId ?? defaultProfile(next, document),
            availability: 'active'
          }
        : item
    )
    report.changes.push({ key, status: changed ? 'updated' : 'unchanged', detail: changed ? `${operation.method} ${operation.path} updated.` : `${key} unchanged.` })
  }
  next.operations = next.operations.map((operation) => {
    if (operation.source !== 'openapi' || operation.sourceId !== sourceId) return operation
    const key = operationKey(operation.method, operation.path)
    if (seen.has(key)) return operation
    report.changes.push({ key, status: 'missing', detail: `${operation.method} ${operation.path} is no longer in the OpenAPI document.` })
    return { ...operation, availability: 'missing' }
  })
  return { project: next, report }
}

function collectOperations(paths: Record<string, unknown>, schemas: Record<string, unknown>): CatalogOperation[] {
  const operations: CatalogOperation[] = []
  for (const [path, value] of Object.entries(paths)) {
    if (!isRecord(value)) continue
    for (const method of METHODS) {
      const entry = value[method.toLowerCase()]
      if (!isRecord(entry)) continue
      const name = typeof entry.operationId === 'string' ? entry.operationId : `${method} ${path}`
      operations.push({
        id: '',
        name,
        method,
        path: normalizePath(path),
        operationId: typeof entry.operationId === 'string' ? entry.operationId : undefined,
        source: 'openapi',
        summary: typeof entry.summary === 'string' ? entry.summary : undefined,
        parameters: readParameters(entry.parameters, value.parameters, schemas),
        requestBody: readBody(entry.requestBody, schemas),
        successResponses: readResponses(entry.responses, schemas, true),
        errorResponses: readResponses(entry.responses, schemas, false),
        examples: [],
        tags: Array.isArray(entry.tags) ? entry.tags.filter((tag): tag is string => typeof tag === 'string') : [],
        availability: 'active'
      })
    }
  }
  return operations
}

function readParameters(operationLevel: unknown, pathLevel: unknown, schemas: Record<string, unknown>): OperationParameter[] {
  const items = [...(Array.isArray(pathLevel) ? pathLevel : []), ...(Array.isArray(operationLevel) ? operationLevel : [])]
  return items.flatMap((item) => {
    if (!isRecord(item) || typeof item.name !== 'string') return []
    const location = item.in
    if (location !== 'path' && location !== 'query' && location !== 'header' && location !== 'cookie') return []
    return [{ name: item.name, in: location, required: item.required === true || location === 'path', schema: resolveSchema(item.schema, schemas) }]
  })
}

function readBody(value: unknown, schemas: Record<string, unknown>): SchemaNode | undefined {
  if (!isRecord(value) || !isRecord(value.content)) return undefined
  const json = value.content['application/json']
  if (!isRecord(json)) return undefined
  return resolveSchema(json.schema, schemas)
}

function readResponses(value: unknown, schemas: Record<string, unknown>, success: boolean) {
  if (!isRecord(value)) return []
  return Object.entries(value).flatMap(([status, response]) => {
    const code = Number(status)
    const ok = status === 'default' ? false : code >= 200 && code < 400
    if (ok !== success || !isRecord(response)) return []
    const content = isRecord(response.content) ? response.content['application/json'] : undefined
    const schema = isRecord(content) ? resolveSchema(content.schema, schemas) : undefined
    return [{ status, schema }]
  })
}

function resolveSchema(value: unknown, schemas: Record<string, unknown>, seen = new Set<string>()): SchemaNode {
  if (!isRecord(value)) return { type: 'unknown' }
  if (typeof value.$ref === 'string') {
    if (seen.has(value.$ref)) return { type: 'unknown', description: 'Circular schema reference.' }
    const name = value.$ref.split('/').at(-1)
    if (!name || !isRecord(schemas[name])) return { type: 'unknown' }
    seen.add(value.$ref)
    return resolveSchema(schemas[name], schemas, seen)
  }
  if (Array.isArray(value.allOf)) {
    const merged: SchemaNode = { type: 'object', properties: {}, required: [] }
    for (const part of value.allOf) {
      const schema = resolveSchema(part, schemas, seen)
      merged.properties = { ...merged.properties, ...schema.properties }
      merged.required = [...(merged.required ?? []), ...(schema.required ?? [])]
    }
    return merged
  }
  if (Array.isArray(value.oneOf) || Array.isArray(value.anyOf)) return { type: 'unknown', description: 'Union schema. Pick one shape before generation.' }
  const type = openApiType(value.type)
  const schema: SchemaNode = { type }
  if (typeof value.format === 'string') schema.format = value.format
  if (Array.isArray(value.enum)) schema.enumValues = value.enum.map((item) => String(item))
  if (Array.isArray(value.required)) schema.required = value.required.filter((item): item is string => typeof item === 'string')
  if (typeof value.description === 'string') schema.description = value.description
  if (typeof value.minLength === 'number') schema.minLength = value.minLength
  if (typeof value.maxLength === 'number') schema.maxLength = value.maxLength
  if (typeof value.minimum === 'number') schema.minimum = value.minimum
  if (typeof value.maximum === 'number') schema.maximum = value.maximum
  if (typeof value.pattern === 'string') schema.pattern = value.pattern
  if (isRecord(value.properties)) {
    schema.properties = {}
    for (const [key, child] of Object.entries(value.properties)) schema.properties[key] = resolveSchema(child, schemas, seen)
  }
  if (value.items !== undefined) schema.items = resolveSchema(value.items, schemas, seen)
  return schema
}

function openApiType(value: unknown): SchemaType {
  const raw = Array.isArray(value) ? value.find((item) => item !== 'null') : value
  if (raw === 'string' || raw === 'number' || raw === 'integer' || raw === 'boolean' || raw === 'object' || raw === 'array' || raw === 'null') return raw
  return 'unknown'
}

function securitySchemes(document: Record<string, unknown>): AuthProfile[] {
  const components = isRecord(document.components) ? document.components : {}
  const schemes = isRecord(components.securitySchemes) ? components.securitySchemes : {}
  const profiles: AuthProfile[] = []
  for (const [name, scheme] of Object.entries(schemes)) {
    if (!isRecord(scheme)) continue
    if (scheme.type === 'http' && scheme.scheme === 'bearer') profiles.push({ id: `auth-${name}`, name, kind: 'bearer', variableRef: '{{token}}' })
    else if (scheme.type === 'apiKey') profiles.push({ id: `auth-${name}`, name, kind: 'apiKey', headerName: typeof scheme.name === 'string' ? scheme.name : undefined, variableRef: '{{apiKey}}' })
    else if (scheme.type === 'oauth2') profiles.push({ id: `auth-${name}`, name, kind: 'oauth2', variableRef: '{{accessToken}}' })
    else if (scheme.type === 'http' && scheme.scheme === 'basic') profiles.push({ id: `auth-${name}`, name, kind: 'basic', variableRef: '{{basic}}' })
    else profiles.push({ id: `auth-${name}`, name, kind: 'unknown' })
  }
  return profiles
}

function mergeProfiles(current: AuthProfile[], incoming: AuthProfile[]): AuthProfile[] {
  let profiles = current
  for (const profile of incoming) {
    profiles = profiles.some((item) => item.id === profile.id) ? profiles : [...profiles, profile]
  }
  return profiles
}

function defaultProfile(project: AnnotationProject, document: Record<string, unknown>): string | undefined {
  if (!Array.isArray(document.security) || !isRecord(document.security[0])) return undefined
  const name = Object.keys(document.security[0])[0]
  return name ? project.authProfiles.find((profile) => profile.id === `auth-${name}`)?.id : undefined
}
