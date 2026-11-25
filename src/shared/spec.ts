export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
export type FieldType = 'string' | 'number' | 'boolean' | 'object' | 'array'
export type MapDirection = 'request' | 'response'
export type MapTarget = 'text' | 'value' | 'image' | 'items'
export type ValidationPreset = 'required' | 'email' | 'url' | 'min' | 'max' | 'minLength' | 'maxLength' | 'pattern'
export type ConditionOp = 'eq' | 'neq' | 'gt' | 'lt' | 'gte' | 'lte' | 'empty' | 'notEmpty' | 'includes'
export type ConditionJoin = 'and' | 'or'
export type ComputedPreset = 'concat' | 'sum' | 'count' | 'expression'
export type FlowStepType = 'callApi' | 'navigate' | 'setValue'

export interface ApiField {
  name: string
  type: FieldType
}

export interface ApiEndpoint {
  id: string
  name: string
  method: HttpMethod
  url: string
  requestFields: ApiField[]
  responseFields: ApiField[]
}

export interface FieldMapping {
  direction: MapDirection
  fieldPath: string
  target: MapTarget
}

export interface ValidationRule {
  presets: ValidationPreset[]
  min?: number
  max?: number
  pattern?: string
  expression?: string
}

export interface ConditionRow {
  fieldPath: string
  op: ConditionOp
  value: string
}

export interface Condition {
  rows: ConditionRow[]
  join: ConditionJoin
  expression?: string
}

export interface ComputedValue {
  preset: ComputedPreset
  expression?: string
}

export interface FlowStep {
  type: FlowStepType
  apiId?: string
  screenNodeId?: string
  fieldPath?: string
  value?: string
}

export interface NodeAnnotation {
  nodeId: string
  apiId: string | null
  mapping: FieldMapping | null
  validation: ValidationRule | null
  condition: Condition | null
  computed: ComputedValue | null
  flow: FlowStep[]
  expression: string | null
  assetWarning: string | null
}

export interface AppSpec {
  fileKey: string
  apis: ApiEndpoint[]
  annotations: NodeAnnotation[]
}

export interface SpecLoad {
  spec: AppSpec
  warning: string | null
}

export interface SpecSaveSuccess {
  ok: true
}

export interface SpecSaveFailure {
  ok: false
  message: string
}

export type SpecSaveResult = SpecSaveSuccess | SpecSaveFailure

export interface ExportNodeInput {
  fileKey: string
  nodeId: string
}

export interface ExportNodeSuccess {
  ok: true
  png: string | null
  svg: string | null
  warning: string | null
}

export type ExportNodeResult = ExportNodeSuccess | SpecSaveFailure
