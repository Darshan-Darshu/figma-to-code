import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { IntentInput } from '../../agent.ts'
import { parseIntent } from './intent.ts'

const brief =
  'Create a login page. Email and password are required. Validate email format. On clicking Login, call POST /api/auth/login. If successful, navigate to Dashboard. If credentials are invalid, show an error.'

const input: Pick<IntentInput, 'brief' | 'operations'> = {
  brief,
  operations: [{ id: 'op-1', method: 'POST', path: '/api/auth/login', name: 'Login' }]
}

describe('parseIntent', () => {
  it('keeps the login mentions copied from the brief', () => {
    const parsed = parseIntent(
      {
        mentions: [
          { kind: 'field', label: 'Email', required: true, format: 'email' },
          { kind: 'field', label: 'password', required: true },
          { kind: 'control', label: 'Login', event: 'click' },
          { kind: 'call', method: 'POST', path: '/api/auth/login', controlLabel: 'Login' },
          { kind: 'navigate', label: 'Dashboard', when: 'success' },
          { kind: 'feature', role: 'error', when: 'failure' }
        ]
      },
      input
    )

    assert.equal(parsed.error, null)
    assert.deepEqual(parsed.warnings, [])
    assert.deepEqual(parsed.intent.mentions, [
      { kind: 'field', label: 'Email', required: true, format: 'email' },
      { kind: 'field', label: 'password', required: true },
      { kind: 'control', label: 'Login', event: 'click' },
      { kind: 'navigate', label: 'Dashboard', when: 'success' },
      { kind: 'feature', role: 'error', when: 'failure' },
      { kind: 'call', method: 'POST', path: '/api/auth/login', controlLabel: 'Login' }
    ])
  })

  it('drops a mention that carries a node id', () => {
    const parsed = parseIntent(
      {
        mentions: [
          { kind: 'field', label: 'Email', required: true, nodeId: '12:4' },
          { kind: 'control', label: 'Login', event: 'click' }
        ]
      },
      input
    )

    assert.equal(parsed.error, null)
    assert.deepEqual(parsed.intent.mentions, [{ kind: 'control', label: 'Login', event: 'click' }])
  })

  it('drops a call that was not selected and is not in the brief', () => {
    const parsed = parseIntent(
      {
        mentions: [
          { kind: 'control', label: 'Login', event: 'click' },
          { kind: 'call', method: 'GET', path: '/api/secret', controlLabel: 'Login' }
        ]
      },
      input
    )

    assert.equal(parsed.error, null)
    assert.deepEqual(parsed.intent.mentions, [{ kind: 'control', label: 'Login', event: 'click' }])
    assert.equal(parsed.warnings.length, 1)
    assert.match(parsed.warnings[0], /GET \/api\/secret/)
  })

  it('reads a call that names the control without a kind', () => {
    const parsed = parseIntent(
      {
        mentions: [{ 'control label': 'Create report', method: 'GET', path: '/page', frame: 'success navigation' }]
      },
      {
        brief: 'On clicking Create report, call GET /page.',
        operations: [{ id: 'op', method: 'GET', path: '/page', name: 'getPage' }]
      }
    )

    assert.equal(parsed.error, null)
    assert.deepEqual(parsed.warnings, [])
    assert.deepEqual(parsed.intent.mentions, [
      { kind: 'control', label: 'Create report', event: 'click' },
      { kind: 'call', method: 'GET', path: '/page', controlLabel: 'Create report' }
    ])
  })

  it('keeps a label that is named only in the selected document', () => {
    const parsed = parseIntent(
      {
        mentions: [
          { kind: 'control', label: 'Create report', event: 'click' },
          { kind: 'call', method: 'GET', path: '/page', controlLabel: 'Create report' }
        ]
      },
      {
        brief: 'Prepare the dashboard.',
        notes: 'Create report calls GET /page.',
        operations: [{ id: 'op', method: 'GET', path: '/page', name: 'getPage' }]
      }
    )

    assert.equal(parsed.error, null)
    assert.deepEqual(parsed.intent.mentions, [
      { kind: 'control', label: 'Create report', event: 'click' },
      { kind: 'call', method: 'GET', path: '/page', controlLabel: 'Create report' }
    ])
  })

  it('keeps a route and a screen change and names their controls', () => {
    const parsed = parseIntent(
      {
        mentions: [
          { kind: 'route', label: 'Dashboard', controlLabel: 'Settings' },
          { kind: 'state', label: 'Orders', controlLabel: 'Orders' }
        ]
      },
      { brief: 'Clicking Settings opens Dashboard. Clicking Orders shows the Orders frame.', operations: [] }
    )

    assert.equal(parsed.error, null)
    assert.deepEqual(parsed.warnings, [])
    assert.deepEqual(parsed.intent.mentions, [
      { kind: 'control', label: 'Settings', event: 'click' },
      { kind: 'route', label: 'Dashboard', controlLabel: 'Settings' },
      { kind: 'control', label: 'Orders', event: 'click' },
      { kind: 'state', label: 'Orders', controlLabel: 'Orders' }
    ])
  })

  it('drops a route whose screen is not named in the brief', () => {
    const parsed = parseIntent(
      { mentions: [{ kind: 'route', label: 'Dashboard', controlLabel: 'Settings' }] },
      { brief: 'Clicking Settings opens the next page.', operations: [] }
    )

    assert.equal(parsed.intent.mentions.length, 0)
    assert.equal(parsed.warnings.length, 1)
  })

  it('rejects a document that is not a mentions object', () => {
    const parsed = parseIntent({ nodeId: '1:2' }, input)
    assert.equal(parsed.intent.mentions.length, 0)
    assert.equal(parsed.error, 'Expected one JSON object with a mentions array.')
  })
})
