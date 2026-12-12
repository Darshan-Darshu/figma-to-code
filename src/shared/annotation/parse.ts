import { applyMarkup } from './markup.js'
import { normalizeFramework } from '../generation/adapter.js'
import { readNodeAnnotations } from './entries.js'
import { readPermissionConfig } from './permissions.js'
import { migrateV1 } from './migrate.js'
import { emptyPlan, emptyProject, emptyScreenState } from './project.js'
import { isRecord } from './schema.js'
import type {
  ActionStep,
  AnnotationProject,
  AuthProfile,
  BusinessRule,
  CatalogOperation,
  CodeScreen,
  ComponentContract,
  FieldMap,
  FrameRole,
  HttpMethod,
  NodeBinding,
  NodeEvent,
  NodeRole,
  PlanAssumption,
  PlanCriterion,
  PlanLink,
  PlanRecord,
  ProjectDocument,
  ProjectStore,
  RuleEffect,
  RuleOverride,
  RuleSelector,
  SchemaNode,
  SchemaType,
  ScreenAction,
  ScreenFrame,
  ScreenQuery,
  ScreenState,
  SemanticTag
} from './types.js'

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
const EVENTS: readonly NodeEvent[] = ['click', 'change', 'submit', 'select']
const ROLES: readonly NodeRole[] = ['text', 'input', 'button', 'list', 'image', 'form', 'container', 'component']
const FRAMES: readonly FrameRole[] = ['default', 'loading', 'empty', 'error', 'success', 'step', 'overlay', 'modal', 'drawer', 'popover', 'chrome', 'tab', 'custom']
const SCHEMA_TYPES: readonly SchemaType[] = ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null', 'unknown']

export interface LoadedProject {
  project: AnnotationProject
  corrupt: boolean
  warnings: string[]
}

export function loadProject(value: unknown, fileKey: string): LoadedProject {
  if (!isRecord(value) || value.fileKey !== fileKey) {
    return { project: emptyProject(fileKey), corrupt: true, warnings: [] }
  }
  if (value.schemaVersion === undefined && Array.isArray(value.apis) && Array.isArray(value.annotations)) {
    const migrated = migrateV1(value, fileKey)
    const markup = applyMarkup(migrated.project)
    return { project: migrated.project, corrupt: false, warnings: [...migrated.warnings, ...markup] }
  }
  if (value.schemaVersion !== 2 && value.schemaVersion !== 3) {
    return { project: emptyProject(fileKey), corrupt: true, warnings: [] }
  }
  return readVersionedProject(value, fileKey)
}

function readVersionedProject(value: Record<string, unknown>, fileKey: string): LoadedProject {
  const project = emptyProject(fileKey)
  const warnings: string[] = []
  project.revision = typeof value.revision === 'number' && value.revision >= 0 ? Math.floor(value.revision) : 0
  project.sources = readArray(value.sources, readSource, warnings, 'source')
  project.authProfiles = readArray(value.authProfiles, readAuth, warnings, 'auth profile')
  project.operations = readArray(value.operations, readOperation, warnings, 'operation')
  project.tags = readArray(value.tags, readTag, warnings, 'tag')
  project.rules = readArray(value.rules, readRule, warnings, 'rule')
  project.documents = readArray(value.documents, readDocument, warnings, 'document')
  project.stores = readArray(value.stores, readStore, warnings, 'store')
  project.screens = readArray(value.screens, readScreen, warnings, 'screen')
  project.bindings = readArray(value.bindings, readBinding, warnings, 'binding')
  const entries = readNodeAnnotations(value.schemaVersion === 2 ? [] : value.annotations)
  const frameErrors = Array.isArray(value.screens) ? value.screens.flatMap((screen) => {
    if (!isRecord(screen) || !Array.isArray(screen.frames)) return []
    return screen.frames.flatMap((frame) => {
      if (!isRecord(frame)) return []
      const invalidRender = frame.renderMode !== undefined && !['page', 'modal', 'drawer', 'popover'].includes(String(frame.renderMode))
      const invalidParent = frame.parentFeature !== undefined && typeof frame.parentFeature !== 'string'
      return invalidRender || invalidParent ? [`Frame ${String(frame.nodeId)} contains invalid ownership metadata. The project was not saved.`] : []
    })
  }) : []
  project.annotations = entries.annotations
  project.components = readArray(value.components, readComponent, warnings, 'component')
  const permissions = readPermissionConfig(value)
  project.roles = permissions.roles
  project.permissionGates = permissions.gates
  project.roleSource = permissions.roleSource
  project.migrationWarnings = Array.isArray(value.migrationWarnings)
    ? value.migrationWarnings.filter((item): item is string => typeof item === 'string')
    : []
  project.plan = readPlan(value.plan)
  dedupe(project, warnings)
  const markup = applyMarkup(project)
  return { project, corrupt: entries.errors.length > 0 || frameErrors.length > 0 || permissions.errors.length > 0, warnings: [...warnings, ...entries.errors, ...frameErrors, ...permissions.errors, ...markup] }
}

function readArray<T>(value: unknown, read: (item: unknown) => T | null, warnings: string[], label: string): T[] {
  if (!Array.isArray(value)) return []
  const items: T[] = []
  for (const item of value) {
    const parsed = read(item)
    if (!parsed) warnings.push(`A ${label} was skipped because it was incomplete.`)
    else items.push(parsed)
  }
  return items
}

function dedupe(project: AnnotationProject, warnings: string[]): void {
  project.operations = unique(project.operations, warnings, 'operation')
  project.screens = unique(project.screens, warnings, 'screen')
  project.rules = unique(project.rules, warnings, 'rule')
  project.documents = unique(project.documents, warnings, 'document')
  project.bindings = uniqueBy(project.bindings, (binding) => binding.nodeId, warnings, 'binding')
}

function unique<T extends { id: string }>(items: T[], warnings: string[], label: string): T[] {
  return uniqueBy(items, (item) => item.id, warnings, label)
}

function uniqueBy<T>(items: T[], key: (item: T) => string, warnings: string[], label: string): T[] {
  const seen = new Set<string>()
  const result: T[] = []
  for (const item of items) {
    const id = key(item)
    if (seen.has(id)) {
      warnings.push(`A duplicate ${label} was skipped.`)
      continue
    }
    seen.add(id)
    result.push(item)
  }
  return result
}

function readSource(value: unknown): AnnotationProject['sources'][number] | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id) return null
  if (value.kind !== 'openapi' && value.kind !== 'postman') return null
  if (typeof value.name !== 'string' || typeof value.importedAt !== 'string' || typeof value.fingerprint !== 'string') return null
  return { id: value.id, kind: value.kind, name: value.name, importedAt: value.importedAt, fingerprint: value.fingerprint }
}

function readAuth(value: unknown): AuthProfile | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') return null
  const kinds = ['none', 'bearer', 'apiKey', 'basic', 'oauth2', 'unknown'] as const
  if (!kinds.includes(value.kind as AuthProfile['kind'])) return null
  return {
    id: value.id,
    name: value.name,
    kind: value.kind as AuthProfile['kind'],
    headerName: text(value.headerName),
    variableRef: text(value.variableRef)
  }
}

function readOperation(value: unknown): CatalogOperation | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id || typeof value.name !== 'string') return null
  if (!isMethod(value.method) || typeof value.path !== 'string') return null
  const source = value.source === 'openapi' || value.source === 'postman' || value.source === 'manual' ? value.source : null
  if (!source) return null
  return {
    id: value.id,
    name: value.name,
    method: value.method,
    path: value.path,
    operationId: text(value.operationId),
    source,
    sourceId: text(value.sourceId),
    summary: text(value.summary),
    parameters: Array.isArray(value.parameters) ? value.parameters.flatMap((item) => readParameter(item) ?? []) : [],
    requestBody: readSchema(value.requestBody) ?? undefined,
    successResponses: readResponses(value.successResponses),
    errorResponses: readResponses(value.errorResponses),
    examples: Array.isArray(value.examples) ? value.examples.flatMap((item) => readExample(item) ?? []) : [],
    authProfileId: text(value.authProfileId),
    tags: strings(value.tags),
    availability: value.availability === 'missing' ? 'missing' : 'active'
  }
}

function readParameter(value: unknown) {
  if (!isRecord(value) || typeof value.name !== 'string' || !value.name) return null
  const locations = ['path', 'query', 'header', 'cookie'] as const
  if (!locations.includes(value.in as 'path')) return null
  return { name: value.name, in: value.in as 'path' | 'query' | 'header' | 'cookie', required: value.required === true, schema: readSchema(value.schema) ?? { type: 'unknown' as const } }
}

function readResponses(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!isRecord(item) || typeof item.status !== 'string') return []
    return [{ status: item.status, schema: readSchema(item.schema) ?? undefined }]
  })
}

function readExample(value: unknown) {
  if (!isRecord(value) || typeof value.name !== 'string') return null
  const headers = isRecord(value.headers) ? Object.fromEntries(Object.entries(value.headers).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : undefined
  return {
    name: value.name,
    requestBody: value.requestBody,
    status: typeof value.status === 'number' ? value.status : undefined,
    responseBody: value.responseBody,
    headers
  }
}

function readSchema(value: unknown): SchemaNode | null {
  if (!isRecord(value) || typeof value.type !== 'string' || !(SCHEMA_TYPES as readonly string[]).includes(value.type)) return null
  const schema: SchemaNode = { type: value.type as SchemaType }
  if (typeof value.format === 'string') schema.format = value.format
  if (Array.isArray(value.enumValues)) schema.enumValues = value.enumValues.filter((item): item is string => typeof item === 'string')
  if (Array.isArray(value.required)) schema.required = value.required.filter((item): item is string => typeof item === 'string')
  if (isRecord(value.properties)) {
    schema.properties = {}
    for (const [key, child] of Object.entries(value.properties)) {
      const parsed = readSchema(child)
      if (parsed) schema.properties[key] = parsed
    }
  }
  const items = readSchema(value.items)
  if (items) schema.items = items
  for (const key of ['minLength', 'maxLength', 'minimum', 'maximum'] as const) {
    if (typeof value[key] === 'number') schema[key] = value[key]
  }
  if (typeof value.pattern === 'string') schema.pattern = value.pattern
  if (typeof value.description === 'string') schema.description = value.description
  return schema
}

function readTag(value: unknown): SemanticTag | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') return null
  return { id: value.id, name: value.name, description: typeof value.description === 'string' ? value.description : '' }
}

function readRule(value: unknown): BusinessRule | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.title !== 'string') return null
  const selector = readSelector(value.selector)
  const effect = readEffect(value.effect)
  if (!selector || !effect) return null
  return {
    id: value.id,
    title: value.title,
    description: typeof value.description === 'string' ? value.description : '',
    category: typeof value.category === 'string' ? value.category : 'general',
    selector,
    effect,
    severity: value.severity === 'warning' ? 'warning' : 'error',
    source: value.source === 'imported' ? 'imported' : 'manual',
    note: text(value.note)
  }
}

function readDocument(value: unknown): ProjectDocument | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id) return null
  if (typeof value.name !== 'string' || typeof value.text !== 'string') return null
  return { id: value.id, name: value.name, text: value.text.slice(0, 16_000) }
}

function readSelector(value: unknown): RuleSelector | null {
  if (!isRecord(value) || typeof value.kind !== 'string') return null
  if (value.kind === 'tag' && typeof value.tag === 'string') return { kind: 'tag', tag: value.tag }
  if (value.kind === 'path' && typeof value.path === 'string') return { kind: 'path', path: value.path }
  if (value.kind === 'format' && typeof value.format === 'string') return { kind: 'format', format: value.format }
  if (value.kind === 'role' && isRole(value.role)) return { kind: 'role', role: value.role }
  if (value.kind === 'screen' && typeof value.screenId === 'string') return { kind: 'screen', screenId: value.screenId }
  if (value.kind === 'binding' && typeof value.bindingId === 'string') return { kind: 'binding', bindingId: value.bindingId }
  return null
}

function readEffect(value: unknown): RuleEffect | null {
  if (!isRecord(value) || typeof value.kind !== 'string') return null
  if (value.kind === 'validation') {
    return {
      kind: 'validation',
      required: value.required === true ? true : undefined,
      format: text(value.format),
      pattern: text(value.pattern),
      min: number(value.min),
      max: number(value.max),
      minLength: number(value.minLength),
      maxLength: number(value.maxLength),
      message: text(value.message)
    }
  }
  if (value.kind === 'format' && typeof value.transform === 'string') {
    const transforms = ['trim', 'lowercase', 'uppercase', 'currency', 'phone'] as const
    if (!transforms.includes(value.transform as 'trim')) return null
    return { kind: 'format', transform: value.transform as 'trim' }
  }
  if (value.kind === 'visibility' && typeof value.when === 'string') return { kind: 'visibility', when: value.when }
  if (value.kind === 'authorization' && typeof value.profileId === 'string') return { kind: 'authorization', profileId: value.profileId }
  if (value.kind === 'payload' && typeof value.transform === 'string') return { kind: 'payload', transform: value.transform }
  if (value.kind === 'default' && typeof value.value === 'string') return { kind: 'default', value: value.value }
  if (value.kind === 'message' && typeof value.text === 'string') return { kind: 'message', text: value.text }
  if (value.kind === 'note' && typeof value.text === 'string') return { kind: 'note', text: value.text }
  return null
}

function readStore(value: unknown): ProjectStore | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string' || !Array.isArray(value.fields)) return null
  const fields = value.fields.flatMap((item) => {
    if (!isRecord(item) || typeof item.name !== 'string' || typeof item.type !== 'string') return []
    return [{ name: item.name, type: item.type, tag: text(item.tag) }]
  })
  return { id: value.id, name: value.name, fields }
}

function readScreen(value: unknown): CodeScreen | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') return null
  return {
    id: value.id,
    name: value.name,
    route: typeof value.route === 'string' && value.route.trim() ? value.route.trim() : null,
    frames: Array.isArray(value.frames) ? value.frames.flatMap((item) => readFrame(item) ?? []) : [],
    state: readState(value.state),
    queries: Array.isArray(value.queries) ? value.queries.flatMap((item) => readQuery(item) ?? []) : [],
    actions: Array.isArray(value.actions) ? value.actions.flatMap((item) => readAction(item) ?? []) : [],
    ruleOverrides: readOverrides(value.ruleOverrides)
  }
}

function readFrame(value: unknown): ScreenFrame | null {
  if (!isRecord(value) || typeof value.nodeId !== 'string' || typeof value.featureName !== 'string') return null
  if (!FRAMES.includes(value.role as FrameRole)) return null
  if (value.renderMode !== undefined && !['page', 'modal', 'drawer', 'popover'].includes(String(value.renderMode))) return null
  return {
    nodeId: value.nodeId, role: value.role as FrameRole, featureName: value.featureName,
    ...(value.renderMode !== undefined ? { renderMode: value.renderMode as ScreenFrame['renderMode'] } : {}),
    ...(typeof value.parentFeature === 'string' && value.parentFeature ? { parentFeature: value.parentFeature } : {})
  }
}

function readState(value: unknown): ScreenState {
  if (!isRecord(value)) return emptyScreenState()
  return {
    form: readFields(value.form),
    server: readFields(value.server),
    ui: readFields(value.ui),
    computed: Array.isArray(value.computed)
      ? value.computed.flatMap((item) => {
          if (!isRecord(item) || typeof item.id !== 'string' || typeof item.name !== 'string' || typeof item.expression !== 'string') return []
          return [{ id: item.id, name: item.name, expression: item.expression }]
        })
      : [],
    storeRefs: Array.isArray(value.storeRefs)
      ? value.storeRefs.flatMap((item) => {
          if (!isRecord(item) || typeof item.storeId !== 'string') return []
          const mode = item.mode === 'write' || item.mode === 'readWrite' ? item.mode : 'read'
          return [{ storeId: item.storeId, mode, fields: strings(item.fields) }]
        })
      : []
  }
}

function readFields(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.name !== 'string' || typeof item.type !== 'string') return []
    return [{ id: item.id, name: item.name, type: item.type, tag: text(item.tag), initial: text(item.initial) }]
  })
}

function readQuery(value: unknown): ScreenQuery | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string' || typeof value.operationId !== 'string') return null
  return {
    id: value.id,
    name: value.name,
    operationId: value.operationId,
    trigger: value.trigger === 'dependency' ? 'dependency' : 'enter',
    requestMap: readMaps(value.requestMap),
    loadingFeature: text(value.loadingFeature),
    emptyFeature: text(value.emptyFeature),
    successFeature: text(value.successFeature),
    errorFeature: text(value.errorFeature),
    cache: value.cache === 'always' ? 'always' : 'reusable'
  }
}

function readAction(value: unknown): ScreenAction | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') return null
  return {
    id: value.id,
    name: value.name,
    precondition: text(value.precondition),
    steps: readSteps(value.steps),
    onSuccess: readSteps(value.onSuccess),
    onFailure: readSteps(value.onFailure)
  }
}

function readSteps(value: unknown): ActionStep[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => readStep(item) ?? [])
}

function readStep(value: unknown): ActionStep | null {
  if (!isRecord(value) || typeof value.type !== 'string') return null
  if (value.type === 'call' && typeof value.operationId === 'string') return { type: 'call', operationId: value.operationId, requestMap: readMaps(value.requestMap) }
  if (value.type === 'setState' && typeof value.target === 'string' && typeof value.value === 'string') return { type: 'setState', target: value.target, value: value.value }
  if (value.type === 'feature' && typeof value.featureName === 'string') return { type: 'feature', featureName: value.featureName }
  if (value.type === 'navigate' && typeof value.screenId === 'string') return { type: 'navigate', screenId: value.screenId }
  return null
}

function readMaps(value: unknown): FieldMap[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!isRecord(item) || typeof item.from !== 'string' || typeof item.to !== 'string') return []
    return [{ from: item.from, to: item.to }]
  })
}

function readOverrides(value: unknown): RuleOverride[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!isRecord(item) || typeof item.ruleId !== 'string') return []
    const mode = item.mode === 'disable' || item.mode === 'override' ? item.mode : 'inherit'
    const effect = readEffect(item.effect) ?? undefined
    return [{ ruleId: item.ruleId, mode, effect }]
  })
}

function readBinding(value: unknown): NodeBinding | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.nodeId !== 'string' || typeof value.screenId !== 'string') return null
  if (!isRole(value.role)) return null
  return {
    id: value.id,
    nodeId: value.nodeId,
    screenId: value.screenId,
    role: value.role,
    path: text(value.path),
    actionId: text(value.actionId),
    event: isEvent(value.event) ? value.event : undefined,
    repeatOf: text(value.repeatOf),
    note: text(value.note),
    tag: text(value.tag),
    componentId: text(value.componentId),
    ...(isRecord(value.componentProps) ? { componentProps: structuredClone(value.componentProps) } : {}),
    ...(isRecord(value.componentSlots) ? { componentSlots: Object.fromEntries(Object.entries(value.componentSlots).map(([name, nodes]) => [name, strings(nodes)])) } : {}),
    selectedRuleIds: strings(value.selectedRuleIds),
    ruleOverrides: readOverrides(value.ruleOverrides)
  }
}

function readComponent(value: unknown): ComponentContract | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') return null
  const props = Array.isArray(value.props)
    ? value.props.flatMap((item) => {
        if (!isRecord(item) || typeof item.name !== 'string' || typeof item.type !== 'string') return []
        return [{ name: item.name, type: item.type, tag: text(item.tag),
          ...(typeof item.required === 'boolean' ? { required: item.required } : {}),
          ...(['manual', 'catalog', 'code'].includes(String(item.requiredSource)) ? { requiredSource: item.requiredSource as 'manual' | 'catalog' | 'code' } : {}),
          ...(item.defaultValue !== undefined ? { defaultValue: structuredClone(item.defaultValue) } : {}),
          ...(typeof item.figmaProperty === 'string' ? { figmaProperty: item.figmaProperty } : {})
        }]
      })
    : []
  const events = Array.isArray(value.events)
    ? value.events.flatMap((item) => (isRecord(item) && typeof item.name === 'string' ? [{ name: item.name }] : []))
    : []
  return { id: value.id, name: value.name, figmaName: text(value.figmaName), props, events,
    ...(typeof value.libraryKey === 'string' ? { libraryKey: value.libraryKey } : {}),
    ...(typeof value.codeName === 'string' ? { codeName: value.codeName } : {}),
    ...(Array.isArray(value.slots) ? { slots: value.slots.flatMap((slot) => isRecord(slot) && typeof slot.name === 'string' && typeof slot.required === 'boolean' ? [{ name: slot.name, required: slot.required }] : []) } : {})
  }
}

function readPlan(value: unknown): PlanRecord {
  const plan = emptyPlan()
  if (!isRecord(value)) return plan
  if (typeof value.framework === 'string' && value.framework.trim()) plan.framework = normalizeFramework(value.framework) ?? value.framework.trim()
  plan.assumptions = readAssumptions(value.assumptions)
  plan.extraCriteria = readCriteria(value.extraCriteria)
  plan.links = readLinks(value.links)
  return plan
}

function readAssumptions(value: unknown): PlanAssumption[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id || typeof item.text !== 'string') return []
    return [{ id: item.id, text: item.text }]
  })
}

function readCriteria(value: unknown): PlanCriterion[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!isRecord(item) || typeof item.requirementId !== 'string' || !item.requirementId) return []
    const criteria = strings(item.criteria).map((line) => line.trim()).filter(Boolean)
    return [{ requirementId: item.requirementId, criteria }]
  })
}

function readLinks(value: unknown): PlanLink[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!isRecord(item) || typeof item.requirementId !== 'string' || typeof item.screenRequirementId !== 'string') return []
    if (!item.requirementId || !item.screenRequirementId) return []
    return [{ requirementId: item.requirementId, screenRequirementId: item.screenRequirementId }]
  })
}

function isMethod(value: unknown): value is HttpMethod {
  return typeof value === 'string' && (METHODS as readonly string[]).includes(value)
}

function isEvent(value: unknown): value is NodeEvent {
  return typeof value === 'string' && (EVENTS as readonly string[]).includes(value)
}

function isRole(value: unknown): value is NodeRole {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value)
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}
