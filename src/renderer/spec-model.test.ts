import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { DesignFile } from '../shared/design.ts'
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
})
