import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { emptyProject } from '../../shared/annotation/index.ts'
import { applyAnnotationMerge } from '../../shared/annotation/versions.ts'
import type { NodeAnnotation } from '../../shared/annotation/types.ts'
import { readSpecFile } from './edits.ts'
import { replaceAnnotationProject, saveAnnotationProject } from './spec-store.ts'
import { deleteAnnotationVersion, listAnnotationVersions, readAnnotationVersion, renameAnnotationVersion, saveAnnotationVersion, updateAnnotationVersion } from './version-store.ts'

describe('annotation version store', () => {
  it('saves a snapshot without changing the working file and opens it as the next revision', async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'annotation-version-'))
    const project = emptyProject('AbC')
    project.annotations = [note('note-1', 'Keep this note')]
    const saved = await saveAnnotationProject(cacheDir, project)
    assert.equal(saved.ok, true)
    if (!saved.ok) return
    const version = await saveAnnotationVersion(cacheDir, { ...project, revision: saved.revision })
    assert.equal(version.ok, true)
    if (!version.ok) return
    assert.equal(version.entry.number, 1)
    assert.equal(version.entry.name, 'Version 1')
    const working = await readSpecFile(cacheDir, 'AbC')
    assert.equal(working.status, 'ok')
    if (working.status !== 'ok') return
    const before = JSON.stringify(working.value)
    const second = await saveAnnotationVersion(cacheDir, { ...project, revision: saved.revision, annotations: [] })
    assert.equal(second.ok, true)
    if (!second.ok) return
    assert.equal(second.entry.number, 2)
    assert.equal(JSON.stringify((await readSpecFile(cacheDir, 'AbC')).status === 'ok' ? (await readSpecFile(cacheDir, 'AbC')) : null) !== '', true)
    const reread = await readSpecFile(cacheDir, 'AbC')
    assert.equal(reread.status, 'ok')
    if (reread.status !== 'ok') return
    assert.equal(JSON.stringify(reread.value), before)
    const opened = await readAnnotationVersion(cacheDir, 'AbC', version.entry.id)
    assert.equal(opened.ok, true)
    if (!opened.ok) return
    assert.equal(opened.project.annotations.length, 1)
    const snapshotText = await fs.readFile(path.join(cacheDir, 'versions', 'AbC', `${version.entry.id}.json`), 'utf8')
    const replaced = await replaceAnnotationProject(cacheDir, { ...opened.project, revision: 0 })
    assert.equal(replaced.ok, true)
    if (!replaced.ok) return
    assert.equal(replaced.revision, saved.revision + 1)
    assert.equal(await fs.readFile(path.join(cacheDir, 'versions', 'AbC', `${version.entry.id}.json`), 'utf8'), snapshotText)
    const renamed = await renameAnnotationVersion(cacheDir, 'AbC', version.entry.id, 'First pass')
    assert.equal(renamed.ok, true)
    if (!renamed.ok) return
    assert.equal(renamed.entry.name, 'First pass')
    assert.equal((await listAnnotationVersions(cacheDir, 'AbC')).find((entry) => entry.id === version.entry.id)?.name, 'First pass')
  })

  it('keeps both parents after a merge and does not replace the working copy', async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'annotation-merge-'))
    const base = emptyProject('AbC')
    const first = await saveAnnotationVersion(cacheDir, { ...base, annotations: [note('one', 'First')] })
    const second = await saveAnnotationVersion(cacheDir, { ...base, annotations: [note('two', 'Second')] })
    assert.equal(first.ok && second.ok, true)
    if (!first.ok || !second.ok) return
    const left = await readAnnotationVersion(cacheDir, 'AbC', first.entry.id)
    const right = await readAnnotationVersion(cacheDir, 'AbC', second.entry.id)
    assert.equal(left.ok && right.ok, true)
    if (!left.ok || !right.ok) return
    const merged = applyAnnotationMerge(left.project, right.project, {}, 'left')
    assert.ok('project' in merged)
    if (!('project' in merged)) return
    const saved = await saveAnnotationVersion(cacheDir, merged.project, [first.entry.id, second.entry.id])
    assert.equal(saved.ok, true)
    if (!saved.ok) return
    assert.deepEqual(saved.entry.parentIds, [first.entry.id, second.entry.id])
    assert.equal((await readAnnotationVersion(cacheDir, 'AbC', first.entry.id)).ok, true)
    assert.equal((await readAnnotationVersion(cacheDir, 'AbC', second.entry.id)).ok, true)
    assert.equal((await readSpecFile(cacheDir, 'AbC')).status, 'missing')
    const refused = await saveAnnotationVersion(cacheDir, base, ['version-missing'])
    assert.equal(refused.ok, false)
  })

  it('deletes one snapshot, keeps the other version and the working spec, and does not reuse the deleted number', async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'annotation-version-delete-'))
    const project = emptyProject('AbC')
    project.screens = [{ id: 'screen', name: 'Login', route: '/login', frames: [], state: { form: [], server: [], ui: [], computed: [], storeRefs: [] }, queries: [], actions: [], ruleOverrides: [] }]
    project.annotations = [note('keep', 'Saved note')]
    const working = await saveAnnotationProject(cacheDir, project)
    assert.equal(working.ok, true)
    const first = await saveAnnotationVersion(cacheDir, project)
    const second = await saveAnnotationVersion(cacheDir, { ...project, annotations: [note('later', 'Second note')] })
    assert.equal(first.ok && second.ok, true)
    if (!first.ok || !second.ok) return
    const removed = await deleteAnnotationVersion(cacheDir, 'AbC', first.entry.id)
    assert.equal(removed.ok, true)
    assert.equal(await fs.access(path.join(cacheDir, 'versions', 'AbC', `${first.entry.id}.json`)).then(() => true, () => false), false)
    const listed = await listAnnotationVersions(cacheDir, 'AbC')
    assert.deepEqual(listed.map((entry) => entry.number), [2])
    const kept = await readAnnotationVersion(cacheDir, 'AbC', second.entry.id)
    assert.equal(kept.ok, true)
    if (!kept.ok) return
    assert.equal(kept.project.annotations[0]?.id, 'later')
    assert.equal(kept.project.screens[0]?.name, 'Login')
    const spec = await readSpecFile(cacheDir, 'AbC')
    assert.equal(spec.status, 'ok')
    if (spec.status !== 'ok') return
    const stored = spec.value as { annotations: { id: string }[]; screens: { name: string }[] }
    assert.equal(stored.annotations[0]?.id, 'keep')
    assert.equal(stored.screens[0]?.name, 'Login')
    const next = await saveAnnotationVersion(cacheDir, { ...project, annotations: [] })
    assert.equal(next.ok, true)
    if (!next.ok) return
    assert.equal(next.entry.number, 3)
    const still = await readAnnotationVersion(cacheDir, 'AbC', second.entry.id)
    assert.equal(still.ok, true)
    if (!still.ok) return
    assert.equal(still.project.annotations[0]?.id, 'later')
    assert.equal((await deleteAnnotationVersion(cacheDir, 'AbC', first.entry.id)).ok, false)
  })

  it('updates the selected version and leaves the other version unchanged', async () => {
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'annotation-version-update-'))
    const project = emptyProject('AbC')
    const first = await saveAnnotationVersion(cacheDir, { ...project, annotations: [note('one', 'First')] })
    const second = await saveAnnotationVersion(cacheDir, { ...project, annotations: [note('two', 'Second')] })
    assert.equal(first.ok && second.ok, true)
    if (!first.ok || !second.ok) return
    const updated = await updateAnnotationVersion(cacheDir, 'AbC', first.entry.id, { ...project, annotations: [note('one', 'Updated')] })
    assert.equal(updated.ok, true)
    if (!updated.ok) return
    assert.equal(updated.entry.number, 1)
    assert.equal(updated.entry.id, first.entry.id)
    const saved = await readAnnotationVersion(cacheDir, 'AbC', first.entry.id)
    const other = await readAnnotationVersion(cacheDir, 'AbC', second.entry.id)
    assert.equal(saved.ok && other.ok, true)
    if (!saved.ok || !other.ok) return
    assert.equal(saved.project.annotations[0] && 'content' in saved.project.annotations[0].data ? saved.project.annotations[0].data.content : '', 'Updated')
    assert.equal(other.project.annotations[0]?.id, 'two')
    assert.deepEqual((await listAnnotationVersions(cacheDir, 'AbC')).map((entry) => entry.number), [1, 2])
  })
})

function note(id: string, content: string): NodeAnnotation {
  return { id, nodeId: id, category: 'Notes', data: { content }, customFields: [], source: 'manual', expanded: false }
}
