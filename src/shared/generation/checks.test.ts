import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { evaluateChecks } from './checks.ts'
import type { GenerationTask, ProjectSpec, SpecScreen } from './types.ts'

const FILE = 'src/components/screens/Screen02Screen.tsx'
const TOKEN = 'src/lib/tokens/tokens.css'

describe('design token check', () => {
  it('rejects a placeholder that mentions the hex without the custom property', () => {
    const task = tokenTask(['--color-091c61: #091c61;'])
    const [check] = evaluateChecks(task, specFor([]), new Map([[TOKEN, '/* Design tokens are filled from the approved spec. #091c61; */\n']]), 0)
    assert.equal(check?.passed, false)
    assert.match(check?.detail ?? '', /--color-091c61: #091c61;/)
  })

  it('accepts a legacy fill criterion when the token file contains the hex', () => {
    const task = tokenTask(['fill #091c61 on 5401:10221'])
    const [check] = evaluateChecks(task, specFor([]), new Map([[TOKEN, ':root {\n  --color-091c61: #091c61;\n}\n']]), 0)
    assert.equal(check?.passed, true)
  })
})

describe('layout check', () => {
  it('fails a placeholder that omits the Figma labels', () => {
    const [check] = evaluateChecks(layoutTask(), specFor(['Reports overview']), new Map([[FILE, '<h1>Screen 02</h1>']]), 0)
    assert.equal(check?.passed, false)
    assert.match(check?.detail ?? '', /Reports overview/)
  })

  it('fails empty styles', () => {
    const source = 'import \'./Screen02Screen.css\'\n<main data-screen="screen-02" style={{}}>Reports overview</main>'
    const [check] = evaluateChecks(layoutTask(), specFor(['Reports overview']), new Map([[FILE, source]]), 0)
    assert.equal(check?.passed, false)
    assert.match(check?.detail ?? '', /empty styles/)
  })

  it('fails a missing frame fill', () => {
    const spec = specFor(['Reports overview'])
    spec.screens[0]!.frames = [{ nodeId: 'frame', role: 'default', featureName: 'default', name: 'Frame', text: null, bounds: null, fontSize: null, fill: '#081028' }]
    const source = 'import \'./Screen02Screen.css\'\n<main data-screen="screen-02">Reports overview</main>'
    const [check] = evaluateChecks(layoutTask(), spec, new Map([[FILE, source]]), 0)
    assert.equal(check?.passed, false)
    assert.match(check?.detail ?? '', /#081028/)
  })

  it('fails a missing region class', () => {
    const spec = specFor(['Reports overview'])
    spec.screens[0]!.regions = [{ className: 'region-nav', name: 'Nav', kind: 'sidebar', fill: null, layout: null, texts: [] }]
    const source = 'import \'./Screen02Screen.css\'\n<main data-screen="screen-02">Reports overview</main>'
    const [check] = evaluateChecks(layoutTask(), spec, new Map([[FILE, source]]), 0)
    assert.equal(check?.passed, false)
    assert.match(check?.detail ?? '', /region-nav/)
  })

  it('passes when the CSS import, fill, classes, and labels are present', () => {
    const spec = specFor(['Reports overview', 'Total sessions'])
    spec.screens[0]!.frames = [{ nodeId: 'frame', role: 'default', featureName: 'default', name: 'Frame', text: null, bounds: null, fontSize: null, fill: '#081028' }]
    spec.screens[0]!.regions = [{ className: 'region-nav', name: 'Nav', kind: 'sidebar', fill: '#0b1739', layout: null, texts: [] }]
    const source = 'import \'./Screen02Screen.css\'\n<main data-screen="screen-02" className="region-nav">Reports overview Total sessions #081028</main>'
    const [check] = evaluateChecks(layoutTask(), spec, new Map([[FILE, source]]), 0)
    assert.equal(check?.passed, true)
  })

  it('passes a screen with no labels when the screen marker and stylesheet are present', () => {
    const source = 'import \'./Screen02Screen.css\'\n<main data-screen="screen-02"></main>'
    const [check] = evaluateChecks(layoutTask(), specFor([]), new Map([[FILE, source]]), 0)
    assert.equal(check?.passed, true)
  })
})

function tokenTask(criteria: string[]): GenerationTask {
  return {
    id: 'design-tokens',
    title: 'Implement design tokens',
    kind: 'ui',
    phase: 'foundation',
    dependsOn: [],
    screenId: null,
    operationIds: [],
    files: [TOKEN],
    checks: ['design-tokens'],
    requirementIds: ['REQ-design-tokens'],
    acceptanceCriteria: criteria
  }
}

function layoutTask(): GenerationTask {
  return {
    id: 'screen-02-screen',
    title: 'screen-02 screen',
    kind: 'ui',
    phase: 'screen',
    dependsOn: [],
    screenId: 'screen-02',
    operationIds: [],
    files: [FILE],
    checks: ['screen-02-layout'],
    requirementIds: [],
    acceptanceCriteria: []
  }
}

function specFor(labels: string[]): ProjectSpec {
  const screen: SpecScreen = {
    id: 'screen-02',
    name: 'screen-02',
    route: '/route-02',
    frames: [],
    fields: [],
    queries: [],
    actions: [],
    visibleText: labels.map((text) => ({ text, path: null }))
  }
  return { schemaVersion: 1, fileKey: 'file', revision: 1, screens: [screen], operations: [], gaps: [] }
}
