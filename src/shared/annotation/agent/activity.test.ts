import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { imageLine, passageLine } from './activity.ts'

describe('activity lines', () => {
  it('shows a skipped image and the documents that were used', () => {
    assert.equal(imageLine('Image matching skipped. Pull qwen3-vl:8b to enable it.', false), 'Image matching skipped. Pull qwen3-vl:8b to enable it.')
    assert.equal(imageLine(null, true), 'Image suggests another layer.')
    assert.equal(passageLine([{ documentName: 'login.md' }, { documentName: 'login.md' }], null), 'Used 2 passages from login.md.')
  })
})
