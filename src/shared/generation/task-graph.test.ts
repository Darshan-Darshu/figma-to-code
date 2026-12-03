import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { compileTaskGraph } from './task-graph.ts'
import type { ProjectSpec } from './types.ts'

describe('compileTaskGraph queries', () => {
  it('creates a focused task for every declared region kind', () => {
    const spec: ProjectSpec = {
      schemaVersion: 1,
      fileKey: 'file',
      revision: 1,
      screens: [{
        id: 'screen-feed',
        name: 'Feed',
        route: '/feed',
        frames: [],
        fields: [],
        queries: [],
        actions: [],
        visibleText: [],
        regions: [
          { className: 'region-linkedin', name: 'LinkedIn', kind: 'sidebar', fill: null, layout: null, texts: [] },
          { className: 'region-header', name: 'Header', kind: 'header', fill: null, layout: null, texts: [] },
          { className: 'region-cards', name: 'Cards', kind: 'cards', fill: null, layout: null, texts: [] }
        ]
      }],
      operations: [],
      gaps: []
    }
    const graph = compileTaskGraph(spec, { framework: 'react' })
    const regionTasks = graph.tasks.filter((task) => task.checks.some((check) => check.includes('-section-region-')))
    assert.deepEqual(regionTasks.map((task) => task.id), [
      'feed-section-region-linkedin',
      'feed-section-region-header',
      'feed-section-region-cards'
    ])
  })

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
        actions: [],
        visibleText: []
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

  it('adds a screen file task before the checks', () => {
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
        actions: [],
        visibleText: [{ text: 'Dashboard', path: null }, { text: 'Reports', path: 'server.load.subheadline' }]
      }],
      operations: [],
      gaps: []
    }
    const graph = compileTaskGraph(spec, {
      framework: 'react',
      requirements: [{
        id: 'REQ-screen-dashboard-layout',
        title: 'Dashboard layout',
        description: 'Render the visible Figma text on Dashboard.',
        sources: [],
        acceptanceCriteria: ['Dashboard', 'Reports'],
        screenId: 'screen-dashboard'
      }]
    })
    const screen = graph.tasks.find((task) => task.id === 'dashboard-screen')
    assert.ok(screen)
    assert.deepEqual(screen.files, ['src/components/screens/DashboardScreen.tsx', 'src/components/screens/DashboardScreen.css'])
    assert.deepEqual(screen.checks, ['dashboard-layout'])
    assert.equal(screen.requirementIds.includes('REQ-screen-dashboard-layout'), true)
    const query = graph.tasks.findIndex((task) => task.id === 'dashboard-query')
    const screenIndex = graph.tasks.findIndex((task) => task.id === 'dashboard-screen')
    const checks = graph.tasks.findIndex((task) => task.id === 'dashboard-checks')
    assert.equal(query < screenIndex && screenIndex < checks, true)
  })
})
