export const ANNOTATION_SCHEMA_VERSION = 3 as const

export interface AnnotationData {
  Swagger: { operationId: string; queryId?: string; actionId?: string; mockData?: string }
  Interaction: {
    trigger: 'mount' | 'click' | 'pullToRefresh' | 'change' | 'scroll' | 'submit' | 'select'
    actionId: string
    navigationType?: 'push' | 'modal' | 'drawer' | 'tabSwitch' | 'pop' | 'none'
    clarifyingNote?: string
  }
  Permission: { requiredRoles: string[]; gateId?: string }
  Accessibility: { accessibleName: string; role?: string }
  Content: { description: string }
  State: { stateType: 'loading' | 'empty' | 'error' | 'success' | 'idle'; description: string; operationId?: string }
  API: { description: string; operationId?: string; bindingId?: string }
  Form: { formId: string; submitActionId?: string; fieldBindingIds?: string[]; validationMode?: 'onBlur' | 'onChange' | 'onSubmit' }
  Asset: { altText: string; exportName?: string; breakpoints?: { name: string; width: number; height: number }[]; focalPoint?: { x: number; y: number } }
  Notes: { content: string }
}

export type AnnotationCategory = keyof AnnotationData

export type NodeAnnotation = {
  [Category in AnnotationCategory]: {
    id: string
    nodeId: string
    screenId?: string
    category: Category
    data: AnnotationData[Category]
    customFields: { key: string; value: string }[]
    source: 'manual' | 'ai'
    expanded: boolean
  }
}[AnnotationCategory]

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
export type SchemaType = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'null' | 'unknown'
export type ParameterLocation = 'path' | 'query' | 'header' | 'cookie'
export type FrameRole = 'default' | 'loading' | 'empty' | 'error' | 'success' | 'step' | 'overlay' | 'modal' | 'drawer' | 'popover' | 'chrome' | 'tab' | 'custom'
export type RenderMode = 'page' | 'modal' | 'drawer' | 'popover'
export type NodeRole = 'text' | 'input' | 'button' | 'list' | 'image' | 'form' | 'container' | 'component'
export type NodeEvent = 'click' | 'change' | 'submit' | 'select'
export type StoreMode = 'read' | 'write' | 'readWrite'
export type QueryTrigger = 'enter' | 'dependency'
export type CacheIntent = 'reusable' | 'always'
export type RuleSource = 'manual' | 'imported'
export type OverrideMode = 'inherit' | 'disable' | 'override'
export type DiagnosticSeverity = 'error' | 'warning' | 'info'
export type DiagnosticScope = 'project' | 'catalog' | 'screen' | 'binding'

export interface SchemaNode {
  type: SchemaType
  format?: string
  enumValues?: string[]
  required?: string[]
  properties?: Record<string, SchemaNode>
  items?: SchemaNode
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
  pattern?: string
  description?: string
}

export interface OperationParameter {
  name: string
  in: ParameterLocation
  required: boolean
  schema: SchemaNode
}

export interface OperationResponse {
  status: string
  schema?: SchemaNode
}

export interface OperationExample {
  name: string
  requestBody?: unknown
  status?: number
  responseBody?: unknown
  headers?: Record<string, string>
}

export interface AuthProfile {
  id: string
  name: string
  kind: 'none' | 'bearer' | 'apiKey' | 'basic' | 'oauth2' | 'unknown'
  headerName?: string
  variableRef?: string
}

export interface CatalogOperation {
  id: string
  name: string
  method: HttpMethod
  path: string
  operationId?: string
  source: 'manual' | 'openapi' | 'postman'
  sourceId?: string
  summary?: string
  parameters: OperationParameter[]
  requestBody?: SchemaNode
  successResponses: OperationResponse[]
  errorResponses: OperationResponse[]
  examples: OperationExample[]
  authProfileId?: string
  tags: string[]
  availability: 'active' | 'missing'
}

export interface ApiSource {
  id: string
  kind: 'openapi' | 'postman'
  name: string
  importedAt: string
  fingerprint: string
}

export interface SemanticTag {
  id: string
  name: string
  description: string
}

export type RuleSelector =
  | { kind: 'tag'; tag: string }
  | { kind: 'path'; path: string }
  | { kind: 'format'; format: string }
  | { kind: 'role'; role: NodeRole }
  | { kind: 'screen'; screenId: string }
  | { kind: 'binding'; bindingId: string }

export type RuleEffect =
  | {
      kind: 'validation'
      required?: boolean
      format?: string
      pattern?: string
      min?: number
      max?: number
      minLength?: number
      maxLength?: number
      message?: string
    }
  | { kind: 'format'; transform: 'trim' | 'lowercase' | 'uppercase' | 'currency' | 'phone' }
  | { kind: 'visibility'; when: string }
  | { kind: 'authorization'; profileId: string }
  | { kind: 'payload'; transform: string }
  | { kind: 'default'; value: string }
  | { kind: 'message'; text: string }
  | { kind: 'note'; text: string }

export interface BusinessRule {
  id: string
  title: string
  description: string
  category: string
  selector: RuleSelector
  effect: RuleEffect
  severity: 'error' | 'warning'
  source: RuleSource
  note?: string
}

export interface StoreField {
  name: string
  type: string
  tag?: string
}

export interface ProjectStore {
  id: string
  name: string
  fields: StoreField[]
}

export interface ScreenFrame {
  nodeId: string
  role: FrameRole
  featureName: string
  renderMode?: RenderMode
  parentFeature?: string
}

export interface StateField {
  id: string
  name: string
  type: string
  tag?: string
  initial?: string
}

export interface ComputedField {
  id: string
  name: string
  expression: string
}

export interface StoreRef {
  storeId: string
  mode: StoreMode
  fields: string[]
}

export interface ScreenState {
  form: StateField[]
  server: StateField[]
  ui: StateField[]
  computed: ComputedField[]
  storeRefs: StoreRef[]
}

export interface FieldMap {
  from: string
  to: string
}

export interface ScreenQuery {
  id: string
  name: string
  operationId: string
  trigger: QueryTrigger
  requestMap: FieldMap[]
  loadingFeature?: string
  emptyFeature?: string
  successFeature?: string
  errorFeature?: string
  cache: CacheIntent
}

export type ActionStep =
  | { type: 'call'; operationId: string; requestMap: FieldMap[] }
  | { type: 'setState'; target: string; value: string }
  | { type: 'feature'; featureName: string }
  | { type: 'navigate'; screenId: string }

export interface ScreenAction {
  id: string
  name: string
  precondition?: string
  steps: ActionStep[]
  onSuccess: ActionStep[]
  onFailure: ActionStep[]
}

export interface RuleOverride {
  ruleId: string
  mode: OverrideMode
  effect?: RuleEffect
}

export interface CodeScreen {
  id: string
  name: string
  route: string | null
  frames: ScreenFrame[]
  state: ScreenState
  queries: ScreenQuery[]
  actions: ScreenAction[]
  ruleOverrides: RuleOverride[]
}

export interface NodeBinding {
  id: string
  nodeId: string
  screenId: string
  role: NodeRole
  path?: string
  actionId?: string
  event?: NodeEvent
  repeatOf?: string
  note?: string
  tag?: string
  componentId?: string
  componentProps?: Record<string, unknown>
  componentSlots?: Record<string, string[]>
  selectedRuleIds: string[]
  ruleOverrides: RuleOverride[]
}

export interface ComponentProp {
  name: string
  type: string
  tag?: string
  required?: boolean
  requiredSource?: 'manual' | 'catalog' | 'code'
  defaultValue?: unknown
  figmaProperty?: string
}

export interface ComponentContract {
  id: string
  name: string
  figmaName?: string
  props: ComponentProp[]
  events: { name: string }[]
  libraryKey?: string
  slots?: { name: string; required: boolean }[]
  codeName?: string
}

export interface ProjectDocument {
  id: string
  name: string
  text: string
}

export interface PlanAssumption {
  id: string
  text: string
}

export interface PlanCriterion {
  requirementId: string
  criteria: string[]
}

export interface PlanLink {
  requirementId: string
  screenRequirementId: string
}

export interface PlanRecord {
  framework: string | null
  assumptions: PlanAssumption[]
  extraCriteria: PlanCriterion[]
  links: PlanLink[]
}

export interface AnnotationProject {
  schemaVersion: typeof ANNOTATION_SCHEMA_VERSION
  fileKey: string
  revision: number
  sources: ApiSource[]
  authProfiles: AuthProfile[]
  operations: CatalogOperation[]
  tags: SemanticTag[]
  rules: BusinessRule[]
  documents: ProjectDocument[]
  stores: ProjectStore[]
  screens: CodeScreen[]
  bindings: NodeBinding[]
  annotations: NodeAnnotation[]
  components: ComponentContract[]
  roles?: RoleDefinition[]
  permissionGates?: PermissionGate[]
  roleSource?: { storeId: string; field: string }
  migrationWarnings: string[]
  plan: PlanRecord
}

export interface RoleDefinition {
  id: string
  name: string
  description: string
  idmClaim: string
}

export interface PermissionGate {
  id: string
  nodeId: string
  screenId: string
  scope: 'screen' | 'component'
  requiredRoleIds: string[]
  behavior: 'hide' | 'disable' | 'redirect' | 'fallback'
  redirectScreenId?: string
  fallbackComponentId?: string
}

export interface Diagnostic {
  id: string
  severity: DiagnosticSeverity
  scope: DiagnosticScope
  message: string
  objectId?: string
  fix?: string
}

export interface ReconciliationChange {
  key: string
  status: 'unchanged' | 'updated' | 'added' | 'missing' | 'ambiguous' | 'unmatched'
  detail: string
}

export interface ImportReport {
  changes: ReconciliationChange[]
}

export interface AppliedRule {
  rule: BusinessRule
  status: OverrideMode
  effect: RuleEffect
}

export interface IrNode {
  id: string
  name: string
  type: string
  text: string | null
  componentName: string | null
  component?: import('../design.js').NodeInspect['component']
}

export interface IrBinding {
  binding: NodeBinding
  rules: AppliedRule[]
  node: IrNode | null
  component?: { contract: ComponentContract; props: Record<string, unknown>; slots: Record<string, string[]> }
}

export interface IrScreen {
  id: string
  name: string
  route: string | null
  ready: boolean
  features: ScreenFrame[]
  state: ScreenState
  queries: ScreenQuery[]
  actions: ScreenAction[]
  annotations?: NodeAnnotation[]
  bindings: IrBinding[]
  diagnostics: Diagnostic[]
}

export interface GenerationIr {
  schemaVersion: 1
  fileKey: string
  projectRevision: number
  screens: IrScreen[]
  diagnostics: Diagnostic[]
}
