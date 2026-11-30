import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { compileDesignContract, contractPrompt, sectionClassOf } from './design-contract.ts'
import type { DesignNode } from '../design.ts'

describe('compileDesignContract', () => {
  it('clusters tokens and marks children positioned when the frame has no auto-layout', () => {
    const contract = compileDesignContract(loginNodes(), '2:1', 'screen-login', [{
      id: 'text',
      name: 'Body',
      kind: 'text',
      fontFamily: 'Inter',
      fontSize: 16,
      fontWeight: 400,
      lineHeight: 24,
      letterSpacing: 0
    }])
    assert.ok(contract)
    assert.equal(contract.frame.width, 400)
    assert.equal(contract.frame.height, 640)
    assert.deepEqual(contract.tokens.colors, ['#ffffff'])
    assert.equal(contract.tokens.type.some((style) => style.fontFamily === 'Inter' && style.fontSize === 16), true)
    assert.deepEqual(contract.sections.map((section) => section.name), ['Email', 'Password', 'Login'])
    assert.equal(contract.sections.every((section) => section.positioned), true)
    assert.equal(contract.sections.find((section) => section.name === 'Login')?.kind, 'component')
    assert.match(contractPrompt(contract), /data-node="2:2"/)
    assert.match(contractPrompt(contract, 'region-password'), /Implement this section/)
    assert.doesNotMatch(contractPrompt(contract, 'region-password'), /data-node="2:2"/)
  })

  it('keeps a child in flow and records the gap once', () => {
    const nodes = loginNodes()
    nodes['2:1']!.inspect = {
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
      layout: {
        direction: 'vertical',
        gap: 16,
        paddingTop: 24,
        paddingRight: 24,
        paddingBottom: 24,
        paddingLeft: 24,
        primaryAlign: 'min',
        counterAlign: 'stretch'
      },
      componentName: null,
      variants: []
    }
    nodes['2:2']!.cornerRadius = 8
    const contract = compileDesignContract(nodes, '2:1', 'screen-login')
    assert.ok(contract)
    assert.equal(contract.sections[0]?.positioned, false)
    assert.deepEqual(contract.tokens.space, [16, 24])
    assert.deepEqual(contract.tokens.radii, [8])
    assert.match(contractPrompt(contract), /Use flex when the node has auto-layout/)
  })
})

describe('sectionClassOf', () => {
  it('reads the region class from a section task id', () => {
    assert.equal(sectionClassOf('login-section-region-password'), 'region-password')
    assert.equal(sectionClassOf('login-screen'), '')
  })
})

function loginNodes(): Record<string, DesignNode> {
  return {
    '2:1': node({ id: '2:1', name: 'Login', type: 'FRAME', childIds: ['2:2', '2:3', '2:4'], bounds: { x: 0, y: 0, width: 400, height: 640 }, fill: '#ffffff' }),
    '2:2': node({ id: '2:2', name: 'Email', type: 'RECTANGLE', parentId: '2:1', text: 'Email', fontSize: 16, bounds: { x: 24, y: 120, width: 352, height: 44 } }),
    '2:3': node({ id: '2:3', name: 'Password', type: 'RECTANGLE', parentId: '2:1', text: 'Password', fontSize: 16, bounds: { x: 24, y: 180, width: 352, height: 44 } }),
    '2:4': node({ id: '2:4', name: 'Login', type: 'INSTANCE', parentId: '2:1', text: 'Login', bounds: { x: 24, y: 250, width: 352, height: 48 }, inspect: { componentName: 'Button' } })
  }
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
