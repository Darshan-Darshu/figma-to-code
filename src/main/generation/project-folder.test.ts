import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { readProjectFolder, saveProjectFolder } from './project-folder.ts'

describe('project folder', () => {
  it('remembers the selected folder for the same Figma file', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-folder-'))
    const project = await mkdtemp(path.join(root, 'project-'))
    const saved = await saveProjectFolder(root, 'file', project)
    assert.equal(saved.ok, true)
    assert.equal(await readProjectFolder(root, 'file'), project)
    assert.equal(await readProjectFolder(root, 'other'), null)
  })
})
