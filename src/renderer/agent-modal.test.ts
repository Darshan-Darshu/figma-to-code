import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { emptyProject } from '../shared/annotation/index.ts'
import type { DesignFile } from '../shared/design.ts'
import { annotationScreenChoices, annotationScreenForNode } from './agent-modal.ts'

describe('annotation screens', () => {
  it('lists annotation screens and finds the one that owns a layer', () => {
    const project = emptyProject('file')
    project.screens.push({
      id: 'screen-login',
      name: 'Login',
      route: '/login',
      frames: [{ nodeId: '2:1', role: 'default', featureName: 'default' }],
      state: { form: [], server: [], ui: [], computed: [], storeRefs: [] },
      queries: [],
      actions: [],
      ruleOverrides: []
    })
    assert.deepEqual(annotationScreenChoices(project), [{ id: 'screen-login', label: 'Login · /login' }])
    const file = { nodes: { '2:1': { parentId: null, childIds: ['2:2'] }, '2:2': { parentId: '2:1', childIds: [] } } } as unknown as DesignFile
    assert.equal(annotationScreenForNode(project, file, '2:2')?.id, 'screen-login')
  })
})
