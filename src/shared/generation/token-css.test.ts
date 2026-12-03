import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { evaluateChecks } from './checks.ts'
import { declarationsFromContracts, invalidCustomProperties, stylesheetForCriteria } from './token-css.ts'
import { compileDesignContract } from './design-contract.ts'
import type { DesignContract } from './design-contract.ts'
import type { DesignNode } from '../design.ts'
import type { GenerationTask, ProjectSpec } from './types.ts'

describe('stylesheetForCriteria', () => {
  it('turns one legacy fill line into a custom property and keeps a repeated size once', () => {
    const css = stylesheetForCriteria(['fill #091c61 on 5401:10221', 'fontSize 16 on 2:2', 'fontSize 16 on 2:3'])
    assert.match(css, /--color-091c61: #091c61;/)
    assert.equal(css.split('--font-size-16').length - 1, 1)
    assert.doesNotMatch(css, /5401:10221/)
    const task: GenerationTask = {
      id: 'design-tokens',
      title: 'Implement design tokens',
      kind: 'ui',
      phase: 'foundation',
      dependsOn: [],
      screenId: null,
      operationIds: [],
      files: ['src/lib/tokens/tokens.css'],
      checks: ['design-tokens'],
      requirementIds: [],
      acceptanceCriteria: ['fill #091c61 on 5401:10221']
    }
    const spec = { schemaVersion: 1, fileKey: 'file', revision: 1, screens: [], operations: [], gaps: [] } satisfies ProjectSpec
    const [check] = evaluateChecks(task, spec, new Map([[task.files[0]!, css]]), 0)
    assert.equal(check?.passed, true)
  })

  it('keeps decimal values while encoding decimal and negative token names safely', () => {
    const css = stylesheetForCriteria(['fontSize 14.5', 'radius -0.5'])
    assert.match(css, /--font-size-14-5: 14\.5px;/)
    assert.match(css, /--radius-negative-0-5: -0\.5px;/)
    assert.doesNotMatch(css, /--[a-z-]+\d+\.\d+/)
  })

  it('emits complete CSS shadow tokens with color and pixel units', () => {
    const nodes = {
      root: {
        id: 'root', name: 'Root', type: 'FRAME', parentId: null, childIds: [],
        bounds: { x: 0, y: 0, width: 100, height: 100 }, renderBounds: null, visible: true,
        imageUrl: null, imageRef: null, text: null, fontSize: null, fontWeight: null,
        fill: null, cornerRadius: null, opacity: 1,
        inspect: {
          fillStyle: null, textStyle: null, effectStyle: null, fontFamily: null,
          lineHeight: 18.2, letterSpacing: 0.14, textAlign: null, textCase: null,
          fills: [], stroke: null,
          effects: [{ type: 'shadow', color: '#111111', offsetX: 0, offsetY: 8, blur: 30, spread: 0 }],
          corners: null, layout: null, componentName: null, variants: []
        }
      } satisfies DesignNode
    }
    const contract = compileDesignContract(nodes, 'root', 'screen')
    assert.ok(contract)
    const declarations = declarationsFromContracts([contract])
    assert.ok(declarations.includes('--line-height-18-2: 18.2px;'))
    assert.ok(declarations.includes('--letter-spacing-0-14: 0.14px;'))
    assert.ok(declarations.includes('--shadow-0px-8px-30px-0px-111111: 0px 8px 30px 0px #111111;'))
    assert.ok(contract.tokens.shadows.includes('0px 8px 30px 0px #111111'))
  })

  it('writes a legal custom property name for fractional space', () => {
    const css = declarationsFromContracts([contract({ space: [6.230768203735352, 6] })]).join('\n')
    assert.match(css, /--space-6: 6px;/)
    assert.match(css, /--space-6-230768203735352: 6\.230768203735352px;/)
    assert.equal(invalidCustomProperties(css).length, 0)
    assert.doesNotMatch(css, /--space-6\./)
  })

  it('keeps a fractional font size exact and removes the dot from its name', () => {
    const css = stylesheetForCriteria(['fontSize 13.5'])
    assert.match(css, /--font-size-13-5: 13\.5px;/)
    assert.doesNotMatch(css, /--font-size-13\.5/)
    assert.equal(invalidCustomProperties(css).length, 0)
  })

  it('leaves a two-word family unquoted and quotes a family that is not an ident', () => {
    const css = declarationsFromContracts([contract({
      type: [
        { fontFamily: 'Buenos Aires', fontSize: null, fontWeight: null, lineHeight: null, letterSpacing: null },
        { fontFamily: '01 Display', fontSize: null, fontWeight: null, lineHeight: null, letterSpacing: null }
      ]
    })]).join('\n')
    assert.match(css, /--font-family-buenos-aires: Buenos Aires;/)
    assert.match(css, /--font-family-01-display: "01 Display";/)
  })

  it('gives a unitless shadow pixel lengths and a name without dots', () => {
    const css = declarationsFromContracts([contract({ shadows: ['0 21.6 32.4 0'] })]).join('\n')
    assert.equal(css, '--shadow-0-22px-32px-0: 0 22px 32px 0;')
    assert.equal(invalidCustomProperties(`  --space-6.23: 6.23px;`).map((item) => `${item.line}:${item.text}`).join('\n'), '1:--space-6.23: 6.23px;')
  })
})

function contract(tokens: Partial<DesignContract['tokens']>): DesignContract {
  return {
    screenId: 'screen',
    frame: { nodeId: '1', width: 1, height: 1, fill: null },
    tokens: { colors: [], type: [], space: [], radii: [], shadows: [], ...tokens },
    nodes: [],
    sections: []
  }
}
