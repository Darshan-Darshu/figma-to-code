import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'
import { emptyProject } from './project.ts'
import { annotationMergeConflicts, applyAnnotationMerge } from './versions.ts'
import { importUiFactoryBundle } from './ui-factory-import.ts'
import type { DesignFile } from '../design.ts'

const fixtureUrl = new URL('../../../../ui-factory/annotator-output/customer-care-u08/customer-care-interaction-test.json', import.meta.url)

async function fixture(): Promise<unknown> {
  return JSON.parse(await readFile(fixtureUrl, 'utf8')) as unknown
}

describe('UI Factory manifest import', () => {
  it('attaches navigation to unique screen descendants without guessing ambiguous controls', async () => {
    const bundle = await fixture()
    const nodes = {
      '3161:37178': { id: '3161:37178', name: 'HomeSearchDefault', parentId: null },
      'logout-button': { id: 'logout-button', name: '<IconButton>', parentId: '3161:37178' }
    }
    const design = { fileKey: 'cmw9ubhMUkqQoSRfkhHPsN', nodes } as unknown as DesignFile
    const imported = importUiFactoryBundle(bundle, emptyProject(design.fileKey), design)
    const annotation = imported.project.annotations.find((entry) => entry.nodeId === 'logout-button' && entry.category === 'Interaction')
    assert.ok(annotation)
    assert.equal(annotation.data.actionId, 'NAV-024')
    assert.equal(imported.project.bindings.find((binding) => binding.nodeId === 'logout-button')?.actionId, 'NAV-024')
    assert.ok(imported.counts.annotations > 0)
    const ambiguous = { ...design, nodes: { ...design.nodes, other: { ...design.nodes['logout-button']!, id: 'other' } } }
    const result = importUiFactoryBundle(bundle, emptyProject(design.fileKey), ambiguous)
    assert.ok(!result.project.annotations.some((entry) => entry.nodeId === 'logout-button' && entry.category === 'Interaction'))
    assert.ok(result.warnings.some((warning) => warning.includes('NAV-024') && warning.includes('ambiguous')))
  })

  it('imports explicit fields, component instances and screen API context', async () => {
    const bundle = await fixture() as { files: Record<string, unknown> }
    const source = bundle.files['screens/homesearchdefault.json'] as { fields: { name: string; node_id?: string }[] }
    source.fields[0]!.node_id = 'search-input'
    const component = bundle.files['components/client-list-section-card.json'] as { figma: { node_ids: string[] } }
    component.figma.node_ids = ['component-instance']
    const design = { fileKey: 'cmw9ubhMUkqQoSRfkhHPsN', nodes: {
      '3161:37178': { id: '3161:37178', name: 'HomeSearchDefault', parentId: null },
      'search-input': { id: 'search-input', name: 'Not a name match', parentId: '3161:37178' },
      'component-instance': { id: 'component-instance', name: 'ProfileSearchGlobal', parentId: '3161:37178' }
    } } as unknown as DesignFile
    const imported = importUiFactoryBundle(bundle, emptyProject(design.fileKey), design)
    assert.equal(imported.project.bindings.find((binding) => binding.nodeId === 'search-input')?.path, 'form.searchField')
    assert.equal(imported.project.bindings.find((binding) => binding.nodeId === 'component-instance')?.componentId, 'client-list-section-card')
    assert.ok(imported.project.annotations.some((entry) => entry.category === 'API' && entry.data.operationId === 'API-001' && entry.nodeId === '3161:37178'))
    design.nodes['search-input']!.parentId = 'outside-screen'
    const outside = importUiFactoryBundle(bundle, emptyProject(design.fileKey), design)
    assert.ok(!outside.project.bindings.some((binding) => binding.nodeId === 'search-input'))
  })

  it('validates the bundle and converts indexed screens and frame identities', async () => {
    const imported = importUiFactoryBundle(await fixture(), emptyProject('cmw9ubhMUkqQoSRfkhHPsN'))

    assert.equal(imported.sourceName, 'Customer Care - TEST ONLY Mock Interactions')
    assert.equal(imported.counts.screens, 133)
    assert.equal(imported.counts.operations, 14)
    assert.equal(imported.counts.components, 61)
    assert.equal(imported.counts.roles, 2)
    assert.ok(imported.counts.stores > 0)
    assert.ok(imported.counts.actions > 0)
    assert.ok(imported.warnings.some((warning) => warning.includes('screen section record(s)')))
    assert.equal(imported.project.screens.find((screen) => screen.id === 'homesearchdefault')?.frames[0]?.nodeId, '3161:37178')
    assert.equal(imported.project.screens.find((screen) => screen.id === 'clientoverview')?.route, '/client-overview')
  })

  it('merges repeat imports without conflicts and preserves current-only records', async () => {
    const current = emptyProject('cmw9ubhMUkqQoSRfkhHPsN')
    current.documents.push({ id: 'local-doc', name: 'Local note', text: 'Keep me' })
    const imported = importUiFactoryBundle(await fixture(), current)
    imported.project.plan = structuredClone(current.plan)
    const conflicts = annotationMergeConflicts(current, imported.project)
    assert.ok(Array.isArray(conflicts))
    const merged = applyAnnotationMerge(current, imported.project, {}, 'left')
    assert.ok(!('error' in merged))
    assert.equal(merged.project.screens.length, 133)
    assert.equal(merged.project.operations.length, 14)
    assert.equal(merged.project.documents.find((item) => item.id === 'local-doc')?.text, 'Keep me')

    const repeated = annotationMergeConflicts(merged.project, imported.project)
    assert.ok(Array.isArray(repeated))
    assert.equal(repeated.length, 0)
  })

  it('surfaces same-ID records as merge conflicts and honors the selected winner', async () => {
    const imported = importUiFactoryBundle(await fixture(), emptyProject('cmw9ubhMUkqQoSRfkhHPsN'))
    const current = structuredClone(imported.project)
    current.screens[0]!.route = '/local-route'
    const conflicts = annotationMergeConflicts(current, imported.project)
    assert.ok(Array.isArray(conflicts))
    const conflict = conflicts.find((item) => item.kind === 'record' && item.collection === 'screens')
    assert.ok(conflict)
    const merged = applyAnnotationMerge(current, imported.project, { [conflict.key]: 'left' }, 'left')
    assert.ok(!('error' in merged))
    assert.equal(merged.project.screens[0]?.route, '/local-route')
  })

  it('rejects bundles for a different Figma file before producing a project', async () => {
    const bundle = await fixture()
    assert.throws(() => importUiFactoryBundle(bundle, emptyProject('another-file')), /different Figma file/)
  })

  it('rejects blocking export integrity issues', async () => {
    const bundle = await fixture() as { export_report: { integrityIssues: { severity: string }[] } }
    bundle.export_report.integrityIssues.push({ severity: 'blocking' })
    assert.throws(() => importUiFactoryBundle(bundle, emptyProject('cmw9ubhMUkqQoSRfkhHPsN')), /blocking integrity issues/)
  })
})