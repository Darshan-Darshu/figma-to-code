import type { ToolCode, ToolResult } from './protocol.js'

const CODES = new Set<ToolCode>(['ok', 'rejected', 'not_found', 'ambiguous', 'timeout', 'crash', 'failed'])

export function classifyToolResult(result: { ok: boolean; text: string; code?: string }): ToolResult {
  if (result.code && CODES.has(result.code as ToolCode)) {
    return { ok: result.ok, text: result.text, code: result.code as ToolCode }
  }
  if (result.ok) return { ok: true, text: result.text, code: 'ok' }
  return { ok: false, text: result.text, code: codeFor(result.text) }
}

export function rememberRejection(current: string[], detail: string): string[] {
  const line = detail.trim()
  if (!line) return current
  return [...current, line].slice(-5)
}

function codeFor(text: string): ToolCode {
  if (/timed out|timeout/i.test(text)) return 'timeout'
  if (/more than once/i.test(text)) return 'ambiguous'
  if (/not found/i.test(text)) return 'not_found'
  if (/^Rejected\b|\bRejected /.test(text)) return 'rejected'
  if (/The tool failed|Could not write|Could not save/i.test(text)) return 'crash'
  return 'failed'
}
