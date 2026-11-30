import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { classifyToolResult, rememberRejection } from './tool-result.ts'

describe('classifyToolResult', () => {
  it('names a missed patch and a refused path', () => {
    assert.equal(classifyToolResult({ ok: false, text: 'The snippet was not found. Read the file and patch the exact lines.' }).code, 'not_found')
    assert.equal(classifyToolResult({ ok: false, text: 'The snippet appears more than once. Include more surrounding lines.' }).code, 'ambiguous')
    assert.equal(classifyToolResult({ ok: false, text: 'Rejected src/App.tsx.' }).code, 'rejected')
    assert.equal(classifyToolResult({ ok: true, text: 'Wrote src/App.tsx.' }).code, 'ok')
    assert.equal(classifyToolResult({ ok: false, text: 'install failed', code: 'failed' }).code, 'failed')
  })

  it('keeps the latest rejections', () => {
    const notes = rememberRejection(rememberRejection([], 'not_found: missing'), 'rejected: outside')
    assert.deepEqual(notes, ['not_found: missing', 'rejected: outside'])
  })
})
