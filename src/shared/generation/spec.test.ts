import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { addScreen, emptyProject, updateScreen, upsertBinding } from '../annotation/project.ts'
import type { CatalogOperation } from '../annotation/types.ts'
import type { DesignFile, DesignNode } from '../design.ts'
import { compileBlueprint } from './blueprint.ts'
import { loginGenerationInput } from './login-fixture.ts'
import { compileProjectSpec, renderProjectSpec } from './spec.ts'

describe('compileProjectSpec', () => {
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
