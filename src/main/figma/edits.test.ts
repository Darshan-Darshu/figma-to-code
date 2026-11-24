import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { editsPath, readEditsFile, writeEditsFile } from './edits.ts'

describe('edit files', () => {
  it('rejects a file key that could escape the cache', () => {
    assert.equal(editsPath('/tmp/cache', '../secrets'), null)
    assert.equal(editsPath('/tmp/cache', 'AbC123'), path.resolve('/tmp/cache', 'AbC123', 'edits.json'))
  })

  it('round-trips a document and reports a corrupt file', async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'figma-edits-'))
    assert.deepEqual(await readEditsFile(cacheDir, 'AbC'), { status: 'missing' })
    await writeEditsFile(cacheDir, 'AbC', { fileKey: 'AbC' })
    assert.deepEqual(await readEditsFile(cacheDir, 'AbC'), { status: 'ok', value: { fileKey: 'AbC' } })
    const filePath = editsPath(cacheDir, 'AbC')
    assert.ok(filePath)
    await fs.writeFile(filePath, '{')
    assert.deepEqual(await readEditsFile(cacheDir, 'AbC'), { status: 'corrupt' })
  })
})
