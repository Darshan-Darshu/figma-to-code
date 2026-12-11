export type RunMode = 'idle' | 'running' | 'needs_you' | 'blocked' | 'stuck' | 'verified' | 'stopped'
export type TaskVisualState = 'waiting' | 'active' | 'written' | 'repairing' | 'verified' | 'blocked'
export type TraceTone = 'note' | 'edit' | 'check' | 'screenshot' | 'thinking' | 'tool' | 'command' | 'measure'
export type TodoStage = 'pending' | 'understanding' | 'implementing' | 'validating' | 'repairing' | 'completed' | 'blocked'
export type ValidationItemStatus = 'pending' | 'running' | 'passed' | 'failed' | 'skipped'

export interface ValidationSnapshot {
  attempt: number
  status: 'running' | 'passed' | 'blocked' | 'stopped'
  checks: { name: string; status: ValidationItemStatus; detail: string }[]
  review: { status: ValidationItemStatus; detail: string }
}

export interface GenerationEvent {
  kind: 'status' | 'tasks' | 'task' | 'trace' | 'question' | 'feed' | 'validation'
  mode?: RunMode
  label?: string
  tasks?: { id: string; title: string; behaviorId?: string; role?: 'file' | 'goal' }[]
  id?: string
  state?: TaskVisualState
  taskId?: string
  tone?: TraceTone
  line?: string
  path?: string
  added?: number
  removed?: number
  text?: string
  operation?: 'model' | 'tool' | 'editing' | 'verification' | 'retry'
  elapsedMs?: number
  limitMs?: number
  target?: string
  blueprint?: string
  budgetExhausted?: boolean
  restartRequired?: boolean
  stage?: TodoStage
  artifactId?: string
  generationPolicy?: 'sequential-final'
  validation?: ValidationSnapshot
}

export type ToolCode = 'ok' | 'rejected' | 'not_found' | 'ambiguous' | 'timeout' | 'crash' | 'failed'

export interface ToolResult {
  ok: boolean
  text: string
  code?: ToolCode
  changed?: boolean
}

export type InboundMessage =
  | { type: 'result'; id: string; ok: boolean; text: string; code?: ToolCode; changed?: boolean }
  | { type: 'cancel' }
  | { type: 'answer'; text: string }

export function parseInbound(line: string): InboundMessage | null {
  try {
    const value = JSON.parse(line) as unknown
    if (!value || typeof value !== 'object') return null
    const record = value as Record<string, unknown>
    if (record.type === 'cancel') return { type: 'cancel' }
    if (record.type === 'answer' && typeof record.text === 'string') return { type: 'answer', text: record.text }
    if (record.type === 'result' && typeof record.id === 'string' && typeof record.ok === 'boolean') {
      const code = typeof record.code === 'string' ? record.code as ToolCode : undefined
      return { type: 'result', id: record.id, ok: record.ok, text: typeof record.text === 'string' ? record.text : '', ...(code ? { code } : {}), ...(typeof record.changed === 'boolean' ? { changed: record.changed } : {}) }
    }
    return null
  } catch {
    return null
  }
}
