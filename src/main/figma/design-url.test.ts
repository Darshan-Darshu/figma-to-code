import assert from 'node:assert/strict'
import path from 'node:path'
import { describe, it } from 'node:test'
import { designAssetPath, designAssetUrl } from './design-url.ts'

describe('design asset paths', () => {
  it('maps a node id with a colon onto a file inside the cache', () => {
    const cacheDir = path.resolve('/tmp/figma-cache')
    const assetUrl = designAssetUrl('AbCdEf123456', '15', '1:2')
    const filePath = designAssetPath(cacheDir, assetUrl)
    assert.equal(filePath, path.join(cacheDir, 'AbCdEf123456', '15', 'images', '1%3A2.svg'))
  })

  it('rejects a URL that leaves the cache directory', () => {
    const cacheDir = path.resolve('/tmp/figma-cache')
    assert.equal(designAssetPath(cacheDir, 'https://example.com/AbCdEf123456/15/1%3A2.svg'), null)
    assert.equal(designAssetPath(cacheDir, 'design://asset/AbCdEf123456/../15/1%3A2.svg'), null)
  })
})
