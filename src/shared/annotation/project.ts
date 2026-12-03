import { ANNOTATION_SCHEMA_VERSION } from './types.js'
import type {
  AnnotationProject,
  AuthProfile,
  BusinessRule,
  CatalogOperation,
  CodeScreen,
  ComponentContract,
  NodeBinding,
  PlanRecord,
  ProjectDocument,
  ProjectStore,
  ScreenState,
  SemanticTag
} from './types.js'

export function emptyPlan(): PlanRecord {
  return { framework: null, assumptions: [], extraCriteria: [], links: [] }
}

export function emptyScreenState(): ScreenState {
  return { form: [], server: [], ui: [], computed: [], storeRefs: [] }
}

export function emptyProject(fileKey: string): AnnotationProject {
  return {
    schemaVersion: ANNOTATION_SCHEMA_VERSION,
    fileKey,
    revision: 0,
    sources: [],
    authProfiles: [],
    operations: [],
    tags: [],
    rules: [],
    documents: [],
    stores: [],
    screens: [],
    bindings: [],
    annotations: [],
    components: [],
    migrationWarnings: [],
    plan: emptyPlan()
  }
}

export function createId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`
}

export function nextOperationId(project: AnnotationProject): string {
  let index = project.operations.length + 1
  const ids = new Set(project.operations.map((operation) => operation.id))
  while (ids.has(`op-${index}`)) index += 1
  return `op-${index}`
}

export function replaceById<T extends { id: string }>(items: T[], item: T): T[] {
  return items.some((entry) => entry.id === item.id) ? items.map((entry) => (entry.id === item.id ? item : entry)) : [...items, item]
}

export function addManualOperation(project: AnnotationProject, operation?: Partial<CatalogOperation>): AnnotationProject {
  const id = operation?.id ?? nextOperationId(project)
  const created: CatalogOperation = {
    id,
    name: operation?.name ?? 'API',
    method: operation?.method ?? 'GET',
    path: operation?.path ?? '/',
    source: 'manual',
    parameters: operation?.parameters ?? [],
    successResponses: operation?.successResponses ?? [],
    errorResponses: operation?.errorResponses ?? [],
    examples: operation?.examples ?? [],
    tags: operation?.tags ?? [],
    availability: 'active',
    summary: operation?.summary,
    requestBody: operation?.requestBody,
    authProfileId: operation?.authProfileId,
    operationId: operation?.operationId
  }
  return { ...project, operations: replaceById(project.operations, created) }
}

export function updateOperation(project: AnnotationProject, operation: CatalogOperation): AnnotationProject {
  return { ...project, operations: replaceById(project.operations, operation) }
}

export function operationReferences(project: AnnotationProject, operationId: string): string[] {
  const reasons: string[] = []
  for (const screen of project.screens) {
    if (screen.queries.some((query) => query.operationId === operationId)) reasons.push(`query on ${screen.name}`)
    for (const action of screen.actions) {
      const steps = [...action.steps, ...action.onSuccess, ...action.onFailure]
      if (steps.some((step) => step.type === 'call' && step.operationId === operationId)) reasons.push(`action ${action.name}`)
    }
  }
  for (const entry of project.annotations) {
    if ('operationId' in entry.data && entry.data.operationId === operationId) reasons.push(`${entry.category} annotation on ${entry.nodeId}`)
  }
  return reasons
}

export function deleteOperation(project: AnnotationProject, operationId: string): { project: AnnotationProject; error: string | null } {
  const reasons = operationReferences(project, operationId)
  if (reasons.length > 0) {
    return { project, error: `This API is used by ${reasons[0]}. Remove that use before deleting it.` }
  }
  return { project: { ...project, operations: project.operations.filter((operation) => operation.id !== operationId) }, error: null }
}

export function addScreen(project: AnnotationProject, name = 'Screen'): { project: AnnotationProject; screen: CodeScreen } {
  const screen: CodeScreen = {
    id: createId('screen'),
    name,
    route: null,
    frames: [],
    state: emptyScreenState(),
    queries: [],
    actions: [],
    ruleOverrides: []
  }
  return { project: { ...project, screens: [...project.screens, screen] }, screen }
}

export function updateScreen(project: AnnotationProject, screen: CodeScreen): AnnotationProject {
  return { ...project, screens: replaceById(project.screens, screen) }
}

export function removeScreen(project: AnnotationProject, screenId: string): AnnotationProject {
  return {
    ...project,
    screens: project.screens.filter((screen) => screen.id !== screenId),
    bindings: project.bindings.filter((binding) => binding.screenId !== screenId)
  }
}

export function upsertBinding(project: AnnotationProject, binding: NodeBinding): AnnotationProject {
  const rest = project.bindings.filter((item) => item.nodeId !== binding.nodeId)
  return { ...project, bindings: [...rest, binding] }
}

export function clearBinding(project: AnnotationProject, nodeId: string): AnnotationProject {
  return { ...project, bindings: project.bindings.filter((binding) => binding.nodeId !== nodeId) }
}

export function bindingFor(project: AnnotationProject, nodeId: string): NodeBinding | null {
  return project.bindings.find((binding) => binding.nodeId === nodeId) ?? null
}

export function upsertRule(project: AnnotationProject, rule: BusinessRule): AnnotationProject {
  return { ...project, rules: replaceById(project.rules, rule) }
}

export function removeRule(project: AnnotationProject, ruleId: string): AnnotationProject {
  return { ...project, rules: project.rules.filter((rule) => rule.id !== ruleId) }
}

export function upsertDocument(project: AnnotationProject, document: ProjectDocument): AnnotationProject {
  return { ...project, documents: replaceById(project.documents, document) }
}

export function removeDocument(project: AnnotationProject, documentId: string): AnnotationProject {
  return { ...project, documents: project.documents.filter((document) => document.id !== documentId) }
}

export function upsertStore(project: AnnotationProject, store: ProjectStore): AnnotationProject {
  return { ...project, stores: replaceById(project.stores, store) }
}

export function removeStore(project: AnnotationProject, storeId: string): AnnotationProject {
  return { ...project, stores: project.stores.filter((store) => store.id !== storeId) }
}

export function upsertTag(project: AnnotationProject, tag: SemanticTag): AnnotationProject {
  return { ...project, tags: replaceById(project.tags, tag) }
}

export function upsertAuthProfile(project: AnnotationProject, profile: AuthProfile): AnnotationProject {
  return { ...project, authProfiles: replaceById(project.authProfiles, profile) }
}

export function upsertComponent(project: AnnotationProject, component: ComponentContract): AnnotationProject {
  return { ...project, components: replaceById(project.components, component) }
}

export function detachedBindings(project: AnnotationProject, knownIds: ReadonlySet<string>): NodeBinding[] {
  return project.bindings.filter((binding) => !knownIds.has(binding.nodeId))
}

export function annotatedNodeIds(project: AnnotationProject, knownIds: ReadonlySet<string>): Set<string> {
  return new Set([...project.bindings, ...project.annotations].filter((entry) => knownIds.has(entry.nodeId)).map((entry) => entry.nodeId))
}
