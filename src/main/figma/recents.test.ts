import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { DesignFile, DesignNode } from '../../shared/design.ts'
import { createDesignCheckpoint, listRecents, openRecent, rememberProject } from './recents.ts'

function node(id: string, imageUrl: string | null): DesignNode {
  return {
    id,
    name: id,
    type: 'FRAME',
    parentId: null,
    childIds: [],
    bounds: null,
    renderBounds: null,
    visible: true,
    imageUrl,
    imageRef: null,
    text: null,
    fontSize: null,
    fontWeight: null,
    fill: null,
    cornerRadius: null,
    opacity: 1
  }
}

function design(fileKey: string, name: string, imageUrl: string | null = null): DesignFile {
  return {
    name,
    fileKey,
    version: '1',
    pages: [{ id: '0:1', name: 'Page 1', childIds: ['1:2'] }],
    nodes: { '1:2': node('1:2', imageUrl) },
    warnings: []
  }
}

describe('recent projects', () => {
  it('coalesces repeated checkpoints and flushes the latest dirty state', async () => {
    let writes = 0
    let latest = 0
    let saved = 0
    const checkpoint = createDesignCheckpoint(async () => { writes += 1; saved = latest }, 60_000)
    for (let index = 1; index <= 20; index += 1) {
      latest = index
      await checkpoint.mark()
    }
    assert.equal(writes, 1)
    await checkpoint.flush()
    assert.equal(writes, 2)
    assert.equal(saved, 20)
    await checkpoint.flush()
    assert.equal(writes, 2)
  })

  it('stores projects newest first and reopens the saved design', async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'figma-recents-'))
    await rememberProject(cacheDir, design('Older', 'Older file', 'design://older/thumb'), 'https://www.figma.com/design/Older/a', '2026-01-01T00:00:00.000Z')
    await rememberProject(cacheDir, design('Newer', 'Newer file'), 'https://www.figma.com/design/Newer/b', '2026-02-01T00:00:00.000Z')

    const listed = await listRecents(cacheDir)
    assert.deepEqual(listed.map((project) => project.fileKey), ['Newer', 'Older'])
    assert.equal(listed[1]?.thumbnailUrl, 'design://older/thumb')
    assert.equal(listed[0]?.name, 'Newer file')

    const opened = await openRecent(cacheDir, 'Older')
    assert.equal(opened.ok, true)
    if (!opened.ok) return
    assert.equal(opened.file.name, 'Older file')
    assert.deepEqual((await listRecents(cacheDir)).map((project) => project.fileKey), ['Older', 'Newer'])
  })

  it('updates the same file key instead of adding a duplicate', async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'figma-recents-'))
    await rememberProject(cacheDir, design('AbC', 'First'), 'https://www.figma.com/design/AbC/first', '2026-01-01T00:00:00.000Z')
    await rememberProject(cacheDir, design('Other', 'Other'), 'https://www.figma.com/design/Other/o', '2026-01-02T00:00:00.000Z')
    await rememberProject(cacheDir, design('AbC', 'Renamed'), 'https://www.figma.com/design/AbC/renamed', '2026-03-01T00:00:00.000Z')

    const listed = await listRecents(cacheDir)
    assert.deepEqual(listed.map((project) => [project.fileKey, project.name, project.url]), [
      ['AbC', 'Renamed', 'https://www.figma.com/design/AbC/renamed'],
      ['Other', 'Other', 'https://www.figma.com/design/Other/o']
    ])
  })

  it('keeps only the 30 newest projects', async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'figma-recents-'))
    for (let index = 0; index < 31; index += 1) {
      const fileKey = `File${index}`
      await rememberProject(
        cacheDir,
        design(fileKey, fileKey),
        `https://www.figma.com/design/${fileKey}/n`,
        new Date(Date.UTC(2026, 0, index + 1)).toISOString()
      )
    }

    const listed = await listRecents(cacheDir)
    assert.equal(listed.length, 30)
    assert.equal(listed[0]?.fileKey, 'File30')
    assert.equal(listed.some((project) => project.fileKey === 'File0'), false)
  })

  it('reports a missing or corrupt design file', async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'figma-recents-'))
    await rememberProject(cacheDir, design('Missing', 'Gone'), 'https://www.figma.com/design/Missing/g', '2026-01-01T00:00:00.000Z')
    await rememberProject(cacheDir, design('Broken', 'Broken'), 'https://www.figma.com/design/Broken/b', '2026-01-02T00:00:00.000Z')
    await fs.rm(path.join(cacheDir, 'files', 'Missing', 'design.json'))
    await fs.writeFile(path.join(cacheDir, 'files', 'Broken', 'design.json'), '{')

    const missing = await openRecent(cacheDir, 'Missing')
    const broken = await openRecent(cacheDir, 'Broken')
    assert.deepEqual(missing, { ok: false, message: 'This project could not be opened. Import it again.' })
    assert.deepEqual(broken, { ok: false, message: 'This project could not be opened. Import it again.' })
  })
})
