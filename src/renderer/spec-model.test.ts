import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { DesignFile, DesignNode } from '../shared/design.ts'
import { pageFrames } from '../shared/annotation/agent/cards.ts'
import { screenCandidates } from '../shared/screen-discovery.ts'
import { isScreenNode, screenFrames } from './spec-model.ts'

describe('screen frames', () => {
  it('lists top-level frames and ignores nested layers', () => {
    const file = {
      name: 'Demo',
      fileKey: 'AbCdEf123456',
      version: '1',
      pages: [{ id: '1:1', name: 'Cover', childIds: ['2:1'] }],
      nodes: { '2:1': { id: '2:1', name: 'Checkout', type: 'FRAME', parentId: '1:1', childIds: [], bounds: null, renderBounds: null, visible: true, imageUrl: null, imageRef: null, text: null, fontSize: null, fontWeight: null, fill: null, cornerRadius: null, opacity: 1 } },
      warnings: []
    } satisfies DesignFile
    assert.equal(isScreenNode(file, '2:1'), true)
    assert.equal(isScreenNode(file, '2:2'), false)
    assert.deepEqual(screenFrames(file), [{ id: '2:1', name: 'Checkout' }])
  })

  it('discovers frames inside nested sections without promoting internal layers or decorations', () => {
    const file: DesignFile = {
      name: 'Demo', fileKey: 'AbCdEf123456', version: '1', warnings: [],
      pages: [{ id: 'page', name: 'Design', childIds: ['section', 'label', 'component', 'hidden'] }],
      nodes: {
        section: node('section', 'SECTION', 'page', ['nested', 'page-frame']),
        nested: node('nested', 'SECTION', 'section', ['dialog']),
        dialog: { ...node('dialog', 'FRAME', 'nested'), bounds: { x: 0, y: 0, width: 320, height: 180 } },
        'page-frame': node('page-frame', 'FRAME', 'section', ['internal']),
        internal: node('internal', 'FRAME', 'page-frame'),
        label: node('label', 'TEXT', 'page'),
        component: node('component', 'COMPONENT', 'page'),
        hidden: { ...node('hidden', 'SECTION', 'page', ['hidden-frame']), visible: false },
        'hidden-frame': node('hidden-frame', 'FRAME', 'hidden')
      }
    }
    assert.deepEqual(screenFrames(file), [{ id: 'dialog', name: 'dialog' }, { id: 'page-frame', name: 'page-frame' }])
    assert.deepEqual(pageFrames(file, 'page').map((frame) => frame.id), ['dialog', 'page-frame'])
    assert.equal(isScreenNode(file, 'dialog'), true)
    for (const id of ['section', 'nested', 'internal', 'label', 'component', 'hidden-frame']) {
      assert.equal(isScreenNode(file, id), false, id)
    }
  })

  it('respects page scope and section/frame exclusions while handling missing and cyclic nodes', () => {
    const file: DesignFile = {
      name: 'Demo', fileKey: 'AbCdEf123456', version: '1', warnings: [],
      pages: [
        { id: 'page', name: 'Design', childIds: ['section', 'missing', 'screen'] },
        { id: 'other', name: 'Other', childIds: ['other-screen'] }
      ],
      nodes: {
        section: node('section', 'SECTION', 'page', ['section', 'nested-screen']),
        'nested-screen': node('nested-screen', 'FRAME', 'section'),
        screen: node('screen', 'FRAME', 'page'),
        'other-screen': node('other-screen', 'FRAME', 'other')
      }
    }
    assert.deepEqual(screenCandidates(file).map((frame) => frame.id), ['nested-screen', 'screen', 'other-screen'])
    assert.deepEqual(screenCandidates(file, { pageId: 'page', excludedIds: new Set(['section']) }).map((frame) => frame.id), ['screen'])
    assert.deepEqual(screenCandidates(file, { pageId: 'page', excludedIds: new Set(['screen']) }).map((frame) => frame.id), ['nested-screen'])
    assert.deepEqual(screenCandidates(file, { excludedIds: new Set(['page']) }).map((frame) => frame.id), ['other-screen'])
    assert.deepEqual(screenCandidates(file, { pageId: 'unknown' }), [])
    assert.deepEqual(pageFrames(file, 'other').map((frame) => frame.id), ['other-screen'])
  })
})

function node(id: string, type: string, parentId: string, childIds: string[] = []): DesignNode {
  return {
    id, name: id, type, parentId, childIds, bounds: null, renderBounds: null, visible: true,
    imageUrl: null, imageRef: null, text: null, fontSize: null, fontWeight: null,
    fill: null, cornerRadius: null, opacity: 1
  }
}
