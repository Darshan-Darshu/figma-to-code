import type { DesignFile } from '../shared/design.js'
import type {
  ApiEndpoint,
  ApiField,
  AppSpec,
  ComputedPreset,
  ComputedValue,
  Condition,
  ConditionJoin,
  ConditionOp,
  ConditionRow,
  FieldMapping,
  FieldType,
  FlowStep,
  FlowStepType,
  HttpMethod,
  MapDirection,
  MapTarget,
  NodeAnnotation,
  ValidationPreset,
  ValidationRule
} from '../shared/spec.js'

const METHODS: readonly HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
const FIELD_TYPES: readonly FieldType[] = ['string', 'number', 'boolean', 'object', 'array']
const DIRECTIONS: readonly MapDirection[] = ['request', 'response']
const TARGETS: readonly MapTarget[] = ['text', 'value', 'image', 'items']
const PRESETS: readonly ValidationPreset[] = ['required', 'email', 'url', 'min', 'max', 'minLength', 'maxLength', 'pattern']
const OPS: readonly ConditionOp[] = ['eq', 'neq', 'gt', 'lt', 'gte', 'lte', 'empty', 'notEmpty', 'includes']
const JOINS: readonly ConditionJoin[] = ['and', 'or']
const COMPUTED: readonly ComputedPreset[] = ['concat', 'sum', 'count', 'expression']
const STEPS: readonly FlowStepType[] = ['callApi', 'navigate', 'setValue']
const API_PATH = /\bapi\.([A-Za-z_][\w]*(?:\[\])?(?:\.[A-Za-z_][\w]*(?:\[\])?)*)/g

export function emptySpec(fileKey: string): AppSpec {
  return { fileKey, apis: [], annotations: [] }
}

export function parseSpec(value: unknown, fileKey: string): { spec: AppSpec; corrupt: boolean } {
  const empty = emptySpec(fileKey)
  if (!isRecord(value) || value.fileKey !== fileKey) return { spec: empty, corrupt: true }
  const spec = readSpec(value, fileKey)
  if (!spec) return { spec: empty, corrupt: true }
  return { spec, corrupt: false }
}

export function nextApiId(spec: AppSpec): string {
  let index = spec.apis.length + 1
  const ids = new Set(spec.apis.map((api) => api.id))
  while (ids.has(`api-${index}`)) index += 1
  return `api-${index}`
}

export function emptyAnnotation(nodeId: string): NodeAnnotation {
  return {
    nodeId,
    apiId: null,
    mapping: null,
    validation: null,
    condition: null,
    computed: null,
    flow: [],
    expression: null,
    assetWarning: null
  }
}

export function annotationFor(spec: AppSpec, nodeId: string): NodeAnnotation | null {
  return spec.annotations.find((item) => item.nodeId === nodeId) ?? null
}

export function annotationIsEmpty(annotation: NodeAnnotation): boolean {
  return (
    annotation.apiId === null &&
    annotation.mapping === null &&
    annotation.validation === null &&
    annotation.condition === null &&
    annotation.computed === null &&
    annotation.flow.length === 0 &&
    annotation.expression === null
  )
}

export function upsertApi(spec: AppSpec, api: ApiEndpoint): AppSpec {
  const apis = spec.apis.some((item) => item.id === api.id)
    ? spec.apis.map((item) => (item.id === api.id ? api : item))
    : [...spec.apis, api]
  return { ...spec, apis }
}

export function removeApi(spec: AppSpec, apiId: string): AppSpec {
  return { ...spec, apis: spec.apis.filter((api) => api.id !== apiId) }
}

export function upsertAnnotation(spec: AppSpec, annotation: NodeAnnotation): AppSpec {
  const rest = spec.annotations.filter((item) => item.nodeId !== annotation.nodeId)
  if (annotationIsEmpty(annotation)) return { ...spec, annotations: rest }
  return { ...spec, annotations: [...rest, annotation] }
}

export function detachedAnnotations(spec: AppSpec, knownIds: ReadonlySet<string>): NodeAnnotation[] {
  return spec.annotations.filter((item) => !knownIds.has(item.nodeId))
}

export function annotatedNodeIds(spec: AppSpec, knownIds: ReadonlySet<string>): Set<string> {
  return new Set(spec.annotations.filter((item) => knownIds.has(item.nodeId)).map((item) => item.nodeId))
}

export function isScreenNode(file: DesignFile, nodeId: string): boolean {
  return file.pages.some((page) => page.childIds.includes(nodeId))
}

export function screenFrames(file: DesignFile): { id: string; name: string }[] {
  const frames: { id: string; name: string }[] = []
  for (const page of file.pages) {
    for (const id of page.childIds) {
      const node = file.nodes[id]
      if (!node) continue
      frames.push({ id, name: node.name || node.type })
    }
  }
  return frames
}

export function annotationProblems(spec: AppSpec, annotation: NodeAnnotation): string | null {
  if (annotation.apiId && !spec.apis.some((api) => api.id === annotation.apiId)) {
    return 'Choose an API from the list.'
  }
  const api = spec.apis.find((item) => item.id === annotation.apiId) ?? null
  if (annotation.mapping) {
    if (!api) return 'Choose an API before mapping a field.'
    const fields = annotation.mapping.direction === 'request' ? api.requestFields : api.responseFields
    if (!pathKnown(fields, annotation.mapping.fieldPath)) return 'The mapped field is not on the selected API.'
  }
  for (const step of annotation.flow) {
    if (step.type === 'callApi') {
      const target = step.apiId ?? annotation.apiId
      if (!target || !spec.apis.some((item) => item.id === target)) return 'Choose an API for the call step.'
    }
    if (step.type === 'navigate' && !step.screenNodeId) return 'Choose a screen for the navigate step.'
    if (step.type === 'setValue' && !step.fieldPath) return 'Enter a field for the set-value step.'
  }
  if (annotation.validation?.presets.includes('min') && annotation.validation.min === undefined) return 'Enter a minimum.'
  if (annotation.validation?.presets.includes('max') && annotation.validation.max === undefined) return 'Enter a maximum.'
  if (annotation.validation?.presets.includes('pattern') && !annotation.validation.pattern) return 'Enter a pattern.'
  if (annotation.computed?.preset === 'expression' && !annotation.computed.expression?.trim()) {
    return 'A custom expression cannot be empty.'
  }
  const texts = [
    annotation.expression,
    annotation.validation?.expression,
    annotation.condition?.expression,
    annotation.computed?.expression
  ]
  for (const text of texts) {
    if (!text?.trim()) {
      if (text !== undefined && text !== null) return 'A custom expression cannot be empty.'
      continue
    }
    const problem = pathsProblem(api, text)
    if (problem) return problem
  }
  return null
}

function pathsProblem(api: ApiEndpoint | null, text: string): string | null {
  const fields = [...(api?.requestFields ?? []), ...(api?.responseFields ?? [])]
  for (const match of text.matchAll(API_PATH)) {
    const path = match[1]
    if (!path) continue
    if (!api) return 'Choose an API before using api.field in an expression.'
    if (!pathKnown(fields, path)) return `The expression uses api.${path}, which is not on the selected API.`
  }
  return null
}

function pathKnown(fields: ApiField[], path: string): boolean {
  const head = path.split(/[.\[]/)[0] ?? ''
  return fields.some((field) => field.name === path || field.name === head)
}

function readSpec(value: Record<string, unknown>, fileKey: string): AppSpec | null {
  if (!Array.isArray(value.apis) || !Array.isArray(value.annotations)) return null
  const apis: ApiEndpoint[] = []
  const seenApis = new Set<string>()
  for (const item of value.apis) {
    const api = readApi(item)
    if (!api || seenApis.has(api.id)) return null
    seenApis.add(api.id)
    apis.push(api)
  }
  const annotations: NodeAnnotation[] = []
  const seenNodes = new Set<string>()
  for (const item of value.annotations) {
    const annotation = readAnnotation(item)
    if (!annotation || seenNodes.has(annotation.nodeId)) return null
    seenNodes.add(annotation.nodeId)
    annotations.push(annotation)
  }
  return { fileKey, apis, annotations }
}

function readApi(value: unknown): ApiEndpoint | null {
  if (!isRecord(value)) return null
  if (typeof value.id !== 'string' || !value.id) return null
  if (typeof value.name !== 'string') return null
  if (!includes(METHODS, value.method)) return null
  if (typeof value.url !== 'string') return null
  const requestFields = readFields(value.requestFields)
  const responseFields = readFields(value.responseFields)
  if (!requestFields || !responseFields) return null
  return { id: value.id, name: value.name, method: value.method, url: value.url, requestFields, responseFields }
}

function readFields(value: unknown): ApiField[] | null {
  if (!Array.isArray(value)) return null
  const fields: ApiField[] = []
  for (const item of value) {
    if (!isRecord(item) || typeof item.name !== 'string' || !item.name) return null
    if (!includes(FIELD_TYPES, item.type)) return null
    fields.push({ name: item.name, type: item.type })
  }
  return fields
}

function readAnnotation(value: unknown): NodeAnnotation | null {
  if (!isRecord(value) || typeof value.nodeId !== 'string' || !value.nodeId) return null
  const apiId = value.apiId === null ? null : typeof value.apiId === 'string' && value.apiId ? value.apiId : null
  if (value.apiId !== null && typeof value.apiId !== 'string') return null
  const mapping = readMapping(value.mapping)
  const validation = readValidation(value.validation)
  const condition = readCondition(value.condition)
  const computed = readComputed(value.computed)
  const flow = readFlow(value.flow)
  const expression = readOptionalText(value.expression)
  const assetWarning = readOptionalText(value.assetWarning)
  if (mapping === undefined || validation === undefined || condition === undefined || computed === undefined) return null
  if (!flow || expression === undefined || assetWarning === undefined) return null
  return {
    nodeId: value.nodeId,
    apiId,
    mapping,
    validation,
    condition,
    computed,
    flow,
    expression,
    assetWarning
  }
}

function readMapping(value: unknown): FieldMapping | null | undefined {
  if (value === null || value === undefined) return null
  if (!isRecord(value)) return undefined
  if (!includes(DIRECTIONS, value.direction) || !includes(TARGETS, value.target)) return undefined
  if (typeof value.fieldPath !== 'string' || !value.fieldPath) return undefined
  return { direction: value.direction, fieldPath: value.fieldPath, target: value.target }
}

function readValidation(value: unknown): ValidationRule | null | undefined {
  if (value === null || value === undefined) return null
  if (!isRecord(value) || !Array.isArray(value.presets)) return undefined
  const presets: ValidationPreset[] = []
  for (const preset of value.presets) {
    if (!includes(PRESETS, preset) || presets.includes(preset)) return undefined
    presets.push(preset)
  }
  const expression = readOptionalText(value.expression)
  if (expression === undefined) return undefined
  const min = readOptionalNumber(value.min)
  const max = readOptionalNumber(value.max)
  const pattern = readOptionalText(value.pattern)
  if (min === undefined || max === undefined || pattern === undefined) return undefined
  if (presets.length === 0 && !expression) return null
  const rule: ValidationRule = { presets }
  if (min !== null) rule.min = min
  if (max !== null) rule.max = max
  if (pattern) rule.pattern = pattern
  if (expression) rule.expression = expression
  return rule
}

function readCondition(value: unknown): Condition | null | undefined {
  if (value === null || value === undefined) return null
  if (!isRecord(value) || !Array.isArray(value.rows) || !includes(JOINS, value.join)) return undefined
  const rows: ConditionRow[] = []
  for (const row of value.rows) {
    if (!isRecord(row) || typeof row.fieldPath !== 'string' || !row.fieldPath) return undefined
    if (!includes(OPS, row.op) || typeof row.value !== 'string') return undefined
    rows.push({ fieldPath: row.fieldPath, op: row.op, value: row.value })
  }
  const expression = readOptionalText(value.expression)
  if (expression === undefined) return undefined
  if (rows.length === 0 && !expression) return null
  return expression ? { rows, join: value.join, expression } : { rows, join: value.join }
}

function readComputed(value: unknown): ComputedValue | null | undefined {
  if (value === null || value === undefined) return null
  if (!isRecord(value) || !includes(COMPUTED, value.preset)) return undefined
  const expression = readOptionalText(value.expression)
  if (expression === undefined) return undefined
  if (value.preset === 'expression') {
    if (!expression) return undefined
    return { preset: value.preset, expression }
  }
  return expression ? { preset: value.preset, expression } : { preset: value.preset }
}

function readFlow(value: unknown): FlowStep[] | null {
  if (!Array.isArray(value)) return null
  const steps: FlowStep[] = []
  for (const item of value) {
    if (!isRecord(item) || !includes(STEPS, item.type)) return null
    const step: FlowStep = { type: item.type }
    if (item.apiId !== undefined) {
      if (typeof item.apiId !== 'string' || !item.apiId) return null
      step.apiId = item.apiId
    }
    if (item.screenNodeId !== undefined) {
      if (typeof item.screenNodeId !== 'string' || !item.screenNodeId) return null
      step.screenNodeId = item.screenNodeId
    }
    if (item.fieldPath !== undefined) {
      if (typeof item.fieldPath !== 'string' || !item.fieldPath) return null
      step.fieldPath = item.fieldPath
    }
    if (item.value !== undefined) {
      if (typeof item.value !== 'string') return null
      step.value = item.value
    }
    steps.push(step)
  }
  return steps
}

function readOptionalText(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return trimmed
}

function readOptionalNumber(value: unknown): number | null | undefined {
  if (value === null || value === undefined) return null
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return value
}

function includes<T extends string>(options: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (options as readonly string[]).includes(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
