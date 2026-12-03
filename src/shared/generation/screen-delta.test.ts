import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { SpecScreen } from './types.ts'
import { applyScreenDelta, compareScreenSources, type SourceFile } from './screen-delta.ts'
import type { TaskGraph } from './types.ts'

describe('screen source delta', () => {
  it('plans every selected screen when the app has no source files', () => {
    const screens = [screen('login', 'Login', '/login')]
    const comparison = compareScreenSources(screens, [])
    const result = applyScreenDelta(graph(screens), screens, comparison)
    assert.deepEqual(result.planned, ['Login: create the screen'])
    assert.equal(result.graph.tasks.some((task) => task.screenId === 'login'), true)
  })

  it('omits behavior that is already in a matched file', () => {
    const screens = [screen('login', 'Login', '/login', 'Email is required')]
    const files: SourceFile[] = [{ path: 'src/Login.tsx', text: `export function Login(){ return <main data-screen="login">Email is required</main> }` }]
    const comparison = compareScreenSources(screens, files)
    const result = applyScreenDelta(graph(screens), screens, comparison)
    assert.equal(result.omitted.some((line) => line.includes('Email is required')), true)
    assert.equal(result.graph.tasks.some((task) => task.screenId === 'login'), false)
    assert.equal(result.graph.tasks.some((task) => task.id === 'create-project'), true)
  })

  it('keeps the screen when the matched file cannot be read', () => {
    const screens = [screen('login', 'Login', '/login', 'Email is required')]
    const files: SourceFile[] = [{ path: 'data-screen="login"', text: null }]
    const comparison = compareScreenSources(screens, files)
    const result = applyScreenDelta(graph(screens), screens, comparison)
    assert.equal(result.planned.some((line) => line.includes('could not be read')), true)
    assert.equal(result.graph.tasks.some((task) => task.screenId === 'login'), true)
  })

  it('does not plan a screen that was not selected', () => {
    const selected = [screen('login', 'Login', '/login')]
    const files: SourceFile[] = [{ path: 'src/Settings.tsx', text: '<main data-screen="settings"></main>' }]
    const comparison = compareScreenSources(selected, files)
    assert.equal(comparison.matched.settings, undefined)
    assert.equal(comparison.matched.login?.length ?? 0, 0)
  })
})

function screen(id: string, name: string, route: string, note?: string): SpecScreen {
  return {
    id,
    name,
    route,
    frames: [],
    fields: [],
    queries: [],
    actions: [],
    visibleText: [],
    annotations: note ? [{ id: `${id}-note`, nodeId: '1:1', category: 'Notes', data: { content: note }, customFields: [], source: 'manual', expanded: false }] : []
  }
}

function graph(screens: SpecScreen[]): TaskGraph {
  return {
    schemaVersion: 1,
    specRevision: 1,
    tasks: [
      { id: 'create-project', title: 'Create the project', kind: 'scaffold', phase: 'foundation', dependsOn: [], screenId: null, operationIds: [], files: [], checks: [], requirementIds: ['REQ'], acceptanceCriteria: ['Create the project'] },
      ...screens.map((item) => ({ id: `${item.id}-screen`, title: `${item.name} screen`, kind: 'ui' as const, phase: 'screen' as const, dependsOn: ['create-project'], screenId: item.id, operationIds: [], files: [`src/${item.name}.tsx`], checks: [], requirementIds: ['REQ'], acceptanceCriteria: ['Show the screen'] }))
    ]
  }
}
