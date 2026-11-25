import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { toolFromShortcut } from './toolbar.ts'

describe('toolbar shortcuts', () => {
  it('resolves modified shortcuts before the plain key', () => {
    assert.equal(toolFromShortcut({ key: 'S', shiftKey: true }), 'section')
    assert.equal(toolFromShortcut({ key: 's' }), 'slice')
    assert.equal(toolFromShortcut({ key: 'L', shiftKey: true }), 'arrow')
    assert.equal(toolFromShortcut({ key: 'l' }), 'line')
    assert.equal(toolFromShortcut({ key: 'k', shiftKey: true, metaKey: true }), 'image')
    assert.equal(toolFromShortcut({ key: 'K', shiftKey: true, ctrlKey: true }), 'image')
    assert.equal(toolFromShortcut({ key: 'k' }), 'scale')
    assert.equal(toolFromShortcut({ key: 'k', metaKey: true }), null)
  })
})
