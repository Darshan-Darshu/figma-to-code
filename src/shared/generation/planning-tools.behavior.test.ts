import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { acceptCursorPlan, cursorPlanError, emptyFacts, readCursorPlan, readPlanValidation } from './planning-tools.ts'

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
Goal: Renders Email, Password, and Sign in.
### login-api
Depends on: login-form
Use: POST /api/auth/login with email and password
Files: src/auth/login-api.ts
Goal: Returns the API error text.
## Validation
- build: The auth files compile. Files: src/auth/LoginForm.tsx
- read: The API error is visible under the form. Decision: d-auth. Files: src/auth/LoginForm.tsx
## Tests
- The form shows the API error.
`
}

describe('behavior plan parser', () => {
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
    const scoped = behaviorPlan().replace('todos:\n', 'taskSchemaVersion: 2\ntodos:\n').replace(
      '    content: Render the login form\n    status: pending\n',
      '    content: Render the login form\n    status: pending\n    category: screen-component\n    scope:\n      screens: [login]\n      components: [login-form]\n      nodes: ["2:2"]\n      graphTasks: [login-form]\n'
    ).replace(
      '    content: Call the login API\n    status: pending\n',
      '    content: Call the login API\n    status: pending\n    category: api-client\n    scope:\n      operations: [login-operation]\n      graphTasks: [login-submit]\n'
    )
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
  })
})
