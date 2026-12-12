import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { acceptCursorPlan, cursorPlanDiagnostics, cursorPlanError, emptyFacts, executePlanningTool, planningToolState, readCursorPlan, readPlanArchitecture, readPlanValidation } from './planning-tools.ts'
import { loginGenerationInput } from './login-fixture.ts'

function ensureArchitecture(plan: string): string {
  if (plan.includes('taskSchemaVersion: 2') && !plan.includes('testingPolicy:')) {
    plan = plan.replace('taskSchemaVersion: 2', 'taskSchemaVersion: 2\ntestingPolicy: integrated-final')
      .replace(/^Files: ([^\r\n]+)$/gm, (_, files: string) => `Files: ${files}, ${files.replace(/\.[^.]+$/, '.test.ts')}\nTest cases: Success, approved error, and boundary inputs preserve the specified outcome.`)
      .replace('- build: The auth files compile.', '- test: The application tests pass.\n- build: The auth files compile.')
    const screens = [...new Set([...plan.matchAll(/screens:\s*\[([^\]]*)\]/g)].flatMap((match) => (match[1] ?? '').split(',').map((id) => id.trim()).filter(Boolean)))]
    plan = plan.replace('## Validation\n', `## Validation\n${screens.map((id) => `- measure screen:${id}: Approved routes, interactions, API integration, visual and responsive states work.`).join('\n')}\n`)
  }
  if (/^## Architecture$/m.test(plan)) return plan
  const files = [...plan.matchAll(/^Files:\s*(.+)$/gm)].flatMap((match) => (match[1] ?? '').split(',').map((file) => file.trim()).filter(Boolean))
  const screens = [...new Set([...plan.matchAll(/screens:\s*\[([^\]]*)\]/g)].flatMap((match) => (match[1] ?? '').split(',').map((id) => id.trim().replace(/["']/g, '')).filter(Boolean)))]
  const tree = [...new Set(['src/App.tsx', ...files])]
  const mounts = screens.map((id) => `- ${id}: LoginForm from src/App.tsx at /login in src/App.tsx`)
  return plan.replace('## Decisions', `## Architecture\nShell: src/App.tsx\nTree:\n${tree.map((file) => `- ${file} — planned file`).join('\n')}\nMounts:\n${mounts.join('\n')}\nHow to write:\nThe shell renders each mounted screen. Keep the selected framework and styling.\n## Decisions`)
}

describe('Architecture Markdown contract', () => {
  const architecture = [
    '## Architecture',
    'Shell: src/App.tsx',
    'Tree:',
    '- src/App.tsx - application shell',
    '- src/Login.tsx - login screen',
    'Mounts:',
    '- login: Login from src/Login.tsx at /login in src/App.tsx',
    'How to write:',
    'The shell renders Login.',
    '## Decisions',
    '- d-login: Render the login screen.'
  ].join('\n')

  it('reads equivalent plain, list, bold and inline-code architecture fields', () => {
    const expected = readPlanArchitecture(architecture)
    assert.ok(expected && !('error' in expected))
    for (const format of ['list', 'bold', 'bold-colon', 'indented']) {
      const formatted = architecture.replace(/^(Shell|Tree|Mounts|How to write):/gm, (_, label: string) =>
        format === 'list' ? `- ${label}:` : format === 'bold' ? `**${label}**:` : format === 'bold-colon' ? `- **${label}:**` : `  ${label}:`)
        .replaceAll('src/App.tsx', '`src/App.tsx`').replaceAll('src/Login.tsx', '`src/Login.tsx`')
      const actual = readPlanArchitecture(formatted)
      assert.ok(actual && !('error' in actual), `${format}: ${JSON.stringify(actual)}`)
      assert.deepEqual({ ...actual, section: '' }, { ...expected, section: '' })
    }
  })

  it('rejects missing, empty, duplicate and invalid shell paths', () => {
    for (const shell of ['', 'Shell:', 'Shell: src/App.tsx\nShell: src/Other.tsx', 'Shell: ../App.tsx', 'Shell: src/App.tsx src/Other.tsx']) {
      const actual = readPlanArchitecture(architecture.replace('Shell: src/App.tsx', shell))
      assert.ok(actual && 'error' in actual, JSON.stringify(actual))
      assert.match(actual.error, /Shell/)
    }
  })
})

function behaviorPlan(): string {
  return `---
name: Login
overview: Ship login.
todos:
  - id: login-form
    behavior: login-submit
    content: Render the login form
    status: pending
  - id: login-api
    behavior: login-submit
    content: Call the login API
    status: pending
---
## Decisions
- d-auth: Show the API error under the form.
## Behavior login-submit
Decision: d-auth
Goal: The form posts email and password and shows the API error.
### login-form
Use: TextField and Button
Files: src/auth/LoginForm.tsx
Write:
Exports: LoginForm
Data: Email and password stay in the form.
Mount: src/App.tsx renders LoginForm
Constraints: Keep the selected framework and styling.
Goal: Renders Email, Password, and Sign in.
### login-api
Depends on: login-form
Use: POST /api/auth/login with email and password
Files: src/auth/login-api.ts
Write:
Exports: login
Data: The helper returns the API error text.
Mount: src/App.tsx renders LoginForm
Constraints: Keep the selected framework and styling.
Goal: Returns the API error text.
## Validation
- build: The auth files compile. Files: src/auth/LoginForm.tsx
- read: The API error is visible under the form. Decision: d-auth. Files: src/auth/LoginForm.tsx
## Tests
- The form shows the API error.
`
}

describe('behavior plan parser', () => {
  it('explains the literal metadata required by screenshot-shaped read checks', () => {
    const invalid = behaviorPlan().replace('Decision: d-auth. Files: src/auth/LoginForm.tsx', 'upholding d-auth across src/auth/LoginForm.tsx')
    const result = readPlanValidation(invalid)
    assert.ok('error' in result)
    assert.match(result.error, /Decision: <declared-id>\. Files: <path>/)
    assert.ok('checks' in readPlanValidation(behaviorPlan()))
  })

  it('accepts explicit immediate-parent mounts without repeating the screen root', () => {
    const legacy = behaviorPlan().replace('todos:\n', 'taskSchemaVersion: 2\ntodos:\n')
      .replaceAll('    status: pending', '    status: pending\n    category: screen-component\n    scope: { screens: [login], nodes: ["2:2"], graphTasks: [login-form] }')
      .replaceAll('src/auth/LoginForm.tsx', 'src/auth/LoginForm.vue')
      .replaceAll('src/auth/login-api.ts', 'src/auth/LoginScreen.vue')
      .replace('Exports: login\n', 'Exports: LoginScreen\n')
      .replace('Mount: src/App.tsx renders LoginForm', 'Mount: LoginForm from src/auth/LoginForm.vue in src/auth/LoginScreen.vue')
      .replace('Mount: src/App.tsx renders LoginForm', 'Mount: src/App.vue renders LoginScreen')
    const plan = ensureArchitecture(legacy)
      .replaceAll('src/App.tsx', 'src/App.vue')
      .replace('login: LoginForm from src/App.vue', 'login: LoginScreen from src/auth/LoginScreen.vue')
    const facts = emptyFacts()
    facts.returned.add('screen:login')
    assert.deepEqual(cursorPlanDiagnostics(plan, facts, 'vue', true), [])
    assert.ok(cursorPlanDiagnostics(plan.replace('Mount: src/App.vue renders LoginScreen', 'Mount: LoginScreen from src/auth/LoginScreen.vue in src/auth/LoginForm.vue'), facts, 'vue', true).some((item) => item.code === 'mount'))
    assert.match(cursorPlanDiagnostics(plan.replace('in src/auth/LoginScreen.vue', 'in src/Unknown.vue'), facts, 'vue', true).map((item) => item.message).join('\n'), /mount.*Tree|mount.*declared/i)
    const template = plan.replaceAll('src/auth/LoginForm.vue', 'src/auth/LoginForm.html').replace('Mount: LoginForm from src/auth/LoginForm.html in src/auth/LoginScreen.vue', 'Mount: none')
    assert.deepEqual(cursorPlanDiagnostics(template, facts, 'vue', true), [])
  })

  it('requires inline cases and test ownership only for integrated-final plans', () => {
    const legacy = behaviorPlan().replace('todos:\n', 'taskSchemaVersion: 2\ntodos:\n').replaceAll('    status: pending', '    status: pending\n    category: shared-foundation\n    scope: {}')
    const plan = ensureArchitecture(legacy)
    assert.equal(cursorPlanError(plan), null)
    assert.equal(cursorPlanError(legacy), null)
    assert.match(cursorPlanError(plan.replace('Test cases: Success, approved error, and boundary inputs preserve the specified outcome.\n', '')) ?? '', /needs Test cases/)
    assert.match(cursorPlanError(plan.replace(', src/auth/LoginForm.test.ts', '')) ?? '', /paired test file/)
    assert.match(cursorPlanError(plan.replace('Files: src/auth/login-api.ts, src/auth/login-api.test.ts', 'Files: src/auth/login-api.ts, src/auth/LoginForm.test.ts')) ?? '', /multiple owners/)
    assert.match(cursorPlanError(plan.replace('category: shared-foundation', 'category: verification')) ?? '', /verification-only/)
    assert.match(cursorPlanError(plan.replace('testingPolicy: integrated-final', 'testingPolicy: invented')) ?? '', /testingPolicy/)
    const shared = plan.replace(', src/auth/LoginForm.test.ts', '').replace('Test cases:', 'Tests: covered by login-api - The shared suite covers form and API integration.\nTest cases:')
    assert.equal(cursorPlanError(shared), null)
    assert.match(cursorPlanError(shared.replace('covered by login-api', 'covered by unknown')) ?? '', /owns a declared test file/)
    const exempt = plan.replace(', src/auth/LoginForm.test.ts', '').replace('Test cases:', 'Tests: none - This task only configures the runner used by application tests.\nTest cases:')
    assert.equal(cursorPlanError(exempt), null)
    assert.match(cursorPlanError(exempt.replace('none - This task only configures the runner used by application tests.', 'none')) ?? '', /applicability rationale/)
  })

  it('requires final whole-application build, tests, review and every scoped screen', () => {
    const legacy = behaviorPlan().replace('todos:\n', 'taskSchemaVersion: 2\ntodos:\n').replaceAll('    status: pending', '    status: pending\n    category: shared-foundation\n    scope: { screens: [login], graphTasks: [login-route] }')
    const plan = ensureArchitecture(legacy)
    assert.equal(cursorPlanError(plan), null)
    for (const kind of ['build', 'test', 'read']) assert.match(cursorPlanError(plan.replace(new RegExp(`^- ${kind}:.*\\n`, 'm'), '')) ?? '', new RegExp(`needs a ${kind} check`))
    assert.match(cursorPlanError(plan.replace(/^- measure.*\n/m, '')) ?? '', /measure screen:login/)
    assert.match(cursorPlanError(plan.replace('### login-form\n', '### login-form\nCheck: npm test\n')) ?? '', /Move checks to Validation/)
  })

  it('preserves root config and dynamic route paths and rejects invalid mixed file lists', () => {
    for (const path of ['app/users/[id]/page.tsx', 'app/[...slug]/page.tsx', 'app/(account)/page.tsx', 'package.json']) {
      const plan = behaviorPlan().replace('src/auth/LoginForm.tsx', path)
      assert.equal(cursorPlanError(plan), null, path)
      assert.deepEqual(readCursorPlan(plan)?.[0]?.files, [path])
    }
    const invalid = behaviorPlan().replace('Files: src/auth/LoginForm.tsx', 'Files: src/auth/LoginForm.tsx, ../outside.ts')
    assert.match(cursorPlanError(invalid) ?? '', /invalid Files path/)
    const invalidCheck = behaviorPlan().replace('Decision: d-auth. Files: src/auth/LoginForm.tsx', 'Decision: d-auth. Files: src/auth/LoginForm.tsx, ../outside.ts')
    assert.match(cursorPlanError(invalidCheck) ?? '', /Invalid validation Files path/)
  })

  it('accepts split route, component and API tasks without copying screen labels or API contracts into each task', () => {
    const plan = behaviorPlan().replace('todos:\n', 'taskSchemaVersion: 2\ntodos:\n')
      .replace('    content: Render the login form\n    status: pending', '    content: Register the login route\n    status: pending\n    category: frontend-route\n    scope:\n      screens: [login]\n      graphTasks: [login-route]')
      .replace('    content: Call the login API\n    status: pending', '    content: Render the login form\n    status: pending\n    category: screen-component\n    scope:\n      screens: [login]\n      nodes: ["2:2"]\n      graphTasks: [login-form]')
      .replace('Use: TextField and Button', 'Use: screen:login and the approved route /login')
      .replace('Goal: Renders Email, Password, and Sign in.', 'Goal: The login route resolves to its screen.')
      .replace('Use: POST /api/auth/login with email and password', 'Use: screen:login component specification and scoped field bindings')
      .replace('Goal: Returns the API error text.', 'Goal: Renders Email, Password, and Sign in.')
      .replaceAll('login-api', 'login-component')
      .replace('---\n## Decisions', '  - id: login-api\n    behavior: login-submit\n    content: Submit login credentials\n    status: pending\n    category: api-client\n    scope:\n      operations: [login-operation]\n      graphTasks: [login-submit]\n---\n## Decisions')
      .replace('## Validation', '### login-api\nDepends on: login-component\nUse: operation:login-operation canonical request and response contract\nFiles: src/auth/client.ts\nWrite:\nExports: login\nData: Submit the documented credentials.\nMount: none\nConstraints: Keep the selected framework and styling.\nGoal: Submit credentials and return the documented response or error.\n## Validation')
    const facts = emptyFacts()
    facts.returned.add('screen:login')
    facts.returned.add('operation:login-operation')
    facts.screens.set('login', { route: '/login', frame: '', text: ['Email', 'Password', 'Sign in'] })
    facts.operations.set('login-operation', { method: 'POST', path: '/api/auth/login', fields: ['email', 'password'] })
    assert.equal(acceptCursorPlan(ensureArchitecture(plan), facts, 'react', true), null)
    assert.equal(readCursorPlan(plan)?.[0]?.goal.includes('Email'), false)
    assert.deepEqual(readCursorPlan(plan)?.map((todo) => todo.category), ['frontend-route', 'screen-component', 'api-client'])
    assert.equal(readCursorPlan(plan)?.[2]?.section.includes('/api/auth/login'), false)
    const unread = emptyFacts()
    assert.match(acceptCursorPlan(ensureArchitecture(plan), unread, 'react', true) ?? '', /Refused source screen:login/)
  })

  it('bounds validation feedback even when an invalid candidate contains a very long identifier', () => {
    const state = planningToolState(loginGenerationInput(), undefined, 'write', '', emptyFacts())
    const body = behaviorPlan().replace('todos:\n', 'taskSchemaVersion: 2\ntodos:\n').replace('id: login-form', `id: ${'x'.repeat(20_000)}`)
    const result = executePlanningTool(state, 'write_plan', { body })
    assert.equal(result.plan, undefined)
    assert.equal(result.diagnostics?.length, 1)
    assert.ok(result.text.length < 900)
    assert.match(result.text, /diagnostic excerpt/)
  })

  it('preserves legacy whole-screen admission checks', () => {
    const facts = emptyFacts()
    facts.returned.add('screen:login')
    facts.screens.set('login', { route: '/login', frame: '', text: ['Email', 'Password', 'Sign in'] })
    const plan = behaviorPlan().replace('Use: TextField and Button', 'Use: screen:login').replace('Goal: Renders Email, Password, and Sign in.', 'Goal: Renders Email.')
    assert.match(acceptCursorPlan(plan, facts, 'react') ?? '', /needs route \/login/)
    assert.match(acceptCursorPlan(plan.replace('Use: screen:login', 'Use: screen:login /login'), facts, 'react') ?? '', /needs the visible text Password/)
  })

  it('reports independent source and policy issues together after structural validation', () => {
    const facts = emptyFacts()
    const plan = behaviorPlan().replace('Use: TextField and Button', 'Use: screen:unread-one and document:unread-two. npm install extra-package')
    const diagnostics = cursorPlanDiagnostics(plan, facts, 'react')
    assert.deepEqual(diagnostics.map((item) => item.code), ['unread-source', 'unread-source', 'package-install'])
    assert.match(acceptCursorPlan(plan, facts, 'react') ?? '', /Refused source screen:unread-one/)
  })

  it('accepts a behavior group and a read check', () => {
    const plan = behaviorPlan()
    assert.equal(cursorPlanError(plan), null)
    const todos = readCursorPlan(plan)
    assert.equal(todos?.length, 2)
    assert.equal(todos?.[0]?.behaviorId, 'login-submit')
    assert.equal(todos?.[0]?.use, 'TextField and Button')
    assert.equal(todos?.[1]?.dependsOn[0], 'login-form')
    const validation = readPlanValidation(plan)
    assert.ok(!('error' in validation))
    if (!('error' in validation)) {
      assert.equal(validation.checks[0]?.kind, 'build')
      assert.equal(validation.checks[1]?.kind, 'read')
    }
    assert.equal(acceptCursorPlan(plan, emptyFacts(), 'react'), null)
  })

  it('rejects a flat plan from the planner and keeps it valid for an approved legacy plan', () => {
    const flat = `---
name: Login
overview: Ship login.
todos:
  - id: login-ui
    content: Build the login screen
    status: pending
---
## Decisions
Use React.
## Login screen
Files: src/auth/login.tsx
## Validation
- build
## Tests
- Login renders.
`
    assert.match(acceptCursorPlan(flat, emptyFacts(), 'react') ?? '', /Behavior sections/)
    assert.equal(cursorPlanError(flat), null)
  })

  it('rejects oversized behaviors, bad files, missing goals, bad decisions, and unknown checks', () => {
    const oversized = `---
name: Login
overview: Ship login.
todos:
  - id: a
    behavior: group
    content: A
    status: pending
  - id: b
    behavior: group
    content: B
    status: pending
  - id: c
    behavior: group
    content: C
    status: pending
  - id: d
    behavior: group
    content: D
    status: pending
  - id: e
    behavior: group
    content: E
    status: pending
---
## Decisions
- d-auth: Show the error.
## Behavior group
Decision: d-auth
Goal: All files exist.
### a
Use: Button
Files: src/a.tsx
Goal: A
### b
Use: Button
Files: src/b.tsx
Goal: B
### c
Use: Button
Files: src/c.tsx
Goal: C
### d
Use: Button
Files: src/d.tsx
Goal: D
### e
Use: Button
Files: src/e.tsx
Goal: E
## Validation
- build
## Tests
- ok
`
    assert.match(cursorPlanError(oversized) ?? '', /1 to 4 file todos/)
    assert.match(cursorPlanError(behaviorPlan().replace('Files: src/auth/LoginForm.tsx', 'Files: src/auth/LoginForm.tsx, src/auth/Other.tsx')) ?? '', /optional test file/)
    assert.match(cursorPlanError(behaviorPlan().replace('Use: TextField and Button\n', '')) ?? '', /Use and Goal/)
    assert.match(cursorPlanError(behaviorPlan().replace('Decision: d-auth', 'Decision: missing')) ?? '', /Decision/)
    assert.match(cursorPlanError(behaviorPlan().replace('- read: The API error is visible under the form. Decision: d-auth. Files: src/auth/LoginForm.tsx', '- lint')) ?? '', /Unknown validation check: lint/)
  })

  it('reads versioned component and route scopes and requires evidence for backend handlers', () => {
    const scoped = ensureArchitecture(behaviorPlan().replace('todos:\n', 'taskSchemaVersion: 2\ntodos:\n').replace(
      '    content: Render the login form\n    status: pending\n',
      '    content: Render the login form\n    status: pending\n    category: screen-component\n    scope:\n      screens: [login]\n      components: [login-form]\n      nodes: ["2:2"]\n      graphTasks: [login-form]\n'
    ).replace(
      '    content: Call the login API\n    status: pending\n',
      '    content: Call the login API\n    status: pending\n    category: api-client\n    scope:\n      operations: [login-operation]\n      graphTasks: [login-submit]\n'
    ))
    const todos = readCursorPlan(scoped)
    assert.equal(todos?.[0]?.category, 'screen-component')
    assert.deepEqual(todos?.[0]?.screenScope, ['login'])
    assert.deepEqual(todos?.[0]?.componentIds, ['login-form'])
    assert.deepEqual(todos?.[0]?.nodeIds, ['2:2'])
    assert.equal(todos?.[1]?.category, 'api-client')
    assert.deepEqual(todos?.[1]?.operationIds, ['login-operation'])
    assert.deepEqual(todos?.[1]?.graphTaskIds, ['login-submit'])

    const unsupportedBackend = scoped.replace('category: api-client', 'category: backend-handler')
    assert.match(cursorPlanError(unsupportedBackend) ?? '', /explicit file\/document evidence/)
    const evidencedBackend = unsupportedBackend.replace('      operations: [login-operation]', '      operations: [login-operation]\n      evidence: [file:src/server/routes.ts]')
    assert.equal(cursorPlanError(evidencedBackend), null)
    const facts = emptyFacts()
    assert.match(acceptCursorPlan(evidencedBackend, facts, 'react', true) ?? '', /Refused backend-handler evidence/)
    facts.returned.add('file:src/server/routes.ts')
    facts.returned.add('screen:login')
    assert.equal(acceptCursorPlan(evidencedBackend, facts, 'react', true), null)
    assert.match(cursorPlanError(scoped.replace('      graphTasks: [login-form]', '      graphTasks: []')) ?? '', /explicit graphTasks/)
    assert.match(cursorPlanError(scoped.replace('category: screen-component', 'category: invented')) ?? '', /supported category/)
    assert.match(cursorPlanError(scoped.replace('Files: src/auth/LoginForm.tsx', 'Files: src/auth/LoginForm.tsx, src/auth/Other.tsx')) ?? '', /optional test file/)
    assert.match(cursorPlanError(scoped.replace('Depends on: login-form', 'Depends on: future-task')) ?? '', /earlier TODO/)

    const state = planningToolState(loginGenerationInput(), undefined, 'write', '', facts)
    const invalid = scoped.replace('Use: TextField and Button', `Use: ${Array.from({ length: 12 }, (_, index) => `screen:unread-${index}`).join(' ')}`)
    const feedback = executePlanningTool(state, 'write_plan', { body: invalid })
    assert.equal(feedback.diagnostics?.length, 8)
    assert.match(feedback.text, /4 additional issues omitted/)
  })

  it('requires architecture and write recipes on version 2 plans and still parses plans without them', () => {
    const bare = behaviorPlan().replace('todos:\n', 'taskSchemaVersion: 2\ntodos:\n')
      .replace('    content: Render the login form\n    status: pending', '    content: Render the login form\n    status: pending\n    category: screen-component\n    scope:\n      screens: [login]\n      nodes: ["2:2"]\n      graphTasks: [login-form]')
      .replace('    content: Call the login API\n    status: pending', '    content: Call the login API\n    status: pending\n    category: api-client\n    scope:\n      operations: [login-operation]\n      graphTasks: [login-submit]')
    const facts = emptyFacts()
    facts.returned.add('screen:login')
    facts.returned.add('operation:login-operation')
    assert.match(acceptCursorPlan(bare, facts, 'react', true) ?? '', /Architecture/)
    assert.equal(cursorPlanError(bare), null)
    assert.equal(readCursorPlan(behaviorPlan())?.[0]?.exportsName, 'LoginForm')
    const ready = ensureArchitecture(bare)
    assert.equal(acceptCursorPlan(ready, facts, 'react', true), null)
    assert.match(acceptCursorPlan(ready.replace('Shell: src/App.tsx\n', ''), facts, 'react', true) ?? '', /Shell/)
    assert.match(acceptCursorPlan(ready.replace('- src/auth/LoginForm.tsx — planned file\n', ''), facts, 'react', true) ?? '', /LoginForm\.tsx/)
    assert.match(acceptCursorPlan(ready.replace('Mount: src/App.tsx renders LoginForm', 'Mount: src/Other.tsx renders OtherForm'), facts, 'react', true) ?? '', /Write mount must name LoginForm/)
    assert.match(acceptCursorPlan(ready.replace('How to write:\nThe shell renders each mounted screen. Keep the selected framework and styling.', 'How to write:\n```\nconst x = 1\n```'), facts, 'react', true) ?? '', /code fence/)
    assert.match(acceptCursorPlan(ready.replace('Exports: LoginForm\n', ''), facts, 'react', true) ?? '', /Exports, Data, Mount, and Constraints/)
  })
})
