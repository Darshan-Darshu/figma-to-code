import { compilePlan } from '../annotation/agent/compile.js'
import type { GroundHit } from '../annotation/agent/ground.js'
import type { Intent } from '../annotation/agent/intent.js'
import { emptyProject, emptyScreenState } from '../annotation/project.js'
import type { CatalogOperation, CodeScreen } from '../annotation/types.js'
import type { DesignFile, DesignNode } from '../design.js'
import type { CompileInput } from './types.js'

export function loginGenerationInput(): CompileInput {
  const operation = loginOperation()
  const compiled = compilePlan({
    project: loginProject(operation),
    screenId: 'screen-login',
    scopeRootId: '2:1',
    intent: loginIntent(),
    hits: loginHits(loginIntent())
  })
  return { project: compiled.project, design: loginDesign(), knownIds: loginKnownIds() }
}

export function loginKnownIds(): Set<string> {
  return new Set(['2:1', '2:2', '2:3', '2:4', '2:9', '3:1'])
}

function loginProject(operation: CatalogOperation) {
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
  project.operations.push(operation)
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
    const placedIndex = index > 3 ? index - 1 : index
    const pair = placed[placedIndex]
    if (!pair) return []
    const [nodeId, nodeName] = pair
    return [{ key: `${mention.kind}:${index}`, mention, status: 'ready' as const, nodeId, nodeName }]
  })
}

function loginOperation(): CatalogOperation {
  return {
    id: 'op-login',
    name: 'Login',
    method: 'POST',
    path: '/api/auth/login',
    source: 'openapi',
    parameters: [],
    requestBody: {
      type: 'object',
      properties: { email: { type: 'string' }, password: { type: 'string' } },
      required: ['email', 'password']
    },
    successResponses: [{ status: '200' }],
    errorResponses: [{ status: '401' }],
    examples: [],
    tags: [],
    availability: 'active'
  }
}

function loginDesign(): DesignFile {
  const nodes = [
    layer({ id: '2:1', name: 'Login', type: 'FRAME', parentId: '0:1', childIds: ['2:2', '2:3', '2:4'], bounds: { x: 0, y: 0, width: 400, height: 640 }, fill: '#ffffff' }),
    layer({ id: '2:2', name: 'Email', type: 'RECTANGLE', parentId: '2:1', text: 'Email', fontSize: 16, bounds: { x: 24, y: 120, width: 352, height: 44 } }),
    layer({ id: '2:3', name: 'Password', type: 'RECTANGLE', parentId: '2:1', text: 'Password', fontSize: 16, bounds: { x: 24, y: 180, width: 352, height: 44 } }),
    layer({ id: '2:4', name: 'Login', type: 'INSTANCE', parentId: '2:1', text: 'Login', bounds: { x: 24, y: 250, width: 352, height: 48 } }),
    layer({ id: '2:9', name: 'Login error', type: 'FRAME', parentId: '0:1', text: 'Invalid email or password', bounds: { x: 420, y: 0, width: 400, height: 640 }, fill: '#fff1f0' }),
    layer({ id: '3:1', name: 'Dashboard', type: 'FRAME', parentId: '0:1', bounds: { x: 840, y: 0, width: 800, height: 640 } })
  ]
  return {
    name: 'Login',
    fileKey: 'file',
    version: '1',
    pages: [{ id: '0:1', name: 'Page', childIds: ['2:1', '2:9', '3:1'] }],
    nodes: Object.fromEntries(nodes.map((node) => [node.id, node])),
    warnings: []
  }
}

function layer(input: Partial<DesignNode> & Pick<DesignNode, 'id' | 'name'>): DesignNode {
  return {
    type: 'FRAME',
    parentId: null,
    childIds: [],
    bounds: { x: 0, y: 0, width: 20, height: 20 },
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
