import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { loginGenerationInput } from '../../shared/generation/login-fixture.ts'
import { compileProjectSpec } from '../../shared/generation/spec.ts'
import { designAssetPath } from '../figma/design-url.ts'
import { copyScreenFrames } from './frames.ts'

describe('copyScreenFrames', () => {
  it('copies the default frame PNG into the blueprint', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-frames-'))
    const cacheDir = path.join(root, 'cache')
    const blueprintDir = path.join(root, 'blueprint')
    const input = loginGenerationInput()
    const design = input.design
    assert.ok(design)
    const imageUrl = 'design://asset/file/1/2%3A1.png'
    design.nodes['2:1']!.imageUrl = imageUrl
    const source = designAssetPath(cacheDir, imageUrl)
    assert.ok(source)
    await mkdir(path.dirname(source), { recursive: true })
    await writeFile(source, 'png')
    const copied = await copyScreenFrames({
      blueprintDir,
      cacheDir,
      spec: compileProjectSpec(input),
      design
    })
    assert.deepEqual(copied, ['screen-login'])
    assert.equal(await readFile(path.join(blueprintDir, 'design', 'frames', 'screen-login.png'), 'utf8'), 'png')
  })
})