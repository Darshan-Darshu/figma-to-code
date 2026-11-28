import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { compileBlueprint } from './blueprint.ts'
import { loginGenerationInput } from './login-fixture.ts'
import { compileProjectSpec, renderProjectSpec } from './spec.ts'

describe('compileProjectSpec', () => {
  it('writes the login screen, its call, and no framework name', () => {
    const spec = compileProjectSpec(loginGenerationInput())
    const login = spec.screens.find((screen) => screen.name === 'Login')
    assert.ok(login)
    assert.equal(login?.route, '/login')
    assert.deepEqual(login?.fields.map((field) => [field.name, field.required, field.format]), [
      ['email', true, 'email'],
      ['password', true, null]
    ])
    assert.equal(login?.actions[0]?.call?.method, 'POST')
    assert.equal(login?.actions[0]?.call?.path, '/api/auth/login')
    assert.deepEqual(login?.actions[0]?.call?.requestMap, [
      { from: 'form.email', to: 'body.email' },
      { from: 'form.password', to: 'body.password' }
    ])
    assert.deepEqual(login?.actions[0]?.onSuccess, ['navigate /dashboard'])
    assert.deepEqual(login?.actions[0]?.onFailure, ['show error'])
    assert.equal(login?.frames.find((frame) => frame.role === 'error')?.name, 'Login error')
    assert.equal(login?.frames.find((frame) => frame.role === 'default')?.bounds?.width, 400)
    assert.equal(spec.operations.length, 1)
    assert.deepEqual(spec.operations[0]?.requestFields, ['email', 'password'])
    const text = JSON.stringify(spec)
    assert.equal(/\b(react|vue|angular|next)\b/i.test(text), false)
    const markdown = renderProjectSpec(spec)
    assert.match(markdown, /POST \/api\/auth\/login/)
    assert.match(markdown, /email required format email/)
    assert.match(markdown, /navigate \/dashboard/)
  })

  it('keeps an unready screen out of the spec screens', () => {
    const input = loginGenerationInput()
    const login = input.project.screens.find((screen) => screen.name === 'Login')
    assert.ok(login)
    login.route = 'login'
    const spec = compileProjectSpec(input)
    assert.equal(spec.screens.some((screen) => screen.name === 'Login'), false)
    assert.equal(spec.gaps.some((gap) => gap.name === 'Login'), true)
  })
})

describe('compileBlueprint', () => {
  it('splits the plan files from the framework config', () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const bundle = compileBlueprint(input, 'draft')
    const files = {
      spec: JSON.parse(JSON.stringify(bundle.spec)) as { screens: unknown[] },
      config: bundle.config
    }
    assert.equal(files.config.framework, 'react')
    assert.equal(files.config.status, 'draft')
    assert.equal(JSON.stringify(files.spec).includes('react'), false)
    assert.match(bundle.plan, /1\. create-project/)
    assert.match(bundle.plan, /login-form/)
    assert.match(bundle.plan, /login-checks/)
  })
})
