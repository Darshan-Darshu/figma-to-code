import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { patchContents } from './patch.ts'

describe('patchContents', () => {
  it('replaces one exact snippet', () => {
    const patched = patchContents('const name = "emial"\n', 'emial', 'email')
    assert.equal(patched.ok, true)
    if (!patched.ok) return
    assert.equal(patched.contents, 'const name = "email"\n')
  })

  it('refuses a snippet that is missing or repeated', () => {
    assert.match(patchContents('const name = "email"\n', 'emial', 'email').ok ? '' : 'not found', /not found/)
    const repeated = patchContents('email email', 'email', 'mail')
    assert.equal(repeated.ok, false)
    if (repeated.ok) return
    assert.match(repeated.text, /more than once/)
    assert.match(patchContents('email', '', 'mail').ok ? '' : 'needs the text', /needs the text/)
  })
})
