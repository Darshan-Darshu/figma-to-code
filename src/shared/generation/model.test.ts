import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { DesignNode } from '../design.ts'
import { frameSubtree } from './model.ts'

describe('frameSubtree', () => {
  it('walks the frame and its children', () => {
    const nodes: Record<string, DesignNode> = {
      '2:1': node({ id: '2:1', name: 'Login', type: 'FRAME', childIds: ['2:2', '2:4'], text: null }),
      '2:2': node({ id: '2:2', name: 'Email', type: 'TEXT', parentId: '2:1', text: 'Email', childIds: ['2:3'] }),
      '2:3': node({ id: '2:3', name: 'Hint', type: 'TEXT', parentId: '2:2', text: 'Work email' }),
      '2:4': node({ id: '2:4', name: 'Login', type: 'INSTANCE', parentId: '2:1', text: 'Login' }),
      '9:9': node({ id: '9:9', name: 'Other', type: 'FRAME' })
    }
    assert.deepEqual(frameSubtree(nodes, '2:1').map((item) => item.name), ['Login', 'Email', 'Hint', 'Login'])
    assert.equal(frameSubtree(nodes, '2:2')[1]?.text, 'Work email')
    assert.equal(frameSubtree(nodes, 'missing').length, 0)
  })

  it('stops after forty nodes', () => {
    const nodes: Record<string, DesignNode> = {}
    const childIds: string[] = []
    for (let index = 0; index < 50; index += 1) {
      const id = `n:${index}`
      childIds.push(id)
      nodes[id] = node({ id, name: `Node ${index}`, type: 'TEXT', parentId: 'root' })
    }
    nodes.root = node({ id: 'root', name: 'Root', type: 'FRAME', childIds })
    assert.equal(frameSubtree(nodes, 'root').length, 40)
  })
})

function node(input: Pick<DesignNode, 'id' | 'name'> & Partial<DesignNode>): DesignNode {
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
