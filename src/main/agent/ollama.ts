import type { IntentInput, IntentResult } from '../../shared/agent.js'
import { isIntentInput } from '../../shared/agent.js'
import { parseIntent } from '../../shared/annotation/agent/intent.js'

const ENDPOINT = 'http://127.0.0.1:11434/api/chat'
const TIMEOUT_MS = 60_000
const DEFAULT_MODEL = 'qwen2.5:7b'

const SYSTEM = [
  'Return one JSON object and nothing else.',
  'The object has a mentions array.',
  'Copy field labels, control labels, and screen names from the brief.',
  'A call uses a method and path from the supplied operations, or the same method and path written in the brief, and names one of those controls.',
  'Represent success navigation and failure frames as mentions.',
  'Do not invent a screen, field, or API the brief did not name.',
  'Do not return node ids, form paths, server paths, request maps, rules, or bindings.'
].join(' ')

export async function parseAnnotationIntent(input: unknown, fetchImpl: typeof fetch = fetch): Promise<IntentResult> {
  if (!isIntentInput(input)) return { ok: false, message: 'Enter a screen name, a brief, and the APIs to use.' }
  const model = process.env.OLLAMA_MODEL?.trim() || DEFAULT_MODEL
  let correction = ''
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let response: Response
    try {
      response = await fetchImpl(ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          stream: false,
          format: 'json',
          messages: [
            { role: 'system', content: SYSTEM },
            { role: 'user', content: userMessage(input, correction) }
          ]
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS)
      })
    } catch (error) {
      return { ok: false, message: failureMessage(error) }
    }
    if (!response.ok) return { ok: false, message: await httpMessage(response) }
    const content = readContent(await response.json().catch(() => null))
    if (!content) {
      correction = 'The response had no JSON object.'
      continue
    }
    let value: unknown
    try {
      value = JSON.parse(stripFences(content))
    } catch {
      correction = 'The response was not a JSON object.'
      continue
    }
    const parsed = parseIntent(value, input)
    if (parsed.error) {
      correction = parsed.error
      continue
    }
    return { ok: true, intent: parsed.intent, warnings: parsed.warnings }
  }
  return { ok: false, message: correction || 'Ollama did not return annotation mentions.' }
}

function userMessage(input: IntentInput, correction: string): string {
  const operations = input.operations.map((operation) => `${operation.method.toUpperCase()} ${operation.path}`).join('\n')
  const retry = correction ? `\n\nThe previous response was rejected: ${correction}` : ''
  return `Screen: ${input.screenName.trim()}\nBrief:\n${input.brief.trim()}\nOperations:\n${operations || '(none)'}${retry}`
}

function readContent(payload: unknown): string | null {
  if (!isRecord(payload) || !isRecord(payload.message) || typeof payload.message.content !== 'string') return null
  const content = payload.message.content.trim()
  return content || null
}

function stripFences(text: string): string {
  const match = text.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  return match?.[1]?.trim() || text.trim()
}

async function httpMessage(response: Response): Promise<string> {
  const payload = await response.json().catch(() => null)
  if (isRecord(payload) && typeof payload.error === 'string' && payload.error.trim()) return payload.error
  return `Ollama returned ${response.status}.`
}

function failureMessage(error: unknown): string {
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return 'Ollama took too long to respond.'
  return 'Ollama is not running at http://127.0.0.1:11434.'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
