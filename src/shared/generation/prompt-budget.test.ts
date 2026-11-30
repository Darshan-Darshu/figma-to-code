import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { renderPrompt } from './prompt-budget.ts'

describe('renderPrompt', () => {
  it('keeps the tail of a long error and drops the lower section', () => {
    const error = `HEAD_MARKER${'A'.repeat(6_000)}TAIL_MARKER`
    const rendered = renderPrompt([
      { id: 'error', priority: 100, text: error, truncate: 'tail' },
      { id: 'file', priority: 10, text: 'FILE_MARKER', truncate: 'drop' }
    ], 4_000)
    assert.ok(rendered.text.length <= 4_000)
    assert.match(rendered.text, /TAIL_MARKER/)
    assert.doesNotMatch(rendered.text, /HEAD_MARKER/)
    assert.doesNotMatch(rendered.text, /FILE_MARKER/)
    assert.deepEqual(rendered.dropped, ['file'])
  })

  it('keeps a short high-priority section ahead of a lower one', () => {
    const rendered = renderPrompt([
      { id: 'rule', priority: 90, text: 'Patch the file.', truncate: 'drop' },
      { id: 'note', priority: 10, text: 'Older turn.', truncate: 'drop' }
    ], 20)
    assert.match(rendered.text, /Patch the file/)
    assert.doesNotMatch(rendered.text, /Older turn/)
    assert.deepEqual(rendered.dropped, ['note'])
  })
})
