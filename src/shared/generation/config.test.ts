import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { frameworkConfig, generationAllowed, reactConfig } from './config.ts'
import { loginGenerationInput } from './login-fixture.ts'
import { compileProjectSpec } from './spec.ts'
import { compileTaskGraph } from './task-graph.ts'

describe('generationAllowed', () => {
  it('records native nonwatch test profiles and rejects mismatched frontend commands', () => {
    const spec = compileProjectSpec(loginGenerationInput())
    for (const framework of ['react', 'vue', 'next', 'angular']) {
      const config = frameworkConfig(framework, spec.revision, 'approved')!
      assert.equal(generationAllowed(spec, config).ok, true)
      assert.ok(config.packages.includes('vitest@4.0.18'))
      assert.match(config.test!.args.join(' '), framework === 'angular' ? /ng test --watch=false/ : /vitest run/)
      assert.equal(generationAllowed(spec, { ...config, test: { command: 'npm', args: ['exec', '--', 'arbitrary-code'] } }).ok, false)
      assert.equal(generationAllowed(spec, { ...config, styling: 'invented' }).ok, false)
    }
  })
  it('blocks a draft and a mismatched revision', () => {
    const spec = compileProjectSpec(loginGenerationInput())
    assert.equal(generationAllowed(spec, reactConfig(spec.revision, 'draft')).ok, false)
    assert.equal(generationAllowed(spec, reactConfig(spec.revision + 1, 'approved')).ok, false)
    assert.equal(generationAllowed(spec, reactConfig(spec.revision, 'approved')).ok, true)
  })
})

describe('compileTaskGraph', () => {
  it('lists the terminal tasks before the login pieces', () => {
    const spec = compileProjectSpec(loginGenerationInput())
    const graph = compileTaskGraph(spec)
    assert.deepEqual(graph.tasks.map((item) => item.id), [
      'create-project',
      'install-packages',
      'write-structure',
      'write-config',
      'empty-build',
      'login-form',
      'login-submit',
      'error-frame',
      'success-navigation',
      'login-section-region-email',
      'login-section-region-password',
      'login-section-region-login',
      'login-screen',
      'login-checks',
      'dashboard-screen',
      'dashboard-checks'
    ])
    const form = graph.tasks.find((item) => item.id === 'login-form')
    assert.deepEqual(form?.files, ['src/components/screens/LoginForm.tsx'])
    assert.deepEqual(form?.dependsOn, ['empty-build'])
    assert.equal(graph.tasks[0]?.kind, 'scaffold')
    assert.equal(graph.tasks.find((item) => item.id === 'login-submit')?.files[0], 'src/lib/api/auth.ts')
  })
})
