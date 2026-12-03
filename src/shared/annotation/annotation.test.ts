import assert from 'node:assert/strict'
import { annotationHistory, recordAnnotationChange, redoAnnotationChange, undoAnnotationChange } from './history.ts'
import { importPortableAnnotations, portableAnnotations, stableAnnotationJson } from './portable.ts'
import { addManualOperation } from './project.ts'
import { permissionDecision, permissionDiagnostics } from './permissions.ts'
import { componentBinding, componentDiagnostics } from './components.ts'
import { describe, it } from 'node:test'
import { compileGenerationIr } from './compile.ts'
import { schemaFieldPaths, valueFieldPaths } from './schema.ts'
import { importOpenApi } from './openapi.ts'
import { loadProject } from './parse.ts'
import { importPostman } from './postman.ts'
import { addScreen, deleteOperation, emptyProject, updateScreen, upsertBinding, upsertRule, upsertStore } from './project.ts'
import { screenDiagnostics, screenIsReady } from './readiness.ts'
import { rulesForBinding } from './rules.ts'
import type { DesignFile } from '../design.ts'
import type { EditDocument } from '../edit.ts'

const fileKey = 'AbCdEf123456'

describe('response fields', () => {
  it('lists nested response fields and falls back to an example body', () => {
    assert.deepEqual(schemaFieldPaths({ type: 'object', properties: { user: { type: 'object', properties: { email: { type: 'string' } } }, orders: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' } } } } } }), ['user', 'user.email', 'orders', 'orders.id'])
    assert.deepEqual(valueFieldPaths({ user: { email: 'a@b.com' } }), ['user', 'user.email'])
  })
})

describe('annotation migration', () => {
  it('preserves component requirements and typed defaults without inventing required props from Figma', () => {
    const project = emptyProject(fileKey)
    project.components = [{ id: 'button', name: 'Button', codeName: 'Button', libraryKey: 'library', props: [{ name: 'disabled', type: 'boolean', defaultValue: false }, { name: 'label', type: 'string', required: true, requiredSource: 'manual' }], events: [], slots: [{ name: 'icon', required: false }] }]
    const binding = { id: 'binding', nodeId: 'node', screenId: 'screen', role: 'component' as const, componentId: 'button', componentProps: { label: 'Save' }, componentSlots: { icon: ['icon-node'] }, selectedRuleIds: [], ruleOverrides: [] }
    project.bindings = [binding]
    assert.deepEqual(componentBinding(project, binding)?.props, { disabled: false, label: 'Save' })
    assert.deepEqual(componentDiagnostics(project, binding, undefined, new Set(['icon-node'])), [])
    assert.ok(componentDiagnostics(project, { ...binding, componentProps: {} }).some((issue) => issue.id.includes('required-label')))
    assert.ok(componentDiagnostics(project, { ...binding, componentProps: { label: 42 } }).some((issue) => issue.id.includes('type-label')))
    project.components[0]!.props[1]!.figmaProperty = 'Label'
    const observed = { inspect: { component: { properties: [{ name: 'Label', type: 'TEXT', value: 'Observed label' }] } } } as unknown as import('../design.js').DesignNode
    assert.equal(componentBinding(project, { ...binding, componentProps: {} }, observed)?.props.label, 'Observed label')
    assert.deepEqual(componentDiagnostics(project, { ...binding, componentProps: {} }, observed), [])
    assert.equal(componentBinding(project, binding, observed)?.props.label, 'Save')
    const loaded = loadProject(JSON.parse(JSON.stringify(project)), fileKey).project
    assert.deepEqual(JSON.parse(JSON.stringify(loaded.components)), project.components)
    assert.deepEqual(loaded.bindings[0]?.componentProps, binding.componentProps)
  })

  it('persists enforcing gates, uses exact runtime claims and rejects redirect cycles', () => {
    const created = addScreen(emptyProject(fileKey), 'Admin')
    const project = updateScreen(created.project, { ...created.screen, route: '/admin', frames: [{ nodeId: 'frame', role: 'default', featureName: 'default' }] })
    project.roles = [{ id: 'role-admin', name: 'Admin', description: '', idmClaim: 'App.Admin' }]
    project.stores = [{ id: 'session', name: 'Session', fields: [{ name: 'roles', type: 'string[]' }] }]
    project.roleSource = { storeId: 'session', field: 'roles' }
    const gate = { id: 'gate', nodeId: 'frame', screenId: created.screen.id, scope: 'screen' as const, behavior: 'hide' as const, requiredRoleIds: ['role-admin'] }
    project.permissionGates = [gate]
    assert.deepEqual(permissionDiagnostics(project, gate), [])
    assert.deepEqual(permissionDecision(project, gate, ['App.Admin']), { allowed: true, behavior: 'allow' })
    assert.equal(permissionDecision(project, gate, ['app.admin']).allowed, false)
    assert.equal(permissionDecision(project, gate, null).allowed, false)
    assert.deepEqual(loadProject(JSON.parse(JSON.stringify(project)), fileKey).project.permissionGates, [gate])
    const cyclic = { ...gate, behavior: 'redirect' as const, redirectScreenId: created.screen.id }
    project.permissionGates = [cyclic]
    assert.ok(permissionDiagnostics(project, cyclic).some((diagnostic) => diagnostic.id.endsWith('cycle')))
  })

  it('exports deterministic native packages, redacts example credentials and requires safe same-file imports', () => {
    let project = addManualOperation(emptyProject(fileKey), { examples: [{ name: 'Example', requestBody: { password: 'private', username: 'Ada' }, headers: { Authorization: 'private', 'Content-Type': 'application/json' } }] })
    project = { ...project, revision: 12 }
    const exported = portableAnnotations(project)
    assert.equal(exported.project.operations[0]?.examples[0]?.headers?.Authorization, '[redacted]')
    assert.deepEqual(exported.project.operations[0]?.examples[0]?.requestBody, { password: '[redacted]', username: 'Ada' })
    assert.equal(project.operations[0]?.examples[0]?.headers?.Authorization, 'private')
    assert.equal(stableAnnotationJson(exported), stableAnnotationJson({ project: exported.project, formatVersion: 1, kind: exported.kind }))
    assert.equal(importPortableAnnotations(exported, { ...project, revision: 27 }).project.revision, 27)
    assert.throws(() => importPortableAnnotations(exported, emptyProject('other-file')), /different Figma file/)
    assert.throws(() => importPortableAnnotations(project, project), /app-native/)
    const invalid = { ...exported, project: { ...exported.project, schemaVersion: 99 } }
    assert.throws(() => importPortableAnnotations(invalid, project), /invalid/)
    const incomplete = { ...exported, project: { ...exported.project, screens: undefined } }
    assert.throws(() => importPortableAnnotations(incomplete, project), /incomplete/)
    const nested = structuredClone(exported)
    nested.project.screens = [{ id: 'screen', name: 'Screen', route: '/', frames: [{ nodeId: 'frame', role: 'unknown', featureName: 'default' }], state: { form: [], server: [], ui: [], computed: [], storeRefs: [] }, queries: [], actions: [], ruleOverrides: [] }] as unknown as typeof project.screens
    assert.throws(() => importPortableAnnotations(nested, project), /discard data/)
  })

  it('undoes content without rewinding revisions and isolates history across files', () => {
    const project = emptyProject(fileKey)
    let history = recordAnnotationChange(annotationHistory(project), { ...project, revision: 1, documents: [{ id: 'doc', name: 'Brief', text: 'First' }] })
    history = recordAnnotationChange(history, { ...history.present, revision: 2 })
    assert.equal(history.past.length, 1)
    history = undoAnnotationChange(history, 7)
    assert.equal(history.present.documents.length, 0)
    assert.equal(history.present.revision, 7)
    history = redoAnnotationChange(history, 8)
    assert.equal(history.present.documents[0]?.text, 'First')
    assert.equal(history.present.revision, 8)
    history = undoAnnotationChange(history, 9)
    history = recordAnnotationChange(history, { ...history.present, documents: [{ id: 'new', name: 'Other', text: 'Replacement' }] })
    assert.equal(history.future.length, 0)
    history = recordAnnotationChange(history, emptyProject('other-file'))
    assert.equal(history.past.length, 0)
    assert.equal(history.present.fileKey, 'other-file')
  })

  it('preserves owned overlay metadata and rejects duplicate owners and cyclic parents', () => {
    const first = addScreen(emptyProject(fileKey), 'Search')
    const screen = { ...first.screen, route: '/search', frames: [
      { nodeId: 'frame', role: 'default' as const, featureName: 'default' },
      { nodeId: 'dialog', role: 'modal' as const, featureName: 'detail', renderMode: 'modal' as const, parentFeature: 'default' }
    ] }
    const project = updateScreen(first.project, screen)
    const loaded = loadProject(JSON.parse(JSON.stringify(project)), fileKey)
    assert.deepEqual(loaded.project.screens[0]?.frames, screen.frames)
    assert.equal(screenIsReady(loaded.project, screen.id), true)
    assert.equal(screenIsReady(updateScreen(project, { ...screen, frames: [] }), screen.id), false)
    const malformed = JSON.parse(JSON.stringify(project))
    malformed.screens[0].frames[1].renderMode = 'unknown-renderer'
    assert.equal(loadProject(malformed, fileKey).corrupt, true)
    const second = addScreen(project, 'Other')
    const duplicate = updateScreen(second.project, { ...second.screen, route: '/other', frames: [screen.frames[0]!] })
    assert.equal(screenIsReady(duplicate, screen.id), false)
    const cyclic = updateScreen(project, { ...screen, frames: screen.frames.map((frame) => ({ ...frame, parentFeature: frame.featureName === 'default' ? 'detail' : 'default' })) })
    assert.ok(screenDiagnostics(cyclic, screen.id).some((diagnostic) => diagnostic.id.startsWith('frame-parent-')))
  })

  it('upgrades v2 projects without changing existing content or revisions', () => {
    const project = upsertRule(emptyProject(fileKey), {
      id: 'rule-required', title: 'Required', description: '', category: 'validation',
      selector: { kind: 'role', role: 'input' }, effect: { kind: 'validation', required: true, maxLength: 80 },
      severity: 'error', source: 'manual'
    })
    project.revision = 7
    project.documents = [{ id: 'doc-1', name: 'Requirements', text: 'Keep this requirement.' }]
    const legacy = { ...project, schemaVersion: 2 }
    const loaded = loadProject(JSON.parse(JSON.stringify(legacy)), fileKey)
    assert.equal(loaded.corrupt, false)
    assert.equal(loaded.project.schemaVersion, 3)
    assert.equal(loaded.project.revision, 7)
    assert.deepEqual(JSON.parse(JSON.stringify(loaded.project.rules)), project.rules)
    assert.deepEqual(loaded.project.documents, project.documents)
    assert.deepEqual(loaded.project.annotations, [])
  })

  it('round-trips multiple typed entries on one node without deduplicating by node or category', () => {
    const annotations = [
      { id: 'note-1', nodeId: '2:2', category: 'Notes', data: { content: 'First **note**.' }, customFields: [{ key: 'Owner', value: 'Design' }], source: 'manual', expanded: false },
      { id: 'note-2', nodeId: '2:2', category: 'Notes', data: { content: 'Second note.' }, customFields: [], source: 'manual', expanded: true },
      { id: 'a11y-1', nodeId: '2:2', category: 'Accessibility', data: { accessibleName: 'Continue to payment', role: 'button' }, customFields: [], source: 'manual', expanded: true }
    ]
    const loaded = loadProject({ ...emptyProject(fileKey), schemaVersion: 3, annotations }, fileKey)
    assert.equal(loaded.corrupt, false)
    assert.deepEqual(loaded.project.annotations, annotations)
    const reopened = loadProject(JSON.parse(JSON.stringify(loaded.project)), fileKey)
    assert.deepEqual(reopened.project.annotations, annotations)
    assert.deepEqual(reopened.warnings, [])
  })

  it('rejects future schema versions instead of treating them as empty current projects', () => {
    const loaded = loadProject({ ...emptyProject(fileKey), schemaVersion: 999 }, fileKey)
    assert.equal(loaded.corrupt, true)
  })

  it('turns a v1 spec into operations, a screen, a binding, and a rule', () => {
    const loaded = loadProject(
      {
        fileKey,
        apis: [{ id: 'api-1', name: 'Profile', method: 'GET', url: '/profile', requestFields: [], responseFields: [{ name: 'email', type: 'string' }] }],
        annotations: [
          {
            nodeId: '2:2',
            apiId: 'api-1',
            mapping: { direction: 'response', fieldPath: 'email', target: 'text' },
            validation: { presets: ['required', 'email'], expression: null },
            condition: null,
            computed: null,
            flow: [{ type: 'navigate', screenNodeId: '9:1' }],
            expression: null,
            assetWarning: 'Rendered without a font.'
          }
        ]
      },
      fileKey
    )
    assert.equal(loaded.corrupt, false)
    assert.equal(loaded.project.schemaVersion, 3)
    assert.equal(loaded.project.operations[0]?.name, 'Profile')
    assert.equal(loaded.project.operations[0]?.successResponses[0]?.schema?.properties?.email?.type, 'string')
    assert.equal(loaded.project.bindings[0]?.path, 'response.email')
    assert.equal(loaded.project.bindings[0]?.role, 'button')
    assert.equal(loaded.project.bindings[0]?.tag, 'button')
    assert.match(loaded.warnings.join(' '), /markup email was replaced with button/)
    assert.equal(loaded.project.rules[0]?.effect.kind, 'validation')
    assert.ok(loaded.project.screens.some((screen) => screen.frames.some((frame) => frame.nodeId === '9:1')))
    assert.match(loaded.warnings.join(' '), /Asset export note/)
  })

  it('keeps a recoverable v2 record when one binding is incomplete', () => {
    const loaded = loadProject(
      {
        schemaVersion: 2,
        fileKey,
        revision: 3,
        operations: [{ id: 'op-1', name: 'Orders', method: 'POST', path: '/orders', source: 'manual', parameters: [], successResponses: [], errorResponses: [], examples: [], tags: [], availability: 'active' }],
        bindings: [{ id: '', nodeId: '1:1' }, { id: 'bind-1', nodeId: '2:2', screenId: 'screen-1', role: 'text', path: 'response.id', ruleOverrides: [] }],
        screens: [],
        rules: [],
        stores: [],
        sources: [],
        authProfiles: [],
        tags: [],
        components: [],
        migrationWarnings: []
      },
      fileKey
    )
    assert.equal(loaded.corrupt, false)
    assert.equal(loaded.project.revision, 3)
    assert.equal(loaded.project.bindings.length, 1)
    assert.ok(loaded.warnings.length > 0)
  })

  it('replaces a stored tag that is not markup for the layer kind', () => {
    const loaded = loadProject(
      {
        schemaVersion: 2,
        fileKey,
        revision: 1,
        operations: [],
        bindings: [{ id: 'bind-1', nodeId: '2:2', screenId: 'screen-1', role: 'input', tag: 'email', ruleOverrides: [] }],
        screens: [],
        rules: [],
        stores: [],
        sources: [],
        authProfiles: [],
        tags: [],
        components: [],
        migrationWarnings: []
      },
      fileKey
    )
    assert.equal(loaded.project.bindings[0]?.tag, 'input')
    assert.match(loaded.project.migrationWarnings.join(' '), /replaced with input/)
  })

  it('rejects a document for another file', () => {
    assert.equal(loadProject({ schemaVersion: 2, fileKey: 'other' }, fileKey).corrupt, true)
  })

  it('keeps named project documents and skips an incomplete one', () => {
    const loaded = loadProject(
      {
        schemaVersion: 2,
        fileKey,
        documents: [
          { id: 'doc-1', name: 'login.md', text: 'Email maps to email.' },
          { id: '', name: 'bad', text: 'x' }
        ]
      },
      fileKey
    )
    assert.equal(loaded.corrupt, false)
    assert.equal(loaded.project.documents.length, 1)
    assert.equal(loaded.project.documents[0]?.name, 'login.md')
    assert.equal(loaded.project.documents[0]?.text, 'Email maps to email.')
    assert.ok(loaded.warnings.some((warning) => warning.includes('document')))
  })
})

describe('api catalog', () => {
  it('imports OpenAPI fields and lets Postman enrich the same operation without storing the token', () => {
    const openapi = {
      openapi: '3.0.3',
      info: { title: 'Shop', version: '1' },
      paths: {
        '/orders': {
          post: {
            operationId: 'placeOrder',
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['email'],
                    properties: {
                      email: { type: 'string', format: 'email' },
                      items: { type: 'array', items: { $ref: '#/components/schemas/Item' } }
                    }
                  }
                }
              }
            },
            responses: { '201': { description: 'Created', content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } } } }
          }
        }
      },
      components: {
        schemas: {
          Item: { type: 'object', properties: { sku: { type: 'string' } } },
          Order: { type: 'object', properties: { id: { type: 'string' } } }
        },
        securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } }
      },
      security: [{ bearerAuth: [] }]
    }
    const imported = importOpenApi(emptyProject(fileKey), openapi, '2026-11-26T00:00:00.000Z')
    const operation = imported.project.operations[0]
    assert.equal(operation?.operationId, 'placeOrder')
    assert.equal(operation?.requestBody?.properties?.items?.items?.properties?.sku?.type, 'string')
    assert.equal(operation?.authProfileId, 'auth-bearerAuth')
    assert.equal(imported.report.changes[0]?.status, 'added')

    const again = importOpenApi(imported.project, openapi, '2026-11-26T00:00:00.000Z')
    assert.equal(again.project.operations.length, 1)
    assert.equal(again.report.changes[0]?.status, 'unchanged')

    const postman = importPostman(imported.project, {
      info: { name: 'Shop', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
      item: [
        {
          name: 'Place',
          request: {
            method: 'POST',
            url: '{{base}}/orders',
            auth: { type: 'bearer', bearer: [{ key: 'token', value: 'super-secret' }] },
            header: [{ key: 'Authorization', value: 'Bearer super-secret' }],
            body: { mode: 'raw', raw: '{"email":"a@b.com","items":[{"sku":"A"}]}' }
          }
        },
        { name: 'Missing', request: { method: 'GET', url: 'https://example.com/unknown' } }
      ]
    })
    const example = postman.project.operations[0]?.examples[0]
    assert.deepEqual(example?.requestBody, { email: 'a@b.com', items: [{ sku: 'A' }] })
    assert.equal(example?.headers?.Authorization, '{{redacted}}')
    assert.equal(JSON.stringify(postman.project).includes('super-secret'), false)
    assert.ok(postman.report.changes.some((change) => change.status === 'unmatched'))
  })

  it('refuses Swagger 2 and blocks deletion of a used operation', () => {
    assert.throws(() => importOpenApi(emptyProject(fileKey), { swagger: '2.0', paths: {} }), /OpenAPI 3/)
    let project = emptyProject(fileKey)
    project = {
      ...project,
      operations: [{ id: 'op-1', name: 'Orders', method: 'POST', path: '/orders', source: 'manual', parameters: [], successResponses: [], errorResponses: [], examples: [], tags: [], availability: 'active' }]
    }
    const created = addScreen(project, 'Checkout')
    project = updateScreen(created.project, {
      ...created.screen,
      queries: [{ id: 'query-1', name: 'Load', operationId: 'op-1', trigger: 'enter', requestMap: [], cache: 'reusable' }]
    })
    const removed = deleteOperation(project, 'op-1')
    assert.match(removed.error ?? '', /used/)
    assert.equal(removed.project.operations.length, 1)
  })
})

describe('rules, screens, and generation context', () => {
  it('inherits a project rule, allows a binding to turn it off, and compiles one ready screen', () => {
    let project = emptyProject(fileKey)
    project = upsertRule(project, {
      id: 'rule-email',
      title: 'Email is required',
      description: '',
      category: 'validation',
      selector: { kind: 'tag', tag: 'email' },
      effect: { kind: 'validation', required: true, format: 'email' },
      severity: 'error',
      source: 'manual'
    })
    project = upsertStore(project, { id: 'store-session', name: 'session', fields: [{ name: 'userId', type: 'string' }] })
    const created = addScreen(project, 'Checkout')
    const screen = {
      ...created.screen,
      route: '/checkout',
      frames: [{ nodeId: '2:1', role: 'default' as const, featureName: 'default' }],
      state: { ...created.screen.state, form: [{ id: 'field-email', name: 'email', type: 'string', tag: 'email' }] },
      actions: [
        {
          id: 'action-1',
          name: 'Place order',
          steps: [{ type: 'call' as const, operationId: 'op-1', requestMap: [{ from: 'form.email', to: 'body.email' }] }],
          onSuccess: [{ type: 'feature' as const, featureName: 'default' }],
          onFailure: []
        }
      ]
    }
    project = {
      ...updateScreen(created.project, screen),
      operations: [
        {
          id: 'op-1',
          name: 'placeOrder',
          method: 'POST',
          path: '/orders',
          source: 'manual',
          parameters: [],
          requestBody: { type: 'object', properties: { email: { type: 'string', format: 'email' } }, required: ['email'] },
          successResponses: [],
          errorResponses: [],
          examples: [],
          tags: [],
          availability: 'active'
        }
      ]
    }
    project = upsertBinding(project, { id: 'bind-1', nodeId: '2:2', screenId: screen.id, role: 'input', path: 'form.email', tag: 'email', ruleOverrides: [] })
    const inherited = rulesForBinding(project, project.bindings[0]!)
    assert.equal(inherited[0]?.status, 'inherit')
    assert.equal(inherited[0]?.effect.kind, 'validation')
    project = upsertBinding(project, { ...project.bindings[0]!, ruleOverrides: [{ ruleId: 'rule-email', mode: 'disable' }] })
    assert.equal(rulesForBinding(project, project.bindings[0]!)[0]?.status, 'disable')
    project = upsertBinding(project, { ...project.bindings[0]!, ruleOverrides: [] })
    const known = new Set(['2:1', '2:2'])
    assert.equal(screenIsReady(project, screen.id, known), true)

    const design = {
      name: 'Shop',
      fileKey,
      version: '1',
      pages: [{ id: '1:1', name: 'Page', childIds: ['2:1'] }],
      nodes: {
        '2:2': { id: '2:2', name: 'Email', type: 'TEXT', parentId: '2:1', childIds: [], bounds: null, renderBounds: null, visible: true, imageUrl: null, imageRef: null, text: 'Email', fontSize: 14, fontWeight: 400, fill: null, cornerRadius: null, opacity: 1 }
      },
      warnings: []
    } satisfies DesignFile
    const edits = {
      fileKey,
      overrides: {},
      names: { '2:2': 'Customer email' },
      content: { '2:2': 'ada@example.com' },
      fontSizes: {},
      fills: {},
      nodes: {},
      roots: {}
    } satisfies EditDocument
    const ir = compileGenerationIr({ project, design, edits, knownIds: known })
    assert.equal(ir.schemaVersion, 1)
    assert.equal(ir.screens[0]?.ready, true)
    assert.equal(ir.screens[0]?.route, '/checkout')
    assert.equal(ir.screens[0]?.bindings[0]?.node?.name, 'Customer email')
    assert.equal(ir.screens[0]?.bindings[0]?.node?.text, 'ada@example.com')
    assert.equal(ir.screens[0]?.bindings[0]?.rules[0]?.status, 'inherit')
  })

  it('reports a missing payload field and an unbound input', () => {
    const created = addScreen(emptyProject(fileKey), 'Checkout')
    let project = updateScreen(created.project, {
      ...created.screen,
      route: '/checkout',
      frames: [{ nodeId: '2:1', role: 'default', featureName: 'default' }],
      actions: [{ id: 'action-1', name: 'Save', steps: [{ type: 'call', operationId: 'op-1', requestMap: [{ from: 'form.missing', to: 'body.missing' }] }], onSuccess: [], onFailure: [] }]
    })
    project = {
      ...project,
      operations: [{ id: 'op-1', name: 'Save', method: 'POST', path: '/checkout', source: 'manual', parameters: [], requestBody: { type: 'object', properties: { email: { type: 'string' } } }, successResponses: [], errorResponses: [], examples: [], tags: [], availability: 'active' }]
    }
    project = upsertBinding(project, { id: 'bind-1', nodeId: '2:2', screenId: created.screen.id, role: 'input', ruleOverrides: [] })
    assert.equal(screenIsReady(project, created.screen.id, new Set(['2:1', '2:2'])), false)
  })

  it('requires a slash route, a query-backed response, one button result, and warns when a form has no submit', () => {
    const created = addScreen(emptyProject(fileKey), 'Login')
    let project = updateScreen(created.project, {
      ...created.screen,
      route: 'login',
      frames: [{ nodeId: '2:1', role: 'default', featureName: 'default' }]
    })
    assert.equal(screenIsReady(project, created.screen.id, new Set(['2:1'])), false)

    project = updateScreen(project, { ...project.screens[0]!, route: '/login' })
    project = {
      ...project,
      operations: [{ id: 'op-1', name: 'Profile', method: 'GET', path: '/profile', source: 'manual', parameters: [], successResponses: [], errorResponses: [], examples: [], tags: [], availability: 'active' }]
    }
    project = updateScreen(project, {
      ...project.screens[0]!,
      queries: [{ id: 'query-1', name: 'GET /profile', operationId: 'op-1', trigger: 'enter', requestMap: [], cache: 'reusable' }]
    })
    project = upsertBinding(project, { id: 'bind-text', nodeId: '2:2', screenId: created.screen.id, role: 'text', path: 'server.query-1.user.email', tag: 'span', ruleOverrides: [] })
    assert.equal(screenIsReady(project, created.screen.id, new Set(['2:1', '2:2'])), true)

    project = upsertBinding(project, { id: 'bind-text', nodeId: '2:2', screenId: created.screen.id, role: 'text', path: 'response.email', tag: 'span', ruleOverrides: [] })
    const unmapped = screenDiagnostics(project, created.screen.id, new Set(['2:1', '2:2'])).find((item) => item.id === 'path-bind-text')
    assert.equal(unmapped?.severity, 'warning')
    assert.equal(screenIsReady(project, created.screen.id, new Set(['2:1', '2:2'])), true)

    project = updateScreen(project, {
      ...project.screens[0]!,
      actions: [{ id: 'action-1', name: 'click', steps: [{ type: 'call', operationId: 'op-1', requestMap: [] }], onSuccess: [], onFailure: [] }]
    })
    project = upsertBinding(project, { id: 'bind-button', nodeId: '2:3', screenId: created.screen.id, role: 'button', event: 'click', actionId: 'action-1', tag: 'button', ruleOverrides: [] })
    project = upsertBinding(project, { id: 'bind-text', nodeId: '2:2', screenId: created.screen.id, role: 'text', path: 'server.query-1.user.email', tag: 'span', ruleOverrides: [] })
    assert.equal(screenIsReady(project, created.screen.id, new Set(['2:1', '2:2', '2:3'])), true)

    project = updateScreen(project, {
      ...project.screens[0]!,
      actions: [{ id: 'action-1', name: 'click', steps: [{ type: 'call', operationId: 'op-1', requestMap: [] }], onSuccess: [{ type: 'navigate', screenId: 'missing' }], onFailure: [] }]
    })
    assert.equal(screenIsReady(project, created.screen.id, new Set(['2:1', '2:2', '2:3'])), false)

    project = updateScreen(project, {
      ...project.screens[0]!,
      actions: [{ id: 'action-1', name: 'click', steps: [{ type: 'call', operationId: 'op-1', requestMap: [] }], onSuccess: [], onFailure: [] }]
    })
    project = upsertBinding(project, { id: 'bind-form', nodeId: '2:1', screenId: created.screen.id, role: 'form', tag: 'form', ruleOverrides: [] })
    const parents = new Map<string, string | null>([['2:2', '2:1'], ['2:3', '2:1']])
    const warned = screenDiagnostics(project, created.screen.id, new Set(['2:1', '2:2', '2:3']), parents)
    assert.equal(warned.some((item) => item.id === 'form-submit-bind-form'), false)
    project = upsertBinding(project, { id: 'bind-button', nodeId: '2:4', screenId: created.screen.id, role: 'button', event: 'click', actionId: 'action-1', tag: 'button', ruleOverrides: [] })
    const outside = new Map<string, string | null>([['2:4', '9:9']])
    const missingSubmit = screenDiagnostics(project, created.screen.id, new Set(['2:1', '2:4']), outside)
    assert.equal(missingSubmit.some((item) => item.severity === 'warning' && item.id === 'form-submit-bind-form'), true)
    assert.equal(screenIsReady(project, created.screen.id, new Set(['2:1', '2:4']), outside), true)
  })
})
