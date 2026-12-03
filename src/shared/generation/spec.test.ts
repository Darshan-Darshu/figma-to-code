import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { addScreen, emptyProject, updateScreen, upsertBinding } from '../annotation/project.ts'
import type { CatalogOperation } from '../annotation/types.ts'
import type { DesignFile, DesignNode } from '../design.ts'
import { compileBlueprint } from './blueprint.ts'
import { loginGenerationInput } from './login-fixture.ts'
import { scopedInput } from './scope.ts'
import { compileProjectSpec, renderProjectSpec } from './spec.ts'

describe('compileProjectSpec', () => {
  it('grounds basic local controls in component identity, not arbitrary layer names', () => {
    const input = loginGenerationInput()
    input.project.screens = []; input.project.bindings = []; input.project.operations = []
    input.selectedRootIds = ['2:1']
    input.design!.nodes['2:2']!.inspect = { componentName: 'TextField', variants: [] } as DesignNode['inspect']
    input.design!.nodes['2:3']!.inspect = { componentName: 'Checkbox', variants: [] } as DesignNode['inspect']
    input.design!.nodes['2:4']!.name = 'TextField'
    const spec = compileProjectSpec(input)
    assert.deepEqual(spec.screens[0]?.localControls?.map((control) => [control.nodeId, control.kind]), [['2:2', 'text-input'], ['2:3', 'toggle']])
    assert.deepEqual(spec.screens[0]?.actions, [])
  })

  it('compiles only selected Figma screens without inventing annotation or API behavior', () => {
    const project = emptyProject('file')
    const input = { project, design: dashboardDesign(), selectedRootIds: ['frame'] }
    const spec = compileProjectSpec(input)
    assert.equal(spec.screens.length, 1)
    assert.equal(spec.screens[0]?.frames[0]?.nodeId, 'frame')
    assert.equal(spec.screens[0]?.route, '/')
    assert.deepEqual(spec.screens[0]?.actions, [])
    assert.deepEqual(spec.operations, [])
    assert.deepEqual(project.screens, [])
    assert.deepEqual(compileProjectSpec({ ...input, selectedRootIds: ['missing'] }).screens, [])
    assert.match(compileProjectSpec({ ...input, selectedRootIds: ['missing'] }).gaps[0]!.message, /missing or unusable/)
  })

  it('retains selected annotated screen groups and excludes unrelated screens', () => {
    const input = { ...loginGenerationInput(), selectedRootIds: ['2:1'] }
    input.project.screens.find((screen) => screen.id === 'screen-login')!.actions[0]!.onSuccess = []
    const spec = compileProjectSpec(input)
    assert.equal(spec.screens.length, 1)
    assert.equal(spec.screens[0]?.id, 'screen-login')
    assert.ok(spec.screens[0]?.frames.some((frame) => frame.role === 'error'))
    assert.equal(spec.operations[0]?.id, 'op-login')
  })

  it('promotes only the selected annotated frame to the generation root', () => {
    const input = { ...loginGenerationInput(), selectedRootIds: ['2:9'] }
    const originalFrames = input.project.screens[0]!.frames.map((frame) => ({ ...frame }))
    const scoped = scopedInput(input)
    const frames = scoped.project.screens[0]!.frames
    assert.deepEqual(frames.map((frame) => [frame.nodeId, frame.role]), [['2:9', 'default']])
    assert.deepEqual(input.project.screens[0]!.frames, originalFrames)
  })

  it('reports navigation to an unselected screen instead of expanding scope silently', () => {
    const spec = compileProjectSpec({ ...loginGenerationInput(), selectedRootIds: ['2:1'] })
    assert.equal(spec.screens.length, 0)
    assert.ok(spec.gaps.length > 0)
  })

  it('preserves executable annotations, state, effective rules and complete action contracts', () => {
    const input = loginGenerationInput()
    const login = input.project.screens.find((screen) => screen.name === 'Login')!
    input.project.annotations = [{
      id: 'login-accessible', nodeId: login.frames[0]!.nodeId, screenId: login.id,
      category: 'Accessibility', data: { accessibleName: 'Sign in' },
      customFields: [{ key: 'Review', value: 'Approved' }], source: 'manual', expanded: true
    }]
    login.actions[0]!.precondition = 'form.email'
    const spec = compileProjectSpec(input)
    const compiled = JSON.parse(JSON.stringify(spec.screens.find((screen) => screen.id === login.id)))
    assert.deepEqual(compiled.state, JSON.parse(JSON.stringify(login.state)))
    assert.deepEqual(compiled.annotations, input.project.annotations)
    assert.deepEqual(compiled.actions[0].steps, login.actions[0]!.steps)
    assert.equal(compiled.actions[0].precondition, 'form.email')
    assert.deepEqual(compiled.actions[0].successSteps, login.actions[0]!.onSuccess)
    assert.deepEqual(compiled.actions[0].failureSteps, login.actions[0]!.onFailure)
    assert.ok(compiled.bindings.some((item: { rules: unknown[] }) => item.rules.length > 0))
    assert.deepEqual(spec.operations[0]?.contract, input.project.operations[0])
  })

  it('retains edited binding facts, disabled rules and binding-owned annotations', () => {
    const input = loginGenerationInput()
    const login = input.project.screens.find((screen) => screen.name === 'Login')!
    const email = input.project.bindings.find((binding) => binding.screenId === login.id && binding.path === 'form.email')!
    email.ruleOverrides = input.project.rules.map((rule) => ({ ruleId: rule.id, mode: 'disable' }))
    input.project.annotations = [{ id: 'bound-note', nodeId: email.nodeId, category: 'Notes', data: { content: 'Keep this field' }, customFields: [], source: 'manual', expanded: true }]
    input.edits = { fileKey: input.project.fileKey, overrides: {}, names: { [email.nodeId]: 'Primary email' }, content: { [email.nodeId]: 'Email address' }, fontSizes: {}, fills: {}, nodes: {}, roots: {} }
    const compiled = compileProjectSpec(input).screens.find((screen) => screen.id === login.id)!
    assert.equal(compiled.fields.find((field) => field.name === 'email')?.required, false)
    assert.equal(compiled.bindings?.find((binding) => binding.binding.id === email.id)?.node?.text, 'Email address')
    assert.equal(compiled.bindings?.find((binding) => binding.binding.id === email.id)?.node?.name, 'Primary email')
    assert.deepEqual(compiled.annotations, input.project.annotations)
    assert.deepEqual(compileProjectSpec({ project: input.project }).screens.find((screen) => screen.id === login.id)?.annotations, input.project.annotations)
  })

  it('keeps all call operations and query lifecycle configuration', () => {
    const input = loginGenerationInput()
    const login = input.project.screens.find((screen) => screen.name === 'Login')!
    const extra = { ...input.project.operations[0]!, id: 'follow-up' }
    input.project.operations.push(extra)
    login.actions[0]!.onSuccess.push({ type: 'call', operationId: extra.id, requestMap: [] })
    login.queries.push({ id: 'load', name: 'Load', operationId: extra.id, trigger: 'dependency', cache: 'always', requestMap: [], loadingFeature: 'default', emptyFeature: 'error', successFeature: 'default', errorFeature: 'error' })
    const spec = compileProjectSpec(input)
    const compiled = spec.screens.find((screen) => screen.id === login.id)!
    assert.equal(spec.operations.length, 2)
    assert.equal(compiled.queries[0]?.trigger, 'dependency')
    assert.equal(compiled.queries[0]?.cache, 'always')
    assert.equal(compiled.queries[0]?.errorFeature, 'error')
    assert.deepEqual(compiled.actions[0]?.successSteps, login.actions[0]!.onSuccess)
  })

  it('writes the login screen, its call, and no framework name', () => {
    const spec = compileProjectSpec(loginGenerationInput())
    const login = spec.screens.find((screen) => screen.name === 'Login')
    assert.ok(login)
    assert.equal(login?.route, '/login')
    assert.deepEqual(login?.fields.map((field) => [field.name, field.required, field.format]), [
      ['email', true, 'email'],
      ['password', true, null]
    ])
    assert.equal(login?.actions[0]?.call?.method, 'POST')
    assert.equal(login?.actions[0]?.call?.path, '/api/auth/login')
    assert.deepEqual(login?.actions[0]?.call?.requestMap, [
      { from: 'form.email', to: 'body.email' },
      { from: 'form.password', to: 'body.password' }
    ])
    assert.deepEqual(login?.actions[0]?.onSuccess, ['navigate /dashboard'])
    assert.deepEqual(login?.actions[0]?.onFailure, ['show error'])
    assert.equal(login?.frames.find((frame) => frame.role === 'error')?.name, 'Login error')
    assert.equal(login?.frames.find((frame) => frame.role === 'default')?.bounds?.width, 400)
    assert.equal(spec.operations.length, 1)
    assert.deepEqual(spec.operations[0]?.requestFields, ['email', 'password'])
    const text = JSON.stringify(spec)
    assert.equal(/\b(react|vue|angular|next)\b/i.test(text), false)
    const markdown = renderProjectSpec(spec)
    assert.match(markdown, /POST \/api\/auth\/login/)
    assert.match(markdown, /email required format email/)
    assert.match(markdown, /navigate \/dashboard/)
  })

  it('keeps an unready screen out of the spec screens', () => {
    const input = loginGenerationInput()
    const login = input.project.screens.find((screen) => screen.name === 'Login')
    assert.ok(login)
    login.route = 'login'
    const spec = compileProjectSpec(input)
    assert.equal(spec.screens.some((screen) => screen.name === 'Login'), false)
    assert.equal(spec.gaps.some((gap) => gap.name === 'Login'), true)
  })

  it('keeps the top 24 labels and the response field names', () => {
    const created = addScreen(emptyProject('file'), 'Dashboard')
    let project = updateScreen(created.project, {
      ...created.screen,
      route: '/route-01',
      frames: [{ nodeId: 'frame', role: 'default', featureName: 'default' }],
      queries: [{ id: 'query-1', name: 'GET /page', operationId: 'op-page', trigger: 'enter', requestMap: [], cache: 'reusable' }]
    })
    project = { ...project, operations: [pageOperation()] }
    project = upsertBinding(project, { id: 'bind-reports', nodeId: 'reports', screenId: created.screen.id, role: 'text', path: 'server.query-1.subheadline', tag: 'span', ruleOverrides: [] })
    project = upsertBinding(project, { id: 'bind-plain', nodeId: 'plain', screenId: created.screen.id, role: 'text', ruleOverrides: [] })
    const spec = compileProjectSpec({ project, design: dashboardDesign(), knownIds: new Set(['frame', 'reports', 'plain', 'low', 'bottom', ...Array.from({ length: 22 }, (_, index) => `label-${index}`)]) })
    const screen = spec.screens.find((item) => item.name === 'Dashboard')
    assert.ok(screen)
    assert.equal(spec.gaps.some((gap) => gap.name === 'Dashboard'), false)
    assert.equal(screen.visibleText.length, 24)
    assert.deepEqual(screen.visibleText.slice(0, 2), [
      { text: 'Dashboard', path: null },
      { text: 'Reports', path: 'server.query-1.subheadline' }
    ])
    assert.equal(screen.visibleText.some((label) => label.text === 'Bottom'), false)
    assert.equal(screen.visibleText.some((label) => label.text === 'Low'), false)
    assert.deepEqual(spec.operations[0]?.responseFields, ['headline', 'subheadline', 'nav', 'login', 'cta'])
  })
})

function pageOperation(): CatalogOperation {
  return {
    id: 'op-page',
    name: 'getPage',
    method: 'GET',
    path: '/page',
    source: 'openapi',
    parameters: [],
    successResponses: [{
      status: '200',
      schema: {
        type: 'object',
        properties: {
          headline: { type: 'string' },
          subheadline: { type: 'string' },
          nav: { type: 'array' },
          login: { type: 'object' },
          cta: { type: 'object' }
        }
      }
    }],
    errorResponses: [],
    examples: [],
    tags: [],
    availability: 'active'
  }
}

function dashboardDesign(): DesignFile {
  const children = ['dash', 'reports', 'plain', ...Array.from({ length: 22 }, (_, index) => `label-${index}`), 'low', 'bottom']
  const nodes = [
    node({ id: 'frame', name: 'Dashboard-1', type: 'FRAME', childIds: children, bounds: { x: 0, y: 0, width: 1440, height: 1851 }, fill: '#081028' }),
    node({ id: 'dash', name: 'Title', type: 'TEXT', parentId: 'frame', text: 'Dashboard', bounds: { x: 10, y: 10, width: 100, height: 20 } }),
    node({ id: 'dash-late', name: 'Title again', type: 'TEXT', parentId: 'dash', text: 'Dashboard', bounds: { x: 10, y: 40, width: 100, height: 20 } }),
    node({ id: 'reports', name: 'Reports', type: 'TEXT', parentId: 'frame', text: 'Reports', bounds: { x: 20, y: 20, width: 80, height: 20 } }),
    node({ id: 'plain', name: 'Plain', type: 'TEXT', parentId: 'frame', text: '   ', bounds: { x: 0, y: 0, width: 10, height: 10 } }),
    node({ id: 'hidden', name: 'Hidden', type: 'TEXT', parentId: 'frame', text: 'Hidden', visible: false, bounds: { x: 0, y: 1, width: 10, height: 10 } }),
    ...Array.from({ length: 22 }, (_, index) => node({ id: `label-${index}`, name: `Label ${index}`, type: 'TEXT', parentId: 'frame', text: `Label ${index}`, bounds: { x: index, y: 30 + index, width: 40, height: 16 } })),
    node({ id: 'low', name: 'Low', type: 'TEXT', parentId: 'frame', text: 'Low', bounds: { x: 0, y: 500, width: 40, height: 16 } }),
    node({ id: 'bottom', name: 'Bottom', type: 'TEXT', parentId: 'frame', text: 'Bottom', bounds: { x: 0, y: 900, width: 40, height: 16 } })
  ]
  return {
    name: 'Dashboard',
    fileKey: 'file',
    version: '1',
    pages: [{ id: 'page', name: 'Page', childIds: ['frame'] }],
    nodes: Object.fromEntries(nodes.map((item) => [item.id, item])),
    warnings: []
  }
}

function node(input: Partial<DesignNode> & Pick<DesignNode, 'id' | 'name'>): DesignNode {
  return {
    type: 'TEXT',
    parentId: null,
    childIds: [],
    bounds: null,
    renderBounds: null,
    visible: true,
    imageUrl: null,
    imageRef: null,
    text: null,
    fontSize: null,
    fontWeight: null,
    fill: null,
    cornerRadius: null,
    opacity: 1,
    ...input
  }
}

describe('compileBlueprint', () => {
  it('splits the plan files from the framework config', () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const bundle = compileBlueprint(input, 'draft')
    const files = {
      spec: JSON.parse(JSON.stringify(bundle.spec)) as { screens: unknown[] },
      config: bundle.config
    }
    assert.equal(files.config.framework, 'react')
    assert.equal(files.config.status, 'draft')
    assert.equal(JSON.stringify(files.spec).includes('react'), false)
    assert.match(bundle.plan, /1\. create-project/)
    assert.match(bundle.plan, /login-form/)
    assert.match(bundle.plan, /login-checks/)
  })
})
