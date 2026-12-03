import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildDesignFile, fallbackPaintTargetIds, fileStylesFromSources, paintTargetIds } from './model.ts'

describe('buildDesignFile', () => {
  it('retains supplied component identity, typed property values, definitions, exports and prototype data', () => {
    const file = buildDesignFile({ name: 'Components', version: '1', components: { main: { key: 'published-key', remote: true, componentSetId: 'set' } }, document: {
      id: 'document', name: 'Document', type: 'DOCUMENT', children: [{ id: 'page', name: 'Page', type: 'CANVAS', children: [{
        id: 'instance', name: 'Button', type: 'INSTANCE', componentId: 'main', componentProperties: { 'Label#1': { type: 'TEXT', value: 'Save' }, 'Disabled#2': { type: 'BOOLEAN', value: false } },
        componentPropertyDefinitions: { 'Label#1': { type: 'TEXT', defaultValue: 'Save' } },
        exportSettings: [{ format: 'SVG', suffix: '-icon' }], transitionNodeID: 'target', transitionDuration: 200, reactions: [{ action: { type: 'NODE', destinationId: 'target' } }]
      }, { id: 'unknown', name: 'Other', type: 'INSTANCE' }] }]
    } }, 'file')
    const inspect = file.nodes.instance!.inspect!
    assert.equal(file.metadataVersion, 1)
    assert.equal(inspect.component?.key, 'published-key')
    assert.equal(inspect.component?.id, 'main')
    assert.equal(inspect.component?.setId, 'set')
    assert.equal(inspect.component?.properties[1]?.value, false)
    assert.deepEqual(inspect.component?.definitions, [{ name: 'Label#1', type: 'TEXT', defaultValue: 'Save' }])
    assert.deepEqual(inspect.exportSettings, [{ format: 'SVG', suffix: '-icon' }])
    assert.equal(inspect.prototype?.transitionNodeId, 'target')
    assert.equal(file.nodes.unknown!.inspect?.component?.definitions, null)
    assert.equal(file.nodes.unknown!.inspect?.component?.key, null)
  })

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

  it('keeps named styles and the dev facts needed to generate layout', () => {
    const file = buildDesignFile(
      {
        name: 'Styled',
        version: '2',
        styles: {
          'S:fill': { name: 'Primary', styleType: 'FILL' },
          'S:text': { name: 'Headings', styleType: 'TEXT' },
          'S:shadow': { name: 'Card shadow', styleType: 'EFFECT' }
        },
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
                  id: '5:1',
                  name: 'Card',
                  type: 'FRAME',
                  layoutMode: 'VERTICAL',
                  itemSpacing: 12,
                  paddingTop: 16,
                  paddingRight: 16,
                  paddingBottom: 16,
                  paddingLeft: 16,
                  primaryAxisAlignItems: 'MIN',
                  counterAxisAlignItems: 'CENTER',
                  layoutSizingHorizontal: 'FILL',
                  layoutSizingVertical: 'HUG',
                  rectangleCornerRadii: [8, 8, 0, 0],
                  styles: { fill: 'S:fill', effect: 'S:shadow' },
                  fills: [{ type: 'SOLID', color: { r: 0.533, g: 0.318, b: 1, a: 1 } }],
                  effects: [{ type: 'DROP_SHADOW', color: { r: 0, g: 0, b: 0, a: 1 }, offset: { x: 0, y: 4 }, radius: 12, spread: 0 }],
                  absoluteBoundingBox: { x: 0, y: 0, width: 200, height: 120 },
                  children: [
                    {
                      id: '5:2',
                      name: 'Title',
                      type: 'TEXT',
                      characters: 'Welcome',
                      styles: { text: 'S:text' },
                      style: {
                        fontFamily: 'Inter',
                        fontSize: 24,
                        fontWeight: 600,
                        lineHeightPx: 32,
                        letterSpacing: -0.2,
                        textAlignHorizontal: 'LEFT',
                        textCase: 'ORIGINAL'
                      },
                      absoluteBoundingBox: { x: 16, y: 16, width: 80, height: 32 }
                    },
                    {
                      id: '5:3',
                      name: 'Button',
                      type: 'INSTANCE',
                      componentProperties: { Size: { value: 'Large' }, State: { value: 'Hover' } },
                      absoluteBoundingBox: { x: 16, y: 60, width: 96, height: 36 }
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

    assert.equal(file.styles?.find((style) => style.kind === 'color')?.name, 'Primary')
    const color = file.styles?.find((style) => style.kind === 'color')
    assert.equal(color && color.kind === 'color' ? color.paints[0]?.type : null, 'solid')
    const text = file.styles?.find((style) => style.kind === 'text')
    assert.equal(text && text.kind === 'text' ? text.fontFamily : null, 'Inter')
    const effect = file.styles?.find((style) => style.kind === 'effect')
    assert.equal(effect && effect.kind === 'effect' ? effect.effects[0]?.type : null, 'shadow')
    assert.equal(file.nodes['5:1']?.inspect?.fillStyle, 'Primary')
    assert.equal(file.nodes['5:1']?.inspect?.effectStyle, 'Card shadow')
    assert.equal(file.nodes['5:1']?.inspect?.layout?.direction, 'vertical')
    assert.equal(file.nodes['5:1']?.inspect?.layout?.gap, 12)
    assert.equal(file.nodes['5:1']?.inspect?.layout?.horizontal, 'FILL')
    assert.deepEqual(file.nodes['5:1']?.inspect?.corners, [8, 8, 0, 0])
    assert.equal(file.nodes['5:2']?.inspect?.textStyle, 'Headings')
    assert.equal(file.nodes['5:2']?.inspect?.fontFamily, 'Inter')
    assert.equal(file.nodes['5:2']?.inspect?.lineHeight, 32)
    assert.deepEqual(file.nodes['5:3']?.inspect?.variants, [
      { name: 'Size', value: 'Large' },
      { name: 'State', value: 'Hover' }
    ])
    assert.equal(file.nodes['5:3']?.inspect?.componentName, 'Button')
  })

  it('paints the screens inside a section that is too large to render as one image', () => {
    const file = buildDesignFile(
      {
        name: 'Boards',
        version: '3',
        document: {
          id: '0:0',
          name: 'Document',
          type: 'DOCUMENT',
          children: [
            {
              id: '1:1',
              name: 'Design',
              type: 'CANVAS',
              children: [
                {
                  id: '9:1',
                  name: 'Dashboard',
                  type: 'SECTION',
                  absoluteBoundingBox: { x: 0, y: 0, width: 4978, height: 2345 },
                  children: [
                    {
                      id: '9:2',
                      name: 'Dashboard-1',
                      type: 'FRAME',
                      absoluteBoundingBox: { x: 40, y: 80, width: 1440, height: 1851 }
                    },
                    {
                      id: '9:3',
                      name: 'Dashboard-2',
                      type: 'FRAME',
                      absoluteBoundingBox: { x: 1600, y: 80, width: 1440, height: 1636 }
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

    assert.deepEqual(paintTargetIds(file, '1:1'), ['9:2', '9:3'])
    assert.deepEqual(fallbackPaintTargetIds(file, ['9:2']), { targets: [], expandedIds: [] })
  })

  it('reads a color style from the style node itself', () => {
    const styles = fileStylesFromSources(
      { '8:1': { name: 'Primary', styleType: 'FILL' } },
      [
        {
          id: '8:1',
          name: 'Primary',
          type: 'RECTANGLE',
          fills: [
            {
              type: 'GRADIENT_LINEAR',
              gradientStops: [
                { color: { r: 0.533, g: 0.318, b: 1, a: 1 }, position: 0 },
                { color: { r: 0.129, g: 0.765, b: 0.988, a: 1 }, position: 1 }
              ]
            }
          ]
        }
      ]
    )

    assert.equal(styles[0]?.name, 'Primary')
    assert.equal(styles[0]?.kind, 'color')
    const color = styles[0]
    assert.equal(color && color.kind === 'color' ? color.paints[0]?.type : null, 'gradient')
  })
})
