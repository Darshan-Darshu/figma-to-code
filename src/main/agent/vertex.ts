import { FunctionCallingConfigMode, GoogleGenAI, Type } from '@google/genai'
import type { AgentMessage, AgentToolCall, AgentTurn, ToolDefinition } from '../../shared/generation/agent-tools.js'
import type { AIProviderConfig } from './provider-config.js'
import { readAIProviderConfig, vertexConfigurationError } from './provider-config.js'

type VertexPart = {
  text?: string
  inlineData?: { mimeType: string; data: string }
  thoughtSignature?: string
  functionCall?: { id?: string; name?: string; args?: Record<string, unknown> }
  functionResponse?: { id?: string; name: string; response: Record<string, unknown> }
}

type VertexContent = { role: 'user' | 'model'; parts: VertexPart[] }

export type VertexClientFactory = (config: AIProviderConfig) => GoogleGenAI

let clientFactory: VertexClientFactory = (config) => {
  const error = vertexConfigurationError(config)
  if (error) throw new Error(error)
  return new GoogleGenAI({
    vertexai: true,
    project: config.vertexProject ?? undefined,
    location: config.vertexLocation
  })
}

export function createVertexClient(config: AIProviderConfig = readAIProviderConfig()): GoogleGenAI {
  return clientFactory(config)
}

export function setVertexClientFactoryForTesting(factory: VertexClientFactory | null): void {
  clientFactory = factory ?? ((config) => {
    const error = vertexConfigurationError(config)
    if (error) throw new Error(error)
    return new GoogleGenAI({
      vertexai: true,
      project: config.vertexProject ?? undefined,
      location: config.vertexLocation
    })
  })
}

export function vertexErrorMessage(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error)
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return 'Vertex AI took too long to respond.'
  if (/application default credentials|default credentials|could not load the default/i.test(detail)) {
    return 'Vertex AI authentication failed. Run `gcloud auth application-default login` and verify Vertex AI permissions.'
  }
  return `Vertex AI request failed: ${detail || 'unknown error'}`
}

export async function generateVertexText(
  messages: { role: string; content: string }[],
  model: string,
  options: { json?: boolean; signal?: AbortSignal } = {},
  client: GoogleGenAI = createVertexClient()
): Promise<string> {
  const request = textContents(messages)
  const response = await client.models.generateContent({
    model,
    contents: request.contents,
    config: {
      ...(request.systemInstruction ? { systemInstruction: request.systemInstruction } : {}),
      ...(options.json ? { responseMimeType: 'application/json' } : {}),
      ...(options.signal ? { abortSignal: options.signal } : {})
    }
  })
  return response.candidates?.[0]?.content?.parts?.flatMap((part) => typeof part.text === 'string' ? [part.text] : []).join('') ?? ''
}

export async function generateVertexVision(
  model: string,
  systemInstruction: string,
  prompt: string,
  images: Buffer[],
  options: { signal?: AbortSignal } = {},
  client: GoogleGenAI = createVertexClient()
): Promise<string> {
  const parts: VertexPart[] = [
    { text: prompt },
    ...images.map((image) => ({ inlineData: { mimeType: imageMimeType(image), data: image.toString('base64') } }))
  ]
  const response = await client.models.generateContent({
    model,
    contents: [{ role: 'user', parts }],
    config: {
      systemInstruction,
      responseMimeType: 'application/json',
      ...(options.signal ? { abortSignal: options.signal } : {})
    }
  })
  return response.candidates?.[0]?.content?.parts?.flatMap((part) => typeof part.text === 'string' ? [part.text] : []).join('') ?? ''
}

export async function generateVertexAgentTurn(
  messages: AgentMessage[],
  tools: ToolDefinition[],
  model: string,
  signal: AbortSignal,
  onChunk: () => void,
  client: GoogleGenAI = createVertexClient(),
  options: { streamFunctionCallArguments?: boolean; constrainTools?: boolean } = {}
): Promise<AgentTurn> {
  const request = agentContents(messages)
  const stream = await client.models.generateContentStream({
    model,
    contents: request.contents,
    config: {
      ...(request.systemInstruction ? { systemInstruction: request.systemInstruction } : {}),
      abortSignal: signal,
      ...((options.streamFunctionCallArguments || options.constrainTools) && tools.length > 0 ? { toolConfig: { functionCallingConfig: {
        ...(options.streamFunctionCallArguments ? { streamFunctionCallArguments: true } : {}),
        ...(options.constrainTools ? { mode: FunctionCallingConfigMode.ANY, allowedFunctionNames: tools.map((tool) => tool.function.name) } : {})
      } } } : {}),
      ...(tools.length > 0 ? { tools: [{ functionDeclarations: tools.map((tool) => ({
        name: tool.function.name,
        description: tool.function.description,
        parameters: {
          type: Type.OBJECT,
          properties: Object.fromEntries(Object.entries(tool.function.parameters.properties).map(([name, value]) => [name, { type: Type.STRING, description: value.description }])),
          required: tool.function.parameters.required
        }
      })) }] } : {})
    }
  })

  let content = ''
  const toolCalls: AgentToolCall[] = []
  const callsByProviderId = new Map<string, AgentToolCall>()
  const pendingFields = new Map<AgentToolCall, Set<string>>()
  const pendingCalls = new Set<AgentToolCall>()
  let continuedCall: AgentToolCall | undefined
  let finishReason: string | undefined
  let usage: AgentTurn['usage']
  for await (const chunk of stream) {
    onChunk()
    if (chunk.candidates?.[0]?.finishReason) finishReason = chunk.candidates[0].finishReason
    const meta = chunk.usageMetadata
    if (meta && (typeof meta.promptTokenCount === 'number' || typeof meta.candidatesTokenCount === 'number' || typeof meta.cachedContentTokenCount === 'number')) {
      usage = {
        prompt: meta.promptTokenCount ?? usage?.prompt ?? 0,
        completion: meta.candidatesTokenCount ?? usage?.completion ?? 0,
        cached: meta.cachedContentTokenCount ?? usage?.cached ?? 0
      }
    }
    const parts = chunk.candidates?.[0]?.content?.parts ?? []
    for (const part of parts) {
      if (typeof part.text === 'string') content += part.text
      const call = part.functionCall
      if (!call) continue
      if (!call.id && pendingCalls.size > 1) throw new Error('Vertex AI returned an ambiguous streamed tool continuation without a call ID.')
      const existing = call.id ? callsByProviderId.get(call.id) : continuedCall
      const name = call.name || existing?.name
      if (!name) {
        if (call.partialArgs?.length || call.willContinue) throw new Error('Vertex AI returned streamed arguments without an associated tool call.')
        continue
      }
      const args: Record<string, string> = {}
      for (const [key, value] of Object.entries(call.args ?? {})) {
        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') args[key] = String(value)
      }
      let captured: AgentToolCall
      if (existing) {
        if (existing.name !== name) throw new Error(`Vertex AI reused function call ID ${call.id} for a different tool.`)
        Object.assign(existing.arguments, args)
        if (part.thoughtSignature) existing.thoughtSignature = part.thoughtSignature
        captured = existing
      } else {
        captured = {
          id: call.id || `vertex_call_${toolCalls.length + 1}`,
          name,
          arguments: args,
          ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {})
        }
        toolCalls.push(captured)
        if (call.id) callsByProviderId.set(call.id, captured)
      }
      const fields = pendingFields.get(captured) ?? new Set<string>()
      for (const key of Object.keys(args)) fields.delete(key)
      for (const partial of call.partialArgs ?? []) {
        const key = partial.jsonPath?.match(/^\$\.([A-Za-z_][A-Za-z0-9_]*)$/)?.[1]
          ?? partial.jsonPath?.match(/^\$\['([^']+)'\]$/)?.[1]
          ?? partial.jsonPath?.match(/^\$\["([^"]+)"\]$/)?.[1]
        const declaration = tools.find((tool) => tool.function.name === name)
        if (!key || !declaration || !Object.hasOwn(declaration.function.parameters.properties, key)) throw new Error('Vertex AI returned an unsupported streamed argument path.')
        if (typeof partial.stringValue !== 'string') throw new Error('Vertex AI returned a non-string streamed argument for a string tool parameter.')
        if (Object.hasOwn(args, key)) throw new Error('Vertex AI returned both complete and partial values for the same argument.')
        captured.arguments[key] = fields.has(key) ? `${captured.arguments[key] ?? ''}${partial.stringValue}` : partial.stringValue
        if (partial.willContinue) fields.add(key)
        else fields.delete(key)
      }
      pendingFields.set(captured, fields)
      if (call.willContinue) pendingCalls.add(captured)
      else pendingCalls.delete(captured)
      continuedCall = call.willContinue ? captured : undefined
    }
  }
  if (finishReason && finishReason !== 'STOP') throw new Error(`Vertex AI stopped before completing the response (${finishReason}). No tool call was accepted.`)
  if (finishReason !== 'STOP' && (pendingCalls.size > 0 || [...pendingFields.values()].some((fields) => fields.size > 0))) throw new Error('Vertex AI ended with incomplete streamed tool arguments. No tool call was accepted.')
  return { content, toolCalls, ...(usage ? { usage } : {}) }
}

export async function embedVertexTexts(
  inputs: string[],
  model: string,
  options: { taskType?: string; signal?: AbortSignal } = {},
  client: GoogleGenAI = createVertexClient()
): Promise<number[][]> {
  const response = await client.models.embedContent({
    model,
    contents: inputs,
    config: {
      ...(options.taskType ? { taskType: options.taskType } : {}),
      ...(options.signal ? { abortSignal: options.signal } : {})
    }
  })
  return response.embeddings?.map((embedding) => embedding.values ?? []) ?? []
}

function textContents(messages: { role: string; content: string }[]): { contents: VertexContent[]; systemInstruction: string } {
  const systemInstruction = messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n\n')
  const contents = messages
    .filter((message) => message.role !== 'system')
    .map((message) => ({ role: message.role === 'assistant' ? 'model' as const : 'user' as const, parts: [{ text: message.content }] }))
  return { contents, systemInstruction }
}

function agentContents(messages: AgentMessage[]): { contents: VertexContent[]; systemInstruction: string } {
  const systemInstruction = messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n\n')
  const contents: VertexContent[] = []
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!
    if (message.role === 'system') continue
    if (message.role === 'tool') {
      throw new Error('Vertex AI tool result has no associated assistant call batch.')
    }
    const parts: VertexPart[] = []
    if (message.content) parts.push({ text: message.content })
    if (message.role === 'assistant') {
      for (const call of message.toolCalls ?? []) {
        parts.push({
          functionCall: { id: call.id, name: call.name, args: call.arguments },
          ...(call.thoughtSignature ? { thoughtSignature: call.thoughtSignature } : {})
        })
      }
    }
    if (parts.length > 0) contents.push({ role: message.role === 'assistant' ? 'model' : 'user', parts })
    const calls = message.role === 'assistant' ? message.toolCalls ?? [] : []
    if (calls.length > 0) {
      if (new Set(calls.map((call) => call.id)).size !== calls.length) throw new Error('Vertex AI assistant batch contains duplicate tool call IDs.')
      const results = messages.slice(index + 1, index + 1 + calls.length)
      const resultParts: VertexPart[] = []
      const used = new Set<string>()
      for (const call of calls) {
        const result = results.find((item) => item.role === 'tool' && item.toolCallId === call.id)
        if (!result || result.name !== call.name || used.has(call.id) || results.filter((item) => item.toolCallId === call.id).length !== 1) throw new Error(`Vertex AI tool call ${call.id} requires exactly one matching ${call.name} result before the next request.`)
        used.add(call.id)
        resultParts.push({ functionResponse: { id: call.id, name: call.name, response: { result: result.content } } })
      }
      contents.push({ role: 'user', parts: resultParts })
      index += calls.length
    }
  }
  return { contents, systemInstruction }
}

function imageMimeType(image: Buffer): string {
  if (image[0] === 0x89 && image[1] === 0x50 && image[2] === 0x4e && image[3] === 0x47) return 'image/png'
  if (image[0] === 0xff && image[1] === 0xd8) return 'image/jpeg'
  if (image.toString('ascii', 0, 4) === 'RIFF' && image.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  return 'image/png'
}