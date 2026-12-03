import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { compileDesignContract } from './design-contract.ts'
import { compareMeasurement, formatIssue, parseMeasurement } from './measure.ts'
import { pixelDifference } from './pixels.ts'
import { PNG } from 'pngjs'
import type { DesignNode } from '../design.ts'

describe('compareMeasurement', () => {
  it('names a box that is too far right and a font that is the wrong size', () => {
    const contract = compileDesignContract({
      frame: node({ id: 'frame', name: 'Frame', childIds: ['title'], bounds: { x: 0, y: 0, width: 200, height: 100 }, fill: '#ffffff' }),
      title: node({ id: 'title', name: 'Title', parentId: 'frame', text: 'Title', fontSize: 16, fill: '#111111', bounds: { x: 10, y: 12, width: 80, height: 20 } })
    }, 'frame', 'screen')
    assert.ok(contract)
    const issues = compareMeasurement(contract.nodes, [{ nodeId: 'frame', x: 0, y: 0, width: 200, height: 100, backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(17, 17, 17)' }, {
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

  it('measures frame presence and backgrounds independently from text color', () => {
    const contract = compileDesignContract({ frame: node({ id: 'frame', name: 'Frame', childIds: ['child'], fill: '#ffffff' }), child: node({ id: 'child', name: 'Child', parentId: 'frame' }) }, 'frame', 'screen')!
    assert.equal(compareMeasurement(contract.nodes, [])[0]?.property, 'presence')
    const frame = contract.nodes[0]!
    const actual = { nodeId: 'frame', x: frame.box.x, y: frame.box.y, width: frame.box.width, height: frame.box.height, color: 'rgb(0, 0, 0)', backgroundColor: 'rgb(255, 255, 255)' }
    assert.deepEqual(compareMeasurement([frame], [actual]), [])
    assert.equal(compareMeasurement([frame], [{ ...actual, backgroundColor: 'rgb(0, 0, 0)' }])[0]?.property, 'backgroundColor')
    assert.equal(compareMeasurement([frame], [actual, actual])[0]?.property, 'identity')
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
  it('compares decoded pixels and rejects mismatched dimensions', () => {
    const left = png(20, 10, 0)
    const right = png(20, 10, 255)
    assert.equal(pixelDifference(left, left), 0)
    assert.equal(pixelDifference(left, right), 1)
    assert.equal(pixelDifference(left, png(21, 10, 0)), 1)
  })

  it('accepts identical pixels encoded differently', () => {
    const image = PNG.sync.read(png(20, 10, 0))
    const left = PNG.sync.write(image, { deflateLevel: 0 })
    const right = PNG.sync.write(image, { deflateLevel: 9 })
    assert.equal(left.equals(right), false)
    assert.equal(pixelDifference(left, right), 0)
  })

  it('reports the fraction of changed pixels', () => {
    const left = png(20, 10, 0)
    const image = PNG.sync.read(left)
    image.data[0] = 255
    image.data[1] = 255
    image.data[2] = 255
    assert.equal(pixelDifference(left, PNG.sync.write(image)), 1 / 200)
  })

  it('never treats matching corrupt or empty files as matching images', () => {
    const invalid = Buffer.from('not a PNG')
    assert.equal(pixelDifference(invalid, invalid), null)
    assert.equal(pixelDifference(Buffer.alloc(0), Buffer.alloc(0)), null)
    assert.equal(pixelDifference(png(20, 10, 0).subarray(0, 30), png(20, 10, 0)), null)
  })
})

function png(width: number, height: number, mark: number): Buffer {
  const image = new PNG({ width, height })
  for (let index = 0; index < image.data.length; index += 4) {
    image.data[index] = mark
    image.data[index + 1] = mark
    image.data[index + 2] = mark
    image.data[index + 3] = 255
  }
  return PNG.sync.write(image)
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
