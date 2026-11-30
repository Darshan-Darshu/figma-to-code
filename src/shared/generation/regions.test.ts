import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { DesignNode, NodeInspect, NodeLayout } from '../design.ts'
import { loginGenerationInput } from './login-fixture.ts'
import { regionBrief, screenRegions } from './regions.ts'
import { compileProjectSpec } from './spec.ts'

describe('screenRegions', () => {
  it('classifies a dashboard into sidebar, header, cards, chart, and section', () => {
    const regions = screenRegions(dashboardNodes(), 'frame')
    assert.deepEqual(regions.map((region) => region.kind), ['sidebar', 'header', 'cards', 'chart', 'section'])
    assert.deepEqual(regions.map((region) => region.className), [
      'region-nav',
      'region-top',
      'region-cards',
      'region-revenue-chart',
      'region-users-by-country'
    ])
    assert.equal(regions[0]?.fill, '#0b1739')
    assert.deepEqual(regions[0]?.layout, { direction: 'vertical', gap: 12, paddingTop: 24, paddingRight: 16, paddingBottom: 24, paddingLeft: 16 })
    assert.deepEqual(regions[0]?.texts.map((text) => text.text), ['Dashboard', 'Reports'])
    assert.deepEqual(regions[1]?.texts[0], { text: 'Welcome back, John', fontSize: 24, fontWeight: 600, fill: '#ffffff' })
    assert.deepEqual(regions[2]?.texts.map((text) => text.text), ['Total sessions', 'Active users', 'Revenue'])
    assert.equal(regions.some((region) => region.name === 'Icon'), false)
    assert.equal(regions.some((region) => region.name === 'Hidden'), false)
    assert.equal(regions.some((region) => region.name === 'Loose'), false)
  })

  it('keeps the sidebar and header when later boxes would pass twelve regions', () => {
    const regions = screenRegions(cappedNodes(), 'frame')
    assert.equal(regions.length, 12)
    assert.equal(regions[0]?.kind, 'sidebar')
    assert.equal(regions[1]?.kind, 'header')
    assert.equal(regions.at(-1)?.name, 'Block 9')
    assert.equal(regions.some((region) => region.name === 'Block 14'), false)
  })

  it('turns the fourth chart into a section', () => {
    const regions = screenRegions(chartNodes(), 'frame')
    assert.equal(regions.filter((region) => region.kind === 'chart').length, 3)
    assert.equal(regions.at(-1)?.kind, 'section')
    assert.equal(regions.at(-1)?.name, 'Chart D')
  })

  it('reads regions inside a single full-frame wrapper', () => {
    const regions = screenRegions(wrappedNodes(), 'frame')
    assert.equal(regions.some((region) => region.kind === 'sidebar'), true)
    assert.equal(regions.some((region) => region.kind === 'section'), true)
    assert.equal(regions.some((region) => region.name === 'Shell'), false)
  })

  it('returns no regions for an empty frame', () => {
    assert.deepEqual(screenRegions(undefined, 'frame'), [])
    assert.deepEqual(screenRegions({}, 'missing'), [])
    const textOnly = {
      frame: node({ id: 'frame', name: 'Frame', type: 'FRAME', childIds: ['label'], bounds: box(0, 0, 400, 640) }),
      label: node({ id: 'label', name: 'Loose', type: 'TEXT', parentId: 'frame', text: 'Hello', bounds: box(10, 10, 80, 20) })
    }
    assert.deepEqual(screenRegions(textOnly, 'frame'), [])
  })

  it('numbers a repeated region name', () => {
    const regions = screenRegions(duplicateNodes(), 'frame')
    assert.deepEqual(regions.map((region) => region.className), ['region-panel', 'region-panel-2'])
  })

  it('stores the login regions on the compiled screen', () => {
    const spec = compileProjectSpec(loginGenerationInput())
    const login = spec.screens.find((screen) => screen.name === 'Login')
    assert.deepEqual(login?.regions?.map((region) => [region.kind, region.className]), [
      ['header', 'region-email'],
      ['section', 'region-password'],
      ['section', 'region-login']
    ])
  })
})

describe('regionBrief', () => {
  it('names each class and tells the model to style charts without a chart library', () => {
    const spec = compileProjectSpec(loginGenerationInput())
    const login = spec.screens.find((screen) => screen.name === 'Login')
    assert.ok(login)
    const brief = regionBrief(login)
    assert.match(brief, /Style the screen in its CSS file/)
    assert.match(brief, /Do not add a chart library/)
    assert.match(brief, /region-email header "Email"/)
    const dashboard = regionBrief({
      id: 'screen',
      name: 'Dashboard',
      route: '/',
      frames: [],
      fields: [],
      queries: [],
      actions: [],
      visibleText: [],
      regions: screenRegions(dashboardNodes(), 'frame')
    })
    assert.match(dashboard, /region-nav sidebar "Nav" fill #0b1739 layout vertical gap 12 padding 24 16 24 16/)
    assert.match(dashboard, /Welcome back, John \(24\/600 #ffffff\)/)
  })
})

function dashboardNodes(): Record<string, DesignNode> {
  const frame = node({
    id: 'frame',
    name: 'Dashboard',
    type: 'FRAME',
    childIds: ['nav', 'top', 'card-a', 'card-b', 'card-c', 'chart', 'section', 'icon', 'hidden', 'loose'],
    bounds: box(0, 0, 1440, 1851),
    fill: '#081028'
  })
  return {
    frame,
    nav: node({
      id: 'nav',
      name: 'Nav',
      type: 'FRAME',
      parentId: 'frame',
      childIds: ['nav-dash', 'nav-reports'],
      bounds: box(0, 0, 240, 1851),
      fill: '#0b1739',
      inspect: inspect(layout('vertical', 12, 24, 16, 24, 16))
    }),
    'nav-dash': text('nav-dash', 'nav', 'Dashboard', 24, 40, 16, 500, '#ffffff'),
    'nav-reports': text('nav-reports', 'nav', 'Reports', 24, 80, 16, 500, '#ffffff'),
    top: node({ id: 'top', name: 'Top', type: 'FRAME', parentId: 'frame', childIds: ['welcome'], bounds: box(240, 0, 1200, 80) }),
    welcome: text('welcome', 'top', 'Welcome back, John', 280, 20, 24, 600, '#ffffff'),
    'card-a': card('card-a', 'Total sessions', 264),
    'card-a-label': text('card-a-label', 'card-a', 'Total sessions', 280, 150, 14, 500, '#ffffff'),
    'card-b': card('card-b', 'Active users', 580),
    'card-b-label': text('card-b-label', 'card-b', 'Active users', 596, 150, 14, 500, '#ffffff'),
    'card-c': card('card-c', 'Revenue', 896),
    'card-c-label': text('card-c-label', 'card-c', 'Revenue', 912, 150, 14, 500, '#ffffff'),
    chart: node({
      id: 'chart',
      name: 'Revenue chart',
      type: 'FRAME',
      parentId: 'frame',
      childIds: ['chart-title'],
      bounds: box(264, 320, 900, 420),
      fill: '#12203a'
    }),
    'chart-title': text('chart-title', 'chart', 'Reports overview', 280, 340, 18, 600, '#ffffff'),
    section: node({
      id: 'section',
      name: 'Users by country',
      type: 'FRAME',
      parentId: 'frame',
      childIds: ['users', 'country', 'share', 'count'],
      bounds: box(264, 780, 1100, 400)
    }),
    users: text('users', 'section', 'Users', 280, 800, 14, 400, '#ffffff'),
    country: text('country', 'section', 'Country', 400, 800, 14, 400, '#ffffff'),
    share: text('share', 'section', 'Share', 520, 800, 14, 400, '#ffffff'),
    count: text('count', 'section', 'Count', 640, 800, 14, 400, '#ffffff'),
    icon: node({ id: 'icon', name: 'Icon', type: 'FRAME', parentId: 'frame', bounds: box(20, 20, 16, 16) }),
    hidden: node({ id: 'hidden', name: 'Hidden', type: 'FRAME', parentId: 'frame', visible: false, bounds: box(300, 400, 800, 600) }),
    loose: node({ id: 'loose', name: 'Loose', type: 'TEXT', parentId: 'frame', text: 'Loose label', bounds: box(300, 200, 200, 40) })
  }
}

function cappedNodes(): Record<string, DesignNode> {
  const blocks = Array.from({ length: 15 }, (_, index) => `block-${index}`)
  const nodes: Record<string, DesignNode> = {
    frame: node({
      id: 'frame',
      name: 'Dashboard',
      type: 'FRAME',
      childIds: ['nav', 'top', ...blocks],
      bounds: box(0, 0, 1440, 1851)
    }),
    nav: node({ id: 'nav', name: 'Nav', type: 'FRAME', parentId: 'frame', bounds: box(0, 0, 240, 1851) }),
    top: node({ id: 'top', name: 'Top', type: 'FRAME', parentId: 'frame', bounds: box(240, 0, 1200, 80) })
  }
  blocks.forEach((id, index) => {
    nodes[id] = node({ id, name: `Block ${index}`, type: 'FRAME', parentId: 'frame', bounds: box(300, 400 + index * 90, 400, 120) })
  })
  return nodes
}

function chartNodes(): Record<string, DesignNode> {
  const names = ['Chart A', 'Chart B', 'Chart C', 'Chart D']
  const nodes: Record<string, DesignNode> = {
    frame: node({ id: 'frame', name: 'Frame', type: 'FRAME', childIds: names.map((_, index) => `chart-${index}`), bounds: box(0, 0, 1000, 1000) })
  }
  names.forEach((name, index) => {
    const id = `chart-${index}`
    nodes[id] = node({ id, name, type: 'FRAME', parentId: 'frame', bounds: box(100, index * 250, 400, 200) })
  })
  return nodes
}

function wrappedNodes(): Record<string, DesignNode> {
  return {
    frame: node({ id: 'frame', name: 'Frame', type: 'FRAME', childIds: ['shell'], bounds: box(0, 0, 1000, 800) }),
    shell: node({ id: 'shell', name: 'Shell', type: 'FRAME', parentId: 'frame', childIds: ['nav', 'body'], bounds: box(0, 0, 1000, 800) }),
    nav: node({ id: 'nav', name: 'Nav', type: 'FRAME', parentId: 'shell', bounds: box(0, 0, 200, 800) }),
    body: node({
      id: 'body',
      name: 'Users by country',
      type: 'FRAME',
      parentId: 'shell',
      childIds: ['t1', 't2', 't3', 't4'],
      bounds: box(220, 200, 700, 400)
    }),
    t1: text('t1', 'body', 'Users', 240, 220, 14, 400, '#111111'),
    t2: text('t2', 'body', 'Country', 360, 220, 14, 400, '#111111'),
    t3: text('t3', 'body', 'Share', 480, 220, 14, 400, '#111111'),
    t4: text('t4', 'body', 'Count', 600, 220, 14, 400, '#111111')
  }
}

function duplicateNodes(): Record<string, DesignNode> {
  return {
    frame: node({ id: 'frame', name: 'Frame', type: 'FRAME', childIds: ['a', 'b'], bounds: box(0, 0, 800, 600) }),
    a: node({ id: 'a', name: 'Panel', type: 'FRAME', parentId: 'frame', childIds: ['a1', 'a2', 'a3', 'a4'], bounds: box(40, 40, 300, 200) }),
    b: node({ id: 'b', name: 'Panel', type: 'FRAME', parentId: 'frame', childIds: ['b1', 'b2', 'b3', 'b4'], bounds: box(40, 280, 300, 200) }),
    a1: text('a1', 'a', 'One', 50, 50, 14, 400, '#111'),
    a2: text('a2', 'a', 'Two', 90, 50, 14, 400, '#111'),
    a3: text('a3', 'a', 'Three', 130, 50, 14, 400, '#111'),
    a4: text('a4', 'a', 'Four', 170, 50, 14, 400, '#111'),
    b1: text('b1', 'b', 'Five', 50, 300, 14, 400, '#111'),
    b2: text('b2', 'b', 'Six', 90, 300, 14, 400, '#111'),
    b3: text('b3', 'b', 'Seven', 130, 300, 14, 400, '#111'),
    b4: text('b4', 'b', 'Eight', 170, 300, 14, 400, '#111')
  }
}

function card(id: string, _label: string, x: number): DesignNode {
  return node({
    id,
    name: 'Metric',
    type: 'FRAME',
    parentId: 'frame',
    childIds: [`${id}-label`],
    bounds: box(x, 120, 300, 160),
    fill: '#12203a'
  })
}

function text(id: string, parentId: string, value: string, x: number, y: number, fontSize: number, fontWeight: number, fill: string): DesignNode {
  return node({ id, name: value, type: 'TEXT', parentId, text: value, bounds: box(x, y, 120, 24), fontSize, fontWeight, fill })
}

function box(x: number, y: number, width: number, height: number) {
  return { x, y, width, height }
}

function layout(direction: NodeLayout['direction'], gap: number, top: number, right: number, bottom: number, left: number): NodeLayout {
  return {
    direction,
    gap,
    paddingTop: top,
    paddingRight: right,
    paddingBottom: bottom,
    paddingLeft: left,
    primaryAlign: 'MIN',
    counterAlign: 'MIN',
    horizontal: null,
    vertical: null
  }
}

function inspect(value: NodeLayout): NodeInspect {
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
    layout: value,
    componentName: null,
    variants: []
  }
}

function node(input: Partial<DesignNode> & Pick<DesignNode, 'id' | 'name'>): DesignNode {
  return {
    type: 'FRAME',
    parentId: null,
    childIds: [],
    bounds: null,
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
