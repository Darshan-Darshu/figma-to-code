import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { compileBlueprint } from './blueprint.ts'
import { compilePlanModel } from './model.ts'
import { taskContext } from './context.ts'
import { renderPlanDocuments } from './documents.ts'
import { loginGenerationInput } from './login-fixture.ts'
import { todoContextMessage } from './task-context.ts'
import type { CursorTodo } from './planning-tools.ts'
import { validatePlan } from './validate.ts'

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
  it('publishes inline tests with their implementation TODO and only one final validation section', () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const bundle = compileBlueprint(input, 'approved')
    const plan = `---
name: Application
overview: Implement the approved application.
taskSchemaVersion: 2
testingPolicy: integrated-final
todos:
  - id: application
    behavior: application
    content: Implement application and integration tests.
    status: pending
    category: shared-foundation
    scope: {}
---
## Decisions
- d-app: Preserve approved behavior and integration.
## Behavior application
Decision: d-app
Goal: The whole application satisfies approved requirements.
### application
Use: Approved application requirements
Files: src/App.tsx, src/App.test.tsx
Goal: Compose and test the application.
Test cases: Navigation and API errors preserve cross-feature state.
## Validation
- build: The application compiles.
- test: The application tests pass.
- read: The whole application satisfies approved requirements. Decision: d-app. Files: src/App.tsx, src/App.test.tsx
## Tests
- Application-owned navigation and API integration coverage.
`
    const documents = renderPlanDocuments({ ...bundle.model, cursorPlan: plan })
    const published = documents['planning/implementation-plan.md']!
    const breakdown = documents['planning/task-breakdown.md']!
    assert.ok(published.startsWith(plan))
    assert.equal(published.match(/^## Validation$/gm)?.length, 1)
    assert.match(breakdown, /Test cases: Navigation and API errors preserve cross-feature state/)
    assert.match(breakdown, /Files: src\/App.tsx, src\/App.test.tsx/)
    assert.match(breakdown, /one whole-application Validation phase/)
    assert.doesNotMatch(breakdown, /^## Verification$/m)
  })

  it('rejects a v2 TODO whose exact serialized context exceeds the shared limit', () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const bundle = compileBlueprint(input, 'approved')
    const screen = bundle.model.spec.screens[0]!
    const graphTask = bundle.graph.tasks.find((task) => task.screenId === screen.id && task.phase === 'screen')!
    const createPlan = (use: string) => `---
name: Route
overview: Implement the login route.
taskSchemaVersion: 2
todos:
  - id: route-login
    behavior: login-route
    content: Register the login route.
    status: pending
    category: frontend-route
    scope:
      screens: [${screen.id}]
      graphTasks: [${graphTask.id}]
---
## Decisions
- d-route: Preserve the approved login route.
## Behavior login-route
Decision: d-route
Goal: The login route resolves to the login screen.
### route-login
Use: ${use}
Files: src/routes.ts
Goal: Register the login screen route.
## Validation
- build: The route compiles.
## Tests
- The login route resolves.
`
    const model = { ...bundle.model, cursorPlan: createPlan('router configuration') }
    const valid = validatePlan(model, renderPlanDocuments(model), input)
    assert.equal(valid.ok, false)
    assert.match(valid.message, /do not cover required work|do not implement selected screens/)
    const taskBreakdown = renderPlanDocuments(model)['planning/task-breakdown.md'] ?? ''
    assert.match(taskBreakdown, /## Frontend routing/)
    assert.match(taskBreakdown, /## Backend route handlers/)
    assert.match(taskBreakdown, /\[Canonical TODO\]\(implementation-plan\.md#route-login\)/)
    const specification = renderPlanDocuments(model)['PROJECT_SPEC.md'] ?? ''
    for (const label of screen.visibleText) assert.ok(specification.includes(label.text), `Canonical screen text missing: ${label.text}`)
    assert.ok(specification.includes(screen.route!))
    assert.equal(model.cursorPlan.includes('Password'), false)

    const unknownTaskModel = { ...bundle.model, cursorPlan: createPlan('router configuration').replace(`graphTasks: [${graphTask.id}]`, 'graphTasks: [invented-task]') }
    const unknownTask = validatePlan(unknownTaskModel, renderPlanDocuments(unknownTaskModel), input)
    assert.equal(unknownTask.ok, false)
    assert.match(unknownTask.message, /unknown generation task invented-task/)

    const oversizedModel = { ...bundle.model, cursorPlan: createPlan('x'.repeat(72_000)) }
    const oversized = validatePlan(oversizedModel, renderPlanDocuments(oversizedModel), input)
    assert.equal(oversized.ok, false)
    assert.match(oversized.message, /serialized context characters; the limit is 70000/)
    assert.match(oversized.message, /Split this TODO in Plan/)
  })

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
      assert.match(bundle.documents['specs/design-specification.md'] ?? '', /Component instances and bindings/)
      assert.match(bundle.documents['specs/design-specification.md'] ?? '', /State model/)
      assert.match(bundle.documents['architecture/architecture.md'] ?? '', /Frontend routes are listed above/)
      assert.match(bundle.documents['architecture/architecture.md'] ?? '', /External API paths do not imply local backend handlers/)
      assert.match(bundle.documents['specs/api-specification.md'] ?? '', /Consumed by:/)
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
    assert.deepEqual(next.config?.configFiles.map((file) => file.path), ['vitest.generation.mts'])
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

  it('limits API client task context to its declared operation', () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const bundle = compileBlueprint(input, 'approved')
    const context = taskContext(bundle.model, 'login-submit')!
    const login = context.apiContracts[0]!
    context.apiContracts.push({ ...login, id: 'op-other', name: 'Other', path: '/api/other' })
    const todo: CursorTodo = {
      id: 'api-login', content: 'Call the login API.', kind: 'code', section: '', screenId: null,
      screenIds: [], operationIds: ['op-login'], category: 'api-client', screenScope: [], componentIds: [],
      requirementIds: [], nodeIds: [], graphTaskIds: ['login-submit'], evidence: [], check: '', checks: [],
      documents: [], dependsOn: [], files: ['src/api.ts'], behaviorId: '', behaviorGoal: '', decisionId: '',
      decision: '', use: '', goal: '', exportsName: '', dataFlow: '', mount: '', constraints: '', architecture: ''
    }
    const message = todoContextMessage(bundle.model.config!, todo, bundle.graph, { 'login-submit': context })
    assert.match(message.content, /op-login/)
    assert.doesNotMatch(message.content, /op-other|\/api\/other/)
  })
})

function approvedStack(framework: string) {
  const input = loginGenerationInput()
  input.project.plan.framework = framework
  return compileBlueprint(input, 'approved')
}
