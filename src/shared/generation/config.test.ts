import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { dependencyInstallCommands, frameworkConfig, generationAllowed, reactConfig } from './config.ts'
import { projectFrameworkError } from './adapter.ts'
import { loginGenerationInput } from './login-fixture.ts'
import { compileProjectSpec } from './spec.ts'
import { compileTaskGraph } from './task-graph.ts'

describe('generationAllowed', () => {
  it('provisions native runner profiles for new approvals without changing legacy commands', () => {
    for (const framework of ['react', 'vue', 'next', 'angular']) {
      const config = frameworkConfig(framework, 1, 'draft', true)!
      assert.equal(config.frontendProfileVersion, 1)
      assert.deepEqual(dependencyInstallCommands(config).at(-1)?.args.slice(0, 2), ['install', '--save-dev'])
      assert.deepEqual(config.test?.args.slice(0, 3), ['exec', '--no', '--'])
      assert.equal(config.configFiles.some((file) => file.path === 'vitest.generation.mts'), framework !== 'angular')
      if (framework === 'vue') assert.match(config.configFiles.at(-1)!.contents, /plugins: \[vue\(\)\]/)
    }
    assert.equal(reactConfig(1).test, undefined)
    assert.equal(projectFrameworkError('vue', { dependencies: { react: '19' } })?.includes('selected vue'), true)
    assert.equal(projectFrameworkError('next', { dependencies: { next: '16', react: '19' } }), null)
    assert.equal(projectFrameworkError('vue', { dependencies: { vue: '3' } }), null)
    assert.match(projectFrameworkError('vue', { dependencies: { vue: '3', react: '19' } }) ?? '', /conflicting/)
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
