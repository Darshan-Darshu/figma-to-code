import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BACKEND_PROFILES, backendCommandAllowed, backendProfile, backendSetup } from './backend-profile.ts'
import { frameworkAdapter } from './adapter.ts'
import { generationAllowed } from './config.ts'
import type { GenerationConfig, ProjectSpec } from './types.ts'

describe('backend profiles', () => {
  it('registers every requested language and framework without changing UI adapters', () => {
    assert.deepEqual([...new Set(BACKEND_PROFILES.map((profile) => profile.language))], ['java', 'go', 'nodejs', 'python'])
    assert.equal(BACKEND_PROFILES.length, 6)
    assert.equal(backendProfile('react'), null)
    assert.equal(frameworkAdapter('gin'), null)
    assert.equal(frameworkAdapter('react')?.id, 'react')
  })

  it('admits only exact native build and test commands', () => {
    for (const profile of BACKEND_PROFILES) {
      assert.equal(backendCommandAllowed(profile, profile.build.command, profile.build.args), true)
      assert.equal(backendCommandAllowed(profile, profile.test.command, profile.test.args), true)
      assert.equal(backendCommandAllowed(profile, profile.build.command, [...profile.build.args, ';', 'rm']), false)
      assert.equal(backendCommandAllowed(profile, 'sh', ['-c', 'echo unsafe']), false)
    }
  })

  it('recognizes native source and test ownership', () => {
    assert.equal(backendProfile('spring-boot')?.testPattern.test('src/test/java/ApiTest.java'), true)
    assert.equal(backendProfile('gin')?.testPattern.test('routes_test.go'), true)
    assert.equal(backendProfile('fastapi')?.testPattern.test('tests/test_api.py'), true)
    assert.equal(backendProfile('django-rest')?.testPattern.test('app/tests.py'), true)
    assert.equal(backendProfile('express')?.testPattern.test('src/api.test.ts'), true)
  })

  it('rejects substituted setup commands and mismatched native languages', () => {
    for (const profile of BACKEND_PROFILES) {
      const config = { sourceKind: 'api', status: 'approved', specRevision: 1, framework: profile.framework, language: profile.language === 'nodejs' ? 'typescript' : profile.language, verify: profile.build, test: profile.test, setupCommands: backendSetup(profile) } as GenerationConfig
      const spec = { revision: 1 } as ProjectSpec
      assert.equal(generationAllowed(spec, config).ok, true)
      assert.equal(generationAllowed(spec, { ...config, setupCommands: [{ command: 'sh', args: ['-c', 'echo unsafe'] }] }).ok, false)
      assert.equal(generationAllowed(spec, { ...config, setupCommands: [] }).ok, false)
      assert.equal(generationAllowed(spec, { ...config, language: profile.language === 'java' ? 'go' : 'java' }).ok, false)
    }
  })
})