import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { compileBlueprint } from './blueprint.ts'
import { compilePlanModel } from './model.ts'
import { taskContext } from './context.ts'
import { loginGenerationInput } from './login-fixture.ts'

const LOGIN_IDS = [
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
]

describe('compiled plan', () => {
  it('omits mapping parents outside the selected Figma evidence', () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    input.project.screens = []
    input.project.bindings = []
    input.project.operations = []
    input.selectedRootIds = ['2:1']
    const model = compilePlanModel(input)
    const byId = new Map(model.mapping.nodes.map((node) => [node.nodeId, node]))
    assert.ok(byId.has('2:1'))
    assert.equal(byId.get('2:1')?.parentId, undefined)
    assert.equal(model.mapping.nodes.every((node) => !node.parentId || byId.has(node.parentId)), true)

    const annotated = compilePlanModel(loginGenerationInput())
    assert.equal(annotated.mapping.nodes.find((node) => node.nodeId === '2:2')?.parentId, '2:1')
  })

  it('keeps the login task ids and records only source criteria', () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const bundle = compileBlueprint(input, 'approved')
    assert.equal(bundle.validation.ok, true, bundle.validation.message)
    assert.deepEqual(bundle.graph.tasks.map((task) => task.id).filter((id) => id !== 'design-tokens'), LOGIN_IDS)
    assert.equal(bundle.graph.tasks.some((task) => task.id === 'design-tokens'), true)
    const tokens = bundle.graph.tasks.find((task) => task.id === 'design-tokens')
    assert.match(tokens?.acceptanceCriteria.join('\n') ?? '', /--color-ffffff: #ffffff;/)
    assert.match(tokens?.acceptanceCriteria.join('\n') ?? '', /--font-size-16: 16px;/)
    assert.equal(tokens?.acceptanceCriteria.some((criterion) => criterion.includes(' on ')), false)
    assert.deepEqual(bundle.graph.tasks.find((task) => task.id === 'login-form')?.dependsOn, ['design-tokens'])
    const login = bundle.model.requirements.find((item) => item.acceptanceCriteria.some((criterion) => criterion.includes('/api/auth/login')))
    assert.ok(login)
    const criteria = login.acceptanceCriteria.join('\n')
    assert.match(criteria, /email is required/)
    assert.match(criteria, /email uses format email/)
    assert.match(criteria, /password is required/)
    assert.match(criteria, /POST \/api\/auth\/login/)
    assert.match(criteria, /navigate \/dashboard/)
    assert.match(criteria, /show error/)
    assert.doesNotMatch(criteria, /duplicate/i)
    assert.doesNotMatch(criteria, /token/i)
    const email = bundle.model.mapping.nodes.find((node) => node.nodeId === '2:2')
    assert.equal(email?.fontSize, 16)
    assert.equal(Object.hasOwn(email ?? {}, 'fill'), false)
    assert.equal(bundle.model.unknowns.some((item) => item.message.startsWith('Response body of POST /api/auth/login')), true)
    assert.equal(JSON.stringify(bundle.model.apis).includes('responseBody'), false)
    assert.equal(/\b(react|vue|angular|next)\b/i.test(JSON.stringify(bundle.spec)), false)
    for (const heading of [
      'Project overview',
      'Product objectives',
      'Technology stack',
      'Application structure',
      'Screen specifications',
      'Design system',
      'Functional requirements',
      'API integration',
      'Business rules',
      'Component specifications',
      'Architecture decisions',
      'Non-functional requirements',
      'Assumptions',
      'Open questions',
      'Acceptance criteria',
      'References'
    ]) {
      assert.match(bundle.documents['PROJECT_SPEC.md'] ?? '', new RegExp(`## ${heading}`))
    }
  })

  it('blocks approval until React is selected and rejects an unregistered framework', () => {
    const missing = compileBlueprint(loginGenerationInput(), 'approved')
    assert.equal(missing.validation.ok, false)
    assert.equal(missing.config, null)
    assert.equal(missing.graph.tasks.some((task) => task.id === 'create-project'), false)

    const input = loginGenerationInput()
    input.project.plan.framework = 'svelte'
    const svelte = compileBlueprint(input, 'approved')
    assert.equal(svelte.validation.ok, false)
    assert.match(svelte.validation.message, /svelte/)
    assert.equal(svelte.config, null)
    assert.equal(svelte.graph.tasks.some((task) => task.files.some((file) => file.startsWith('src/'))), false)

    input.project.plan.framework = 'react'
    const approved = compileBlueprint(input, 'approved')
    assert.equal(approved.validation.ok, true, approved.validation.message)
    assert.deepEqual(approved.config?.directories, ['src/components/ui', 'src/components/screens', 'src/lib/api', 'src/lib/tokens'])
  })

  it('approves Next.js, Vue, and Angular with their screen files', () => {
    const next = approvedStack('next')
    assert.equal(next.validation.ok, true, next.validation.message)
    assert.equal(next.config?.styling, 'tailwind')
    assert.equal(next.config?.configFiles.length, 0)
    assert.match(next.config?.create.args.join(' ') ?? '', /--tailwind/)
    assert.match(next.config?.create.args.join(' ') ?? '', /--no-src-dir/)
    assert.deepEqual(next.graph.tasks.find((task) => task.id === 'login-screen')?.files, ['app/login/page.tsx'])
    assert.match(next.documents['PROJECT_SPEC.md'] ?? '', /Framework: Next\.js/)
    assert.match(next.documents['PROJECT_SPEC.md'] ?? '', /Styling: Tailwind/)
    assert.doesNotMatch(next.documents['PROJECT_SPEC.md'] ?? '', /Vue/)

    const vue = approvedStack('vue')
    assert.equal(vue.validation.ok, true, vue.validation.message)
    assert.deepEqual(vue.graph.tasks.find((task) => task.id === 'login-screen')?.files, ['src/components/screens/LoginScreen.vue'])
    assert.match(vue.documents['PROJECT_SPEC.md'] ?? '', /vue-ts/)

    const angular = approvedStack('angular')
    assert.equal(angular.validation.ok, true, angular.validation.message)
    assert.equal(angular.config?.data, 'httpclient')
    assert.deepEqual(angular.graph.tasks.find((task) => task.id === 'login-screen')?.files, [
      'src/app/screens/login/login.component.ts',
      'src/app/screens/login/login.component.html',
      'src/app/screens/login/login.component.css',
      'src/app/app.routes.ts'
    ])
    assert.match(angular.documents['PROJECT_SPEC.md'] ?? '', /HttpClient/)
  })

  it('gives the login form task only the login operation', () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    input.project.operations.push({
      id: 'op-other',
      name: 'Other',
      method: 'GET',
      path: '/api/other',
      source: 'manual',
      parameters: [],
      successResponses: [{ status: '200' }],
      errorResponses: [],
      examples: [],
      tags: [],
      availability: 'active'
    })
    const bundle = compileBlueprint(input, 'approved')
    const context = taskContext(bundle.model, 'login-form')
    assert.ok(context)
    assert.deepEqual(context.apiContracts.map((operation) => operation.id), ['op-login'])
    assert.equal(context.apiContracts.some((operation) => operation.id === 'op-other'), false)
    assert.equal(context.screenSpecifications[0]?.name, 'Login')
  })
})

function approvedStack(framework: string) {
  const input = loginGenerationInput()
  input.project.plan.framework = framework
  return compileBlueprint(input, 'approved')
}
