import { isRecord } from './schema.js'
import { permissionDiagnostics } from './permissions.js'
import type { AnnotationCategory, AnnotationData, AnnotationProject, Diagnostic, NodeAnnotation } from './types.js'

type Validator = (value: unknown) => boolean
type DataShape<Category extends AnnotationCategory> = { [Field in keyof AnnotationData[Category]]-?: Validator }

const string: Validator = (value) => typeof value === 'string'
const optional = (validate: Validator): Validator => (value) => value === undefined || validate(value)
const oneOf = (...values: string[]): Validator => (value) => typeof value === 'string' && values.includes(value)
const arrayOf = (validate: Validator): Validator => (value) => Array.isArray(value) && value.every(validate)
const positive: Validator = (value) => typeof value === 'number' && Number.isFinite(value) && value > 0
const coordinate: Validator = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1

function objectOf(shape: Record<string, Validator>): Validator {
  return (value) => isRecord(value)
    && Object.keys(value).every((key) => Object.hasOwn(shape, key))
    && Object.entries(shape).every(([key, validate]) => validate(value[key]))
}

const shapes: { [Category in AnnotationCategory]: DataShape<Category> } = {
  Swagger: { operationId: string, queryId: optional(string), actionId: optional(string), mockData: optional(string) },
  Interaction: {
    trigger: oneOf('mount', 'click', 'pullToRefresh', 'change', 'scroll', 'submit', 'select'),
    actionId: string,
    navigationType: optional(oneOf('push', 'modal', 'drawer', 'tabSwitch', 'pop', 'none')),
    clarifyingNote: optional(string)
  },
  Permission: { requiredRoles: arrayOf(string), gateId: optional(string) },
  Accessibility: { accessibleName: string, role: optional(string) },
  Content: { description: string },
  State: { stateType: oneOf('loading', 'empty', 'error', 'success', 'idle'), description: string, operationId: optional(string) },
  API: { description: string, operationId: optional(string), bindingId: optional(string) },
  Form: { formId: string, submitActionId: optional(string), fieldBindingIds: optional(arrayOf(string)), validationMode: optional(oneOf('onBlur', 'onChange', 'onSubmit')) },
  Asset: {
    altText: string,
    exportName: optional(string),
    breakpoints: optional(arrayOf(objectOf({ name: string, width: positive, height: positive }))),
    focalPoint: optional(objectOf({ x: coordinate, y: coordinate }))
  },
  Notes: { content: string }
}

export const ANNOTATION_CATEGORIES = Object.keys(shapes) as AnnotationCategory[]

export function isNodeAnnotation(value: unknown): value is NodeAnnotation {
  if (!isRecord(value) || typeof value.category !== 'string' || !Object.hasOwn(shapes, value.category)) return false
  const shape = shapes[value.category as AnnotationCategory]
  return objectOf({
    id: (id) => typeof id === 'string' && id.trim().length > 0,
    nodeId: (nodeId) => typeof nodeId === 'string' && nodeId.trim().length > 0,
    screenId: optional(string),
    category: oneOf(...ANNOTATION_CATEGORIES),
    data: objectOf(shape),
    customFields: arrayOf(objectOf({ key: string, value: string })),
    source: oneOf('manual', 'ai'),
    expanded: (expanded) => typeof expanded === 'boolean'
  })(value)
}

export function readNodeAnnotations(value: unknown): { annotations: NodeAnnotation[]; errors: string[] } {
  if (!Array.isArray(value)) return { annotations: [], errors: ['Annotation entries must be an array.'] }
  const annotations: NodeAnnotation[] = []
  const errors: string[] = []
  const ids = new Set<string>()
  for (const [index, item] of value.entries()) {
    if (!isNodeAnnotation(item)) {
      errors.push(`Annotation entry ${index + 1} is invalid or contains unsupported fields. The project was not saved.`)
    } else if (ids.has(item.id)) {
      errors.push(`Annotation entry ${item.id} has a duplicate ID. The project was not saved.`)
    } else {
      ids.add(item.id)
      annotations.push(structuredClone(item))
    }
  }
  return { annotations, errors }
}

export function upsertAnnotation(project: AnnotationProject, annotation: NodeAnnotation): AnnotationProject {
  if (!isNodeAnnotation(annotation)) throw new Error('Invalid annotation entry.')
  const previous = project.annotations.find((entry) => entry.id === annotation.id)
  if (previous && (previous.nodeId !== annotation.nodeId || previous.category !== annotation.category)) {
    throw new Error('An existing annotation cannot change its node or category.')
  }
  const next = structuredClone(annotation)
  return {
    ...project,
    annotations: previous
      ? project.annotations.map((entry) => entry.id === next.id ? next : entry)
      : [...project.annotations, next]
  }
}

export function removeAnnotation(project: AnnotationProject, annotationId: string): AnnotationProject {
  return { ...project, annotations: project.annotations.filter((annotation) => annotation.id !== annotationId) }
}

export function annotationsForNode(project: AnnotationProject, nodeId: string): NodeAnnotation[] {
  return project.annotations.filter((annotation) => annotation.nodeId === nodeId)
}

export function annotationsForScreen(project: AnnotationProject, screenId: string, parents?: ReadonlyMap<string, string | null>): NodeAnnotation[] {
  const roots = new Set(project.screens.find((screen) => screen.id === screenId)?.frames.map((frame) => frame.nodeId) ?? [])
  const bindings = new Set(project.bindings.filter((binding) => binding.screenId === screenId).map((binding) => binding.nodeId))
  return project.annotations.filter((entry) => {
    if (entry.screenId) return entry.screenId === screenId
    if (bindings.has(entry.nodeId)) return true
    const seen = new Set<string>()
    let current: string | null = entry.nodeId
    while (current && !seen.has(current)) {
      if (roots.has(current)) return true
      seen.add(current)
      current = parents?.get(current) ?? null
    }
    return false
  })
}

export function annotationDiagnostics(project: AnnotationProject, entry: NodeAnnotation, screenId: string, knownIds?: ReadonlySet<string>): Diagnostic[] {
  const screen = project.screens.find((item) => item.id === screenId)
  const issues: Diagnostic[] = []
  const add = (key: string, message: string, severity: Diagnostic['severity'] = 'error'): void => {
    issues.push({ id: `annotation-${entry.id}-${key}`, scope: 'screen', objectId: screenId, severity, message: `${entry.category}: ${message}`, fix: `Review annotation ${entry.id} on ${entry.nodeId}.` })
  }
  if (knownIds && !knownIds.has(entry.nodeId)) add('orphan', 'the annotated layer is missing; annotation retained.', 'warning')
  if (entry.customFields.some((field, index, fields) => !field.key.trim() || fields.findIndex((item) => item.key === field.key) !== index)) add('custom-fields', 'custom field keys must be non-empty and unique.')
  const data = entry.data
  if ('operationId' in data && data.operationId && !project.operations.some((operation) => operation.id === data.operationId && operation.availability === 'active')) add('operation', 'choose an active operation.')
  if (entry.category === 'Swagger') {
    if (!entry.data.operationId) add('operation', 'an operation is required.')
    if (entry.data.queryId && !screen?.queries.some((query) => query.id === entry.data.queryId && query.operationId === entry.data.operationId)) add('query', 'the query must belong to this screen and use the selected operation.')
    if (entry.data.actionId && !screen?.actions.some((action) => action.id === entry.data.actionId && [...action.steps, ...action.onSuccess, ...action.onFailure].some((step) => step.type === 'call' && step.operationId === entry.data.operationId))) add('action', 'the action must belong to this screen and call the selected operation.')
    if (entry.data.mockData?.trim()) {
      try { JSON.parse(entry.data.mockData) } catch { add('mock', 'mock data must be valid JSON.') }
    }
  }
  if (entry.category === 'Interaction' && !screen?.actions.some((action) => action.id === entry.data.actionId)) add('action', 'choose an action on this screen.')
  if (entry.category === 'Permission') {
    const gate = project.permissionGates?.find((gate) => gate.id === entry.data.gateId)
    if (!gate || gate.nodeId !== entry.nodeId || gate.screenId !== screenId || entry.data.requiredRoles.length === 0 || entry.data.requiredRoles.some((id) => !gate.requiredRoleIds.includes(id)) || gate.requiredRoleIds.some((id) => !entry.data.requiredRoles.includes(id))) add('permission-enforcement', 'choose a matching enforcing gate and roles; generation is blocked.')
    else issues.push(...permissionDiagnostics(project, gate))
  }
  if (entry.category === 'Accessibility' && !entry.data.accessibleName.trim() && !['none', 'presentation'].includes(entry.data.role ?? '')) add('name', 'an accessible name is required.')
  if ((entry.category === 'API' || entry.category === 'Content' || entry.category === 'State') && !entry.data.description.trim()) add('description', 'a description is required.')
  if (entry.category === 'API' && entry.data.bindingId && !project.bindings.some((binding) => binding.id === entry.data.bindingId && binding.screenId === screenId)) add('binding', 'choose a binding on this screen.')
  if (entry.category === 'Form') {
    if (!entry.data.formId.trim()) add('form', 'a form ID is required.')
    if (entry.data.submitActionId && !screen?.actions.some((action) => action.id === entry.data.submitActionId)) add('submit', 'choose a submit action on this screen.')
    if (entry.data.fieldBindingIds?.some((id) => !project.bindings.some((binding) => binding.id === id && binding.screenId === screenId && binding.role === 'input'))) add('fields', 'field bindings must be inputs on this screen.')
  }
  if (entry.category === 'Asset' && entry.data.breakpoints?.some((point, index, points) => !point.name.trim() || points.findIndex((item) => item.name === point.name) !== index)) add('breakpoints', 'breakpoint names must be non-empty and unique.')
  return issues
}