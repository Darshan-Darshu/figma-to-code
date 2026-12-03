import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { emptyProject } from './project.ts'
import type { NodeAnnotation } from './types.ts'
import { annotationMergeConflicts, applyAnnotationMerge, nextVersionNumber, versionName } from './versions.ts'

const fileKey = 'AbC'

describe('annotation versions', () => {
  it('assigns the next number and the default name', () => {
    assert.equal(nextVersionNumber([]), 1)
    assert.equal(nextVersionNumber([{ id: 'v1', number: 1, name: 'Version 1', createdAt: '', parentIds: [] }, { id: 'v2', number: 4, name: 'Version 4', createdAt: '', parentIds: [] }]), 5)
    assert.equal(versionName(2), 'Version 2')
  })

  it('keeps a note that exists on only one side and one copy when the note matches', () => {
    const left = emptyProject(fileKey)
    const right = emptyProject(fileKey)
    left.annotations = [note('left-only', '1:1', 'Only on the first version')]
    right.annotations = [note('right-copy', '1:2', 'Shared'), note('right-only', '1:3', 'Only on the second version')]
    left.annotations.push(note('left-copy', '1:2', 'Shared'))
    const conflicts = annotationMergeConflicts(left, right)
    assert.ok(Array.isArray(conflicts))
    if (!Array.isArray(conflicts)) return
    assert.equal(conflicts.length, 0)
    const merged = applyAnnotationMerge(left, right, {}, 'left')
    assert.ok('project' in merged)
    if (!('project' in merged)) return
    assert.deepEqual(merged.project.annotations.map((item) => item.id).sort(), ['left-copy', 'left-only', 'right-only'])
    assert.equal(merged.project.revision, 0)
  })

  it('refuses a merge until the same layer and category has a pick', () => {
    const left = emptyProject(fileKey)
    const right = emptyProject(fileKey)
    left.annotations = [note('left-note', '1:1', 'First wording')]
    right.annotations = [note('right-note', '1:1', 'Second wording')]
    const conflicts = annotationMergeConflicts(left, right)
    assert.ok(Array.isArray(conflicts))
    if (!Array.isArray(conflicts)) return
    assert.equal(conflicts.length, 1)
    const blocked = applyAnnotationMerge(left, right, {}, 'left')
    assert.deepEqual(blocked, { error: 'Choose a winner for every conflict.' })
    const merged = applyAnnotationMerge(left, right, { [conflicts[0]!.key]: 'right' }, 'left')
    assert.ok('project' in merged)
    if (!('project' in merged)) return
    assert.equal(merged.project.annotations[0]?.id, 'right-note')
    assert.equal(left.annotations[0]?.data && 'content' in left.annotations[0].data ? left.annotations[0].data.content : '', 'First wording')
  })

  it('refuses versions from different files', () => {
    const merged = applyAnnotationMerge(emptyProject('AbC'), emptyProject('XyZ'), {}, 'left')
    assert.deepEqual(merged, { error: 'Choose two versions from the same Figma file.' })
  })
})

function note(id: string, nodeId: string, content: string): NodeAnnotation {
  return { id, nodeId, category: 'Notes', data: { content }, customFields: [], source: 'manual', expanded: false }
}
