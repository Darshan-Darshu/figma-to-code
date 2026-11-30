import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { evaluateChecks } from './checks.ts'
import { stylesheetForCriteria } from './token-css.ts'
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
})
