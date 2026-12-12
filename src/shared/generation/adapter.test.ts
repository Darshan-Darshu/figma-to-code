import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { commandText, frameworkAdapter, nextPageFile, normalizeFramework, projectReady } from './adapter.ts'
import { compileTaskGraph } from './task-graph.ts'
import type { ProjectSpec } from './types.ts'

describe('framework adapters', () => {
  it('normalizes supported labels without confusing AngularJS or unknown frameworks', () => {
    for (const [label, id] of [['React.js', 'react'], [' VueJS ', 'vue'], ['Next.js', 'next'], ['Angular', 'angular']]) assert.equal(normalizeFramework(label), id)
    assert.equal(normalizeFramework('AngularJS'), null)
    assert.equal(normalizeFramework('svelte'), null)
  })

  it('does not reuse the other Vite framework or an unknown package', () => {
    const entries = new Set(['package.json', 'vite.config.ts'])
    assert.equal(projectReady('vue', entries, '{"dependencies":{"react":"19"}}'), false)
    assert.equal(projectReady('react', entries, '{"dependencies":{"vue":"3"}}'), false)
    assert.equal(projectReady('vue', entries, '{"dependencies":{"vue":"3"}}'), true)
    assert.equal(projectReady('react', entries, '{}'), false)
  })
  it('maps Next routes onto the app directory without a stylesheet', () => {
    assert.equal(nextPageFile('Home', '/'), 'app/page.tsx')
    assert.equal(nextPageFile('Login', '/login'), 'app/login/page.tsx')
    assert.equal(nextPageFile('Profile', '/settings/profile'), 'app/settings/profile/page.tsx')
    assert.equal(nextPageFile('User', '/users/:id'), 'app/users/[id]/page.tsx')
    assert.equal(nextPageFile('Feed', null), 'app/feed/page.tsx')
    const adapter = frameworkAdapter('next')
    assert.ok(adapter)
    assert.deepEqual(adapter.screenFiles({ name: 'Login', route: '/login' }), ['app/login/page.tsx'])
    assert.match(commandText(adapter.create), /--tailwind/)
    assert.match(commandText(adapter.create), /--no-src-dir/)
    assert.equal(adapter.tokenFile, 'app/globals.css')
    assert.equal(adapter.writeTokenStub, false)
    assert.equal(projectReady('next', new Set(['package.json', 'next.config.ts'])), true)
    assert.equal(projectReady('next', new Set(['package.json', 'vite.config.ts'])), false)
  })

  it('uses Vue single-file components and an Angular routed component', () => {
    const vue = frameworkAdapter('vue')
    assert.ok(vue)
    assert.deepEqual(vue.screenFiles({ name: 'Login', route: '/login' }), ['src/components/screens/LoginScreen.vue'])
    assert.match(commandText(vue.create), /vue-ts/)
    assert.equal(projectReady('vue', new Set(['package.json', 'vite.config.ts'])), true)

    const angular = frameworkAdapter('angular')
    assert.ok(angular)
    assert.deepEqual(angular.screenFiles({ name: 'Login', route: '/login' }), [
      'src/app/screens/login/login.component.ts',
      'src/app/screens/login/login.component.html',
      'src/app/screens/login/login.component.css',
      'src/app/app.routes.ts'
    ])
    assert.deepEqual(angular.screenFiles({ name: 'Login', route: null }), [
      'src/app/screens/login/login.component.ts',
      'src/app/screens/login/login.component.html',
      'src/app/screens/login/login.component.css'
    ])
    assert.equal(angular.data, 'httpclient')
    assert.equal(projectReady('angular', new Set(['package.json', 'angular.json'])), true)
  })

  it('keeps the React screen files', () => {
    const graph = compileTaskGraph(screen('Login', '/login'), { framework: 'react' })
    assert.deepEqual(graph.tasks.find((task) => task.id === 'login-screen')?.files, [
      'src/components/screens/LoginScreen.tsx',
      'src/components/screens/LoginScreen.css'
    ])
    assert.equal(frameworkAdapter('svelte'), null)
  })
})

function screen(name: string, route: string | null): ProjectSpec {
  return {
    schemaVersion: 1,
    fileKey: 'file',
    revision: 1,
    screens: [{ id: 'screen-login', name, route, frames: [], fields: [], queries: [], actions: [], visibleText: [] }],
    operations: [],
    gaps: []
  }
}
