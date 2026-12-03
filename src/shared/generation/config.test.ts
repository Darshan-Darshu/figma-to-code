import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { generationAllowed, reactConfig } from './config.ts'
import { loginGenerationInput } from './login-fixture.ts'
import { compileProjectSpec } from './spec.ts'
import { compileTaskGraph } from './task-graph.ts'

describe('generationAllowed', () => {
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
