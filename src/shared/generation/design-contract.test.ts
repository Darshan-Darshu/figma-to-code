import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { compileDesignContract, contractLevelPage, contractNodeText, contractPrompt, contractQuery, sectionClassOf, tokenPage } from './design-contract.ts'
import type { DesignNode } from '../design.ts'

describe('compileDesignContract', () => {
  it('delivers a component and its sibling labels together without unrelated sections', () => {
    const nodes = loginNodes()
    nodes['2:2'] = node({ id: '2:2', name: 'Menu', parentId: '2:1', childIds: ['wrapper-a', 'wrapper-b'] })
    for (const suffix of ['a', 'b']) {
      nodes[`wrapper-${suffix}`] = node({ id: `wrapper-${suffix}`, name: `Link ${suffix}`, parentId: '2:2', childIds: [`label-${suffix}`] })
      nodes[`label-${suffix}`] = node({ id: `label-${suffix}`, name: 'Label', type: 'TEXT', parentId: `wrapper-${suffix}`, text: `Exact label ${suffix}` })
    }
    const contract = compileDesignContract(nodes, '2:1', 'screen-login')!
    const page = contractLevelPage(contract, '2:2', 0)
    assert.ok(!('error' in page))
    assert.equal(page.nodes.length, 5)
    assert.equal(page.next, null)
    assert.match(page.nodes.join('\n'), /Exact label a/)
    assert.match(page.nodes.join('\n'), /Exact label b/)
    assert.doesNotMatch(page.nodes.join('\n'), /data-node="2:3"/)
    assert.doesNotMatch(contractQuery(contract, '2:2')!, /Exact label a/)
    assert.ok('error' in contractLevelPage(contract, '', 0))
    assert.ok('error' in contractLevelPage(contract, 'unknown', 0))
    assert.ok('error' in contractLevelPage(contract, '2:2', -1))
  })

  it('pages component evidence losslessly within node and serialized character limits', () => {
    const nodes = loginNodes()
    nodes['2:2'] = node({ id: '2:2', name: 'Menu', parentId: '2:1', childIds: Array.from({ length: 85 }, (_, index) => `label-${index}`) })
    for (let index = 0; index < 85; index += 1) nodes[`label-${index}`] = node({ id: `label-${index}`, name: 'Label', type: 'TEXT', parentId: '2:2', text: `${index}-${'escaped " content'.repeat(30)}` })
    const contract = compileDesignContract(nodes, '2:1', 'screen-login')!
    const delivered: string[] = []
    let offset: number | null = 0
    while (offset !== null) {
      const page = contractLevelPage(contract, '2:2', offset)
      assert.ok(!('error' in page))
      assert.equal(page.offset, delivered.length)
      assert.equal(page.total, 86)
      assert.ok(page.nodes.length <= 40)
      assert.ok(JSON.stringify(page).length <= 12000)
      delivered.push(...page.nodes)
      offset = page.next
    }
    assert.equal(delivered.length, 86)
    assert.equal(new Set(delivered).size, 86)
    assert.ok('error' in contractLevelPage(contract, '2:2', 87))
    contract.nodes.find((item) => item.nodeId === 'label-0')!.text = 'x'.repeat(13000)
    assert.ok('error' in contractLevelPage(contract, '2:2', 1))
  })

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

  it('preserves nested content, repeated labels and typography beyond the visible-label summary', () => {
    const nodes = loginNodes()
    nodes['2:2'] = node({ id: '2:2', name: 'Form', parentId: '2:1', childIds: Array.from({ length: 26 }, (_, index) => `text:${index}`) })
    for (let index = 0; index < 26; index += 1) {
      nodes[`text:${index}`] = node({
        id: `text:${index}`,
        name: 'Label',
        type: 'TEXT',
        parentId: '2:2',
        text: index < 2 ? 'Repeated label' : `Exact label ${index}`,
        fontSize: 18,
        fontWeight: 600,
        inspect: { fontFamily: 'Example Sans', lineHeight: 28, letterSpacing: 0.5 }
      })
    }
    const contract = compileDesignContract(nodes, '2:1', 'screen-login')
    assert.ok(contract)
    const prompt = contractPrompt(contract)
    assert.match(prompt, /Exact label 25/)
    assert.equal(prompt.match(/text="Repeated label"/g)?.length, 2)
    assert.match(prompt, /parent="2:2"/)
    assert.match(prompt, /fontFamily="Example Sans"/)
    assert.match(prompt, /fontWeight=600/)
    assert.match(prompt, /lineHeight=28/)
    assert.match(prompt, /letterSpacing=0.5/)
    assert.match(prompt, /component="Button"/)
  })

  it('includes the focused subtree and root layout without unrelated sections or hidden descendants', () => {
    const nodes = loginNodes()
    nodes['2:2'] = node({ id: '2:2', name: 'Form', parentId: '2:1', childIds: ['nested', 'hidden'] })
    nodes.nested = node({ id: 'nested', name: 'Nested label', type: 'TEXT', parentId: '2:2', text: 'Keep this exact text' })
    nodes.hidden = node({ id: 'hidden', name: 'Hidden group', parentId: '2:2', visible: false, childIds: ['secret'] })
    nodes.secret = node({ id: 'secret', name: 'Hidden label', type: 'TEXT', parentId: 'hidden', text: 'Do not render this' })
    const contract = compileDesignContract(nodes, '2:1', 'screen-login')
    assert.ok(contract)
    const prompt = contractPrompt(contract, 'region-form')
    assert.match(prompt, /data-node="2:1"/)
    assert.match(prompt, /Keep this exact text/)
    assert.doesNotMatch(prompt, /Do not render this/)
    assert.doesNotMatch(prompt, /data-node="2:3"/)
    assert.doesNotMatch(prompt, /data-node="2:4"/)
  })

  it('omits vectors and empty wrappers from an agent section query', () => {
    const contract = compileDesignContract(loginNodes(), '2:1', 'screen-login')
    assert.ok(contract)
    const email = contract.nodes.find((node) => node.nodeId === '2:2')
    assert.ok(email)
    contract.nodes.push(
      { ...email, nodeId: 'vec', name: 'Icon vector', className: 'region-vector', kind: 'image', text: null, layout: null, positioned: false, parentId: '2:2' },
      { ...email, nodeId: 'wrap', name: 'Empty wrapper', className: 'region-empty-wrapper', kind: 'frame', text: null, layout: null, positioned: false, parentId: '2:2' },
      { ...email, nodeId: 'badge', name: 'Badge', className: 'region-badge', kind: 'section', text: null, layout: null, positioned: true, parentId: '2:2' }
    )
    const queried = contractQuery(contract, '2:2')
    assert.ok(queried)
    assert.match(queried, /Email/)
    assert.match(queried, /Badge/)
    assert.match(queried, /Set position with \[data-node="the node id"\]/)
    assert.doesNotMatch(queried, /Icon vector/)
    assert.doesNotMatch(queried, /Empty wrapper/)
    assert.match(contractNodeText(contract, 'vec') ?? '', /Icon vector/)
    assert.match(contractPrompt(contract), /Icon vector/)
  })

  it('reads one level and cites token ids instead of the color list', () => {
    const nodes = loginNodes()
    const email = nodes['2:2']
    assert.ok(email)
    email.childIds = ['2:2a']
    email.fill = '#112233'
    nodes['2:2a'] = node({ id: '2:2a', name: 'Label', parentId: '2:2', text: 'Work', fill: '#112233', childIds: ['2:2b'], bounds: { x: 24, y: 120, width: 100, height: 20 } })
    nodes['2:2b'] = node({ id: '2:2b', name: 'Hint', parentId: '2:2a', text: 'Grandchild hint', bounds: { x: 24, y: 140, width: 80, height: 12 } })
    const contract = compileDesignContract(nodes, '2:1', 'screen-login')
    assert.ok(contract)
    const queried = contractQuery(contract, '2:2')
    assert.ok(queried)
    assert.match(queried, /Work/)
    assert.match(queried, /next=2:2a/)
    assert.match(queried, /fill color:0/)
    assert.doesNotMatch(queried, /Grandchild hint/)
    assert.doesNotMatch(queried, /#112233/)
    assert.doesNotMatch(queried, /Colors:/)
    const page = tokenPage(contract, 'colors', 0)
    assert.ok(page)
    assert.match(page, /color:0 #112233/)
  })

  it('pages token values', () => {
    const nodes = loginNodes()
    const root = nodes['2:1']
    assert.ok(root)
    for (let index = 0; index < 45; index += 1) {
      const id = `c:${index}`
      root.childIds.push(id)
      nodes[id] = node({ id, name: `Swatch ${index}`, parentId: '2:1', fill: `#${(index + 1).toString(16).padStart(6, '0')}`, bounds: { x: index, y: 0, width: 4, height: 4 } })
    }
    const contract = compileDesignContract(nodes, '2:1', 'screen-login')
    assert.ok(contract)
    const page = tokenPage(contract, 'colors', 0)
    assert.ok(page)
    assert.match(page, /color:0 /)
    assert.match(page, /offset 40/)
    const next = tokenPage(contract, 'colors', 40)
    assert.ok(next)
    assert.match(next, /color:40 /)
    assert.doesNotMatch(next, /offset/)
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
