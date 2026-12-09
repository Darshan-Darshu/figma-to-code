import type { CompileInput } from '../annotation/compile.js'
import { sameFolder } from './folder-plan.js'
import type { ClarificationAnswer, ClarificationQuestion, KnowledgeEntry, PlanEnrichment, PlanModel, PlanValidation, PlanningSession, PlanningStatus } from './types.js'

export const PANEL_STAGES = [
  ['figma', 'Figma'],
  ['annotations', 'Annotations'],
  ['api', 'APIs'],
  ['requirements', 'Requirements'],
  ['gaps', 'Gaps'],
  ['research', 'Research'],
  ['architecture', 'Architecture'],
  ['documents', 'Documents'],
  ['tasks', 'Tasks'],
  ['validation', 'Validation']
] as const

export interface PlanPanelStatus {
  target?: string
  mode?: PanelMode
  canBuild?: boolean
  canPlan?: boolean
  canReplan?: boolean
  canContinue?: boolean
  canRetry?: boolean
  generating?: boolean
  ok: boolean
  message: string
  approved: boolean
  framework: string | null
  stale: boolean
  sessionStatus: PlanningStatus | 'empty'
  inventory: { screens: number; apis: number; rules: number; documents: number }
  screens: { id: string; name: string; route: string | null }[]
  operations: { id: string; name: string; method: string; path: string }[]
  rules: { id: string; title: string }[]
  requirementDocuments: { id: string; name: string }[]
  questions: ClarificationQuestion[]
  answers: ClarificationAnswer[]
  assumptions: { id: string; text: string }[]
  decisions: { topic: string; choice: string; status: 'proposed' | 'accepted'; sources: string[] }[]
  summary: string
  stages: { id: string; label: string; state: 'done' | 'active' | 'waiting' | 'failed'; detail: string }[]
  validationMessage: string
  taskCount: number
  docFiles: string[]
  reviewNotes: string[]
  codebaseSummary: string
  warnings: string[]
  approvedFolder: string | null
  planningFolder: string | null
  suspendedFolder: string | null
  activeFolder: string | null
}

export function buildPlanStatus(input: CompileInput, model: PlanModel, validation: PlanValidation, session: PlanningSession | null, knowledge: KnowledgeEntry[], docFiles: string[], approved: boolean): PlanPanelStatus {
  const enrichment = session?.enrichment ?? model.enrichment ?? null
  const acceptedTopics = new Set(knowledge.filter((entry) => entry.category === 'decision' && entry.approved).map((entry) => entry.topic))
  return {
    ok: validation.ok,
    message: session?.failedStage?.message ?? (session?.status === 'needs_revision' ? session.reviewNotes.join(' ') || validation.message
      : session?.status === 'awaiting_approval' || session?.status === 'approved' ? validation.message
      : session?.status === 'awaiting_clarification' ? session.pendingQuestions[0]?.title ?? 'Answer the open questions.'
      : session?.activeProgress?.detail ?? ''),
    approved,
    framework: model.decisions.framework,
    stale: session?.stale === true || session?.status === 'stale',
    sessionStatus: session?.status ?? 'empty',
    inventory: {
      screens: input.project.screens.length,
      apis: input.project.operations.length,
      rules: input.project.rules.length,
      documents: input.project.documents.length
    },
    screens: input.project.screens.map((screen) => ({ id: screen.id, name: screen.name, route: screen.route })),
    operations: input.project.operations.map((operation) => ({ id: operation.id, name: operation.name, method: operation.method, path: operation.path })),
    rules: input.project.rules.map((rule) => ({ id: rule.id, title: rule.title })),
    requirementDocuments: input.project.documents.map((document) => ({ id: document.id, name: document.name })),
    questions: session?.pendingQuestions ?? [],
    answers: session?.answers ?? [],
    assumptions: [
      ...model.decisions.assumptions.map((item) => ({ id: item.id, text: item.text })),
      ...knowledge.filter((entry) => entry.category === 'assumption').map((entry) => ({ id: entry.id, text: entry.value }))
    ],
    decisions: decisionsFrom(enrichment, acceptedTopics),
    summary: enrichment?.summary.map((item) => item.text).join(' ') ?? '',
    stages: stageRows(session),
    validationMessage: validation.message,
    taskCount: model.graph.tasks.length,
    docFiles,
    reviewNotes: session?.reviewNotes ?? enrichment?.reviewNotes ?? [],
    codebaseSummary: session?.codebaseSummary ?? model.codebaseSummary ?? '',
    warnings: input.project.screens.filter((screen) => !screen.route?.startsWith('/')).map((screen) => `${screen.name} has no route`),
    approvedFolder: session?.approvedFolder ?? null,
    planningFolder: session?.planningFolder ?? null,
    suspendedFolder: session?.suspendedFolder ?? null,
    activeFolder: session?.activeFolder ?? null
  }
}

function decisionsFrom(enrichment: PlanEnrichment | null, acceptedTopics: Set<string>): PlanPanelStatus['decisions'] {
  return (enrichment?.decisions ?? []).map((choice) => ({
    topic: choice.topic,
    choice: choice.choice,
    status: acceptedTopics.has(choice.topic) || choice.status === 'accepted' ? 'accepted' : 'proposed',
    sources: choice.sources
  }))
}

function stageRows(session: PlanningSession | null): PlanPanelStatus['stages'] {
  const done = new Set(session?.completedStages ?? [])
  const failed = session?.status === 'failed' || session?.status === 'needs_revision' ? session.failedStage?.stage : undefined
  let active = ''
  if (session?.status === 'analyzing_sources') active = 'figma'
  if (session?.status === 'analyzing_gaps') active = 'gaps'
  if (session?.status === 'planning_architecture' || session?.status === 'generating_specifications') active = 'architecture'
  if (session?.status === 'generating_documents') active = 'documents'
  if (session?.status === 'generating_tasks') active = 'tasks'
  if (session?.status === 'validating') active = 'validation'
  if (session?.activeProgress && !failed && session.status !== 'awaiting_clarification') active = session.activeProgress.stage
  return PANEL_STAGES.map(([id, label]) => ({
    id,
    label,
    state: failed === id ? 'failed' : done.has(id) ? 'done' : active === id ? 'active' : 'waiting',
    detail: failed === id ? session?.failedStage?.message ?? '' : active === id ? session?.activeProgress?.detail ?? '' : ''
  }))
}

export type PanelMode = 'empty' | 'missing' | 'briefing' | 'questions' | 'running' | 'failed' | 'review' | 'approved' | 'stale'

export function panelMode(input: { hasFolder: boolean; hasBlueprint: boolean; running: boolean; planned: boolean; failedHere?: boolean; folder?: string | null; status: PlanPanelStatus | null }): PanelMode {
  if (!input.hasFolder) return 'empty'
  if (!input.hasBlueprint || !input.status) return 'missing'
  if (input.running) return 'running'
  if (input.status.target && !sameFolder(input.folder, input.status.target)) return 'briefing'
  if (input.status.mode) return input.status.mode
  if (input.failedHere && !sameFolder(input.folder, input.status.approvedFolder)) return 'failed'
  if (input.status.sessionStatus === 'failed') return 'failed'
  if (sameFolder(input.folder, input.status.activeFolder) && input.status.sessionStatus === 'awaiting_clarification' && input.status.questions.length > 0) return 'questions'
  const revisionHere = input.planned && sameFolder(input.folder, input.status.planningFolder) && (input.status.sessionStatus === 'needs_revision' || input.status.ok === false)
  if (revisionHere) return 'review'
  if (input.planned && input.status.stale) return 'stale'
  if (input.status.approved && input.planned && sameFolder(input.folder, input.status.approvedFolder)) return 'approved'
  if (input.planned && sameFolder(input.folder, input.status.planningFolder) && input.status.sessionStatus === 'awaiting_approval') return 'review'
  if (input.planned) return 'stale'
  if (input.status.stale) return 'stale'
  return 'briefing'
}
