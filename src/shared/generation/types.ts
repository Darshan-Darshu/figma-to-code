import type { AnnotationPlanIdentity, CompileInput } from '../annotation/compile.js'
import type { ActionStep, AppliedRule, BusinessRule, CatalogOperation, ComponentContract, IrBinding, NodeAnnotation, PermissionGate, PlanAssumption, PlanCriterion, PlanLink, ProjectStore, RenderMode, RoleDefinition, RuleOverride, SchemaNode, ScreenQuery, ScreenState } from '../annotation/types.js'

export type { AnnotationPlanIdentity, CompileInput, PlanAssumption, PlanCriterion, PlanLink }

export interface SpecBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface SpecFrame {
  nodeId: string
  role: string
  featureName: string
  name: string
  text: string | null
  bounds: SpecBounds | null
  fontSize: number | null
  fill: string | null
  renderMode?: RenderMode
  parentFeature?: string
}

export interface SpecField {
  nodeId: string
  name: string
  label: string
  path: string
  required: boolean
  format: string | null
  rules?: AppliedRule[]
}

export interface SpecMap {
  from: string
  to: string
}

export interface SpecCall {
  operationId: string
  method: string
  path: string
  requestMap: SpecMap[]
}

export interface SpecAction {
  id: string
  name: string
  event: string | null
  call: SpecCall | null
  onSuccess: string[]
  onFailure: string[]
  precondition?: string
  steps?: ActionStep[]
  successSteps?: ActionStep[]
  failureSteps?: ActionStep[]
}

export interface SpecQuery {
  id: string
  name: string
  operationId: string
  method: string
  path: string
  requestMap: SpecMap[]
  trigger?: ScreenQuery['trigger']
  cache?: ScreenQuery['cache']
  loadingFeature?: string
  emptyFeature?: string
  successFeature?: string
  errorFeature?: string
}

export interface SpecVisibleLabel {
  text: string
  path: string | null
}

export interface SpecRegionText {
  text: string
  fontSize: number | null
  fontWeight: number | null
  fill: string | null
}

export interface SpecRegionLayout {
  direction: 'horizontal' | 'vertical'
  gap: number
  paddingTop: number
  paddingRight: number
  paddingBottom: number
  paddingLeft: number
}

export type SpecRegionKind = 'sidebar' | 'header' | 'cards' | 'chart' | 'section'

export interface SpecRegion {
  className: string
  name: string
  kind: SpecRegionKind
  fill: string | null
  layout: SpecRegionLayout | null
  texts: SpecRegionText[]
}

export interface SpecScreen {
  localControls?: { nodeId: string; kind: 'text-input' | 'toggle'; source: 'figma-component' }[]
  id: string
  name: string
  route: string | null
  frames: SpecFrame[]
  fields: SpecField[]
  queries: SpecQuery[]
  actions: SpecAction[]
  visibleText: SpecVisibleLabel[]
  regions?: SpecRegion[]
  state?: ScreenState
  bindings?: IrBinding[]
  annotations?: NodeAnnotation[]
  ruleOverrides?: RuleOverride[]
  permissions?: { gates: PermissionGate[]; roles: RoleDefinition[]; source: { storeId: string; field: string } | null }
}

export interface SpecOperation {
  id: string
  name: string
  method: string
  path: string
  parameters: { name: string; in: string; required: boolean }[]
  requestFields: string[]
  responseFields: string[]
  successStatuses: string[]
  errorStatuses: string[]
  contract?: CatalogOperation
}

export interface SpecGap {
  screenId: string
  name: string
  message: string
}

export interface ProjectSpec {
  schemaVersion: 1
  fileKey: string
  revision: number
  screens: SpecScreen[]
  operations: SpecOperation[]
  gaps: SpecGap[]
  stores?: ProjectStore[]
  components?: ComponentContract[]
  rules?: BusinessRule[]
}

export interface ShellCommand {
  command: string
  args: string[]
}

export interface ConfigFile {
  path: string
  contents: string
}

export interface GenerationConfig {
  frontendProfileVersion?: 1
  sourceKind?: 'api'
  test?: ShellCommand
  setupCommands?: ShellCommand[]
  artifactId?: string
  sourceFingerprint?: string
  schemaVersion: 1
  specRevision: number
  framework: string
  language: 'typescript' | 'java' | 'go' | 'python'
  styling: string
  data: 'fetch' | 'httpclient'
  status: 'draft' | 'approved'
  create: ShellCommand
  install: ShellCommand
  packages: string[]
  directories: string[]
  configFiles: ConfigFile[]
  verify: ShellCommand
}

export type TaskKind = 'scaffold' | 'ui' | 'integration' | 'verify'
export type TaskPhase = 'foundation' | 'screen' | 'verification'

export interface GenerationTask {
  id: string
  title: string
  kind: TaskKind
  phase: TaskPhase
  dependsOn: string[]
  screenId: string | null
  operationIds: string[]
  files: string[]
  checks: string[]
  requirementIds: string[]
  acceptanceCriteria: string[]
}

export interface TaskGraph {
  schemaVersion: 1
  specRevision: number
  tasks: GenerationTask[]
}

export interface GenerationRequest {
  action: 'write' | 'approve' | 'open'
  project: unknown
  design: unknown
  edits: unknown
  knownIds: string[]
  selectedRootIds?: string[]
  annotationVersionId?: string
  planId?: string
}

export type GenerationResponse =
  | { ok: true; message: string; blueprintDir: string; targetDir: string }
  | { ok: false; message: string }

export interface CommandResult {
  code: number
  stdout: string
  stderr: string
}

export type RunCommand = (command: string, args: string[], cwd: string) => Promise<CommandResult>

export interface ToolCall {
  name: 'search_spec' | 'read_frame' | 'read_screen' | 'read_operation' | 'read_contract' | 'read_file' | 'edit_file' | 'apply_patch' | 'shell' | 'diagnostics' | 'browser_check' | 'ask_user'
  input: Record<string, string>
}

export interface ModelTurn {
  message?: string
  tool?: ToolCall
  failed?: boolean
  timedOut?: boolean
}

export type CompleteTurn = (messages: { role: 'system' | 'user' | 'assistant'; content: string }[]) => Promise<ModelTurn>

export interface CheckResult {
  id: string
  passed: boolean
  detail: string
}

export interface DesignToken {
  nodeId: string
  property: 'fill' | 'fontSize' | 'fontWeight' | 'cornerRadius'
  value: string
}

export interface DesignMappingNode {
  nodeId: string
  name: string
  type: string
  parentId?: string
  bounds?: SpecBounds
  text?: string
  fontSize?: number
  fontWeight?: number
  fill?: string
  cornerRadius?: number
  opacity?: number
  imageRef?: string
  fontFamily?: string
  lineHeight?: number
  letterSpacing?: number
  componentName?: string
  layout?: SpecRegionLayout
}

export interface DesignMapping {
  schemaVersion: 1
  fileKey: string
  nodes: DesignMappingNode[]
}

export interface ApiContract {
  id: string
  name: string
  method: string
  path: string
  parameters: { name: string; in: string; required: boolean }[]
  requestFields: string[]
  requestSchema?: SchemaNode
  responses?: { status: string; schema?: SchemaNode }[]
  successStatuses: string[]
  errorStatuses: string[]
  authProfileId?: string
}

export interface ApiContractFile {
  schemaVersion: 1
  operations: ApiContract[]
}

export interface RegistryComponent {
  id: string
  name: string
  figmaName?: string
  props: { name: string; type: string; required?: boolean; defaultValue?: unknown; figmaProperty?: string }[]
  events: string[]
  screenIds: string[]
  slots?: { name: string; required: boolean }[]
}

export interface ComponentRegistry {
  schemaVersion: 1
  components: RegistryComponent[]
}

export interface RequirementSource {
  type: 'figma_node' | 'annotation' | 'document' | 'operation' | 'rule' | 'decision'
  id: string
}

export interface Requirement {
  id: string
  title: string
  description: string
  sources: RequirementSource[]
  acceptanceCriteria: string[]
  screenId: string | null
}

export interface DecisionRecord {
  schemaVersion: 1
  framework: string | null
  adapterId: string | null
  assumptions: PlanAssumption[]
  extraCriteria: PlanCriterion[]
  links: PlanLink[]
}

export interface PlanUnknown {
  id: string
  kind: 'route' | 'source' | 'schema' | 'auth'
  message: string
  fix?: string
  screenId?: string
}

export interface PlanRule {
  id: string
  title: string
  description: string
  effect: string
}

export interface PlanModel {
  spec: ProjectSpec
  mapping: DesignMapping
  apis: ApiContractFile
  components: ComponentRegistry
  requirements: Requirement[]
  decisions: DecisionRecord
  unknowns: PlanUnknown[]
  tokens: DesignToken[]
  rules: PlanRule[]
  graph: TaskGraph
  config: GenerationConfig | null
  gaps?: ProjectGap[]
  knowledge?: KnowledgeEntry[]
  enrichment?: PlanEnrichment | null
  codebaseSummary?: string | null
  cursorPlan?: string | null
  planIdentity?: AnnotationPlanIdentity
  planDelta?: { omitted: string[]; planned: string[] }
}

export type PlanningStatus =
  | 'initializing'
  | 'analyzing_sources'
  | 'building_project_model'
  | 'analyzing_gaps'
  | 'awaiting_clarification'
  | 'updating_knowledge'
  | 'planning_architecture'
  | 'generating_specifications'
  | 'generating_documents'
  | 'generating_tasks'
  | 'validating'
  | 'needs_revision'
  | 'awaiting_approval'
  | 'approved'
  | 'failed'
  | 'stale'

export type GapSeverity = 'critical' | 'high' | 'medium' | 'low'
export type KnowledgeCategory = 'fact' | 'assumption' | 'decision' | 'unknown'
export type QuestionType = 'single' | 'multiple' | 'text' | 'yesno' | 'confirm'

export interface ProjectGap {
  id: string
  description: string
  category: KnowledgeCategory
  severity: GapSeverity
  evidence: string[]
  requirementIds: string[]
  screenIds: string[]
  operationIds: string[]
  impact: string
  resolution: string
  needsUser: boolean
  unknownKind?: PlanUnknown['kind']
  accepted: boolean
}

export interface KnowledgeEntry {
  id: string
  category: KnowledgeCategory
  topic: string
  value: string
  source: string
  approved: boolean
  evidence: string[]
  gapId?: string
}

export interface KnowledgeFile {
  schemaVersion: 1
  entries: KnowledgeEntry[]
}

export interface QuestionOption {
  id: string
  label: string
  recommended?: boolean
}

export interface ClarificationQuestion {
  id: string
  title: string
  description: string
  why: string
  gapIds: string[]
  type: QuestionType
  options: QuestionOption[]
  recommendation?: string
  mandatory: boolean
  requirementIds: string[]
  screenIds: string[]
  severity: GapSeverity
}

export interface ClarificationAnswer {
  questionId: string
  gapIds: string[]
  value: string
  notDecided: boolean
}

export interface FailedStage {
  stage: string
  message: string
  attempts: number
}

export interface PlanningEvidenceNote {
  screenId: string
  batchId?: string
  note: string
  findings: string
}

export interface PlanningSession {
  planningCheckpoint?: {
    framework?: string
    contractVersion?: number
    facts: {
      screens: Record<string, { route: string; frame: string; text: string[] }>
      operations: Record<string, { method: string; path: string; fields: string[] }>
      documents: Record<string, string>
      files: Record<string, string>
      returned: string[]
    }
    plan?: string
  }
  activeProgress?: { stage: string; detail: string }
  planningElapsedMs?: number
  planningRetries?: number
  sourceFingerprint?: string
  proposedGaps?: ProjectGap[]
  planningEvidence?: PlanningEvidenceNote[]
  schemaVersion: 1
  id: string
  fileKey: string
  specRevision: number
  status: PlanningStatus
  completedStages: string[]
  failedStage?: FailedStage
  projectModelVersion: number
  artifactVersion: number
  pendingQuestions: ClarificationQuestion[]
  answers: ClarificationAnswer[]
  approval: 'pending' | 'approved'
  approvedFolder: string | null
  planningFolder: string | null
  suspendedFolder: string | null
  activeFolder: string | null
  stale: boolean
  reviewNotes: string[]
  codebaseSummary: string | null
  enrichment: PlanEnrichment | null
  usage: { prompt: number; completion: number; cached?: number }
}

export interface SourcedStatement {
  text: string
  kind: 'fact' | 'assumption' | 'decision'
  sources: string[]
}

export interface ArchitectureChoice {
  id: string
  topic: string
  choice: string
  reasoning: string
  alternatives: string[]
  tradeoffs: string
  needsApproval: boolean
  status: 'proposed' | 'accepted'
  sources: string[]
}

export interface PlanEnrichment {
  schemaVersion: 1
  summary: SourcedStatement[]
  objectives: SourcedStatement[]
  journeys: SourcedStatement[]
  nonFunctional: SourcedStatement[]
  stateManagement: SourcedStatement | null
  environment: SourcedStatement | null
  decisions: ArchitectureChoice[]
  reviewNotes: string[]
}

export interface TaskContext {
  projectRules: string[]
  task: GenerationTask
  requirements: Requirement[]
  screenSpecifications: SpecScreen[]
  designReferences: string[]
  apiContracts: ApiContract[]
  relevantComponents: RegistryComponent[]
  existingFiles: string[]
  dependencyOutputs: string[]
  acceptanceCriteria: string[]
  adapterRules: string[]
}

export interface PlanValidation {
  ok: boolean
  message: string
}
