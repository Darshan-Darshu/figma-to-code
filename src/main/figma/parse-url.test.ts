import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { FigmaUrlError, parseFigmaFileUrl } from './parse-url.ts'

describe('parseFigmaFileUrl', () => {
  it('reads a design file key', () => {
    assert.deepEqual(parseFigmaFileUrl('https://www.figma.com/design/AbCdEf123456/My-File?node-id=1-2'), {
      fileKey: 'AbCdEf123456'
    })
  })

  it('reads a legacy file URL', () => {
    assert.equal(parseFigmaFileUrl('https://figma.com/file/Abc123/Name').fileKey, 'Abc123')
  })

  it('rejects FigJam boards', () => {
    assert.throws(() => parseFigmaFileUrl('https://www.figma.com/board/Abc123/Jam'), FigmaUrlError)
  })

  it('rejects other hosts', () => {
    assert.throws(() => parseFigmaFileUrl('https://example.com/design/Abc123/Name'), FigmaUrlError)
  })
})
