import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { IntentInput, VisionInput } from '../../shared/agent.ts'
import { designAssetUrl } from '../figma/design-url.ts'
import { chooseVisionModel, completeAgentTurn, completeBoundedGenerationAgent, generationWaitSettings, completePlanningAgentTurn, planningWaitSettings, completeGenerationTurn, completeJson, describeFrameImage, judgeScreenshot, matchAnnotationVision, parseAgentToolCalls, parseAnnotationIntent, parseGenerationTurn, retrieveDocuments } from './ollama.ts'

const brief =
  'Create a login page. Email and password are required. Validate email format. On clicking Login, call POST /api/auth/login. If successful, navigate to Dashboard. If credentials are invalid, show an error.'

const input: IntentInput = {
  brief,
  screenName: 'Login',
  operations: [{ id: 'op-1', method: 'POST', path: '/api/auth/login', name: 'Login' }]
}

const loginMentions = {
  mentions: [
    { kind: 'field', label: 'Email', required: true, format: 'email' },
    { kind: 'field', label: 'password', required: true },
    { kind: 'control', label: 'Login', event: 'click' },
    { kind: 'call', method: 'POST', path: '/api/auth/login', controlLabel: 'Login' },
    { kind: 'navigate', label: 'Dashboard', when: 'success' },
    { kind: 'feature', role: 'error', when: 'failure' }
  ]
}

describe('parseAnnotationIntent', () => {
  it('turns a chat response into the login mentions', async () => {
    const seen: string[] = []
    const result = await parseAnnotationIntent(input, async (url) => {
      seen.push(String(url))
      return jsonResponse({ message: { content: JSON.stringify(loginMentions) } })
    })

    assert.deepEqual(seen, ['http://127.0.0.1:11434/api/chat'])
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.equal(result.intent.mentions.length, 6)
    assert.equal(result.warnings.length, 0)
  })

  it('asks the model for a direct route and a same-route screen change', async () => {
    let system = ''
    await parseAnnotationIntent(input, async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] }
      system = body.messages[0]?.content ?? ''
      return jsonResponse({ message: { content: JSON.stringify(loginMentions) } })
    })
    assert.match(system, /"kind":"route"/)
    assert.match(system, /"kind":"state"/)
  })

  it('rejects a mention that includes a node id', async () => {
    const result = await parseAnnotationIntent(input, async () =>
      jsonResponse({
        message: {
          content: JSON.stringify({
            mentions: [
              { kind: 'field', label: 'Email', required: true, nodeId: '12:4' },
              { kind: 'control', label: 'Login', event: 'click' }
            ]
          })
        }
      })
    )

    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepEqual(result.intent.mentions, [{ kind: 'control', label: 'Login', event: 'click' }])
  })

  it('warns when a call is neither selected nor written in the brief', async () => {
    const result = await parseAnnotationIntent(input, async () =>
      jsonResponse({
        message: {
          content: JSON.stringify({
            mentions: [
              { kind: 'control', label: 'Login', event: 'click' },
              { kind: 'call', method: 'GET', path: '/api/secret', controlLabel: 'Login' }
            ]
          })
        }
      })
    )

    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.equal(result.intent.mentions.length, 1)
    assert.match(result.warnings[0], /GET \/api\/secret/)
  })

  it('retries once when the first response is not JSON', async () => {
    let calls = 0
    const result = await parseAnnotationIntent(input, async (_url, init) => {
      calls += 1
      const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] }
      if (calls === 1) return jsonResponse({ message: { content: 'not json' } })
      assert.match(body.messages[1].content, /not a JSON object/)
      return jsonResponse({ message: { content: JSON.stringify(loginMentions) } })
    })

    assert.equal(calls, 2)
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.equal(result.intent.mentions.length, 6)
  })

  it('reports a refused connection without throwing', async () => {
    const result = await parseAnnotationIntent(input, async () => {
      throw new TypeError('fetch failed')
    })

    assert.deepEqual(result, { ok: false, message: 'Ollama is not running at http://127.0.0.1:11434.' })
  })

  it('does not call Ollama when the brief is missing', async () => {
    let calls = 0
    const result = await parseAnnotationIntent({ brief: ' ', screenName: 'Login', operations: [] }, async () => {
      calls += 1
      return jsonResponse({})
    })

    assert.equal(calls, 0)
    assert.deepEqual(result, { ok: false, message: 'Enter a screen name, a brief, and the APIs to use.' })
  })
})

describe('notes and vision', () => {
  it('adds Notes only when the notes are non-empty', async () => {
    const messages: string[] = []
    const capture = async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] }
      messages.push(body.messages[1]?.content ?? '')
      return jsonResponse({ message: { content: JSON.stringify(loginMentions) } })
    }
    await parseAnnotationIntent({ ...input, notes: '  ' }, capture)
    await parseAnnotationIntent({ ...input, notes: 'Email maps to the login body.' }, capture)
    assert.equal(messages[0]?.includes('Notes:'), false)
    assert.match(messages[1] ?? '', /Notes:\nEmail maps to the login body\./)
  })

  it('shortens notes and warns once', async () => {
    const result = await parseAnnotationIntent({ ...input, notes: 'x'.repeat(16_001) }, async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] }
      assert.equal(body.messages[1]?.content.includes('x'.repeat(16_001)), false)
      assert.match(body.messages[1]?.content ?? '', /Notes:\nx{16000}(\n|$)/)
      return jsonResponse({ message: { content: JSON.stringify({ mentions: [] }) } })
    })
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepEqual(result.warnings, ['Notes were shortened to 16000 characters.'])
  })

  it('drops a vision id that was not offered and skips when no vision model is installed', async () => {
    const offer = { key: 'control:login:0', label: 'Login', candidates: [{ nodeId: '2:8', nodeName: 'Login', bounds: null }] }
    const visionInput: VisionInput = { imageUrl: designAssetUrl('AbCd', '1', '1:2', 'png'), offers: [offer] }
    const seen: string[] = []
    const matched = await matchAnnotationVision(visionInput, {
      cacheDir: '/tmp/cache',
      visionModel: null,
      readFile: async () => Buffer.from('png'),
      fetchImpl: async (url, init) => {
        seen.push(String(url))
        if (String(url).endsWith('/api/tags')) return jsonResponse({ models: [{ name: 'qwen3-vl:8b', capabilities: ['completion'] }] })
        const body = JSON.parse(String(init?.body)) as { think?: boolean }
        assert.equal(body.think, false)
        return jsonResponse({ message: { content: JSON.stringify({ picks: [{ key: offer.key, nodeId: '9:9' }, { key: offer.key, nodeId: '2:8' }] }) } })
      }
    })
    assert.deepEqual(seen, ['http://127.0.0.1:11434/api/tags', 'http://127.0.0.1:11434/api/chat'])
    assert.equal(matched.ok, true)
    if (!matched.ok) return
    assert.deepEqual(matched.picks, [{ key: offer.key, nodeId: '2:8' }])
    assert.equal(matched.note, null)

    const skipped = await matchAnnotationVision(visionInput, {
      cacheDir: '/tmp/cache',
      visionModel: null,
      readFile: async () => Buffer.from('png'),
      fetchImpl: async (url) => {
        assert.match(String(url), /\/api\/tags$/)
        return jsonResponse({ models: [{ name: 'qwen2.5:14b', capabilities: ['completion'] }] })
      }
    })
    assert.deepEqual(skipped, { ok: true, picks: [], note: 'Image matching skipped. Pull qwen3-vl:8b to enable it.' })
  })

  it('prefers an instruct vision tag over a thinking tag', () => {
    const chosen = chooseVisionModel(
      [
        { name: 'qwen3-vl:8b', capabilities: ['thinking'] },
        { name: 'qwen3-vl:8b-instruct', capabilities: ['completion'] }
      ],
      ''
    )
    assert.equal(chosen, 'qwen3-vl:8b-instruct')
  })
})

describe('completeGenerationTurn', () => {
  it('reads a tool call from the chat response and reports a down server', async () => {
    const turn = await completeGenerationTurn([{ role: 'user', content: 'Generate the login form.' }], async (url) => {
      assert.equal(String(url), 'http://127.0.0.1:11434/api/chat')
      return jsonResponse({ message: { content: JSON.stringify({ tool: { name: 'edit_file', input: { path: 'src/components/screens/LoginForm.tsx', contents: 'form' } } }) } })
    })
    assert.equal(turn.tool?.name, 'edit_file')
    assert.equal(turn.tool?.input.path, 'src/components/screens/LoginForm.tsx')
    const down = await completeGenerationTurn([], async () => {
      throw new Error('connect ECONNREFUSED')
    })
    assert.match(down.message ?? '', /not running/)
    assert.equal(parseGenerationTurn({ message: 'verified' })?.tool, undefined)
    const written = parseGenerationTurn({ path: 'src/lib/api/page.ts', contents: 'export const page = true\n' })
    assert.equal(written?.tool?.name, 'edit_file')
    assert.equal(written?.tool?.input.path, 'src/lib/api/page.ts')
    assert.equal(written?.tool?.input.contents, 'export const page = true\n')
    const named = parseGenerationTurn({ name: 'read_file', arguments: { path: 'src/lib/api/page.ts' } })
    assert.equal(named?.tool?.name, 'read_file')
    assert.equal(named?.tool?.input.path, 'src/lib/api/page.ts')
    assert.equal(parseGenerationTurn({ nope: true }), null)
    const patch = parseGenerationTurn({ name: 'apply_patch', arguments: { path: 'src/App.tsx', search: 'useQuery(\'/page\')', replace: 'useQuery({ queryKey: [\'page\'], queryFn })' } })
    assert.equal(patch?.tool?.name, 'apply_patch')
    assert.equal(patch?.tool?.input.search, 'useQuery(\'/page\')')
    assert.equal(parseGenerationTurn({ name: 'read_screen', input: {} })?.tool?.name, 'read_screen')
    assert.equal(parseGenerationTurn({ name: 'browser_check', input: {} })?.tool?.name, 'browser_check')
  })

  it('assembles a file from tokens that keep arriving', async () => {
    const content = JSON.stringify({ path: 'src/lib/api/invoices.ts', contents: 'export const invoices = []\n' })
    const pieces = content.match(/.{1,5}/g) ?? []
    const ndjson = `${pieces.map((piece) => JSON.stringify({ message: { content: piece }, done: false })).join('\n')}\n${JSON.stringify({ message: { content: '' }, done: true })}\n`
    const bytes = new TextEncoder().encode(ndjson)
    let request: { stream?: boolean; think?: boolean; keep_alive?: string; format?: string } = {}
    const turn = await completeGenerationTurn(
      [{ role: 'user', content: 'Write the invoices client.' }],
      async (_url, init) => {
        request = JSON.parse(String(init?.body))
        let offset = 0
        return new Response(new ReadableStream({
          async pull(controller) {
            if (offset >= bytes.length) {
              controller.close()
              return
            }
            await delay(5)
            controller.enqueue(bytes.subarray(offset, Math.min(offset + 9, bytes.length)))
            offset += 9
          }
        }))
      },
      { firstByteMs: 1_000, idleMs: 1_000, deadlineMs: 10_000 }
    )
    assert.equal(request.stream, true)
    assert.equal(request.think, false)
    assert.equal(request.keep_alive, '30m')
    assert.equal(request.format, 'json')
    assert.equal(turn.tool?.name, 'edit_file')
    assert.equal(turn.tool?.input.path, 'src/lib/api/invoices.ts')
    assert.equal(turn.tool?.input.contents, 'export const invoices = []\n')
  })

  it('stops a generation that sends nothing further', async () => {
    const turn = await completeGenerationTurn(
      [{ role: 'user', content: 'Write the invoices client.' }],
      async (_url, init) => new Response(new ReadableStream({
        start(controller) {
          const stop = () => {
            try { controller.close() } catch { /* already closed */ }
          }
          init?.signal?.addEventListener('abort', stop, { once: true })
          setTimeout(stop, 200)
        }
      })),
      { firstByteMs: 30, idleMs: 30, deadlineMs: 100 }
    )
    assert.equal(turn.timedOut, true)
    assert.match(turn.message ?? '', /took too long/)
  })

  it('stops a generation that never finishes', async () => {
    const encoder = new TextEncoder()
    let open = true
    const stop = setTimeout(() => {
      open = false
    }, 250)
    try {
      const turn = await completeGenerationTurn(
        [{ role: 'user', content: 'Write the invoices client.' }],
        async () => new Response(new ReadableStream({
          async pull(controller) {
            if (!open) {
              controller.close()
              return
            }
            await delay(5)
            if (!open) {
              controller.close()
              return
            }
            controller.enqueue(encoder.encode(`${JSON.stringify({ message: { content: '{' }, done: false })}\n`))
          }
        })),
        { firstByteMs: 1_000, idleMs: 1_000, deadlineMs: 70 }
      )
      assert.equal(turn.timedOut, true)
      assert.match(turn.message ?? '', /took too long/)
    } finally {
      open = false
      clearTimeout(stop)
    }
  })
})

describe('completeAgentTurn', () => {
  it('uses separate configurable planning waits and bounds a stalled first response', async () => {
    assert.deepEqual(generationWaitSettings({}), { firstByteMs: 60_000, idleMs: 60_000, deadlineMs: 180_000, phaseMs: 600_000, runMs: 1_800_000, toolMs: 180_000, localToolMs: 10_000, shellMs: 300_000, browserMs: 120_000, cleanupMs: 15_000 })
    assert.equal(generationWaitSettings({ GENERATION_LOCAL_TOOL_TIMEOUT_MS: '250' }).localToolMs, 250)
    assert.equal(generationWaitSettings({ GENERATION_LOCAL_TOOL_TIMEOUT_MS: '-1' }).localToolMs, 10_000)
    assert.equal(generationWaitSettings({ GENERATION_RUN_TIMEOUT_MS: '250', GENERATION_IDLE_TIMEOUT_MS: '-1' }).runMs, 250)
    assert.equal(generationWaitSettings({ GENERATION_IDLE_TIMEOUT_MS: '-1' }).idleMs, 60_000)
    const generation = await completeBoundedGenerationAgent([{ role: 'user', content: 'Implement.' }], [], async () => new Promise(() => {}), { firstByteMs: 10, idleMs: 10, deadlineMs: 30 })
    assert.equal(generation.timedOut, true)
    assert.match(generation.message ?? '', /Ollama generation request timed out.*first response/)
    assert.deepEqual(planningWaitSettings({}), { firstByteMs: 60_000, idleMs: 60_000, deadlineMs: 180_000, runMs: 600_000 })
    assert.equal(planningWaitSettings({ CLOUD_PROVIDER: 'true' }).firstByteMs, 180_000)
    assert.equal(planningWaitSettings({ CLOUD_PROVIDER: 'true', VERTEX_AI_PLANNING_TIMEOUT_MS: '240000' }).firstByteMs, 240_000)
    assert.equal(planningWaitSettings({ CLOUD_PROVIDER: 'true', PLANNING_FIRST_RESPONSE_TIMEOUT_MS: '120000' }).firstByteMs, 120_000)
    assert.equal(planningWaitSettings({ CLOUD_PROVIDER: 'true', PLANNING_FIRST_RESPONSE_TIMEOUT_MS: '-1' }).firstByteMs, 180_000)
    assert.equal(planningWaitSettings({ PLANNING_RUN_TIMEOUT_MS: '250', PLANNING_IDLE_TIMEOUT_MS: '-1' }).runMs, 250)
    assert.equal(planningWaitSettings({ PLANNING_IDLE_TIMEOUT_MS: '-1' }).idleMs, 60_000)
    const result = await completePlanningAgentTurn([{ role: 'user', content: 'Plan.' }], [], async () => new Promise(() => {}), { firstByteMs: 10, idleMs: 10, deadlineMs: 30 })
    assert.equal(result.failed, true)
    assert.equal(result.timedOut, true)
    assert.match(result.message ?? '', /Ollama planning request timed out.*first response/)
  })

  it('reports an idle planning stream separately from the first-response wait', async () => {
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode('{"message":{"content":"Reading sources."}}\n')) } })
    const result = await completePlanningAgentTurn([{ role: 'user', content: 'Plan.' }], [], async () => new Response(stream), { firstByteMs: 100, idleMs: 10, deadlineMs: 200 })
    assert.equal(result.timedOut, true)
    assert.match(result.message ?? '', /idle response/)
  })

  it('sends native tools to glm-4.7-flash and reads tool_calls', async () => {
    let request: { model?: string; format?: string; options?: { num_ctx?: number }; tools?: { function: { name: string } }[] } = {}
    const turn = await completeAgentTurn(
      [{ role: 'user', content: 'Implement the login screen.' }],
      [{ type: 'function', function: { name: 'read_file', description: 'Read a file.', parameters: { type: 'object', properties: { path: { type: 'string', description: 'Path.' } }, required: ['path'] } } }],
      async (_url, init) => {
        request = JSON.parse(String(init?.body))
        return jsonResponse({ message: { content: 'Looking.', tool_calls: [{ function: { name: 'read_file', arguments: { path: 'src/App.tsx' } } }] } })
      }
    )
    assert.equal(request.model, 'glm-4.7-flash')
    assert.equal(request.options?.num_ctx, 32768)
    assert.equal(request.format, undefined)
    assert.equal(request.tools?.[0]?.function.name, 'read_file')
    assert.equal(turn.content, 'Looking.')
    assert.equal(turn.toolCalls[0]?.name, 'read_file')
    assert.equal(turn.toolCalls[0]?.arguments.path, 'src/App.tsx')
    const counted = await completeAgentTurn(
      [{ role: 'user', content: 'Implement the login screen.' }],
      [{ type: 'function', function: { name: 'read_file', description: 'Read a file.', parameters: { type: 'object', properties: { path: { type: 'string', description: 'Path.' } }, required: ['path'] } } }],
      async () => jsonResponse({ message: { content: 'Looking.', tool_calls: [{ function: { name: 'read_file', arguments: { path: 'src/App.tsx' } } }] }, prompt_eval_count: 40, eval_count: 3, prompt_cache_hit_tokens: 12 })
    )
    assert.deepEqual(counted.usage, { prompt: 40, completion: 3, cached: 12 })
    assert.equal(parseAgentToolCalls({ tool_calls: [{ function: { name: 'read_file', arguments: '{"path":"src/main.ts"}' } }] })[0]?.arguments.path, 'src/main.ts')
  })

  it('preserves same-name tool calls across streamed records using explicit identities only', async () => {
    for (const indexed of [false, true]) {
      const records = ['src/a.ts', 'src/b.ts'].map((path, index) => ({ message: { tool_calls: [{ function: { name: 'read_file', arguments: { path }, ...(indexed ? { index } : {}) } }] } }))
      if (indexed) records.push(records[1]!)
      const result = await completeAgentTurn([{ role: 'user', content: 'Read both files.' }], [], async () => new Response(records.map((record) => JSON.stringify(record)).join('\n')))
      assert.deepEqual(result.toolCalls.map((call) => call.arguments.path), ['src/a.ts', 'src/b.ts'])
      assert.equal(new Set(result.toolCalls.map((call) => call.id)).size, 2)
    }
  })
})

describe('judgeScreenshot', () => {
  it('reads a match object and rejects a response without one', async () => {
    const previous = process.env.OLLAMA_VISION_MODEL
    process.env.OLLAMA_VISION_MODEL = 'llava'
    try {
      const judged = await judgeScreenshot({ screenshot: Buffer.from('a'), reference: Buffer.from('b') }, async () => {
        return jsonResponse({ message: { content: '{"match":true,"differences":[]}' } })
      })
      assert.deepEqual(judged, { ok: true, match: true, differences: [] })
      let body = ''
      const named = await judgeScreenshot({ screenshot: Buffer.from('a'), reference: Buffer.from('b'), regions: 'region-nav sidebar' }, async (_url, init) => {
        body = String(init?.body)
        return jsonResponse({ message: { content: '{"match":false,"differences":["Missing region-nav"]}' } })
      })
      assert.deepEqual(named, { ok: true, match: false, differences: ['Missing region-nav'] })
      assert.match(body, /Spacing may differ/)
      assert.match(body, /region-nav sidebar/)
      const broken = await judgeScreenshot({ screenshot: Buffer.from('a'), reference: Buffer.from('b') }, async () => {
        return jsonResponse({ message: { content: '{"nope":true}' } })
      })
      assert.deepEqual(broken, { ok: false, message: 'The screenshot could not be judged.' })
      const described = await describeFrameImage(Buffer.from('frame'), async () => {
        return jsonResponse({ message: { content: '{"description":"A form with Email and a Login button."}' } })
      })
      assert.deepEqual(described, { ok: true, text: 'A form with Email and a Login button.' })
      const blank = await describeFrameImage(Buffer.from('frame'), async () => jsonResponse({ message: { content: '{"description":""}' } }))
      assert.deepEqual(blank, { ok: false, message: 'The frame image could not be described.' })
    } finally {
      if (previous === undefined) delete process.env.OLLAMA_VISION_MODEL
      else process.env.OLLAMA_VISION_MODEL = previous
    }
  })
})

describe('retrieveDocuments', () => {
  it('returns the closer chunk and does not embed an empty document list', async () => {
    let calls = 0
    const empty = await retrieveDocuments({ query: 'Get template', labels: [], documents: [] }, async () => {
      calls += 1
      return jsonResponse({})
    })
    assert.equal(calls, 0)
    assert.deepEqual(empty, { ok: true, passages: [], note: 'No documents in the Document tab.' })

    const matched = await retrieveDocuments(
      {
        query: 'Get template',
        labels: ['Get template'],
        documents: [
          { name: 'login.md', text: 'near' },
          { name: 'other.md', text: 'far' }
        ]
      },
      async (url, init) => {
        if (String(url).endsWith('/api/tags')) return jsonResponse({ models: [{ name: 'nomic-embed-text:latest' }] })
        const body = JSON.parse(String(init?.body)) as { input: string[] }
        const embeddings = body.input.map((text, index) => (index === 0 || text === 'near' ? [1, 0] : [0, 1]))
        return jsonResponse({ embeddings })
      }
    )
    assert.equal(matched.ok, true)
    if (!matched.ok) return
    assert.equal(matched.passages[0]?.documentName, 'login.md')
    assert.equal(matched.passages[0]?.text, 'near')
  })
})

describe('completeJson', () => {
  it('keeps a planning response that arrives after the old one-minute cutoff', async () => {
    const content = JSON.stringify({ gaps: [] })
    const pieces = content.match(/.{1,4}/g) ?? []
    const ndjson = `${pieces.map((piece) => JSON.stringify({ message: { content: piece }, done: false })).join('\n')}\n${JSON.stringify({ message: { content: '' }, done: true, prompt_eval_count: 40, eval_count: 3 })}\n`
    const bytes = new TextEncoder().encode(ndjson)
    let request: { stream?: boolean; think?: boolean; keep_alive?: string; format?: string } = {}
    const result = await completeJson(
      [{ role: 'user', content: 'Find gaps.' }],
      async (_url, init) => {
        request = JSON.parse(String(init?.body))
        let offset = 0
        return new Response(new ReadableStream({
          async pull(controller) {
            if (offset >= bytes.length) {
              controller.close()
              return
            }
            await delay(5)
            controller.enqueue(bytes.subarray(offset, Math.min(offset + 12, bytes.length)))
            offset += 12
          }
        }))
      },
      { firstByteMs: 1_000, idleMs: 1_000, deadlineMs: 10_000 }
    )
    assert.equal(request.stream, true)
    assert.equal(request.think, false)
    assert.equal(request.keep_alive, '30m')
    assert.equal(request.format, 'json')
    assert.equal(result.ok, true)
    if (!result.ok) return
    assert.deepEqual(result.body, { gaps: [] })
    assert.deepEqual(result.usage, { prompt: 40, completion: 3 })
  })

  it('stops a planning response that sends nothing', async () => {
    const result = await completeJson(
      [{ role: 'user', content: 'Find gaps.' }],
      async (_url, init) => new Response(new ReadableStream({
        start(controller) {
          const stop = () => {
            try { controller.close() } catch { /* already closed */ }
          }
          init?.signal?.addEventListener('abort', stop, { once: true })
          setTimeout(stop, 200)
        }
      })),
      { firstByteMs: 30, idleMs: 30, deadlineMs: 100 }
    )
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.match(result.message, /took too long/)
  })
})

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
