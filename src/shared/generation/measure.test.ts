import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { compileDesignContract } from './design-contract.ts'
import { compareMeasurement, formatIssue, parseMeasurement } from './measure.ts'
import { pixelDifference } from './pixels.ts'
import type { DesignNode } from '../design.ts'

describe('compareMeasurement', () => {
  it('names a box that is too far right and a font that is the wrong size', () => {
    const contract = compileDesignContract({
      frame: node({ id: 'frame', name: 'Frame', childIds: ['title'], bounds: { x: 0, y: 0, width: 200, height: 100 }, fill: '#ffffff' }),
      title: node({ id: 'title', name: 'Title', parentId: 'frame', text: 'Title', fontSize: 16, fill: '#111111', bounds: { x: 10, y: 12, width: 80, height: 20 } })
    }, 'frame', 'screen')
    assert.ok(contract)
    const issues = compareMeasurement(contract.nodes, [{
      nodeId: 'title',
      x: 34,
      y: 12,
      width: 80,
      height: 20,
      fontSize: '20px',
      color: 'rgb(17, 17, 17)'
    }])
    assert.equal(issues[0]?.property, 'x')
    assert.equal(issues[0]?.delta, '24px')
    assert.equal(issues.some((issue) => issue.property === 'fontSize'), true)
    assert.equal(issues.some((issue) => issue.property === 'color'), false)
    assert.match(formatIssue(issues[0]!), /Title x: expected 10/)
  })

  it('accepts a 4px shift and a 2px padding difference', () => {
    const contract = compileDesignContract({
      frame: node({
        id: 'frame',
        name: 'Frame',
        childIds: ['card'],
        bounds: { x: 0, y: 0, width: 200, height: 100 },
        inspect: {
          layout: {
            direction: 'vertical',
            gap: 8,
            paddingTop: 16,
            paddingRight: 16,
            paddingBottom: 16,
            paddingLeft: 16,
            primaryAlign: 'min',
            counterAlign: 'min'
          }
        }
      }),
      card: node({ id: 'card', name: 'Card', parentId: 'frame', bounds: { x: 16, y: 16, width: 40, height: 40 } })
    }, 'frame', 'screen')
    assert.ok(contract)
    const card = contract.nodes.find((item) => item.nodeId === 'card')
    assert.ok(card)
    const issues = compareMeasurement([card], [{
      nodeId: 'card',
      x: 20,
      y: 16,
      width: 40,
      height: 40,
      paddingTop: '18px',
      gap: '8px'
    }])
    assert.deepEqual(issues, [])
  })

  it('rejects a measurement that is not a box list', () => {
    assert.equal(parseMeasurement('ok'), null)
    assert.equal(parseMeasurement('[{"nodeId":"title","x":1,"y":2,"width":3,"height":4}]')?.[0]?.nodeId, 'title')
  })
})

describe('pixelDifference', () => {
  it('returns zero for the same image and one for a same-size difference', () => {
    const left = png(20, 10, 1)
    const right = png(20, 10, 2)
    assert.equal(pixelDifference(left, left), 0)
    assert.equal(pixelDifference(left, right), 1)
    assert.equal(pixelDifference(left, png(21, 10, 1)), null)
  })
})

function png(width: number, height: number, mark: number): Buffer {
  const buffer = Buffer.alloc(32)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0)
  buffer.writeUInt32BE(width, 16)
  buffer.writeUInt32BE(height, 20)
  buffer[31] = mark
  return buffer
}

function node(input: Partial<DesignNode> & Pick<DesignNode, 'id' | 'name'>): DesignNode {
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
    ...input,
    inspect: input.inspect ? {
      fillStyle: null,
      textStyle: null,
      effectStyle: null,
      fontFamily: null,
      lineHeight: null,
      letterSpacing: null,
      textAlign: null,
      textCase: null,
      fills: [],
      stroke: null,
      effects: [],
      corners: null,
      layout: null,
      componentName: null,
      variants: [],
      ...input.inspect
    } : undefined
  }
}
