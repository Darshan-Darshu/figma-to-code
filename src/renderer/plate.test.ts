import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Bounds, DesignFile, DesignNode } from '../shared/design.js'
import { plateLayerIds, textIsDetached } from './plate.ts'

const box = (x: number, y: number, width: number, height: number): Bounds => ({ x, y, width, height })

function node(input: Pick<DesignNode, 'id' | 'name' | 'type' | 'parentId' | 'childIds'> & Partial<DesignNode>): DesignNode {
  const bounds = input.bounds ?? null
  return {
    id: input.id,
    name: input.name,
    type: input.type,
    parentId: input.parentId,
    childIds: input.childIds,
    bounds,
    renderBounds: input.renderBounds ?? bounds,
    visible: input.visible ?? true,
    imageUrl: input.imageUrl ?? null,
    imageRef: null,
    text: input.text ?? null,
    fontSize: input.fontSize ?? null,
    fontWeight: null,
    fill: null,
    cornerRadius: null,
    opacity: 1
  }
}

function file(nodes: DesignNode[]): DesignFile {
  return {
    name: 'Demo',
    fileKey: 'AbCdEf123456',
    version: '1',
    pages: [],
    nodes: Object.fromEntries(nodes.map((item) => [item.id, item])),
    warnings: []
  }
}

function coverFile(): DesignFile {
  return file([
    node({
      id: 'cover',
      name: 'Cover',
      type: 'FRAME',
      parentId: 'page',
      childIds: ['group', 'mockup'],
      bounds: box(0, 0, 800, 600),
      imageUrl: 'cover.png'
    }),
    node({
      id: 'group',
      name: 'Hero',
      type: 'GROUP',
      parentId: 'cover',
      childIds: ['shape', 'title'],
      bounds: box(20, 30, 400, 180)
    }),
    node({
      id: 'shape',
      name: 'Purple',
      type: 'VECTOR',
      parentId: 'group',
      childIds: [],
      bounds: box(20, 30, 280, 140)
    }),
    node({
      id: 'title',
      name: 'Title',
      type: 'TEXT',
      parentId: 'group',
      childIds: [],
      bounds: box(40, 48, 240, 80),
      text: 'Free Admin Dashboard Template'
    }),
    node({
      id: 'mockup',
      name: 'Mockup',
      type: 'FRAME',
      parentId: 'cover',
      childIds: [],
      bounds: box(80, 220, 640, 340)
    })
  ])
}

describe('text plate', () => {
  it('collects sibling layers around a nested text node and skips the text and its group', () => {
    assert.deepEqual(plateLayerIds(coverFile(), 'title'), ['shape', 'mockup'])
  })

  it('expands a sibling that is too large to paint as one image', () => {
    const design = coverFile()
    const huge = node({
      id: 'huge',
      name: 'Huge',
      type: 'SECTION',
      parentId: 'group',
      childIds: ['left', 'right'],
      bounds: box(0, 0, 5000, 3000)
    })
    const left = node({ id: 'left', name: 'Left', type: 'FRAME', parentId: 'huge', childIds: [], bounds: box(0, 0, 400, 300) })
    const right = node({ id: 'right', name: 'Right', type: 'FRAME', parentId: 'huge', childIds: [], bounds: box(500, 0, 400, 300) })
    design.nodes.huge = huge
    design.nodes.left = left
    design.nodes.right = right
    design.nodes.group!.childIds = ['shape', 'title', 'huge']
    assert.deepEqual(plateLayerIds(design, 'title'), ['shape', 'left', 'right', 'mockup'])
  })

  it('returns no plate when the text is not inside a painted image', () => {
    const design = coverFile()
    design.nodes.cover!.imageUrl = null
    assert.deepEqual(plateLayerIds(design, 'title'), [])
  })

  it('keeps text inside the cover when it moved by the same amount', () => {
    const design = coverFile()
    const overrides = {
      cover: box(15, 4, 800, 600),
      title: box(55, 52, 240, 80)
    }
    assert.equal(textIsDetached(design, overrides, 'title'), false)
  })

  it('detaches a text node that moved or resized on its own', () => {
    const design = coverFile()
    assert.equal(textIsDetached(design, {}, 'title'), false)
    assert.equal(textIsDetached(design, { title: box(80, 48, 240, 80) }, 'title'), true)
    assert.equal(textIsDetached(design, { title: box(40, 48, 300, 80) }, 'title'), true)
    assert.equal(textIsDetached(design, { title: box(55, 52, 240, 80), cover: box(0, 0, 800, 600) }, 'title'), true)
  })
})
