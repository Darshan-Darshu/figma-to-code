import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ANNOTATION_CATEGORIES, annotationDiagnostics, annotationsForScreen, isNodeAnnotation, readNodeAnnotations, upsertAnnotation } from '../shared/annotation/entries.ts'
import { addScreen, annotatedNodeIds, deleteOperation, emptyProject, addManualOperation, upsertBinding } from '../shared/annotation/project.ts'
import { ENTRY_FIELDS, newAnnotation } from './annotation-editor.ts'

describe('category editor definitions', () => {
  it('creates valid, independent drafts for all ten categories and preserves them on reload', () => {
    assert.deepEqual(Object.keys(ENTRY_FIELDS), ANNOTATION_CATEGORIES)
    const entries = ANNOTATION_CATEGORIES.flatMap((category) => [newAnnotation(category, 'node', 'screen'), newAnnotation(category, 'node', 'screen')])
    assert.equal(entries.length, 20)
    assert.equal(new Set(entries.map((entry) => entry.id)).size, 20)
    assert.ok(entries.every(isNodeAnnotation))
    const loaded = readNodeAnnotations(JSON.parse(JSON.stringify(entries)))
    assert.deepEqual(loaded.errors, [])
    assert.deepEqual(loaded.annotations, entries)
    assert.equal(entries.find((entry) => entry.category === 'API')?.data.description, '')
    assert.equal(entries.find((entry) => entry.category === 'Swagger')?.data.operationId, '')
  })

  it('uses binding ownership without a design tree, protects operation references and blocks unenforced permissions', () => {
    const created = addScreen(addManualOperation(emptyProject('file')), 'Login')
    let project = upsertBinding(created.project, { id: 'binding', nodeId: 'node', screenId: created.screen.id, role: 'container', selectedRuleIds: [], ruleOverrides: [] })
    const entry = { ...newAnnotation('Swagger', 'node'), category: 'Swagger' as const, data: { operationId: project.operations[0]!.id } }
    project = upsertAnnotation(project, entry)
    assert.deepEqual(annotationsForScreen(project, created.screen.id), [entry])
    assert.ok(deleteOperation(project, entry.data.operationId).error)
    assert.ok(annotatedNodeIds(project, new Set(['node'])).has('node'))
    const permission = newAnnotation('Permission', 'node', created.screen.id)
    assert.ok(annotationDiagnostics(project, permission, created.screen.id).some((issue) => issue.severity === 'error'))
    const invalid = { ...entry, data: { operationId: 'missing', mockData: '{bad' } }
    assert.equal(annotationDiagnostics(project, invalid, created.screen.id).length, 2)
  })
})