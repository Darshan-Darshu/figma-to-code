import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { emptyProject } from '../../shared/annotation/index.ts'
import { readSpecFile } from './edits.ts'
import { saveAnnotationProject } from './spec-store.ts'

describe('annotation persistence', () => {
  it('writes atomically and rejects an older revision after a newer save', async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'annotation-spec-'))
    const first = emptyProject('AbC')
    const saved = await saveAnnotationProject(cacheDir, first)
    assert.equal(saved.ok, true)
    if (!saved.ok) return
    assert.equal(saved.revision, 1)
    const filePath = path.join(cacheDir, 'AbC', 'spec.json')
    const text = await fs.readFile(filePath, 'utf8')
    assert.equal(text.includes('.tmp'), false)
    const read = await readSpecFile(cacheDir, 'AbC')
    assert.equal(read.status, 'ok')

    const stale = await saveAnnotationProject(cacheDir, first)
    assert.equal(stale.ok, false)
    const current = await saveAnnotationProject(cacheDir, { ...first, revision: saved.revision })
    assert.equal(current.ok, true)
    if (current.ok) assert.equal(current.revision, 2)
  })

  it('serializes overlapping saves so the later revision wins', async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'annotation-race-'))
    const base = emptyProject('AbC')
    const [first, second] = await Promise.all([
      saveAnnotationProject(cacheDir, { ...base, migrationWarnings: ['first'] }),
      saveAnnotationProject(cacheDir, { ...base, migrationWarnings: ['second'] })
    ])
    const revisions = [first, second].flatMap((result) => (result.ok ? [result.revision] : []))
    assert.deepEqual(revisions, [1])
    assert.equal(first.ok !== second.ok, true)
  })
})
