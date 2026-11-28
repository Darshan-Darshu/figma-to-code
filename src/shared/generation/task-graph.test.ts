import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { compileTaskGraph } from './task-graph.ts'
import type { ProjectSpec } from './types.ts'

describe('compileTaskGraph queries', () => {
  it('adds a query task for a screen that loads data', () => {
    const spec: ProjectSpec = {
      schemaVersion: 1,
      fileKey: 'file',
      revision: 1,
      screens: [{
        id: 'screen-dashboard',
        name: 'Dashboard',
        route: '/dashboard',
        frames: [],
        fields: [],
        queries: [{ id: 'load', name: 'Load', operationId: 'op-items', method: 'GET', path: '/api/items', requestMap: [] }],
        actions: []
      }],
      operations: [],
      gaps: []
    }
    const graph = compileTaskGraph(spec, {
      framework: 'react',
      requirements: [{
        id: 'REQ-screen-dashboard-query-load',
        title: 'Load',
        description: 'Load items',
        sources: [],
        acceptanceCriteria: ['GET /api/items is called'],
        screenId: 'screen-dashboard'
      }]
    })
    const query = graph.tasks.find((task) => task.id === 'dashboard-query')
    assert.ok(query)
    assert.deepEqual(query.operationIds, ['op-items'])
    assert.deepEqual(query.files, ['src/lib/api/items.ts'])
    assert.deepEqual(query.acceptanceCriteria, ['GET /api/items is called'])
    assert.equal(graph.tasks.some((task) => task.id === 'login-form'), false)
  })
})
