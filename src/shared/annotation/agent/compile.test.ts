import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { bindingFor, emptyProject, emptyScreenState } from '../project.ts'
import { projectDiagnostics } from '../readiness.ts'
import type { CatalogOperation, CodeScreen, SchemaNode } from '../types.ts'
import { compilePlan, type PlanInput } from './compile.ts'
import type { GroundHit } from './ground.ts'
import type { Intent } from './intent.ts'

const known = new Set(['2:1', '2:2', '2:3', '2:4', '2:9', '3:1'])
const parents = new Map<string, string | null>([
  ['2:2', '2:1'],
  ['2:3', '2:1'],
  ['2:4', '2:1']
])

describe('compilePlan', () => {
  it('writes the login brief without new readiness errors and updates the same action', () => {
    const first = compilePlan(loginInput(loginOperation({ email: { type: 'string' }, password: { type: 'string' } })))
    assert.deepEqual(errors(first.project), [])
    const screen = first.project.screens.find((item) => item.id === 'screen-login')
    assert.equal(screen?.actions.length, 1)
    const action = screen?.actions[0]
    assert.equal(action?.id, 'agent-2-1-login')
    assert.deepEqual(action?.steps, [{
      type: 'call',
      operationId: 'op-login',
      requestMap: [
        { from: 'form.email', to: 'body.email' },
        { from: 'form.password', to: 'body.password' }
      ]
    }])
    assert.deepEqual(action?.onSuccess, [{ type: 'navigate', screenId: 'agent-screen-dashboard' }])
    assert.deepEqual(action?.onFailure, [{ type: 'feature', featureName: 'error' }])
    assert.equal(bindingFor(first.project, '2:2')?.path, 'form.email')
    assert.deepEqual(bindingFor(first.project, '2:2')?.selectedRuleIds, ['agent-rule-email-required', 'agent-rule-email-email'])
    assert.equal(bindingFor(first.project, '2:3')?.path, 'form.password')
    assert.equal(bindingFor(first.project, '2:4')?.role, 'button')
    assert.equal(bindingFor(first.project, '2:1')?.role, 'form')
    assert.ok(screen?.frames.some((frame) => frame.nodeId === '2:9' && frame.role === 'error' && frame.featureName === 'error'))
    assert.equal(first.project.screens.find((item) => item.name === 'Dashboard')?.route, '/dashboard')
    assert.deepEqual(screen?.state.form.map((field) => field.name), ['email', 'password'])

    const second = compilePlan({ ...loginInput(null), project: first.project })
    assert.equal(second.project.screens.find((item) => item.id === 'screen-login')?.actions.length, 1)
    assert.equal(second.project.screens.filter((item) => item.name === 'Dashboard').length, 1)
    assert.deepEqual(errors(second.project), [])
  })

  it('keeps an existing path and leaves it out of the request map', () => {
    const project = loginScreen()
    project.bindings.push({
      id: 'bind-email',
      nodeId: '2:2',
      screenId: 'screen-login',
      role: 'input',
      path: 'form.username',
      tag: 'input',
      selectedRuleIds: ['rule-old'],
      ruleOverrides: []
    })
    const compiled = compilePlan({ ...loginInput(loginOperation({ email: { type: 'string' }, password: { type: 'string' } })), project })
    assert.equal(bindingFor(compiled.project, '2:2')?.path, 'form.username')
    assert.deepEqual(bindingFor(compiled.project, '2:2')?.selectedRuleIds, ['rule-old'])
    assert.equal(compiled.rows.find((row) => row.nodeId === '2:2')?.status, 'conflict')
    const action = compiled.project.screens[0]?.actions[0]
    assert.equal(action?.steps[0]?.type, 'call')
    if (action?.steps[0]?.type === 'call') {
      assert.deepEqual(action.steps[0].requestMap, [{ from: 'form.password', to: 'body.password' }])
    }
    assert.deepEqual(errors(compiled.project), [])
  })

  it('keeps an unmapped field on the form when the operation rejects it', () => {
    const compiled = compilePlan(loginInput(loginOperation({ email: { type: 'string' } })))
    assert.equal(bindingFor(compiled.project, '2:3')?.path, 'form.password')
    assert.equal(compiled.rows.find((row) => row.nodeId === '2:3')?.status, 'unmapped')
    const action = compiled.project.screens[0]?.actions[0]
    if (action?.steps[0]?.type === 'call') {
      assert.deepEqual(action.steps[0].requestMap, [{ from: 'form.email', to: 'body.email' }])
    }
    assert.deepEqual(errors(compiled.project), [])
  })

  it('opens another screen from a click with no API call', () => {
    const intent: Intent = {
      mentions: [
        { kind: 'control', label: 'Settings', event: 'click' },
        { kind: 'route', label: 'Dashboard', controlLabel: 'Settings' }
      ]
    }
    const compiled = compilePlan({
      project: loginScreen(),
      screenId: 'screen-login',
      scopeRootId: '2:1',
      intent,
      hits: [
        { key: 'control', mention: intent.mentions[0]!, status: 'ready', nodeId: '2:4', nodeName: 'Settings' },
        { key: 'route', mention: intent.mentions[1]!, status: 'ready', nodeId: '3:1', nodeName: 'Dashboard' }
      ]
    })
    const dashboard = compiled.project.screens.find((screen) => screen.name === 'Dashboard')
    assert.equal(dashboard?.route, '/dashboard')
    assert.equal(dashboard?.frames[0]?.nodeId, '3:1')
    assert.deepEqual(compiled.project.screens[0]?.actions[0]?.steps, [{ type: 'navigate', screenId: dashboard?.id }])
    assert.equal(compiled.rows.find((row) => row.nodeId === '2:4')?.summary, 'opens Dashboard · /dashboard')
    assert.deepEqual(errors(compiled.project), [])
  })

  it('shows another frame on the same route', () => {
    const intent: Intent = {
      mentions: [
        { kind: 'control', label: 'Orders', event: 'click' },
        { kind: 'state', label: 'Orders', controlLabel: 'Orders' }
      ]
    }
    const compiled = compilePlan({
      project: loginScreen(),
      screenId: 'screen-login',
      scopeRootId: '2:1',
      intent,
      hits: [
        { key: 'control', mention: intent.mentions[0]!, status: 'ready', nodeId: '2:4', nodeName: 'Orders' },
        { key: 'state', mention: intent.mentions[1]!, status: 'ready', nodeId: '2:9', nodeName: 'Orders' }
      ]
    })
    const screen = compiled.project.screens[0]
    assert.equal(compiled.project.screens.length, 1)
    assert.equal(screen?.route, '/login')
    assert.ok(screen?.frames.some((frame) => frame.nodeId === '2:9' && frame.role === 'custom' && frame.featureName === 'orders'))
    assert.deepEqual(screen?.actions[0]?.steps, [{ type: 'feature', featureName: 'orders' }])
    assert.equal(compiled.rows.find((row) => row.nodeId === '2:4')?.summary, 'shows Orders on this screen')
    assert.deepEqual(errors(compiled.project), [])
  })

  it('keeps an API call when the same click also changes the screen', () => {
    const intent: Intent = {
      mentions: [
        { kind: 'control', label: 'Login', event: 'click' },
        { kind: 'call', method: 'POST', path: '/api/auth/login', controlLabel: 'Login' },
        { kind: 'state', label: 'Orders', controlLabel: 'Login' }
      ]
    }
    const compiled = compilePlan({
      project: loginScreen(),
      screenId: 'screen-login',
      scopeRootId: '2:1',
      intent,
      hits: [
        { key: 'control', mention: intent.mentions[0]!, status: 'ready', nodeId: '2:4', nodeName: 'Login' },
        { key: 'state', mention: intent.mentions[2]!, status: 'ready', nodeId: '2:9', nodeName: 'Orders' }
      ]
    })
    assert.equal(compiled.project.screens[0]?.actions[0]?.steps[0]?.type, 'call')
    assert.equal(compiled.project.screens[0]?.frames.some((frame) => frame.nodeId === '2:9'), false)
    assert.equal(compiled.rows.find((row) => row.key === 'state')?.summary, 'kept the API call')
  })

  it('writes a route as success navigation when the click also calls an API', () => {
    const intent: Intent = {
      mentions: [
        { kind: 'control', label: 'Login', event: 'click' },
        { kind: 'call', method: 'POST', path: '/api/auth/login', controlLabel: 'Login' },
        { kind: 'route', label: 'Dashboard', controlLabel: 'Login' }
      ]
    }
    const compiled = compilePlan({
      project: loginScreen(),
      screenId: 'screen-login',
      scopeRootId: '2:1',
      intent,
      hits: [
        { key: 'control', mention: intent.mentions[0]!, status: 'ready', nodeId: '2:4', nodeName: 'Login' },
        { key: 'route', mention: intent.mentions[2]!, status: 'ready', nodeId: '3:1', nodeName: 'Dashboard' }
      ]
    })
    const dashboard = compiled.project.screens.find((screen) => screen.name === 'Dashboard')
    assert.deepEqual(compiled.project.screens[0]?.actions[0]?.onSuccess, [{ type: 'navigate', screenId: dashboard?.id }])
    assert.equal(compiled.project.screens[0]?.actions[0]?.steps[0]?.type, 'call')
  })

  it('creates a manual operation from the brief fields when nothing in the catalog matches', () => {
    const compiled = compilePlan(loginInput(null))
    const operation = compiled.project.operations[0]
    assert.equal(operation?.source, 'manual')
    assert.equal(operation?.method, 'POST')
    assert.equal(operation?.path, '/api/auth/login')
    assert.equal(operation?.requestBody?.type, 'object')
    assert.deepEqual(Object.keys(operation?.requestBody?.properties ?? {}), ['email', 'password'])
    const action = compiled.project.screens[0]?.actions[0]
    if (action?.steps[0]?.type === 'call') assert.equal(action.steps[0].requestMap.length, 2)
    assert.deepEqual(errors(compiled.project), [])
  })
})

function errors(project: ReturnType<typeof emptyProject>) {
  return projectDiagnostics(project, known, parents).filter((item) => item.severity === 'error')
}

function loginInput(operation: CatalogOperation | null): PlanInput {
  const project = loginScreen()
  if (operation) project.operations.push(operation)
  return { project, screenId: 'screen-login', scopeRootId: '2:1', intent: loginIntent(), hits: loginHits(loginIntent()) }
}

function loginScreen() {
  const project = emptyProject('file')
  const screen: CodeScreen = {
    id: 'screen-login',
    name: 'Login',
    route: '/login',
    frames: [{ nodeId: '2:1', role: 'default', featureName: 'default' }],
    state: emptyScreenState(),
    queries: [],
    actions: [],
    ruleOverrides: []
  }
  project.screens.push(screen)
  return project
}

function loginIntent(): Intent {
  return {
    mentions: [
      { kind: 'field', label: 'Email', required: true, format: 'email' },
      { kind: 'field', label: 'password', required: true },
      { kind: 'control', label: 'Login', event: 'click' },
      { kind: 'call', method: 'POST', path: '/api/auth/login', controlLabel: 'Login' },
      { kind: 'navigate', label: 'Dashboard', when: 'success' },
      { kind: 'feature', role: 'error', when: 'failure' }
    ]
  }
}

function loginHits(intent: Intent): GroundHit[] {
  const placed = [
    ['2:2', 'Email'],
    ['2:3', 'password'],
    ['2:4', 'Login'],
    ['3:1', 'Dashboard'],
    ['2:9', 'Login error']
  ] as const
  return intent.mentions.flatMap((mention, index) => {
    if (mention.kind === 'call') return []
    const [nodeId, nodeName] = placed[index > 3 ? index - 1 : index]!
    const hit: GroundHit = { key: `${mention.kind}:${index}`, mention, status: 'ready', nodeId, nodeName }
    return [hit]
  })
}

function loginOperation(properties: Record<string, SchemaNode>): CatalogOperation {
  return {
    id: 'op-login',
    name: 'Login',
    method: 'POST',
    path: '/api/auth/login',
    source: 'openapi',
    parameters: [],
    requestBody: { type: 'object', properties, required: Object.keys(properties) },
    successResponses: [],
    errorResponses: [],
    examples: [],
    tags: [],
    availability: 'active'
  }
}
