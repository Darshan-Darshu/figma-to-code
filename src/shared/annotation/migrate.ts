import { createId, emptyProject, emptyScreenState } from './project.js'
import { isRecord, objectSchema } from './schema.js'
import type {
  ActionStep,
  AnnotationProject,
  CatalogOperation,
  HttpMethod,
  NodeBinding,
  NodeRole,
  RuleEffect,
  SchemaNode,
  SchemaType
} from './types.js'

const METHODS = new Set<HttpMethod>(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])

export function migrateV1(value: Record<string, unknown>, fileKey: string): { project: AnnotationProject; warnings: string[] } {
  const project = emptyProject(fileKey)
  const warnings: string[] = []
  const apis = Array.isArray(value.apis) ? value.apis : []
  const annotations = Array.isArray(value.annotations) ? value.annotations : []
  const screensByNode = new Map<string, string>()

  for (const item of apis) {
    const operation = readLegacyApi(item)
    if (!operation) {
      warnings.push('An API from the previous annotation file was skipped because it was incomplete.')
      continue
    }
    if (project.operations.some((entry) => entry.id === operation.id)) {
      warnings.push(`Duplicate API ${operation.id} was skipped.`)
      continue
    }
    project.operations.push(operation)
  }

  const imported = ensureScreen(project, 'screen-imported', 'Imported behavior')
  for (const item of annotations) {
    if (!isRecord(item) || typeof item.nodeId !== 'string' || !item.nodeId) {
      warnings.push('An annotation without a layer was skipped.')
      continue
    }
    if (typeof item.assetWarning === 'string' && item.assetWarning.trim()) {
      warnings.push(`Asset export note for ${item.nodeId} was kept out of the semantic annotation.`)
    }
    const binding = readLegacyBinding(project, item, imported.id, screensByNode, warnings)
    if (!binding) continue
    if (project.bindings.some((entry) => entry.nodeId === binding.nodeId)) {
      warnings.push(`Duplicate annotation for ${binding.nodeId} was skipped.`)
      continue
    }
    project.bindings.push(binding)
  }

  if (imported.frames.length === 0 && imported.actions.length === 0 && project.bindings.every((binding) => binding.screenId !== imported.id)) {
    project.screens = project.screens.filter((screen) => screen.id !== imported.id)
  }
  project.migrationWarnings = warnings
  return { project, warnings }
}

function readLegacyApi(value: unknown): CatalogOperation | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id || typeof value.name !== 'string') return null
  if (typeof value.method !== 'string' || !METHODS.has(value.method as HttpMethod) || typeof value.url !== 'string') return null
  const request = readLegacyFields(value.requestFields)
  const response = readLegacyFields(value.responseFields)
  if (!request || !response) return null
  return {
    id: value.id,
    name: value.name || value.id,
    method: value.method as HttpMethod,
    path: value.url || '/',
    source: 'manual',
    parameters: [],
    requestBody: request.properties && Object.keys(request.properties).length > 0 ? request : undefined,
    successResponses: response.properties && Object.keys(response.properties).length > 0 ? [{ status: '200', schema: response }] : [],
    errorResponses: [],
    examples: [],
    tags: [],
    availability: 'active'
  }
}

function readLegacyFields(value: unknown): SchemaNode | null {
  if (!Array.isArray(value)) return null
  const properties: Record<string, SchemaNode> = {}
  for (const item of value) {
    if (!isRecord(item) || typeof item.name !== 'string' || !item.name || typeof item.type !== 'string') return null
    properties[item.name] = { type: legacyType(item.type) }
  }
  return objectSchema(properties)
}

function legacyType(value: string): SchemaType {
  if (value === 'string' || value === 'number' || value === 'boolean' || value === 'object' || value === 'array') return value
  return 'unknown'
}

function readLegacyBinding(
  project: AnnotationProject,
  value: Record<string, unknown>,
  importedScreenId: string,
  screensByNode: Map<string, string>,
  warnings: string[]
): NodeBinding | null {
  const nodeId = value.nodeId
  if (typeof nodeId !== 'string') return null
  const bindingId = `bind-${nodeId.replace(/[^A-Za-z0-9]+/g, '-')}`
  const role = legacyRole(value)
  let screenId = importedScreenId
  const steps = readLegacyFlow(project, value.flow, screensByNode, warnings)
  if (steps.length > 0) {
    const screen = ensureScreen(project, importedScreenId, 'Imported behavior')
    screen.actions.push({
      id: createId('action'),
      name: `Flow ${nodeId}`,
      steps,
      onSuccess: [],
      onFailure: []
    })
    const navigates = steps.find((step) => step.type === 'navigate')
    if (navigates && navigates.type === 'navigate') screenId = navigates.screenId
  }
  const validation = legacyValidation(value.validation)
  if (validation) {
    project.rules.push({
      id: createId('rule'),
      title: `Validation for ${nodeId}`,
      description: 'Migrated from the layer annotation.',
      category: 'validation',
      selector: { kind: 'binding', bindingId },
      effect: validation,
      severity: 'error',
      source: 'imported'
    })
  }
  const mapping = isRecord(value.mapping) ? value.mapping : null
  const path = mapping && typeof mapping.fieldPath === 'string' && mapping.fieldPath
    ? `${mapping.direction === 'request' ? 'body' : 'response'}.${mapping.fieldPath}`
    : undefined
  const expression = typeof value.expression === 'string' ? value.expression.trim() : ''
  if (!path && !validation && steps.length === 0 && !expression) return null
  if (expression) {
    const screen = project.screens.find((item) => item.id === screenId)
    screen?.state.computed.push({ id: createId('computed'), name: `expr_${nodeId.replace(/[^A-Za-z0-9]+/g, '_')}`, expression })
  }
  return {
    id: bindingId,
    nodeId,
    screenId,
    role,
    path,
    actionId: steps.length > 0 ? project.screens.find((screen) => screen.id === importedScreenId)?.actions.at(-1)?.id : undefined,
    ruleOverrides: [],
    selectedRuleIds: [],
    tag: guessTag(path)
  }
}

function legacyRole(value: Record<string, unknown>): NodeRole {
  const mapping = isRecord(value.mapping) ? value.mapping : null
  const target = mapping?.target
  if (target === 'items') return 'list'
  if (target === 'image') return 'image'
  if (target === 'value') return 'input'
  if (Array.isArray(value.flow) && value.flow.length > 0) return 'button'
  return 'text'
}

function legacyValidation(value: unknown): RuleEffect | null {
  if (!isRecord(value) || !Array.isArray(value.presets)) return null
  const presets = value.presets.filter((preset): preset is string => typeof preset === 'string')
  if (presets.length === 0 && typeof value.expression !== 'string') return null
  const effect: Extract<RuleEffect, { kind: 'validation' }> = { kind: 'validation' }
  if (presets.includes('required')) effect.required = true
  if (presets.includes('email')) effect.format = 'email'
  if (presets.includes('url')) effect.format = 'url'
  if (typeof value.pattern === 'string' && value.pattern) effect.pattern = value.pattern
  if (typeof value.min === 'number') effect.min = value.min
  if (typeof value.max === 'number') effect.max = value.max
  if (presets.includes('minLength') && typeof value.min === 'number') effect.minLength = value.min
  if (presets.includes('maxLength') && typeof value.max === 'number') effect.maxLength = value.max
  if (typeof value.expression === 'string' && value.expression.trim()) effect.message = value.expression.trim()
  return effect
}

function readLegacyFlow(
  project: AnnotationProject,
  value: unknown,
  screensByNode: Map<string, string>,
  warnings: string[]
): ActionStep[] {
  if (!Array.isArray(value)) return []
  const steps: ActionStep[] = []
  for (const item of value) {
    if (!isRecord(item) || typeof item.type !== 'string') {
      warnings.push('A flow step was skipped because its type was missing.')
      continue
    }
    if (item.type === 'callApi' && typeof item.apiId === 'string') {
      steps.push({ type: 'call', operationId: item.apiId, requestMap: [] })
    } else if (item.type === 'navigate' && typeof item.screenNodeId === 'string') {
      steps.push({ type: 'navigate', screenId: screenForFrame(project, item.screenNodeId, screensByNode) })
    } else if (item.type === 'setValue' && typeof item.fieldPath === 'string') {
      steps.push({ type: 'setState', target: item.fieldPath, value: typeof item.value === 'string' ? item.value : '' })
    } else {
      warnings.push('A flow step was skipped because it was incomplete.')
    }
  }
  return steps
}

function screenForFrame(project: AnnotationProject, nodeId: string, screensByNode: Map<string, string>): string {
  const existing = screensByNode.get(nodeId)
  if (existing) return existing
  const id = `screen-${nodeId.replace(/[^A-Za-z0-9]+/g, '-')}`
  screensByNode.set(nodeId, id)
  project.screens.push({
    id,
    name: `Screen ${nodeId}`,
    route: null,
    frames: [{ nodeId, role: 'default', featureName: 'default' }],
    state: emptyScreenState(),
    queries: [],
    actions: [],
    ruleOverrides: []
  })
  return id
}

function ensureScreen(project: AnnotationProject, id: string, name: string) {
  const found = project.screens.find((screen) => screen.id === id)
  if (found) return found
  const screen = {
    id,
    name,
    route: null,
    frames: [],
    state: emptyScreenState(),
    queries: [],
    actions: [],
    ruleOverrides: []
  }
  project.screens.push(screen)
  return screen
}

function guessTag(path: string | undefined): string | undefined {
  if (!path) return undefined
  const leaf = path.split('.').at(-1)?.replace(/\[\]$/, '')
  if (!leaf) return undefined
  if (/email/i.test(leaf)) return 'email'
  if (/phone/i.test(leaf)) return 'phone'
  if (/amount|price|total/i.test(leaf)) return 'money'
  return undefined
}
