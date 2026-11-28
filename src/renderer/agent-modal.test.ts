import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { emptyProject } from '../shared/annotation/index.ts'
import type { DesignFile } from '../shared/design.ts'
import { annotationScreenChoices, annotationScreenForNode, confirmedLayerId } from './agent-modal.ts'
import type { PlanRow } from '../shared/annotation/agent/compile.ts'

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

  it('focuses the first layer that was written and skips an earlier conflict', () => {
    const rows: PlanRow[] = [
      { key: 'a', label: 'Email', nodeId: '2:2', nodeName: 'Email', summary: 'kept form.username', status: 'conflict' },
      { key: 'b', label: 'Login', nodeId: '2:8', nodeName: 'Login', summary: 'calls POST /login', status: 'add' },
      { key: 'c', label: 'Password', nodeId: '2:3', nodeName: 'Password', summary: 'form.password', status: 'fill' }
    ]
    assert.equal(confirmedLayerId(rows), '2:8')
    assert.equal(confirmedLayerId([{ ...rows[0]!, nodeId: null }]), null)
  })
})
