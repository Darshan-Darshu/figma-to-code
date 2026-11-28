import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { DesignFile, DesignNode } from '../../design.ts'
import { emptyProject, emptyScreenState } from '../project.ts'
import type { CodeScreen } from '../types.ts'
import { compilePlan } from './compile.ts'
import { groundMentions, type GroundHit } from './ground.ts'
import type { Intent, Mention } from './intent.ts'

describe('groundMentions', () => {
  const file = loginFile()

  it('binds the in-form Login button and hands Email to Rectangle 124', () => {
    const hits = groundMentions({
      file,
      pageId: '0:1',
      screenFrames: [{ nodeId: '2:1', role: 'default', featureName: 'default' }],
      selectionId: null,
      mentions: [
        { kind: 'field', label: 'Email' },
        { kind: 'control', label: 'Login', event: 'click' }
      ]
    })
    assert.equal(readyId(hits, 'field'), '2:4')
    assert.equal(readyId(hits, 'control'), '2:8')
  })

  it('uses the sibling label when the control is Rectangle 124', () => {
    const hits = groundMentions({
      file,
      pageId: '0:1',
      screenFrames: [{ nodeId: '2:1', role: 'default', featureName: 'default' }],
      selectionId: null,
      mentions: [{ kind: 'field', label: 'Email' }]
    })
    const hit = hits[0]
    assert.equal(hit?.status, 'ready')
    if (hit?.status === 'ready') assert.equal(hit.nodeName.includes('Rectangle 124'), true)
  })

  it('marks Login outside an Email-only selection', () => {
    const hits = groundMentions({
      file,
      pageId: '0:1',
      screenFrames: [{ nodeId: '2:1', role: 'default', featureName: 'default' }],
      selectionId: '2:2',
      mentions: [
        { kind: 'field', label: 'Email' },
        { kind: 'control', label: 'Login', event: 'click' }
      ]
    })
    assert.equal(readyId(hits, 'field'), '2:4')
    const login = hits.find((hit) => hit.mention.kind === 'control')
    assert.equal(login?.status, 'outside')
    if (login?.status === 'outside') assert.equal(login.nodeId, '2:8')
  })

  it('keeps Login error as a feature role on the same screen', () => {
    const mentions: Mention[] = [{ kind: 'feature', role: 'error', when: 'failure' }]
    const hits = groundMentions({
      file,
      pageId: '0:1',
      screenFrames: [{ nodeId: '2:1', role: 'default', featureName: 'default' }],
      selectionId: null,
      mentions
    })
    const hit = hits[0]
    assert.equal(hit?.status, 'ready')
    if (hit?.status !== 'ready') return
    assert.equal(hit.nodeId, '2:9')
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
    const compiled = compilePlan({
      project,
      screenId: 'screen-login',
      scopeRootId: '2:1',
      intent: { mentions } satisfies Intent,
      hits
    })
    const login = compiled.project.screens.find((item) => item.id === 'screen-login')
    assert.equal(compiled.project.screens.length, 1)
    assert.ok(login?.frames.some((frame) => frame.nodeId === '2:9' && frame.role === 'error' && frame.featureName === 'error'))
  })

  it('binds the button instance instead of the inner Button Text layer', () => {
    const hits = groundMentions({
      file: buttonFile(),
      pageId: '0:1',
      screenFrames: [{ nodeId: '4:1', role: 'default', featureName: 'default' }],
      selectionId: null,
      mentions: [{ kind: 'control', label: 'Create report', event: 'click' }]
    })
    const hit = hits[0]
    assert.equal(hit?.status, 'ambiguous')
    if (hit?.status !== 'ambiguous') return
    assert.deepEqual(hit.candidates.map((item) => item.nodeId), ['4:8', '4:9'])
    assert.equal(hit.candidates.some((item) => item.nodeName.includes('Button Text')), false)
    assert.equal(new Set(hit.candidates.map((item) => item.nodeName)).size, 2)
  })

  it('grounds a route to the named frame', () => {
    const hits = groundMentions({
      file,
      pageId: '0:1',
      screenFrames: [{ nodeId: '2:1', role: 'default', featureName: 'default' }],
      selectionId: null,
      mentions: [{ kind: 'route', label: 'Dashboard', controlLabel: 'Settings' }]
    })
    assert.equal(readyId(hits, 'route'), '3:1')
  })

  it('asks for a frame when a screen change matches nothing', () => {
    const hits = groundMentions({
      file,
      pageId: '0:1',
      screenFrames: [{ nodeId: '2:1', role: 'default', featureName: 'default' }],
      selectionId: null,
      mentions: [{ kind: 'state', label: 'Orders', controlLabel: 'Orders' }]
    })
    const hit = hits[0]
    assert.equal(hit?.status, 'ambiguous')
    if (hit?.status !== 'ambiguous') return
    assert.deepEqual(hit.candidates.map((item) => item.nodeId), ['2:1', '2:9', '3:1'])
  })

  it('ignores a matching control on another page', () => {
    const file = loginFile()
    file.pages.push({ id: '9:9', name: 'Design', childIds: ['9:1'] })
    file.nodes['9:1'] = layer({ id: '9:1', name: 'Login', type: 'FRAME', parentId: '9:9', childIds: ['9:2'] })
    file.nodes['9:2'] = layer({ id: '9:2', name: 'Login', type: 'TEXT', parentId: '9:1', text: 'Login' })
    const hits = groundMentions({
      file,
      pageId: '0:1',
      screenFrames: [
        { nodeId: '2:1', role: 'default', featureName: 'default' },
        { nodeId: '9:1', role: 'default', featureName: 'default' }
      ],
      selectionId: null,
      mentions: [{ kind: 'control', label: 'Login', event: 'click' }]
    })
    assert.equal(readyId(hits, 'control'), '2:8')
  })
})

function readyId(hits: GroundHit[], kind: GroundHit['mention']['kind']): string | null {
  const hit = hits.find((item) => item.mention.kind === kind)
  return hit?.status === 'ready' ? hit.nodeId : null
}

function buttonFile(): DesignFile {
  const nodes = [
    layer({ id: '4:1', name: 'Dashboard', type: 'FRAME', parentId: '0:1', childIds: ['4:2', '4:3'] }),
    layer({ id: '4:2', name: 'Page Top', type: 'GROUP', parentId: '4:1', childIds: ['4:8'] }),
    layer({ id: '4:3', name: 'Reports', type: 'GROUP', parentId: '4:1', childIds: ['4:9'] }),
    layer({ id: '4:8', name: 'Master Primary Button', type: 'INSTANCE', parentId: '4:2', childIds: ['4:10', '4:11', '4:12'] }),
    layer({ id: '4:10', name: 'Line Rounded/Search', type: 'INSTANCE', parentId: '4:8' }),
    layer({ id: '4:11', name: 'Button Text', type: 'TEXT', parentId: '4:8', text: 'Create report' }),
    layer({ id: '4:12', name: 'Line Rounded/Arrow Right', type: 'INSTANCE', parentId: '4:8' }),
    layer({ id: '4:9', name: 'Master Primary Button', type: 'INSTANCE', parentId: '4:3', childIds: ['4:13', '4:14', '4:15'] }),
    layer({ id: '4:13', name: 'Line Rounded/Search', type: 'INSTANCE', parentId: '4:9' }),
    layer({ id: '4:14', name: 'Button Text', type: 'TEXT', parentId: '4:9', text: 'Create report' }),
    layer({ id: '4:15', name: 'Line Rounded/Arrow Right', type: 'INSTANCE', parentId: '4:9' })
  ]
  return {
    name: 'File',
    fileKey: 'file',
    version: '1',
    pages: [{ id: '0:1', name: 'Page', childIds: ['4:1'] }],
    nodes: Object.fromEntries(nodes.map((node) => [node.id, node])),
    warnings: []
  }
}

function loginFile(): DesignFile {
  const nodes = [
    layer({ id: '2:1', name: 'Login', type: 'FRAME', parentId: '0:1', childIds: ['2:2', '2:5', '2:8'], bounds: { x: 0, y: 0, width: 400, height: 600 } }),
    layer({ id: '2:2', name: 'Email field', type: 'GROUP', parentId: '2:1', childIds: ['2:3', '2:4'] }),
    layer({ id: '2:3', name: 'Email', type: 'TEXT', parentId: '2:2', text: 'Email' }),
    layer({ id: '2:4', name: 'Rectangle 124', type: 'RECTANGLE', parentId: '2:2' }),
    layer({ id: '2:5', name: 'Password field', type: 'GROUP', parentId: '2:1', childIds: ['2:6', '2:7'] }),
    layer({ id: '2:6', name: 'Password', type: 'TEXT', parentId: '2:5', text: 'Password' }),
    layer({ id: '2:7', name: 'Rectangle 125', type: 'RECTANGLE', parentId: '2:5' }),
    layer({ id: '2:8', name: 'Button', type: 'INSTANCE', parentId: '2:1', childIds: ['2:10'] }),
    layer({ id: '2:10', name: 'Login', type: 'TEXT', parentId: '2:8', text: 'Login' }),
    layer({ id: '2:9', name: 'Login error', type: 'FRAME', parentId: '0:1', childIds: ['2:11'] }),
    layer({ id: '2:11', name: 'Email', type: 'TEXT', parentId: '2:9', text: 'Email' }),
    layer({ id: '3:1', name: 'Dashboard', type: 'FRAME', parentId: '0:1', childIds: ['3:2'] }),
    layer({ id: '3:2', name: 'Login', type: 'INSTANCE', parentId: '3:1', childIds: ['3:3'] }),
    layer({ id: '3:3', name: 'Login', type: 'TEXT', parentId: '3:2', text: 'Login' })
  ]
  return {
    name: 'File',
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
