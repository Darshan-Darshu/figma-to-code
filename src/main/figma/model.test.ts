import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildDesignFile, fallbackPaintTargetIds, paintTargetIds } from './model.ts'

describe('buildDesignFile', () => {
  it('keeps every page and paints only the top-level nodes that have bounds', () => {
    const file = buildDesignFile(
      {
        name: 'Demo',
        version: '4',
        document: {
          id: '0:0',
          name: 'Document',
          type: 'DOCUMENT',
          children: [
            {
              id: '1:1',
              name: 'Cover',
              type: 'CANVAS',
              children: [
                {
                  id: '2:1',
                  name: 'Card',
                  type: 'FRAME',
                  absoluteBoundingBox: { x: 10, y: 20, width: 200, height: 100 },
                  children: [
                    {
                      id: '2:2',
                      name: 'Title',
                      type: 'TEXT',
                      characters: 'Hello',
                      style: { fontSize: 18, fontWeight: 600 },
                      fills: [{ type: 'SOLID', color: { r: 0.1, g: 0.2, b: 0.3, a: 1 } }],
                      absoluteBoundingBox: { x: 20, y: 30, width: 80, height: 24 }
                    },
                    {
                      id: '2:4',
                      name: 'Icon',
                      type: 'VECTOR',
                      absoluteBoundingBox: { x: 12, y: 24, width: 16, height: 16 }
                    }
                  ]
                },
                { id: '2:3', name: 'Loose', type: 'GROUP' }
              ]
            },
            {
              id: '1:2',
              name: 'Settings',
              type: 'CANVAS',
              children: [
                {
                  id: '3:1',
                  name: 'Panel',
                  type: 'FRAME',
                  absoluteBoundingBox: { x: 0, y: 0, width: 50, height: 40 }
                }
              ]
            }
          ]
        }
      },
      'AbCdEf123456'
    )

    assert.deepEqual(
      file.pages.map((page) => page.name),
      ['Cover', 'Settings']
    )
    assert.deepEqual(paintTargetIds(file, '1:1'), ['2:1'])
    assert.deepEqual(paintTargetIds(file, '1:2'), ['3:1'])
    assert.deepEqual(fallbackPaintTargetIds(file, ['2:1']), { targets: ['2:2', '2:4'], expandedIds: ['2:1'] })
    assert.equal(file.nodes['2:2']?.parentId, '2:1')
    assert.equal(file.nodes['2:2']?.text, 'Hello')
    assert.equal(file.nodes['2:2']?.fontSize, 18)
    assert.equal(file.nodes['2:2']?.fill, '#1a334d')
    assert.equal(file.nodes['2:2']?.imageUrl, null)
    assert.deepEqual(file.nodes['2:1']?.renderBounds, { x: 10, y: 20, width: 200, height: 100 })
    assert.equal(file.warnings.length, 1)
  })

  it('paints a top-level hairline from its render bounds', () => {
    const file = buildDesignFile(
      {
        name: 'Lines',
        version: '1',
        document: {
          id: '0:0',
          name: 'Document',
          type: 'DOCUMENT',
          children: [
            {
              id: '1:1',
              name: 'Page',
              type: 'CANVAS',
              children: [
                {
                  id: '4:1',
                  name: 'Rule',
                  type: 'LINE',
                  absoluteBoundingBox: { x: 0, y: 10, width: 80, height: 0 },
                  absoluteRenderBounds: { x: 0, y: 9.5, width: 80, height: 1 }
                },
                {
                  id: '4:2',
                  name: 'Hidden',
                  type: 'FRAME',
                  visible: false,
                  absoluteBoundingBox: { x: 0, y: 0, width: 10, height: 10 }
                },
                {
                  id: '4:3',
                  name: 'Button',
                  type: 'FRAME',
                  absoluteBoundingBox: { x: 0, y: 40, width: 120, height: 36 },
                  children: [
                    {
                      id: '4:4',
                      name: 'Border',
                      type: 'LINE',
                      absoluteBoundingBox: { x: 0, y: 75, width: 120, height: 0 },
                      absoluteRenderBounds: { x: 0, y: 74.5, width: 120, height: 1 }
                    }
                  ]
                }
              ]
            }
          ]
        }
      },
      'AbCdEf123456'
    )

    assert.deepEqual(paintTargetIds(file, '1:1'), ['4:1', '4:3'])
    assert.equal(file.nodes['4:1']?.bounds, null)
    assert.deepEqual(file.nodes['4:1']?.renderBounds, { x: 0, y: 9.5, width: 80, height: 1 })
    assert.equal(file.nodes['4:4']?.bounds, null)
    assert.deepEqual(fallbackPaintTargetIds(file, ['4:3']), { targets: ['4:4'], expandedIds: ['4:3'] })
    assert.deepEqual(fallbackPaintTargetIds(file, ['4:1']), { targets: [], expandedIds: [] })
    assert.deepEqual(file.warnings, [])
  })
})
