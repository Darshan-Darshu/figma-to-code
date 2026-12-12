import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { GoogleGenAI } from '@google/genai'
import { compactMessages, type AgentMessage, type ToolDefinition } from '../../shared/generation/agent-tools.ts'
import { designAssetUrl } from '../figma/design-url.ts'
import { completeAgentTurn, completeBoundedGenerationAgent, completePlanningAgentTurn, completeGenerationTurn, completeJson, completePlanDraft, describeFrameImage, judgeScreenshot, matchAnnotationVision, parseAnnotationIntent, retrieveDocuments } from './ollama.ts'
import { setVertexClientFactoryForTesting } from './vertex.ts'

const envKeys = ['CLOUD_PROVIDER', 'VERTEX_AI_PROJECT', 'VERTEX_AI_LOCATION', 'VERTEX_AI_TEXT_MODEL', 'VERTEX_AI_VISION_MODEL', 'VERTEX_AI_EMBEDDING_MODEL', 'VERTEX_AI_PLANNING_TIMEOUT_MS', 'PLANNING_FIRST_RESPONSE_TIMEOUT_MS'] as const

interface FakeModels {
  generateContent?: (request: Record<string, unknown>) => Promise<unknown>
  generateContentStream?: (request: Record<string, unknown>) => AsyncGenerator<unknown> | Promise<AsyncGenerator<unknown>>
  embedContent?: (request: Record<string, unknown>) => Promise<unknown>
}

describe('Vertex AI provider', () => {
  for (const phase of ['generation', 'planning']) for (const names of [['read_file', 'report_phase'], ['edit_file', 'write_file', 'report_phase'], ['prepare_task', 'report_phase']]) it(`constrains deadline tools only during generation: ${phase} ${names.join(',')}`, async (context) => {
    let request: Record<string, unknown> = {}
    useCloud(context, { generateContentStream: async function* (input) {
      request = input
      yield { candidates: [{ content: { parts: [{ functionCall: { name: 'report_phase', args: { summary: 'Saved.' } } }] } }] }
    } })
    const tools: ToolDefinition[] = names.map((name) => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties: { summary: { type: 'string', description: 'Result.' } }, required: [] } } }))
    const complete = phase === 'generation' ? completeBoundedGenerationAgent : completePlanningAgentTurn
    const result = await complete([{ role: 'user', content: 'Finish the active task.' }], tools)
    assert.equal(result.failed, undefined)
    const config = request.config as { toolConfig?: unknown; tools: { functionDeclarations: { name: string }[] }[] }
    assert.deepEqual(config.tools[0]!.functionDeclarations.map((tool) => tool.name), names)
    const constrained = phase === 'generation' && !names.includes('read_file')
    assert.deepEqual(config.toolConfig, constrained ? { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: names } } : undefined)
  })

  for (const name of ['record_research', 'write_plan', 'report_review']) it(`constrains API planning to ${name} or ask_user`, async (context) => {
    let request: Record<string, unknown> = {}
    useCloud(context, { generateContentStream: async function* (input) {
      request = input
      yield { candidates: [{ finishReason: 'STOP', content: { parts: [{ functionCall: { name, args: name === 'report_review' ? { outcome: 'pass' } : { body: '{}' } } }] } }] }
    } })
    const tools: ToolDefinition[] = [name, 'ask_user'].map((toolName) => ({ type: 'function', function: { name: toolName, description: toolName, parameters: { type: 'object', properties: toolName === 'ask_user' ? { question: { type: 'string', description: 'Question.' } } : name === 'report_review' ? { outcome: { type: 'string', description: 'Outcome.' } } : { body: { type: 'string', description: 'JSON body.' } }, required: [] } } }))
    const result = await completePlanningAgentTurn([{ role: 'user', content: 'Continue the API plan.' }], tools)
    assert.equal(result.failed, undefined)
    assert.deepEqual((request.config as { toolConfig: unknown }).toolConfig, { functionCallingConfig: { ...(name !== 'report_review' ? { streamFunctionCallArguments: true } : {}), mode: 'ANY', allowedFunctionNames: [name, 'ask_user'] } })
  })

  it('rejects MALFORMED_FUNCTION_CALL even when partial streamed arguments were received', async (context) => {
    useCloud(context, { generateContentStream: async function* () {
      yield { candidates: [{ content: { parts: [{ functionCall: { id: 'bad-plan', name: 'write_plan', willContinue: true, partialArgs: [{ jsonPath: '$.body', stringValue: '{"tasks":[', willContinue: true }] } }] } }] }
      yield { candidates: [{ finishReason: 'MALFORMED_FUNCTION_CALL', content: { parts: [] } }] }
    } })
    const tools: ToolDefinition[] = [{ type: 'function', function: { name: 'write_plan', description: 'Plan.', parameters: { type: 'object', properties: { body: { type: 'string', description: 'JSON body.' } }, required: ['body'] } } }]
    const result = await completePlanningAgentTurn([{ role: 'user', content: 'Plan.' }], tools)
    assert.equal(result.failed, true)
    assert.deepEqual(result.toolCalls, [])
    assert.match(result.message ?? '', /MALFORMED_FUNCTION_CALL/)
  })

  it('streams and losslessly assembles large planning tool arguments', async (context) => {
    let request: Record<string, unknown> = {}
    const body = '---\ntaskSchemaVersion: 2\n---\n# A "quoted" plan\nC:\\work\n'
    useCloud(context, { generateContentStream: async function* (input) {
      request = input
      yield { candidates: [{ content: { parts: [{ functionCall: { id: 'plan', name: 'write_plan', willContinue: true, partialArgs: [{ jsonPath: '$.body', stringValue: body.slice(0, 19), willContinue: true }] }, thoughtSignature: 'plan-signature' }] } }] }
      yield { candidates: [{ content: { parts: [{ functionCall: { id: 'plan', willContinue: false, partialArgs: [{ jsonPath: '$.body', stringValue: body.slice(19), willContinue: false }] } }] } }] }
    } })
    const tools: ToolDefinition[] = [{ type: 'function', function: { name: 'write_plan', description: 'Write the plan.', parameters: { type: 'object', properties: { body: { type: 'string', description: 'Markdown.' } }, required: ['body'] } } }]
    const result = await completePlanningAgentTurn([{ role: 'user', content: 'Write the plan.' }], tools)
    assert.equal(result.failed, undefined)
    assert.deepEqual(result.toolCalls, [{ id: 'plan', name: 'write_plan', arguments: { body }, thoughtSignature: 'plan-signature' }])
    assert.deepEqual((request.config as { toolConfig: unknown }).toolConfig, { functionCallingConfig: { streamFunctionCallArguments: true } })
  })

  it('streams and reassembles API research body arguments', async (context) => {
    let request: Record<string, unknown> = {}
    const body = JSON.stringify({ partId: 'part-011', findings: [{ unitId: 'unit-42', kind: 'requirement', facts: 'Preserve the documented access rule.', quote: 'Access is limited to authorized users.' }] })
    useCloud(context, { generateContentStream: async function* (input) {
      request = input
      yield { candidates: [{ content: { parts: [{ functionCall: { id: 'research', name: 'record_research', willContinue: true, partialArgs: [{ jsonPath: '$.body', stringValue: body.slice(0, 37), willContinue: true }] } }] } }] }
      yield { candidates: [{ content: { parts: [{ functionCall: { id: 'research', willContinue: false, partialArgs: [{ jsonPath: '$.body', stringValue: body.slice(37), willContinue: false }] } }] } }] }
    } })
    const tools: ToolDefinition[] = [{
      type: 'function',
      function: {
        name: 'record_research',
        description: 'Record part research.',
        parameters: { type: 'object', properties: { body: { type: 'string', description: 'Bounded research JSON.' } }, required: ['body'] }
      }
    }]
    const result = await completePlanningAgentTurn([{ role: 'user', content: 'Research part-011.' }], tools)
    assert.equal(result.failed, undefined)
    assert.deepEqual(result.toolCalls[0]?.arguments, { body })
    assert.deepEqual((request.config as { toolConfig: unknown }).toolConfig, { functionCallingConfig: { streamFunctionCallArguments: true } })
  })

  it('rejects an incomplete streamed plan instead of dispatching its partial body', async (context) => {
    useCloud(context, { generateContentStream: async function* () {
      yield { candidates: [{ content: { parts: [{ functionCall: { name: 'write_plan', willContinue: true, partialArgs: [{ jsonPath: '$.body', stringValue: '# Partial', willContinue: true }] } }] } }] }
    } })
    const tools: ToolDefinition[] = [{ type: 'function', function: { name: 'write_plan', description: 'Write the plan.', parameters: { type: 'object', properties: { body: { type: 'string', description: 'Markdown.' } }, required: ['body'] } } }]
    const result = await completePlanningAgentTurn([{ role: 'user', content: 'Write the plan.' }], tools)
    assert.equal(result.failed, true)
    assert.equal(result.toolCalls.length, 0)
    assert.match(result.message ?? '', /incomplete streamed tool arguments/)
  })

  it('accepts a terminal STOP as completion of continued argument fragments', async (context) => {
    useCloud(context, { generateContentStream: async function* () {
      yield { candidates: [{ content: { parts: [{ functionCall: { id: 'plan', name: 'write_plan', willContinue: true, partialArgs: [{ jsonPath: '$.body', stringValue: '# Complete plan', willContinue: true }] } }] } }] }
      yield { candidates: [{ finishReason: 'STOP', content: { parts: [] } }] }
    } })
    const tools: ToolDefinition[] = [{ type: 'function', function: { name: 'write_plan', description: 'Write the plan.', parameters: { type: 'object', properties: { body: { type: 'string', description: 'Markdown.' } }, required: ['body'] } } }]
    const result = await completePlanningAgentTurn([{ role: 'user', content: 'Write the plan.' }], tools)
    assert.equal(result.failed, undefined)
    assert.equal(result.toolCalls[0]?.arguments.body, '# Complete plan')
  })

  it('retains the initial provider call ID when continuation fragments omit it', async (context) => {
    useCloud(context, { generateContentStream: async function* () {
      yield { candidates: [{ content: { parts: [{ functionCall: { id: 'plan', name: 'write_plan', willContinue: true, partialArgs: [{ jsonPath: '$.body', stringValue: '# Full ', willContinue: true }] } }] } }] }
      yield { candidates: [{ content: { parts: [{ functionCall: { willContinue: true, partialArgs: [{ jsonPath: '$.body', stringValue: 'plan', willContinue: true }] } }] } }] }
      yield { candidates: [{ finishReason: 'STOP', content: { parts: [] } }] }
    } })
    const tools: ToolDefinition[] = [{ type: 'function', function: { name: 'write_plan', description: 'Write the plan.', parameters: { type: 'object', properties: { body: { type: 'string', description: 'Markdown.' } }, required: ['body'] } } }]
    const result = await completePlanningAgentTurn([{ role: 'user', content: 'Write the plan.' }], tools)
    assert.equal(result.failed, undefined)
    assert.deepEqual(result.toolCalls, [{ id: 'plan', name: 'write_plan', arguments: { body: '# Full plan' } }])
  })

  it('rejects token-limited tool output even when argument continuation flags are absent', async (context) => {
    useCloud(context, { generateContentStream: async function* () {
      yield { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ functionCall: { name: 'write_plan', args: { body: '# Truncated plan' } } }] } }] }
    } })
    const tools: ToolDefinition[] = [{ type: 'function', function: { name: 'write_plan', description: 'Write the plan.', parameters: { type: 'object', properties: { body: { type: 'string', description: 'Markdown.' } }, required: ['body'] } } }]
    const result = await completePlanningAgentTurn([{ role: 'user', content: 'Write the plan.' }], tools)
    assert.equal(result.failed, true)
    assert.equal(result.toolCalls.length, 0)
    assert.match(result.message ?? '', /MAX_TOKENS/)
  })

  it('keeps explicitly continued idless arguments together without merging the next same-name call', async (context) => {
    useCloud(context, { generateContentStream: async function* () {
      yield { candidates: [{ content: { parts: [{ functionCall: { name: 'write_plan', willContinue: true, partialArgs: [{ jsonPath: '$["body"]', stringValue: 'First ', willContinue: true }] } }] } }] }
      yield { candidates: [{ content: { parts: [{ functionCall: { willContinue: false, partialArgs: [{ jsonPath: '$["body"]', stringValue: 'plan', willContinue: false }] } }] } }] }
      yield { candidates: [{ content: { parts: [{ functionCall: { name: 'write_plan', args: { body: 'Second plan' } } }] } }] }
    } })
    const tools: ToolDefinition[] = [{ type: 'function', function: { name: 'write_plan', description: 'Write the plan.', parameters: { type: 'object', properties: { body: { type: 'string', description: 'Markdown.' } }, required: ['body'] } } }]
    const result = await completePlanningAgentTurn([{ role: 'user', content: 'Write the plan.' }], tools)
    assert.equal(result.failed, undefined)
    assert.deepEqual(result.toolCalls.map((call) => call.arguments.body), ['First plan', 'Second plan'])
    assert.equal(new Set(result.toolCalls.map((call) => call.id)).size, 2)
  })

  it('rejects unsupported streamed argument paths without accepting a tool call', async (context) => {
    useCloud(context, { generateContentStream: async function* () {
      yield { candidates: [{ content: { parts: [{ functionCall: { name: 'write_plan', partialArgs: [{ jsonPath: '$.body.nested', stringValue: 'Invalid' }] } }] } }] }
    } })
    const tools: ToolDefinition[] = [{ type: 'function', function: { name: 'write_plan', description: 'Write the plan.', parameters: { type: 'object', properties: { body: { type: 'string', description: 'Markdown.' } }, required: ['body'] } } }]
    const result = await completePlanningAgentTurn([{ role: 'user', content: 'Write the plan.' }], tools)
    assert.equal(result.failed, true)
    assert.equal(result.toolCalls.length, 0)
    assert.match(result.message ?? '', /unsupported streamed argument path/)
  })

  it('keeps generation multi-call batches valid after repeated compaction', async (context) => {
    let requests = 0
    useCloud(context, { generateContentStream: async function* () {
      requests += 1
      yield { candidates: [{ content: { parts: [{ text: 'Continue implementation.' }] } }] }
    } })
    let messages: AgentMessage[] = [{ role: 'system', content: 'Implement the approved task.' }]
    for (let batch = 0; batch < 12; batch += 1) {
      const toolCalls = Array.from({ length: 3 }, (_, position) => ({
        id: `batch-${batch}-${position}`, name: 'read_file', arguments: { path: `src/file-${position}.tsx` }, thoughtSignature: `signature-${batch}-${position}`
      }))
      messages.push({ role: 'assistant', content: '', toolCalls })
      messages.push(...toolCalls.map((call) => ({ role: 'tool' as const, name: call.name, toolCallId: call.id, content: 'source'.repeat(100) })))
    }
    for (let pass = 0; pass < 3; pass += 1) {
      messages = compactMessages(messages, 100)
      const result = await completeAgentTurn(messages, [])
      assert.equal(result.failed, undefined, result.message)
    }
    assert.equal(requests, 3)
    assert.ok(messages.some((message) => message.toolCalls?.some((call) => call.id === 'batch-11-2')))
  })

  it('preserves separate same-name calls, merges only explicit-ID fragments, and batches matching results', async (context) => {
    const requests: Record<string, unknown>[] = []
    useCloud(context, { generateContentStream: async function* (request) {
      requests.push(request)
      yield { candidates: [{ content: { parts: [
        { functionCall: { id: 'page-1', name: 'read_document', args: { documentId: 'requirements' } }, thoughtSignature: 'sig-1' },
        { functionCall: { id: 'page-2', name: 'read_document', args: { documentId: 'requirements', offset: 12000 } }, thoughtSignature: 'sig-2' },
        { functionCall: { name: 'read_nodes', args: { parentId: '1' } } },
        { functionCall: { name: 'read_nodes', args: { parentId: '2' } } }
      ] } }] }
      yield { candidates: [{ content: { parts: [{ functionCall: { id: 'page-1', args: { offset: 0 } } }] } }] }
    } })
    const turn = await completeAgentTurn([{ role: 'user', content: 'Read sources.' }], [])
    assert.equal(turn.toolCalls.length, 4)
    assert.deepEqual(turn.toolCalls.map((call) => call.arguments), [
      { documentId: 'requirements', offset: '0' }, { documentId: 'requirements', offset: '12000' }, { parentId: '1' }, { parentId: '2' }
    ])
    const history: AgentMessage[] = [
      { role: 'user', content: 'Read sources.' }, { role: 'assistant', content: '', toolCalls: turn.toolCalls },
      ...turn.toolCalls.map((call) => ({ role: 'tool' as const, name: call.name, toolCallId: call.id, content: `Result ${call.id}` }))
    ]
    await completeAgentTurn(history, [])
    const contents = requests[1]?.contents as { role: string; parts: { thoughtSignature?: string; functionResponse?: { id: string } }[] }[]
    assert.equal(contents.length, 3)
    assert.deepEqual(contents[1]?.parts.map((part) => part.thoughtSignature), ['sig-1', 'sig-2', undefined, undefined])
    assert.deepEqual(contents[2]?.parts.map((part) => part.functionResponse?.id), turn.toolCalls.map((call) => call.id))
    const missing = await completeAgentTurn(history.slice(0, -1), [])
    assert.equal(missing.failed, true)
    assert.match(missing.message ?? '', /exactly one matching/)
    const invalid = await completeAgentTurn([...history.slice(0, -1), { role: 'tool', name: 'wrong', toolCallId: turn.toolCalls.at(-1)?.id, content: 'Wrong result' }], [])
    assert.equal(invalid.failed, true)
    assert.equal(requests.length, 2)
  })

  it('honors the Vertex planning deadline even when the SDK ignores abort', async (context) => {
    useCloud(context, { generateContentStream: async () => new Promise(() => {}) })
    process.env.VERTEX_AI_PLANNING_TIMEOUT_MS = '15'
    const turn = await completePlanningAgentTurn([{ role: 'user', content: 'Plan.' }], [], fetch, { firstByteMs: 100, idleMs: 100, deadlineMs: 100 })
    assert.equal(turn.failed, true)
    assert.equal(turn.timedOut, true)
    assert.match(turn.message ?? '', /Vertex AI planning request timed out.*request deadline/)
  })

  it('allows the first planning chunk after sixty seconds within the request deadline', async (context) => {
    context.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
    let streamStarted!: () => void
    const started = new Promise<void>((resolve) => { streamStarted = resolve })
    useCloud(context, { generateContentStream: async function* () {
      streamStarted()
      await new Promise((resolve) => setTimeout(resolve, 61_000))
      yield { candidates: [{ content: { parts: [{ text: 'Plan ready.' }] } }] }
    } })
    delete process.env.PLANNING_FIRST_RESPONSE_TIMEOUT_MS
    const pending = completePlanningAgentTurn([{ role: 'user', content: 'Plan.' }], [])
    await started
    context.mock.timers.tick(61_000)
    const result = await pending
    assert.equal(result.failed, undefined)
    assert.equal(result.content, 'Plan ready.')
  })

  it('preserves an explicit first-response override for planning', async (context) => {
    useCloud(context, { generateContentStream: async () => new Promise(() => {}) })
    process.env.PLANNING_FIRST_RESPONSE_TIMEOUT_MS = '5'
    const result = await completePlanningAgentTurn([{ role: 'user', content: 'Plan.' }], [])
    assert.equal(result.timedOut, true)
    assert.match(result.message ?? '', /first response/)
  })

  it('caps the planning wait at the caller remaining deadline', async (context) => {
    useCloud(context, { generateContentStream: async () => new Promise(() => {}) })
    const result = await completePlanningAgentTurn([{ role: 'user', content: 'Plan.' }], [], fetch, { firstByteMs: 100, deadlineMs: 10 })
    assert.equal(result.timedOut, true)
    assert.match(result.message ?? '', /request deadline/)
    assert.match(result.message ?? '', /No stream chunks received/)
  })

  it('keeps the idle planning timeout after the first chunk', async (context) => {
    useCloud(context, { generateContentStream: async function* () {
      yield { candidates: [{ content: { parts: [{ text: 'Starting.' }] } }] }
      await new Promise(() => {})
    } })
    const result = await completePlanningAgentTurn([{ role: 'user', content: 'Plan.' }], [], fetch, { firstByteMs: 100, idleMs: 5, deadlineMs: 100 })
    assert.equal(result.timedOut, true)
    assert.match(result.message ?? '', /idle response/)
    assert.match(result.message ?? '', /Received 1 stream chunks; first after \d+ ms/)
  })

  it('cancels a planning request while waiting for the first chunk', async (context) => {
    useCloud(context, { generateContentStream: async () => new Promise(() => {}) })
    const controller = new AbortController()
    const pending = completePlanningAgentTurn([{ role: 'user', content: 'Plan.' }], [], fetch, { signal: controller.signal })
    controller.abort()
    const result = await pending
    assert.equal(result.failed, true)
    assert.match(result.message ?? '', /planning request cancelled/)
  })

  it('routes JSON planning and annotation through Vertex without calling Ollama', async (context) => {
    const requests: Record<string, unknown>[] = []
    const mentions = JSON.stringify({ mentions: [{ kind: 'control', label: 'Continue', event: 'click' }] })
    useCloud(context, {
      generateContent: async (request) => {
        requests.push(request)
        return textResponse(mentions)
      }
    })
    let ollamaCalls = 0
    const fetchImpl: typeof fetch = async () => {
      ollamaCalls += 1
      throw new Error('Ollama should not be called in cloud mode.')
    }

    const planned = await completeJson([{ role: 'user', content: 'Return JSON.' }], fetchImpl)
    assert.equal(planned.ok, true)
    if (planned.ok) assert.deepEqual(planned.body, { mentions: [{ kind: 'control', label: 'Continue', event: 'click' }] })
    const draft = await completePlanDraft([{ role: 'system', content: 'Plan.' }, { role: 'user', content: 'Continue.' }], fetchImpl)
    assert.equal(draft.ok, true)
    const intent = await parseAnnotationIntent({
      brief: 'A Continue button.',
      screenName: 'Login',
      operations: []
    }, fetchImpl)

    assert.equal(intent.ok, true)
    assert.equal(ollamaCalls, 0)
    assert.equal(requests.length, 3)
    assert.equal(requests[0]?.model, 'vertex-text-test')
    assert.equal((requests[0]?.config as { responseMimeType?: string }).responseMimeType, 'application/json')
    assert.equal(requests[1]?.config && (requests[1]?.config as { systemInstruction?: string }).systemInstruction, 'Plan.')
  })

  it('maps Vertex generation and streamed function calls to existing turn types', async (context) => {
    const requests: Record<string, unknown>[] = []
    useCloud(context, {
      generateContent: async (request) => {
        requests.push(request)
        return textResponse(JSON.stringify({ name: 'edit_file', input: { path: 'src/App.tsx', contents: 'export const App = () => null' } }))
      },
      generateContentStream: async function* (request) {
        requests.push(request)
        yield { candidates: [{ content: { parts: [{ text: 'Reading the file.' }, { functionCall: { name: 'read_file', args: { path: 'src/App.tsx' } }, thoughtSignature: 'vertex-thought-signature' }] } }], usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 4, cachedContentTokenCount: 2 } }
      }
    })
    const fetchImpl: typeof fetch = async () => {
      throw new Error('Ollama should not be called in cloud mode.')
    }

    const generation = await completeGenerationTurn([{ role: 'user', content: 'Write App.tsx.' }], fetchImpl)
    assert.equal(generation.tool?.name, 'edit_file')
    assert.equal(generation.tool?.input.path, 'src/App.tsx')
    const messages: AgentMessage[] = [{ role: 'system', content: 'Use tools.' }, { role: 'user', content: 'Read App.tsx.' }]
    const tools: ToolDefinition[] = [{
      type: 'function',
      function: { name: 'read_file', description: 'Read a file.', parameters: { type: 'object', properties: { path: { type: 'string', description: 'File path.' } }, required: ['path'] } }
    }]
    const agent = await completeAgentTurn(messages, tools, fetchImpl, { firstByteMs: 1_000, idleMs: 1_000, deadlineMs: 5_000 })

    assert.equal(agent.content, 'Reading the file.')
    assert.deepEqual(agent.usage, { prompt: 11, completion: 4, cached: 2 })
    assert.deepEqual(agent.toolCalls[0], { id: 'vertex_call_1', name: 'read_file', arguments: { path: 'src/App.tsx' }, thoughtSignature: 'vertex-thought-signature' })
    assert.equal((requests[1]?.config as { tools?: unknown[] }).tools?.length, 1)
    assert.equal((requests[1]?.config as { toolConfig?: unknown }).toolConfig, undefined)

    await completeAgentTurn([
      ...messages,
      { role: 'assistant', content: agent.content, toolCalls: agent.toolCalls },
      { role: 'tool', name: 'read_file', toolCallId: 'vertex_call_1', content: 'App source.' }
    ], tools, fetchImpl, { firstByteMs: 1_000, idleMs: 1_000, deadlineMs: 5_000 })
    const replay = requests[2]?.contents as { role: string; parts: { thoughtSignature?: string; functionCall?: unknown }[] }[]
    const replayedCall = replay.find((item) => item.role === 'model')?.parts.find((part) => part.functionCall)
    assert.equal(replayedCall?.thoughtSignature, 'vertex-thought-signature')
  })

  it('sends image bytes to Vertex for screenshot judging, description, and layer matching', async (context) => {
    const requests: Record<string, unknown>[] = []
    const responses = [
      JSON.stringify({ match: true, differences: [] }),
      JSON.stringify({ description: 'A form with a Continue button.' }),
      JSON.stringify({ picks: [{ key: 'control:continue:0', nodeId: '2:8' }] })
    ]
    useCloud(context, {
      generateContent: async (request) => {
        requests.push(request)
        return textResponse(responses.shift() ?? '{}')
      }
    })
    let ollamaCalls = 0
    const fetchImpl: typeof fetch = async () => {
      ollamaCalls += 1
      throw new Error('Ollama should not be called in cloud mode.')
    }
    const screenshot = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const judged = await judgeScreenshot({ screenshot, reference: screenshot }, fetchImpl)
    const described = await describeFrameImage(screenshot, fetchImpl)
    const matched = await matchAnnotationVision({
      imageUrl: designAssetUrl('AbCd', '1', '1:2', 'png'),
      offers: [{ key: 'control:continue:0', label: 'Continue', candidates: [{ nodeId: '2:8', nodeName: 'Continue', bounds: null }] }]
    }, { cacheDir: '/tmp/cache', fetchImpl, readFile: async () => screenshot })

    assert.deepEqual(judged, { ok: true, match: true, differences: [] })
    assert.deepEqual(described, { ok: true, text: 'A form with a Continue button.' })
    assert.deepEqual(matched, { ok: true, picks: [{ key: 'control:continue:0', nodeId: '2:8' }], note: null })
    assert.equal(ollamaCalls, 0)
    const firstContent = requests[0]?.contents as { parts?: { inlineData?: { mimeType?: string } }[] }[]
    assert.equal(firstContent[0]?.parts?.[1]?.inlineData?.mimeType, 'image/png')
  })

  it('embeds retrieval query and documents using Vertex retrieval task types', async (context) => {
    const taskTypes: string[] = []
    useCloud(context, {
      embedContent: async (request) => {
        const taskType = (request.config as { taskType?: string }).taskType ?? ''
        taskTypes.push(taskType)
        return taskType === 'RETRIEVAL_QUERY'
          ? { embeddings: [{ values: [1, 0] }] }
          : { embeddings: [{ values: [1, 0] }, { values: [0, 1] }] }
      }
    })
    let ollamaCalls = 0
    const result = await retrieveDocuments({
      query: 'login form',
      labels: [],
      documents: [{ name: 'login.md', text: 'login form details' }, { name: 'other.md', text: 'unrelated content' }]
    }, async () => {
      ollamaCalls += 1
      throw new Error('Ollama should not be called in cloud mode.')
    })

    assert.equal(result.ok, true)
    if (result.ok) assert.equal(result.passages[0]?.documentName, 'login.md')
    assert.deepEqual(taskTypes.sort(), ['RETRIEVAL_DOCUMENT', 'RETRIEVAL_QUERY'])
    assert.equal(ollamaCalls, 0)
  })

  it('fails closed when project configuration or ADC is unavailable', async (context) => {
    const previous = new Map(envKeys.map((key) => [key, process.env[key]]))
    context.after(() => restoreEnv(previous))
    process.env.CLOUD_PROVIDER = 'true'
    delete process.env.VERTEX_AI_PROJECT
    process.env.VERTEX_AI_LOCATION = 'global'
    let clientCalls = 0
    let ollamaCalls = 0
    setVertexClientFactoryForTesting(() => {
      clientCalls += 1
      throw new Error('Could not load the default credentials.')
    })
    const missingProject = await completeJson([], async () => {
      ollamaCalls += 1
      throw new Error('No fallback allowed.')
    })
    assert.deepEqual(missingProject, { ok: false, message: 'Set VERTEX_AI_PROJECT before using Vertex AI.' })
    assert.equal(clientCalls, 0)

    process.env.VERTEX_AI_PROJECT = 'project-test'
    const missingCredentials = await completeJson([], async () => {
      ollamaCalls += 1
      throw new Error('No fallback allowed.')
    })
    assert.deepEqual(missingCredentials, {
      ok: false,
      message: 'Vertex AI authentication failed. Run `gcloud auth application-default login` and verify Vertex AI permissions.'
    })
    assert.equal(ollamaCalls, 0)
  })
})

function useCloud(context: { after(callback: () => void): void }, models: FakeModels): void {
  const previous = new Map(envKeys.map((key) => [key, process.env[key]]))
  process.env.CLOUD_PROVIDER = 'true'
  process.env.VERTEX_AI_PROJECT = 'project-test'
  process.env.VERTEX_AI_LOCATION = 'global'
  process.env.VERTEX_AI_TEXT_MODEL = 'vertex-text-test'
  process.env.VERTEX_AI_VISION_MODEL = 'vertex-vision-test'
  process.env.VERTEX_AI_EMBEDDING_MODEL = 'vertex-embedding-test'
  process.env.VERTEX_AI_PLANNING_TIMEOUT_MS = '180000'
  setVertexClientFactoryForTesting(() => ({ models } as unknown as GoogleGenAI))
  context.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    setVertexClientFactoryForTesting(null)
  })
}

function restoreEnv(previous: Map<typeof envKeys[number], string | undefined>): void {
  setVertexClientFactoryForTesting(null)
  for (const [key, value] of previous) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

function textResponse(text: string): unknown {
  return { candidates: [{ content: { parts: [{ text }] } }] }
}