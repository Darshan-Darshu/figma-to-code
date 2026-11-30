export type RunMode = 'idle' | 'running' | 'needs_you' | 'blocked' | 'stuck' | 'verified' | 'stopped'
export type TaskVisualState = 'waiting' | 'active' | 'written' | 'repairing' | 'verified' | 'blocked'
export type TraceTone = 'note' | 'edit' | 'check' | 'screenshot'

export interface GenerationEvent {
  kind: 'status' | 'tasks' | 'task' | 'trace' | 'question'
  mode?: RunMode
  label?: string
  tasks?: { id: string; title: string }[]
  id?: string
  state?: TaskVisualState
  taskId?: string
  tone?: TraceTone
  line?: string
  path?: string
  added?: number
  removed?: number
  text?: string
}

export interface ToolResult {
  ok: boolean
  text: string
}

export type InboundMessage =
  | { type: 'result'; id: string; ok: boolean; text: string }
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
      return { type: 'result', id: record.id, ok: record.ok, text: typeof record.text === 'string' ? record.text : '' }
    }
    return null
  } catch {
    return null
  }
}
