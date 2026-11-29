import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { IntentInput, VisionInput } from '../../shared/agent.ts'
import { designAssetUrl } from '../figma/design-url.ts'
import { chooseVisionModel, completeGenerationTurn, judgeScreenshot, matchAnnotationVision, parseAnnotationIntent, parseGenerationTurn, retrieveDocuments } from './ollama.ts'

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
      const broken = await judgeScreenshot({ screenshot: Buffer.from('a'), reference: Buffer.from('b') }, async () => {
        return jsonResponse({ message: { content: '{"nope":true}' } })
      })
      assert.deepEqual(broken, { ok: false, message: 'The screenshot could not be judged.' })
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

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}
