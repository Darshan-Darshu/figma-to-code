import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { DesignNode, FileStyle, NodeInspect } from '../shared/design.js'
import { inspectView, styleFolders } from './dev-context.ts'

function text(name: string): FileStyle {
  return { id: name, name, kind: 'text', fontFamily: null, fontSize: null, fontWeight: null, lineHeight: null, letterSpacing: null }
}

function color(name: string, hex: string): FileStyle {
  return { id: name, name, kind: 'color', paints: [{ type: 'solid', color: hex }] }
}

describe('styleFolders', () => {
  it('groups slash paths and keeps ungrouped styles as rows', () => {
    const folders = styleFolders([
      text('Headings/Typography Size 1'),
      text('Headings/Typography Size 2'),
      text('Paragraph/Default'),
      color('gradient', '#8951FF'),
      color('#8951FF', '#8951FF'),
      color('Neutral Colors/Gray 100', '#f5f5f5')
    ])

    assert.deepEqual(
      folders.map((folder) => folder.name),
      ['Headings', 'Paragraph', 'gradient', '#8951FF', 'Neutral Colors']
    )
    assert.deepEqual(
      folders[0]?.children.map((child) => child.name),
      ['Typography Size 1', 'Typography Size 2']
    )
    assert.equal(folders[2]?.style?.kind, 'color')
    assert.equal(folders[2]?.children.length, 0)
    assert.equal(folders[4]?.children[0]?.name, 'Gray 100')
  })

  it('nests more than one folder level in file order', () => {
    const folders = styleFolders([text('Text Single/Uppercase/Bold'), text('Text Single/Regular')])
    assert.equal(folders[0]?.name, 'Text Single')
    assert.deepEqual(
      folders[0]?.children.map((child) => child.name),
      ['Uppercase', 'Regular']
    )
    assert.equal(folders[0]?.children[0]?.children[0]?.name, 'Bold')
  })
})

function inspect(overrides: Partial<NodeInspect> = {}): NodeInspect {
  return {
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
    ...overrides
  }
}

function layer(overrides: Partial<DesignNode> = {}): DesignNode {
  return {
    id: '1:1',
    name: 'Layer',
    type: 'FRAME',
    parentId: null,
    childIds: [],
    bounds: { x: 0, y: 0, width: 100, height: 40 },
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
    ...overrides
  }
}

function properties(css: string): string[] {
  return css.split('\n').filter((line) => line.trim() !== '' && !line.trim().startsWith('/*'))
}

describe('inspectView', () => {
  it('describes an auto-layout frame with padding, gap, direction, and size', () => {
    const view = inspectView(
      layer({
        bounds: { x: 0, y: 0, width: 630, height: 840 },
        inspect: inspect({
          layout: {
            direction: 'vertical',
            gap: 12,
            paddingTop: 24,
            paddingRight: 16,
            paddingBottom: 24,
            paddingLeft: 16,
            primaryAlign: 'MIN',
            counterAlign: 'CENTER',
            horizontal: 'FIXED',
            vertical: 'HUG'
          }
        })
      })
    )

    assert.equal(view.width, 630)
    assert.equal(view.height, 840)
    assert.deepEqual(view.padding, { top: 24, right: 16, bottom: 24, left: 16 })
    assert.equal(view.border, null)
    assert.match(view.css, /width: 630px;/)
    assert.match(view.css, /height: 840px;/)
    assert.match(view.css, /padding: 24px 16px;/)
    assert.match(view.css, /display: flex;/)
    assert.match(view.css, /flex-direction: column;/)
    assert.match(view.css, /gap: 12px;/)
    assert.match(view.css, /justify-content: flex-start;/)
    assert.match(view.css, /align-items: center;/)
  })

  it('describes a text node with font, size, line height, and color', () => {
    const view = inspectView(
      layer({
        type: 'TEXT',
        name: 'Title',
        fontSize: 32,
        fontWeight: 500,
        fill: '#111111',
        inspect: inspect({
          fontFamily: 'Avenir',
          lineHeight: 40,
          letterSpacing: 0.2,
          textAlign: 'CENTER',
          fills: [{ type: 'solid', color: '#111111' }]
        })
      })
    )

    assert.match(view.css, /font-family: Avenir;/)
    assert.match(view.css, /font-size: 32px;/)
    assert.match(view.css, /font-weight: 500;/)
    assert.match(view.css, /line-height: 40px;/)
    assert.match(view.css, /letter-spacing: 0.2px;/)
    assert.match(view.css, /text-align: center;/)
    assert.match(view.css, /color: #111111;/)
    assert.equal(view.css.includes('background:'), false)
  })

  it('describes a solid fill, stroke, corner radius, and drop shadow', () => {
    const view = inspectView(
      layer({
        fill: '#FDBEAD',
        cornerRadius: 4,
        inspect: inspect({
          fills: [{ type: 'solid', color: '#FDBEAD' }],
          stroke: { color: '#1E1E1E', weight: 2 },
          corners: [24, 24, 24, 24],
          effects: [{ type: 'shadow', color: '#000000', offsetX: 0, offsetY: 4, blur: 24, spread: 0 }]
        })
      })
    )

    assert.equal(view.border, 2)
    assert.deepEqual(view.padding, { top: 0, right: 0, bottom: 0, left: 0 })
    assert.match(view.css, /background: #FDBEAD;/)
    assert.match(view.css, /border: 2px solid #1E1E1E;/)
    assert.match(view.css, /border-radius: 24px;/)
    assert.match(view.css, /box-shadow: 0px 4px 24px 0px #000000;/)
  })

  it('describes a gradient fill and comments an image fill', () => {
    const view = inspectView(
      layer({
        inspect: inspect({
          fills: [
            { type: 'gradient', stops: [{ color: '#111111', position: 0 }, { color: '#ffffff', position: 1 }] },
            { type: 'image' }
          ]
        })
      })
    )

    assert.match(view.css, /\/\* image \*\//)
    assert.match(view.css, /background: linear-gradient\(#111111 0%, #ffffff 100%\);/)
    assert.equal(view.css.includes('url('), false)
  })

  it('returns empty CSS and no box when the layer has no bounds and no inspect data', () => {
    const view = inspectView(layer({ bounds: null }))

    assert.equal(view.width, null)
    assert.equal(view.height, null)
    assert.equal(view.padding, null)
    assert.equal(view.border, null)
    assert.equal(view.css, '')
  })

  it('keeps style, component, and variant names in a comment', () => {
    const view = inspectView(
      layer({
        inspect: inspect({
          fillStyle: 'Primary',
          textStyle: 'Headings',
          effectStyle: 'Card shadow',
          componentName: 'Button',
          variants: [{ name: 'Size', value: 'Large' }],
          fills: [{ type: 'solid', color: '#8851FF' }]
        })
      })
    )

    assert.match(view.css, /\/\* Fill style: Primary \*\//)
    assert.match(view.css, /\/\* Text style: Headings \*\//)
    assert.match(view.css, /\/\* Effect style: Card shadow \*\//)
    assert.match(view.css, /\/\* Component: Button \*\//)
    assert.match(view.css, /\/\* Variant: Size=Large \*\//)
    const body = properties(view.css).join('\n')
    assert.equal(body.includes('Primary'), false)
    assert.equal(body.includes('Headings'), false)
    assert.equal(body.includes('Card shadow'), false)
    assert.equal(body.includes('Button'), false)
    assert.equal(body.includes('Size'), false)
    assert.equal(body.includes('Large'), false)
  })
})
