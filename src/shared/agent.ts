import type { Intent } from './annotation/agent/intent.js'

export interface IntentOperation {
  id: string
  method: string
  path: string
  name: string
}

export interface IntentInput {
  brief: string
  operations: IntentOperation[]
  screenName: string
}

export type IntentResult = { ok: true; intent: Intent; warnings: string[] } | { ok: false; message: string }

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])

export function isIntentInput(value: unknown): value is IntentInput {
  if (!isRecord(value)) return false
  if (typeof value.brief !== 'string' || value.brief.trim().length === 0) return false
  if (typeof value.screenName !== 'string' || value.screenName.trim().length === 0) return false
  if (!Array.isArray(value.operations)) return false
  return value.operations.every((item) => isOperation(item))
}

function isOperation(value: unknown): value is IntentOperation {
  if (!isRecord(value)) return false
  return (
    typeof value.id === 'string' &&
    value.id.trim().length > 0 &&
    typeof value.method === 'string' &&
    METHODS.has(value.method.toUpperCase()) &&
    typeof value.path === 'string' &&
    value.path.trim().length > 0 &&
    typeof value.name === 'string' &&
    value.name.trim().length > 0
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
