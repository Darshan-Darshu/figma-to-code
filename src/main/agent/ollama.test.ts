import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { IntentInput } from '../../shared/agent.ts'
import { parseAnnotationIntent } from './ollama.ts'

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

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}
