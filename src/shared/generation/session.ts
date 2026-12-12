import type { ClarificationAnswer, ClarificationQuestion, PlanningSession, PlanningStatus } from './types.js'

const NEXT: Record<PlanningStatus, PlanningStatus[]> = {
  initializing: ['analyzing_sources'],
  analyzing_sources: ['building_project_model', 'failed'],
  building_project_model: ['analyzing_gaps', 'failed'],
  analyzing_gaps: ['awaiting_clarification', 'planning_architecture', 'failed'],
  awaiting_clarification: ['updating_knowledge', 'failed'],
  updating_knowledge: ['analyzing_gaps', 'failed'],
  planning_architecture: ['generating_specifications', 'failed'],
  generating_specifications: ['generating_documents', 'failed'],
  generating_documents: ['generating_tasks', 'failed'],
  generating_tasks: ['validating', 'failed'],
  validating: ['needs_revision', 'awaiting_approval', 'failed'],
  needs_revision: ['analyzing_gaps', 'failed'],
  awaiting_approval: ['approved', 'needs_revision', 'analyzing_sources'],
  approved: ['stale', 'analyzing_sources'],
  failed: ['analyzing_sources', 'planning_architecture', 'generating_specifications'],
  stale: ['analyzing_sources']
}

export function createSession(fileKey: string, specRevision: number): PlanningSession {
  return {
    schemaVersion: 1,
    id: `session-${fileKey}`,
    fileKey,
    specRevision,
    status: 'initializing',
    completedStages: [],
    projectModelVersion: 1,
    artifactVersion: 0,
    pendingQuestions: [],
    answers: [],
    approval: 'pending',
    approvedFolder: null,
    planningFolder: null,
    suspendedFolder: null,
    activeFolder: null,
    stale: false,
    reviewNotes: [],
    codebaseSummary: null,
    enrichment: null,
    usage: { prompt: 0, completion: 0 }
  }
}

export function moveSession(session: PlanningSession, status: PlanningStatus): { session: PlanningSession } | { error: string } {
  if (!NEXT[session.status].includes(status)) return { error: `Cannot move from ${session.status} to ${status}.` }
  return { session: { ...session, status, failedStage: status === 'failed' ? session.failedStage : undefined } }
}

export function failSession(session: PlanningSession, stage: string, message: string): { session: PlanningSession } | { error: string } {
  const moved = moveSession(session, 'failed')
  if ('error' in moved) return moved
  const attempts = (session.failedStage?.stage === stage ? session.failedStage.attempts : 0) + 1
  return { session: { ...moved.session, failedStage: { stage, message, attempts } } }
}

export function rememberStage(session: PlanningSession, stage: string): PlanningSession {
  if (session.completedStages.includes(stage)) return session
  return { ...session, completedStages: [...session.completedStages, stage] }
}

export function recordAnswer(session: PlanningSession, answer: ClarificationAnswer): PlanningSession {
  const answers = session.answers.filter((item) => item.questionId !== answer.questionId)
  return { ...session, answers: [...answers, answer] }
}

export function replaceQuestions(session: PlanningSession, pendingQuestions: ClarificationQuestion[]): PlanningSession {
  return { ...session, pendingQuestions }
}

export function sessionText(session: PlanningSession): string {
  return `${JSON.stringify(session, null, 2)}\n`
}

export function readSession(value: unknown): PlanningSession | null {
  if (!isRecord(value) || value.schemaVersion !== 1) return null
  if (typeof value.id !== 'string' || typeof value.fileKey !== 'string' || typeof value.specRevision !== 'number') return null
  if (!isStatus(value.status) || !Array.isArray(value.completedStages) || !Array.isArray(value.pendingQuestions) || !Array.isArray(value.answers)) return null
  if (value.approval !== 'pending' && value.approval !== 'approved') return null
  const created = createSession(value.fileKey, value.specRevision)
  return {
    ...created,
    id: value.id,
    sourceFingerprint: typeof value.sourceFingerprint === 'string' ? value.sourceFingerprint : undefined,
    proposedGaps: Array.isArray(value.proposedGaps) ? value.proposedGaps.filter((gap) => isRecord(gap) && typeof gap.id === 'string' && Array.isArray(gap.evidence)) as PlanningSession['proposedGaps'] : [],
    planningEvidence: readEvidence(value.planningEvidence),
    planningCheckpoint: readCheckpoint(value.planningCheckpoint),
    activeProgress: isRecord(value.activeProgress) && typeof value.activeProgress.stage === 'string' && typeof value.activeProgress.detail === 'string'
      ? { stage: value.activeProgress.stage, detail: value.activeProgress.detail } : undefined,
    planningElapsedMs: typeof value.planningElapsedMs === 'number' && Number.isFinite(value.planningElapsedMs) && value.planningElapsedMs >= 0 ? value.planningElapsedMs : undefined,
    planningRetries: typeof value.planningRetries === 'number' && Number.isInteger(value.planningRetries) && value.planningRetries >= 0 ? value.planningRetries : undefined,
    status: value.status,
    completedStages: value.completedStages.filter((item): item is string => typeof item === 'string'),
    failedStage: readFailure(value.failedStage),
    projectModelVersion: typeof value.projectModelVersion === 'number' ? value.projectModelVersion : 1,
    artifactVersion: typeof value.artifactVersion === 'number' ? value.artifactVersion : 0,
    pendingQuestions: value.pendingQuestions.filter(isQuestion),
    answers: value.answers.filter(isAnswer),
    approval: value.approval,
    approvedFolder: readFolder(value.approvedFolder),
    planningFolder: readFolder(value.planningFolder),
    suspendedFolder: readFolder(value.suspendedFolder),
    activeFolder: readFolder(value.activeFolder),
    stale: value.stale === true,
    reviewNotes: Array.isArray(value.reviewNotes) ? value.reviewNotes.filter((item): item is string => typeof item === 'string') : [],
    codebaseSummary: typeof value.codebaseSummary === 'string' ? value.codebaseSummary : null,
    enrichment: isRecord(value.enrichment) && value.enrichment.schemaVersion === 1 ? value.enrichment as unknown as PlanningSession['enrichment'] : null,
    usage: readUsage(value.usage)
  }
}

function readFolder(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function readFailure(value: unknown): PlanningSession['failedStage'] {
  if (!isRecord(value) || typeof value.stage !== 'string' || typeof value.message !== 'string' || typeof value.attempts !== 'number') return undefined
  return { stage: value.stage, message: value.message, attempts: value.attempts }
}

function readEvidence(value: unknown): PlanningSession['planningEvidence'] {
  if (!Array.isArray(value)) return []
  const notes: NonNullable<PlanningSession['planningEvidence']> = []
  for (const item of value) {
    if (!isRecord(item) || typeof item.screenId !== 'string' || typeof item.note !== 'string' || typeof item.findings !== 'string') continue
    const note: NonNullable<PlanningSession['planningEvidence']>[number] = { screenId: item.screenId, note: item.note, findings: item.findings }
    if (typeof item.batchId === 'string' && item.batchId) note.batchId = item.batchId
    notes.push(note)
  }
  return notes
}

function readCheckpoint(value: unknown): PlanningSession['planningCheckpoint'] {
  if (!isRecord(value) || !isRecord(value.facts)) return undefined
  const facts = value.facts
  if (!isRecord(facts.screens) || !isRecord(facts.operations) || !isRecord(facts.documents) || !isRecord(facts.files) || !Array.isArray(facts.returned)) return undefined
  const strings = (items: unknown): items is string[] => Array.isArray(items) && items.every((item) => typeof item === 'string')
  const screens: NonNullable<PlanningSession['planningCheckpoint']>['facts']['screens'] = {}
  const operations: NonNullable<PlanningSession['planningCheckpoint']>['facts']['operations'] = {}
  for (const [id, screen] of Object.entries(facts.screens)) {
    if (!isRecord(screen) || typeof screen.route !== 'string' || typeof screen.frame !== 'string' || !strings(screen.text)) return undefined
    screens[id] = { route: screen.route, frame: screen.frame, text: screen.text }
  }
  for (const [id, operation] of Object.entries(facts.operations)) {
    if (!isRecord(operation) || typeof operation.method !== 'string' || typeof operation.path !== 'string' || !strings(operation.fields)) return undefined
    operations[id] = { method: operation.method, path: operation.path, fields: operation.fields }
  }
  const documents: Record<string, string> = {}
  const files: Record<string, string> = {}
  for (const [id, text] of Object.entries(facts.documents)) {
    if (typeof text !== 'string') return undefined
    documents[id] = text
  }
  for (const [id, text] of Object.entries(facts.files)) {
    if (typeof text !== 'string') return undefined
    files[id] = text
  }
  if (!strings(facts.returned)) return undefined
  return { facts: { screens, operations, documents, files, returned: facts.returned }, ...(typeof value.framework === 'string' ? { framework: value.framework } : {}), ...(Number.isSafeInteger(value.contractVersion) ? { contractVersion: value.contractVersion as number } : {}), ...(typeof value.plan === 'string' ? { plan: value.plan } : {}) }
}

function readUsage(value: unknown): PlanningSession['usage'] {
  if (!isRecord(value) || typeof value.prompt !== 'number' || typeof value.completion !== 'number') return { prompt: 0, completion: 0 }
  const usage: PlanningSession['usage'] = { prompt: value.prompt, completion: value.completion }
  if (typeof value.cached === 'number') usage.cached = value.cached
  return usage
}

function isQuestion(value: unknown): value is ClarificationQuestion {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.title !== 'string' || typeof value.why !== 'string') return false
  if (value.type !== 'single' && value.type !== 'multiple' && value.type !== 'text' && value.type !== 'yesno' && value.type !== 'confirm') return false
  return Array.isArray(value.gapIds) && Array.isArray(value.options)
}

function isAnswer(value: unknown): value is ClarificationAnswer {
  return isRecord(value) && typeof value.questionId === 'string' && typeof value.value === 'string' && typeof value.notDecided === 'boolean' && Array.isArray(value.gapIds)
}

function isStatus(value: unknown): value is PlanningStatus {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(NEXT, value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
