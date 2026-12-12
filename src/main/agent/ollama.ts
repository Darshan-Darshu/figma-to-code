import { readFile } from 'node:fs/promises'
import type { IntentInput, IntentResult, RetrieveInput, RetrieveResult, RetrievedPassage, VisionInput, VisionOfferInput, VisionResult } from '../../shared/agent.js'
import type { AgentMessage, AgentToolCall, AgentTurn, ToolDefinition } from '../../shared/generation/agent-tools.js'
import type { ModelTurn, ToolCall } from '../../shared/generation/types.js'
import { isIntentInput, isRetrieveInput, isVisionInput, notesForPrompt } from '../../shared/agent.js'
import { parseVisionPicks } from '../../shared/annotation/agent/decide.js'
import type { VisionOffer } from '../../shared/annotation/agent/ground.js'
import { parseIntent } from '../../shared/annotation/agent/intent.js'
import { parseScreenshotJudge } from '../../shared/generation/gates.js'
import { designAssetPath } from '../figma/design-url.js'
import { readAIProviderConfig, vertexConfigurationError } from './provider-config.js'
import { embedVertexTexts, generateVertexAgentTurn, generateVertexText, generateVertexVision, vertexErrorMessage } from './vertex.js'

const ENDPOINT = 'http://127.0.0.1:11434/api/chat'
const EMBED_ENDPOINT = 'http://127.0.0.1:11434/api/embed'
const TAGS_ENDPOINT = 'http://127.0.0.1:11434/api/tags'
const EMBED_MODEL = 'nomic-embed-text'
const EMBED_SKIP = 'Document search skipped. Pull nomic-embed-text to enable it.'
const EMPTY_DOCUMENTS = 'No documents in the Document tab.'
const CHUNK_LIMIT = 800
const MAX_CHUNKS = 40
const PASSAGE_LIMIT = 4
const TIMEOUT_MS = 60_000
const VISION_TIMEOUT_MS = 180_000
const GENERATION_FIRST_BYTE_MS = 180_000
const GENERATION_IDLE_MS = 90_000
const GENERATION_DEADLINE_MS = 900_000
const PLANNING_FIRST_BYTE_MS = GENERATION_DEADLINE_MS
const DEFAULT_MODEL = 'qwen2.5:14b'
export const GENERATION_MODEL = 'glm-4.7-flash'
export const GENERATION_NUM_CTX = 32_768
const VISION_FAMILIES = ['qwen3-vl', 'qwen2.5vl', 'llava', 'minicpm-v']
const VISION_SKIP = 'Image matching skipped. Pull qwen3-vl:8b to enable it.'
const IMAGE_SKIP = 'Image matching skipped. This frame has no rendered image.'

const VISION_SYSTEM = [
  'Return one JSON object and nothing else: {"picks":[{"key":"control:login:0","nodeId":"2:8"}]}',
  'Each pick chooses one nodeId from the candidates listed for that key.',
  'Omit a key when none of its candidates match the image.',
  'Do not invent a node id.'
].join(' ')

interface ListedModel {
  name: string
  capabilities: string[]
}

export interface VisionDeps {
  cacheDir: string
  fetchImpl?: typeof fetch
  readFile?: (path: string) => Promise<Buffer>
  visionModel?: string | null
}

const SYSTEM = [
  'Return one JSON object and nothing else. The object has a mentions array.',
  'Each mention has a kind and uses only these shapes:',
  '{"kind":"field","label":"Email","required":true,"format":"email"}',
  '{"kind":"control","label":"Create report","event":"click"}',
  '{"kind":"call","method":"GET","path":"/page","controlLabel":"Create report"}',
  '{"kind":"navigate","label":"Dashboard","when":"success"}',
  '{"kind":"feature","role":"error","when":"failure"}',
  '{"kind":"route","label":"Dashboard","controlLabel":"Settings"}',
  '{"kind":"state","label":"Orders","controlLabel":"Orders"}',
  'Copy field labels, control labels, and screen names from the brief or the notes. The notes are the passages for this screen and the selected APIs. event is click, change, submit, or select. when is success or failure.',
  'Use route when a click opens another screen. Use state when a click stays on this route and shows another frame. Use navigate and feature only for what happens after an API call.',
  'A call uses a method and path from the supplied operations, or the same method and path written in the brief or the notes, and names one of those controls.',
  'Do not invent a screen, field, or API the brief and the notes did not name.',
  'Do not return node ids, form paths, server paths, request maps, rules, or bindings.'
].join(' ')

const GENERATION_TOOLS = new Set<ToolCall['name']>(['search_spec', 'read_frame', 'read_screen', 'read_operation', 'read_contract', 'read_file', 'edit_file', 'apply_patch', 'shell', 'diagnostics', 'browser_check', 'ask_user'])

export function parseGenerationTurn(value: unknown): ModelTurn | null {
  if (!isRecord(value)) return null
  const named = toolCall(value.tool && isRecord(value.tool) ? value.tool : value)
  if (named) return { tool: named }
  if (typeof value.path === 'string' && typeof value.contents === 'string') {
    return { tool: { name: 'edit_file', input: { path: value.path, contents: value.contents } } }
  }
  if (typeof value.message === 'string') return { message: value.message }
  return null
}

function toolCall(value: Record<string, unknown>): ModelTurn['tool'] | null {
  const raw = typeof value.name === 'string' ? value.name : typeof value.tool === 'string' ? value.tool : ''
  if (!GENERATION_TOOLS.has(raw as ToolCall['name'])) return null
  const source = isRecord(value.input) ? value.input : isRecord(value.arguments) ? value.arguments : isRecord(value.parameters) ? value.parameters : value
  const input: Record<string, string> = {}
  for (const [key, entry] of Object.entries(source)) {
    if (key === 'name' || key === 'tool' || key === 'message') continue
    if (typeof entry === 'string') input[key] = entry
  }
  if (!input.path && typeof value.path === 'string') input.path = value.path
  if (!input.contents && typeof value.contents === 'string') input.contents = value.contents
  return { name: raw as ToolCall['name'], input }
}

export async function completeJson(
  messages: { role: string; content: string }[],
  fetchImpl: typeof fetch = fetch,
  wait: GenerationWait = {}
): Promise<{ ok: true; body: unknown; usage?: { prompt: number; completion: number } } | { ok: false; message: string }> {
  const first = await jsonTurn(messages, fetchImpl, wait)
  if (first.ok || !first.retry) return first.ok ? first : { ok: false, message: first.message }
  const second = await jsonTurn([...messages, { role: 'user', content: `The previous response was rejected: ${first.message}` }], fetchImpl, wait)
  return second.ok ? second : { ok: false, message: second.message }
}

async function jsonTurn(
  messages: { role: string; content: string }[],
  fetchImpl: typeof fetch,
  wait: GenerationWait
): Promise<{ ok: true; body: unknown; usage?: { prompt: number; completion: number } } | { ok: false; message: string; retry: boolean }> {
  const provider = readAIProviderConfig()
  if (provider.cloudProvider) {
    const configError = vertexConfigurationError(provider)
    if (configError) return { ok: false, message: configError, retry: false }
    try {
      const content = await generateVertexText(messages, provider.vertexTextModel, { json: true, signal: AbortSignal.timeout(provider.vertexPlanningTimeoutMs) })
      if (!content) return { ok: false, message: 'Vertex AI did not return a plan.', retry: true }
      try {
        return { ok: true, body: JSON.parse(stripFences(content)) }
      } catch {
        return { ok: false, message: 'The plan draft could not be read.', retry: true }
      }
    } catch (error) {
      return { ok: false, message: vertexErrorMessage(error), retry: false }
    }
  }
  const streamed = await streamedPlanningJson(messages, fetchImpl, wait)
  if (!streamed.ok) return streamed
  try {
    return { ok: true, body: JSON.parse(stripFences(streamed.content)), usage: streamed.usage }
  } catch {
    return { ok: false, message: 'The plan draft could not be read.', retry: true }
  }
}

function readUsage(payload: unknown): { prompt: number; completion: number } | undefined {
  if (!isRecord(payload)) return undefined
  const prompt = typeof payload.prompt_eval_count === 'number' ? payload.prompt_eval_count : 0
  const completion = typeof payload.eval_count === 'number' ? payload.eval_count : 0
  if (prompt === 0 && completion === 0) return undefined
  return { prompt, completion }
}

export async function completePlanDraft(
  messages: { role: string; content: string }[],
  fetchImpl: typeof fetch = fetch,
  wait: GenerationWait = {}
): Promise<{ ok: true; body: unknown } | { ok: false; message: string }> {
  const provider = readAIProviderConfig()
  if (provider.cloudProvider) {
    const configError = vertexConfigurationError(provider)
    if (configError) return { ok: false, message: configError }
    try {
      const content = await generateVertexText(messages, provider.vertexTextModel, { json: true, signal: AbortSignal.timeout(provider.vertexPlanningTimeoutMs) })
      if (!content) return { ok: false, message: 'Vertex AI did not return a plan.' }
      try {
        return { ok: true, body: JSON.parse(stripFences(content)) }
      } catch {
        return { ok: false, message: 'The plan draft could not be read.' }
      }
    } catch (error) {
      return { ok: false, message: vertexErrorMessage(error) }
    }
  }
  const streamed = await streamedPlanningJson(messages, fetchImpl, wait)
  if (!streamed.ok) return { ok: false, message: streamed.message }
  try {
    return { ok: true, body: JSON.parse(stripFences(streamed.content)) }
  } catch {
    return { ok: false, message: 'The plan draft could not be read.' }
  }
}

export interface GenerationWait {
  firstByteMs?: number
  idleMs?: number
  deadlineMs?: number
  signal?: AbortSignal
  planning?: boolean
  generation?: boolean
}

export function generationWaitSettings(env: NodeJS.ProcessEnv = process.env) {
  const positive = (value: string | undefined, fallback: number) => value && Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback
  return {
    firstByteMs: positive(env.GENERATION_FIRST_RESPONSE_TIMEOUT_MS, 60_000),
    idleMs: positive(env.GENERATION_IDLE_TIMEOUT_MS, 60_000),
    deadlineMs: positive(env.GENERATION_REQUEST_TIMEOUT_MS, 180_000),
    phaseMs: positive(env.GENERATION_PHASE_TIMEOUT_MS, 600_000),
    runMs: positive(env.GENERATION_RUN_TIMEOUT_MS, 1_800_000),
    toolMs: positive(env.GENERATION_TOOL_TIMEOUT_MS, 180_000),
    localToolMs: positive(env.GENERATION_LOCAL_TOOL_TIMEOUT_MS, 10_000),
    shellMs: positive(env.GENERATION_COMMAND_TIMEOUT_MS, 300_000),
    browserMs: positive(env.GENERATION_BROWSER_TIMEOUT_MS, 120_000),
    cleanupMs: positive(env.GENERATION_CLEANUP_TIMEOUT_MS, 15_000)
  }
}

export async function completeBoundedGenerationAgent(messages: AgentMessage[], tools: ToolDefinition[], fetchImpl: typeof fetch = fetch, wait: GenerationWait = {}): Promise<AgentTurn> {
  const settings = generationWaitSettings()
  return completeAgentTurn(messages, tools, fetchImpl, { ...settings, ...wait, deadlineMs: Math.min(wait.deadlineMs ?? settings.deadlineMs, settings.deadlineMs), generation: true })
}

export function planningWaitSettings(env: NodeJS.ProcessEnv = process.env): { firstByteMs: number; idleMs: number; deadlineMs: number; runMs: number } {
  const positive = (value: string | undefined, fallback: number) => value && Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback
  const provider = readAIProviderConfig(env)
  return {
    firstByteMs: positive(env.PLANNING_FIRST_RESPONSE_TIMEOUT_MS, provider.cloudProvider ? provider.vertexPlanningTimeoutMs : 60_000),
    idleMs: positive(env.PLANNING_IDLE_TIMEOUT_MS, 60_000),
    deadlineMs: positive(env.PLANNING_REQUEST_TIMEOUT_MS, 180_000),
    runMs: positive(env.PLANNING_RUN_TIMEOUT_MS, 600_000)
  }
}

export async function completePlanningAgentTurn(messages: AgentMessage[], tools: ToolDefinition[], fetchImpl: typeof fetch = fetch, wait: GenerationWait = {}): Promise<AgentTurn> {
  const settings = planningWaitSettings()
  const provider = readAIProviderConfig()
  const deadlineMs = provider.cloudProvider ? provider.vertexPlanningTimeoutMs : settings.deadlineMs
  return completeAgentTurn(messages, tools, fetchImpl, {
    ...settings, ...wait,
    deadlineMs: Math.min(wait.deadlineMs ?? deadlineMs, deadlineMs),
    planning: true
  })
}

export async function completeGenerationTurn(
  messages: { role: string; content: string }[],
  fetchImpl: typeof fetch = fetch,
  wait: GenerationWait = {}
): Promise<ModelTurn> {
  const provider = readAIProviderConfig()
  if (provider.cloudProvider) {
    const configError = vertexConfigurationError(provider)
    if (configError) return { message: configError, failed: true }
    const deadlineMs = wait.deadlineMs ?? GENERATION_DEADLINE_MS
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), deadlineMs)
    const onParentAbort = () => controller.abort()
    wait.signal?.addEventListener('abort', onParentAbort, { once: true })
    if (wait.signal?.aborted) controller.abort()
    try {
      const content = await generateVertexText(messages, provider.vertexTextModel, { json: true, signal: controller.signal })
      if (!content) return { message: 'Vertex AI did not return a generation tool call.', failed: true }
      try {
        return parseGenerationTurn(JSON.parse(stripFences(content))) ?? { message: 'Vertex AI did not return a generation tool call.', failed: true }
      } catch {
        return { message: 'Vertex AI did not return a generation tool call.', failed: true }
      }
    } catch (error) {
      if (controller.signal.aborted) return { message: 'Vertex AI took too long to respond.', failed: true, timedOut: true }
      return { message: vertexErrorMessage(error), failed: true }
    } finally {
      clearTimeout(timer)
      wait.signal?.removeEventListener('abort', onParentAbort)
    }
  }
  const model = process.env.OLLAMA_MODEL?.trim() || DEFAULT_MODEL
  const firstByteMs = wait.firstByteMs ?? GENERATION_FIRST_BYTE_MS
  const idleMs = wait.idleMs ?? GENERATION_IDLE_MS
  const deadlineMs = wait.deadlineMs ?? GENERATION_DEADLINE_MS
  const controller = new AbortController()
  const started = Date.now()
  let timer = setTimeout(() => controller.abort(), Math.min(firstByteMs, deadlineMs))
  const onParentAbort = () => controller.abort()
  wait.signal?.addEventListener('abort', onParentAbort, { once: true })
  if (wait.signal?.aborted) controller.abort()
  const bump = () => {
    clearTimeout(timer)
    const remaining = deadlineMs - (Date.now() - started)
    if (remaining <= 0) {
      controller.abort()
      return
    }
    timer = setTimeout(() => controller.abort(), Math.min(idleMs, remaining))
  }
  try {
    const response = await untilAbort(fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, stream: true, format: 'json', think: false, keep_alive: '30m', messages }),
      signal: controller.signal
    }), controller.signal)
    if (!response.ok) return { message: await httpMessage(response), failed: true }
    const read = await readChatStream(response, controller.signal, bump)
    if (!read.content) return { message: 'Ollama did not return a generation tool call.', failed: true }
    try {
      return parseGenerationTurn(JSON.parse(stripFences(read.content))) ?? { message: 'Ollama did not return a generation tool call.', failed: true }
    } catch {
      return { message: 'Ollama did not return a generation tool call.', failed: true }
    }
  } catch (error) {
    if (controller.signal.aborted) return { message: failureMessage(timeoutError()), failed: true, timedOut: true }
    return { message: failureMessage(error), failed: true }
  } finally {
    clearTimeout(timer)
    wait.signal?.removeEventListener('abort', onParentAbort)
  }
}

export function parseAgentToolCalls(message: unknown): AgentToolCall[] {
  if (!isRecord(message) || !Array.isArray(message.tool_calls)) return []
  return message.tool_calls.flatMap((item, index) => {
    if (!isRecord(item)) return []
    const fn = isRecord(item.function) ? item.function : item
    const name = typeof fn.name === 'string' ? fn.name : ''
    if (!name) return []
    return [{
      id: typeof item.id === 'string' ? item.id : `call_${index + 1}`,
      name,
      arguments: stringArgs(fn.arguments)
    }]
  })
}

function stringArgs(value: unknown): Record<string, string> {
  let source = value
  if (typeof value === 'string') {
    try {
      source = JSON.parse(value) as unknown
    } catch {
      return {}
    }
  }
  if (!isRecord(source)) return {}
  const input: Record<string, string> = {}
  for (const [key, entry] of Object.entries(source)) {
    if (typeof entry === 'string') input[key] = entry
    else if (typeof entry === 'number' || typeof entry === 'boolean') input[key] = String(entry)
  }
  return input
}

function generationModel(): string {
  return process.env.OLLAMA_GENERATION_MODEL?.trim() || GENERATION_MODEL
}

export async function completeAgentTurn(
  messages: AgentMessage[],
  tools: ToolDefinition[],
  fetchImpl: typeof fetch = fetch,
  wait: GenerationWait = {}
): Promise<AgentTurn> {
  const provider = readAIProviderConfig()
  if (provider.cloudProvider) {
    const configError = vertexConfigurationError(provider)
    if (configError) return { content: '', toolCalls: [], message: configError, failed: true }
    const firstByteMs = wait.firstByteMs ?? GENERATION_FIRST_BYTE_MS
    const idleMs = wait.idleMs ?? GENERATION_IDLE_MS
    const deadlineMs = wait.deadlineMs ?? GENERATION_DEADLINE_MS
    const controller = new AbortController()
    const started = Date.now()
    let sawResponse = false
    let chunksReceived = 0
    let firstChunkMs: number | undefined
    let timer = setTimeout(() => controller.abort(), Math.min(firstByteMs, deadlineMs))
    const onParentAbort = () => controller.abort()
    wait.signal?.addEventListener('abort', onParentAbort, { once: true })
    if (wait.signal?.aborted) controller.abort()
    const bump = () => {
      sawResponse = true
      chunksReceived += 1
      firstChunkMs ??= Date.now() - started
      clearTimeout(timer)
      const remaining = deadlineMs - (Date.now() - started)
      if (remaining <= 0) {
        controller.abort()
        return
      }
      timer = setTimeout(() => controller.abort(), Math.min(idleMs, remaining))
    }
    try {
      const constrainApiPlanning = wait.planning === true && tools.length === 2 && tools.some((tool) => tool.function.name === 'ask_user') && tools.some((tool) => ['record_research', 'write_plan', 'report_review'].includes(tool.function.name))
      const turn = await untilAbort(generateVertexAgentTurn(messages, tools, provider.vertexTextModel, controller.signal, bump, undefined, {
        streamFunctionCallArguments: wait.planning === true && tools.some((tool) => Object.hasOwn(tool.function.parameters.properties, 'body')),
        constrainTools: constrainApiPlanning || wait.generation === true && [
          ['edit_file', 'write_file', 'report_phase'],
          ['prepare_task', 'report_phase']
        ].some((names) => tools.length === names.length && names.every((name) => tools.some((tool) => tool.function.name === name)))
      }), controller.signal)
      if (!turn.content.trim() && turn.toolCalls.length === 0) return { content: '', toolCalls: [], message: 'Vertex AI did not return a generation tool call.', failed: true }
      return turn
    } catch (error) {
      if (controller.signal.aborted) return { content: '', toolCalls: [], message: wait.planning || wait.generation ? wait.signal?.aborted ? `Vertex AI ${wait.planning ? 'planning' : 'generation'} request cancelled.` : `Vertex AI ${wait.planning ? 'planning' : 'generation'} request timed out (${Date.now() - started >= deadlineMs ? 'request deadline' : sawResponse ? 'idle response' : 'first response'}). ${chunksReceived > 0 ? `Received ${chunksReceived} stream chunks; first after ${firstChunkMs} ms.` : 'No stream chunks received.'}` : 'Vertex AI took too long to respond.', failed: true, timedOut: true }
      return { content: '', toolCalls: [], message: vertexErrorMessage(error), failed: true }
    } finally {
      clearTimeout(timer)
      wait.signal?.removeEventListener('abort', onParentAbort)
    }
  }
  const firstByteMs = wait.firstByteMs ?? GENERATION_FIRST_BYTE_MS
  const idleMs = wait.idleMs ?? GENERATION_IDLE_MS
  const deadlineMs = wait.deadlineMs ?? GENERATION_DEADLINE_MS
  const controller = new AbortController()
  const started = Date.now()
  let sawResponse = false
  let timer = setTimeout(() => controller.abort(), Math.min(firstByteMs, deadlineMs))
  const onParentAbort = () => controller.abort()
  wait.signal?.addEventListener('abort', onParentAbort, { once: true })
  if (wait.signal?.aborted) controller.abort()
  const bump = () => {
    sawResponse = true
    clearTimeout(timer)
    const remaining = deadlineMs - (Date.now() - started)
    if (remaining <= 0) {
      controller.abort()
      return
    }
    timer = setTimeout(() => controller.abort(), Math.min(idleMs, remaining))
  }
  try {
    const response = await untilAbort(fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: generationModel(),
        stream: true,
        think: false,
        keep_alive: '30m',
        messages: messages.map(ollamaMessage),
        tools,
        options: { num_ctx: GENERATION_NUM_CTX }
      }),
      signal: controller.signal
    }), controller.signal)
    if (!response.ok) return { content: '', toolCalls: [], message: await httpMessage(response), failed: true }
    const parsed = await readAgentStream(response, controller.signal, bump)
    if (!parsed) return { content: '', toolCalls: [], message: 'Ollama did not return a generation tool call.', failed: true }
    return parsed
  } catch (error) {
    if (controller.signal.aborted) return { content: '', toolCalls: [], message: wait.planning || wait.generation ? wait.signal?.aborted ? `Ollama ${wait.planning ? 'planning' : 'generation'} request cancelled.` : `Ollama ${wait.planning ? 'planning' : 'generation'} request timed out (${Date.now() - started >= deadlineMs ? 'request deadline' : sawResponse ? 'idle response' : 'first response'}).` : failureMessage(timeoutError()), failed: true, timedOut: true }
    return { content: '', toolCalls: [], message: failureMessage(error), failed: true }
  } finally {
    clearTimeout(timer)
    wait.signal?.removeEventListener('abort', onParentAbort)
  }
}

function ollamaMessage(message: AgentMessage): Record<string, unknown> {
  if (message.role === 'assistant' && message.toolCalls && message.toolCalls.length > 0) {
    return {
      role: 'assistant',
      content: message.content,
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: call.arguments }
      }))
    }
  }
  if (message.role === 'tool') {
    return { role: 'tool', content: message.content, tool_name: message.name ?? '', ...(message.toolCallId ? { tool_call_id: message.toolCallId } : {}) }
  }
  return { role: message.role, content: message.content }
}

async function readAgentStream(response: Response, signal: AbortSignal, onBytes: () => void): Promise<AgentTurn | null> {
  if (!response.body) return null
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let content = ''
  const toolCalls: AgentToolCall[] = []
  const callIndices = new Map<string, number>()
  let usage: AgentTurn['usage']
  const take = (line: string) => {
    const trimmed = line.trim()
    if (!trimmed) return
    try {
      const payload = JSON.parse(trimmed) as unknown
      if (!isRecord(payload)) return
      const prompt = typeof payload.prompt_eval_count === 'number' ? payload.prompt_eval_count : undefined
      const completion = typeof payload.eval_count === 'number' ? payload.eval_count : undefined
      const cached = typeof payload.prompt_cache_hit_tokens === 'number' ? payload.prompt_cache_hit_tokens : undefined
      if (prompt !== undefined || completion !== undefined || cached !== undefined) {
        usage = { prompt: prompt ?? usage?.prompt ?? 0, completion: completion ?? usage?.completion ?? 0, ...(cached !== undefined ? { cached } : {}) }
      }
      if (!isRecord(payload.message)) return
      if (typeof payload.message.content === 'string') content += payload.message.content
      if (Array.isArray(payload.message.tool_calls)) for (const raw of payload.message.tool_calls) {
        const call = parseAgentToolCalls({ tool_calls: [raw] })[0]
        if (!call || !isRecord(raw)) continue
        const fn = isRecord(raw.function) ? raw.function : raw
        const identity = typeof raw.id === 'string' ? `id:${raw.id}` : typeof fn.index === 'number' ? `index:${fn.index}` : ''
        const previous = identity ? callIndices.get(identity) : undefined
        if (previous !== undefined) {
          const prior = toolCalls[previous]!
          toolCalls[previous] = { ...call, id: prior.id, arguments: { ...prior.arguments, ...call.arguments } }
        } else {
          if (typeof raw.id !== 'string') call.id = `ollama-call-${toolCalls.length + 1}`
          if (identity) callIndices.set(identity, toolCalls.length)
          toolCalls.push(call)
        }
      }
    } catch {
      // A partial line is completed by the next chunk.
    }
  }
  try {
    while (!signal.aborted) {
      const step = await untilAbort(reader.read(), signal, () => {
        reader.cancel().catch(() => undefined)
      })
      if (step.done) break
      onBytes()
      buffer += decoder.decode(step.value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) take(line)
    }
  } finally {
    reader.releaseLock()
  }
  buffer += decoder.decode()
  if (buffer.trim()) take(buffer)
  if (!content.trim() && toolCalls.length === 0) return null
  return { content, toolCalls, ...(usage ? { usage } : {}) }
}

export async function judgeScreenshot(
  input: { screenshot: Buffer; reference: Buffer; regions?: string; signal?: AbortSignal },
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: true; match: boolean; differences: string[] } | { ok: false; message: string }> {
  const provider = readAIProviderConfig()
  if (provider.cloudProvider) {
    const configError = vertexConfigurationError(provider)
    if (configError) return { ok: false, message: configError }
    let correction = ''
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let content: string
      try {
        content = await generateVertexVision(
          provider.vertexVisionModel,
          'Compare the browser screenshot with the Figma frame. Return JSON {"match":boolean,"differences":string[]}. match is true when the screenshot shows the same regions: sidebar, header, cards, charts, and sections, with the same colors and type. Spacing may differ. differences lists the missing or wrong regions, at most 8 items. Each item names the region and what is missing.',
          judgeUserMessage(correction, input.regions),
          [input.screenshot, input.reference],
          { signal: input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(VISION_TIMEOUT_MS)]) : AbortSignal.timeout(VISION_TIMEOUT_MS) }
        )
      } catch (error) {
        return { ok: false, message: vertexErrorMessage(error) }
      }
      if (!content) {
        correction = 'The response had no JSON object.'
        continue
      }
      try {
        const parsed = parseScreenshotJudge(JSON.parse(stripFences(content)))
        if (!parsed) {
          correction = 'The response had no match boolean.'
          continue
        }
        return { ok: true, match: parsed.match, differences: parsed.differences }
      } catch {
        correction = 'The response was not a JSON object.'
      }
    }
    return { ok: false, message: 'The screenshot could not be judged.' }
  }
  const model = await listedVisionModel(fetchImpl)
  if (!model || model === 'down') return { ok: false, message: 'The screenshot could not be judged.' }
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
          think: false,
          format: 'json',
          messages: [
            {
              role: 'system',
              content: 'Compare the browser screenshot with the Figma frame. Return JSON {"match":boolean,"differences":string[]}. match is true when the screenshot shows the same regions: sidebar, header, cards, charts, and sections, with the same colors and type. Spacing may differ. differences lists the missing or wrong regions, at most 8 items. Each item names the region and what is missing.'
            },
            {
              role: 'user',
              content: judgeUserMessage(correction, input.regions),
              images: [input.screenshot.toString('base64'), input.reference.toString('base64')]
            }
          ]
        }),
        signal: input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(VISION_TIMEOUT_MS)]) : AbortSignal.timeout(VISION_TIMEOUT_MS)
      })
    } catch {
      return { ok: false, message: 'The screenshot could not be judged.' }
    }
    if (!response.ok) return { ok: false, message: 'The screenshot could not be judged.' }
    const content = readContent(await response.json().catch(() => null))
    if (!content) {
      correction = 'The response had no JSON object.'
      continue
    }
    try {
      const parsed = parseScreenshotJudge(JSON.parse(stripFences(content)))
      if (!parsed) {
        correction = 'The response had no match boolean.'
        continue
      }
      return { ok: true, match: parsed.match, differences: parsed.differences }
    } catch {
      correction = 'The response was not a JSON object.'
    }
  }
  return { ok: false, message: 'The screenshot could not be judged.' }
}

function judgeUserMessage(correction: string, regions: string | undefined): string {
  const base = correction
    ? `The previous response was rejected: ${correction}`
    : 'The first image is the browser screenshot. The second image is the Figma frame.'
  const named = regions?.trim() ?? ''
  return named ? `${base} Regions: ${named}` : base
}

export async function describeFrameImage(
  image: Buffer,
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: true; text: string } | { ok: false; message: string }> {
  const provider = readAIProviderConfig()
  if (provider.cloudProvider) {
    const configError = vertexConfigurationError(provider)
    if (configError) return { ok: false, message: configError }
    try {
      const content = await generateVertexVision(
        provider.vertexVisionModel,
        'Describe the Figma frame for a developer. Return JSON {"description":string}. Cover layout, visible text, and spacing.',
        'Describe this frame.',
        [image],
        { signal: AbortSignal.timeout(VISION_TIMEOUT_MS) }
      )
      if (!content) return { ok: false, message: 'The frame image could not be described.' }
      try {
        const description = parseFrameDescription(JSON.parse(stripFences(content)))
        return description ? { ok: true, text: description } : { ok: false, message: 'The frame image could not be described.' }
      } catch {
        return { ok: false, message: 'The frame image could not be described.' }
      }
    } catch (error) {
      return { ok: false, message: vertexErrorMessage(error) }
    }
  }
  const model = await listedVisionModel(fetchImpl)
  if (model === 'down') return { ok: false, message: 'The frame image could not be described.' }
  if (!model) return { ok: false, message: VISION_SKIP }
  let response: Response
  try {
    response = await fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        think: false,
        format: 'json',
        messages: [
          {
            role: 'system',
            content: 'Describe the Figma frame for a developer. Return JSON {"description":string}. Cover layout, visible text, and spacing.'
          },
          {
            role: 'user',
            content: 'Describe this frame.',
            images: [image.toString('base64')]
          }
        ]
      }),
      signal: AbortSignal.timeout(VISION_TIMEOUT_MS)
    })
  } catch {
    return { ok: false, message: 'The frame image could not be described.' }
  }
  if (!response.ok) return { ok: false, message: 'The frame image could not be described.' }
  const content = readContent(await response.json().catch(() => null))
  if (!content) return { ok: false, message: 'The frame image could not be described.' }
  try {
    const description = parseFrameDescription(JSON.parse(stripFences(content)))
    if (!description) return { ok: false, message: 'The frame image could not be described.' }
    return { ok: true, text: description }
  } catch {
    return { ok: false, message: 'The frame image could not be described.' }
  }
}

function parseFrameDescription(value: unknown): string | null {
  if (!isRecord(value) || typeof value.description !== 'string') return null
  const description = value.description.trim()
  return description || null
}

export async function parseAnnotationIntent(input: unknown, fetchImpl: typeof fetch = fetch): Promise<IntentResult> {
  if (!isIntentInput(input)) return { ok: false, message: 'Enter a screen name, a brief, and the APIs to use.' }
  const provider = readAIProviderConfig()
  if (provider.cloudProvider) {
    const configError = vertexConfigurationError(provider)
    if (configError) return { ok: false, message: configError }
  }
  const model = process.env.OLLAMA_MODEL?.trim() || DEFAULT_MODEL
  let correction = ''
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let content: string | null
    if (provider.cloudProvider) {
      try {
        content = await generateVertexText([
          { role: 'system', content: SYSTEM },
          { role: 'user', content: userMessage(input, correction) }
        ], provider.vertexTextModel, { json: true, signal: AbortSignal.timeout(TIMEOUT_MS) })
      } catch (error) {
        return { ok: false, message: vertexErrorMessage(error) }
      }
    } else {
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
      content = readContent(await response.json().catch(() => null))
    }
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
    const notes = notesForPrompt(input.notes)
    if (notes.truncated) parsed.warnings.push('Notes were shortened to 16000 characters.')
    return { ok: true, intent: parsed.intent, warnings: parsed.warnings }
  }
  return { ok: false, message: correction || 'Ollama did not return annotation mentions.' }
}

function userMessage(input: IntentInput, correction: string): string {
  const operations = input.operations.map((operation) => `${operation.method.toUpperCase()} ${operation.path}`).join('\n')
  const notes = notesForPrompt(input.notes)
  const notesBlock = notes.text ? `\nNotes:\n${notes.text}` : ''
  const retry = correction ? `\n\nThe previous response was rejected: ${correction}` : ''
  return `Screen: ${input.screenName.trim()}\nBrief:\n${input.brief.trim()}\nOperations:\n${operations || '(none)'}${notesBlock}${retry}`
}

export function chooseVisionModel(models: ListedModel[], envValue: string | null | undefined = process.env.OLLAMA_VISION_MODEL): string | null {
  const override = envValue?.trim()
  if (override) return override
  for (const family of VISION_FAMILIES) {
    const matches = models.filter((model) => model.name.toLowerCase().includes(family))
    if (matches.length === 0) continue
    const instruct = matches.find((model) => /instruct/i.test(model.name))
    if (instruct) return instruct.name
    const quiet = matches.find((model) => !model.capabilities.includes('thinking'))
    return (quiet ?? matches[0]).name
  }
  return null
}

export async function matchAnnotationVision(input: unknown, deps: VisionDeps): Promise<VisionResult> {
  if (!isVisionInput(input)) return { ok: false, message: 'The frame image could not be matched.' }
  if (input.offers.length === 0) return { ok: true, picks: [], note: null }
  const fetchImpl = deps.fetchImpl ?? fetch
  const filePath = designAssetPath(deps.cacheDir, input.imageUrl)
  if (!filePath) return { ok: true, picks: [], note: IMAGE_SKIP }
  let bytes: Buffer
  try {
    bytes = await (deps.readFile ?? readFile)(filePath)
  } catch {
    return { ok: true, picks: [], note: IMAGE_SKIP }
  }
  const provider = readAIProviderConfig()
  if (provider.cloudProvider) {
    const configError = vertexConfigurationError(provider)
    if (configError) return { ok: true, picks: [], note: configError }
  }
  const model = provider.cloudProvider ? provider.vertexVisionModel : await listedVisionModel(fetchImpl, deps.visionModel)
  if (!provider.cloudProvider && model === 'down') return { ok: true, picks: [], note: 'Ollama is not running at http://127.0.0.1:11434.' }
  if (!model) return { ok: true, picks: [], note: VISION_SKIP }
  const offers = input.offers.map(toOffer)
  let correction = ''
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let content: string | null
    if (provider.cloudProvider) {
      try {
        content = await generateVertexVision(
          model,
          VISION_SYSTEM,
          visionUserMessage(input.offers, correction),
          [bytes],
          { signal: AbortSignal.timeout(VISION_TIMEOUT_MS) }
        )
      } catch (error) {
        return { ok: true, picks: [], note: vertexErrorMessage(error) }
      }
    } else {
      let response: Response
      try {
        response = await fetchImpl(ENDPOINT, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model,
            stream: false,
            think: false,
            format: 'json',
            messages: [
              { role: 'system', content: VISION_SYSTEM },
              { role: 'user', content: visionUserMessage(input.offers, correction), images: [bytes.toString('base64')] }
            ]
          }),
          signal: AbortSignal.timeout(VISION_TIMEOUT_MS)
        })
      } catch (error) {
        return { ok: true, picks: [], note: failureMessage(error) }
      }
      if (!response.ok) return { ok: true, picks: [], note: await httpMessage(response) }
      content = readContent(await response.json().catch(() => null))
    }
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
    if (!isRecord(value) || !Array.isArray(value.picks)) {
      correction = 'The response had no picks array.'
      continue
    }
    return { ok: true, picks: parseVisionPicks(value, offers), note: null }
  }
  return { ok: true, picks: [], note: correction || 'Ollama did not return a layer pick.' }
}

async function listedVisionModel(fetchImpl: typeof fetch, override: string | null | undefined = process.env.OLLAMA_VISION_MODEL): Promise<string | null | 'down'> {
  const chosen = override?.trim()
  if (chosen) return chosen
  let response: Response
  try {
    response = await fetchImpl(TAGS_ENDPOINT, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch {
    return 'down'
  }
  if (!response.ok) return 'down'
  return chooseVisionModel(readModels(await response.json().catch(() => null)), '')
}

function visionUserMessage(offers: VisionOfferInput[], correction: string): string {
  const blocks = offers.map((offer) => {
    const lines = offer.candidates.map((candidate) => {
      const bounds = candidate.bounds
      const box = bounds ? ` bounds ${bounds.x},${bounds.y} ${bounds.width}x${bounds.height}` : ''
      return `- ${candidate.nodeId} ${candidate.nodeName}${box}`
    })
    return `${offer.key} (${offer.label})\n${lines.join('\n')}`
  })
  const retry = correction ? `\n\nThe previous response was rejected: ${correction}` : ''
  return `Pick the node that shows each label.\n${blocks.join('\n\n')}${retry}`
}

function toOffer(offer: VisionOfferInput): VisionOffer {
  return { key: offer.key, label: offer.label, candidates: offer.candidates }
}

function readModels(payload: unknown): ListedModel[] {
  if (!isRecord(payload) || !Array.isArray(payload.models)) return []
  return payload.models.flatMap((item) => {
    if (!isRecord(item) || typeof item.name !== 'string') return []
    const capabilities = Array.isArray(item.capabilities) ? item.capabilities.filter((entry): entry is string => typeof entry === 'string') : []
    return [{ name: item.name, capabilities }]
  })
}

export async function retrieveDocuments(input: unknown, fetchImpl: typeof fetch = fetch): Promise<RetrieveResult> {
  if (!isRetrieveInput(input)) return { ok: false, message: 'Documents could not be searched.' }
  const chunks = chunkDocuments(input)
  if (chunks.length === 0) return { ok: true, passages: [], note: EMPTY_DOCUMENTS }
  const query = [input.query.trim(), ...input.labels.map((label) => label.trim()).filter(Boolean)].join('\n')
  const provider = readAIProviderConfig()
  let vectors: number[][] | null
  if (provider.cloudProvider) {
    const configError = vertexConfigurationError(provider)
    if (configError) return { ok: true, passages: [], note: configError }
    try {
      const [queryVectors, documentVectors] = await Promise.all([
        embedVertexTexts([query], provider.vertexEmbeddingModel, { taskType: 'RETRIEVAL_QUERY', signal: AbortSignal.timeout(TIMEOUT_MS) }),
        embedVertexTexts(chunks.map((chunk) => chunk.text), provider.vertexEmbeddingModel, { taskType: 'RETRIEVAL_DOCUMENT', signal: AbortSignal.timeout(TIMEOUT_MS) })
      ])
      vectors = [...queryVectors, ...documentVectors]
    } catch (error) {
      return { ok: true, passages: [], note: vertexErrorMessage(error) }
    }
  } else {
    const listed = await embeddingModel(fetchImpl)
    if (listed === 'down') return { ok: true, passages: [], note: 'Ollama is not running at http://127.0.0.1:11434.' }
    if (!listed) return { ok: true, passages: [], note: EMBED_SKIP }
    let response: Response
    try {
      response = await fetchImpl(EMBED_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: EMBED_MODEL, input: [query, ...chunks.map((chunk) => chunk.text)] }),
        signal: AbortSignal.timeout(TIMEOUT_MS)
      })
    } catch (error) {
      return { ok: true, passages: [], note: failureMessage(error) }
    }
    if (!response.ok) {
      const message = await httpMessage(response)
      return { ok: true, passages: [], note: /not found/i.test(message) ? EMBED_SKIP : message }
    }
    vectors = readEmbeddings(await response.json().catch(() => null))
  }
  if (!vectors || vectors.length !== chunks.length + 1) return { ok: true, passages: [], note: 'Document search did not return embeddings.' }
  const queryVector = vectors[0]
  if (!queryVector) return { ok: true, passages: [], note: 'Document search did not return embeddings.' }
  const ranked = chunks
    .map((chunk, index) => ({ chunk, score: cosine(queryVector, vectors[index + 1] ?? []) }))
    .sort((left, right) => right.score - left.score)
    .slice(0, PASSAGE_LIMIT)
    .map((item) => item.chunk)
  return { ok: true, passages: ranked, note: null }
}

function chunkDocuments(input: RetrieveInput): RetrievedPassage[] {
  const passages: RetrievedPassage[] = []
  for (const document of input.documents) {
    const name = document.name.trim()
    if (!name) continue
    for (const text of chunkText(document.text)) {
      if (passages.length >= MAX_CHUNKS) return passages
      passages.push({ documentName: name, text })
    }
  }
  return passages
}

function chunkText(text: string): string[] {
  const blocks = text
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean)
  const chunks: string[] = []
  let current = ''
  const push = (value: string) => {
    const trimmed = value.trim()
    if (!trimmed || chunks.length >= MAX_CHUNKS) return
    chunks.push(trimmed)
  }
  for (const block of blocks) {
    for (let index = 0; index < block.length; index += CHUNK_LIMIT) {
      const piece = block.slice(index, index + CHUNK_LIMIT)
      if (!current) {
        current = piece
        continue
      }
      if (current.length + 2 + piece.length > CHUNK_LIMIT) {
        push(current)
        current = piece
      } else current = `${current}\n\n${piece}`
      if (chunks.length >= MAX_CHUNKS) return chunks
    }
  }
  if (current) push(current)
  return chunks
}

async function embeddingModel(fetchImpl: typeof fetch): Promise<string | null | 'down'> {
  let response: Response
  try {
    response = await fetchImpl(TAGS_ENDPOINT, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch {
    return 'down'
  }
  if (!response.ok) return 'down'
  const names = readModels(await response.json().catch(() => null)).map((model) => model.name.toLowerCase())
  return names.some((name) => name.includes(EMBED_MODEL)) ? EMBED_MODEL : null
}

function readEmbeddings(payload: unknown): number[][] | null {
  if (!isRecord(payload) || !Array.isArray(payload.embeddings)) return null
  const vectors = payload.embeddings.filter(isVector)
  return vectors.length === payload.embeddings.length ? vectors : null
}

function isVector(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'number')
}

function cosine(left: number[], right: number[]): number {
  const length = Math.min(left.length, right.length)
  let dot = 0
  let leftSquare = 0
  let rightSquare = 0
  for (let index = 0; index < length; index += 1) {
    const a = left[index] ?? 0
    const b = right[index] ?? 0
    dot += a * b
    leftSquare += a * a
    rightSquare += b * b
  }
  if (leftSquare === 0 || rightSquare === 0) return 0
  return dot / Math.sqrt(leftSquare * rightSquare)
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

function timeoutError(): Error {
  return new DOMException('The operation was aborted due to timeout', 'TimeoutError')
}

function untilAbort<T>(work: Promise<T>, signal: AbortSignal, onAbort?: () => void): Promise<T> {
  if (signal.aborted) {
    onAbort?.()
    work.catch(() => undefined)
    return Promise.reject(timeoutError())
  }
  return new Promise((resolve, reject) => {
    const abort = () => {
      onAbort?.()
      reject(timeoutError())
    }
    signal.addEventListener('abort', abort, { once: true })
    work.then(
      (value) => {
        signal.removeEventListener('abort', abort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', abort)
        reject(error)
      }
    )
  })
}

async function streamedPlanningJson(
  messages: { role: string; content: string }[],
  fetchImpl: typeof fetch,
  wait: GenerationWait
): Promise<{ ok: true; content: string; usage?: { prompt: number; completion: number } } | { ok: false; message: string; retry: boolean }> {
  const model = process.env.OLLAMA_MODEL?.trim() || DEFAULT_MODEL
  const firstByteMs = wait.firstByteMs ?? PLANNING_FIRST_BYTE_MS
  const idleMs = wait.idleMs ?? GENERATION_IDLE_MS
  const deadlineMs = wait.deadlineMs ?? GENERATION_DEADLINE_MS
  const controller = new AbortController()
  const started = Date.now()
  let timer = setTimeout(() => controller.abort(), Math.min(firstByteMs, deadlineMs))
  const onParentAbort = () => controller.abort()
  wait.signal?.addEventListener('abort', onParentAbort, { once: true })
  if (wait.signal?.aborted) controller.abort()
  const bump = () => {
    clearTimeout(timer)
    const remaining = deadlineMs - (Date.now() - started)
    if (remaining <= 0) {
      controller.abort()
      return
    }
    timer = setTimeout(() => controller.abort(), Math.min(idleMs, remaining))
  }
  try {
    const response = await untilAbort(fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, stream: true, format: 'json', think: false, keep_alive: '30m', messages }),
      signal: controller.signal
    }), controller.signal)
    if (!response.ok) return { ok: false, message: await httpMessage(response), retry: false }
    const read = await readChatStream(response, controller.signal, bump)
    if (!read.content) return { ok: false, message: 'Ollama did not return a plan.', retry: true }
    return { ok: true, content: read.content, usage: read.usage }
  } catch (error) {
    if (controller.signal.aborted) return { ok: false, message: failureMessage(timeoutError()), retry: false }
    return { ok: false, message: failureMessage(error), retry: false }
  } finally {
    clearTimeout(timer)
    wait.signal?.removeEventListener('abort', onParentAbort)
  }
}

async function readChatStream(response: Response, signal: AbortSignal, onBytes: () => void): Promise<{ content: string | null; usage?: { prompt: number; completion: number } }> {
  const reader = response.body?.getReader()
  if (!reader) {
    const payload = await untilAbort(response.json().catch(() => null), signal)
    return { content: readContent(payload), usage: readUsage(payload) }
  }
  const decoder = new TextDecoder()
  let buffer = ''
  let content = ''
  let usage: { prompt: number; completion: number } | undefined
  const accept = (fields: { content: string; usage?: { prompt: number; completion: number } }) => {
    content += fields.content
    if (fields.usage) usage = fields.usage
  }
  try {
    while (true) {
      const step = await untilAbort(reader.read(), signal, () => {
        reader.cancel().catch(() => undefined)
      })
      if (step.done) break
      onBytes()
      buffer += decoder.decode(step.value, { stream: true })
      const taken = takeLines(buffer)
      buffer = taken.rest
      accept(taken)
    }
  } finally {
    reader.releaseLock()
  }
  buffer += decoder.decode()
  if (buffer.trim()) accept(streamFields(buffer))
  const text = content.trim()
  return { content: text || null, usage }
}

function takeLines(buffer: string): { rest: string; content: string; usage?: { prompt: number; completion: number } } {
  const lines = buffer.split('\n')
  const rest = lines.pop() ?? ''
  let content = ''
  let usage: { prompt: number; completion: number } | undefined
  for (const line of lines) {
    const fields = streamFields(line)
    content += fields.content
    if (fields.usage) usage = fields.usage
  }
  return { rest, content, usage }
}

function streamFields(line: string): { content: string; usage?: { prompt: number; completion: number } } {
  const trimmed = line.trim()
  if (!trimmed) return { content: '' }
  try {
    const payload = JSON.parse(trimmed) as unknown
    const usage = readUsage(payload)
    if (!isRecord(payload) || !isRecord(payload.message) || typeof payload.message.content !== 'string') return { content: '', usage }
    return { content: payload.message.content, usage }
  } catch {
    return { content: '' }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
