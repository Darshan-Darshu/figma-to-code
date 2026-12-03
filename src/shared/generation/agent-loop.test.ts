import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { memoryWorkspace, runGenerationTask } from './agent-loop.ts'
import { reactConfig } from './config.ts'
import { loginGenerationInput } from './login-fixture.ts'
import { compileProjectSpec } from './spec.ts'
import { compileTaskGraph } from './task-graph.ts'
import type { CompleteTurn, ModelTurn } from './types.ts'

const formSource = [
  'export function LoginForm() {',
  '  return <form>',
  '    <input name="email" type="email" required />',
  '    <input name="password" type="password" required />',
  '  </form>',
  '}'
].join('\n')

const submitSource = [
  'export async function login(email: string, password: string) {',
  '  await fetch("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) })',
  '}'
].join('\n')

const errorSource = 'export function LoginError() { return <p role="alert">error</p> }'
const screenSource = 'export function LoginScreen() { return <a href="/dashboard">Dashboard</a> }'
const layoutSource = [
  "import './LoginScreen.css'",
  '<main data-screen="screen-login">Email Password Login <a href="/dashboard">Dashboard</a> #ffffff region-email region-password region-login</main>'
].join('\n')

describe('runGenerationTask', () => {
  it('verifies the login form only after the file matches the spec', async () => {
    const spec = compileProjectSpec(loginGenerationInput())
    const graph = compileTaskGraph(spec)
    const config = reactConfig(spec.revision, 'approved')
    const memory = memoryWorkspace()
    const early = await runGenerationTask({
      spec,
      config,
      graph,
      taskId: 'login-form',
      complete: scripted([{ message: 'verified' }]),
      workspace: memory.workspace,
      emptyBuildPassed: true
    })
    assert.equal(early.status, 'failed')

    const memory2 = memoryWorkspace()
    const result = await runGenerationTask({
      spec,
      config,
      graph,
      taskId: 'login-form',
      complete: scripted([
        { tool: { name: 'search_spec', input: { query: 'Login' } } },
        { tool: { name: 'read_frame', input: { screenId: 'screen-login', role: 'default' } } },
        { tool: { name: 'edit_file', input: { path: 'src/components/screens/LoginForm.tsx', contents: formSource } } }
      ]),
      workspace: memory2.workspace,
      emptyBuildPassed: true
    })
    assert.equal(result.status, 'verified')
    assert.match(memory2.files.get('src/components/screens/LoginForm.tsx') ?? '', /email/)
    assert.equal(result.checks.every((check) => check.passed), true)
  })

  it('rejects an edit outside the task and blocks generation before the empty check', async () => {
    const spec = compileProjectSpec(loginGenerationInput())
    const graph = compileTaskGraph(spec)
    const config = reactConfig(spec.revision, 'approved')
    const memory = memoryWorkspace()
    const outside = await runGenerationTask({
      spec,
      config,
      graph,
      taskId: 'login-form',
      complete: scripted([
        { tool: { name: 'edit_file', input: { path: 'src/App.tsx', contents: 'nope' } } },
        { tool: { name: 'edit_file', input: { path: 'src/components/screens/LoginForm.tsx', contents: formSource } } }
      ]),
      workspace: memory.workspace,
      emptyBuildPassed: true
    })
    assert.equal(outside.status, 'verified')
    assert.equal(memory.files.has('src/App.tsx'), false)

    const blocked = await runGenerationTask({
      spec,
      config,
      graph,
      taskId: 'login-form',
      complete: scripted([{ message: 'done' }]),
      workspace: memoryWorkspace().workspace,
      emptyBuildPassed: false
    })
    assert.equal(blocked.status, 'blocked')
  })

  it('runs submit, the error frame, navigation, and the login check command', async () => {
    const spec = compileProjectSpec(loginGenerationInput())
    const graph = compileTaskGraph(spec)
    const config = reactConfig(spec.revision, 'approved')
    const memory = memoryWorkspace(async () => ({ code: 0, stdout: '', stderr: '' }))
    const verified = new Set<string>(['empty-build'])
    const steps: [string, ModelTurn[]][] = [
      ['login-form', [{ tool: { name: 'edit_file', input: { path: 'src/components/screens/LoginForm.tsx', contents: formSource } } }]],
      ['login-submit', [
        { tool: { name: 'read_operation', input: { operationId: 'op-login' } } },
        { tool: { name: 'edit_file', input: { path: 'src/lib/api/auth.ts', contents: submitSource } } }
      ]],
      ['error-frame', [{ tool: { name: 'edit_file', input: { path: 'src/components/screens/LoginError.tsx', contents: errorSource } } }]],
      ['success-navigation', [{ tool: { name: 'edit_file', input: { path: 'src/components/screens/LoginScreen.tsx', contents: screenSource } } }]],
      ['login-section-region-email', [{ tool: { name: 'edit_file', input: { path: 'src/components/screens/LoginRegionEmail.tsx', contents: 'export function Email(){ return <section className="region-email" /> }' } } }]],
      ['login-section-region-password', [{ tool: { name: 'edit_file', input: { path: 'src/components/screens/LoginRegionPassword.tsx', contents: 'export function Password(){ return <section className="region-password" /> }' } } }]],
      ['login-section-region-login', [{ tool: { name: 'edit_file', input: { path: 'src/components/screens/LoginRegionLogin.tsx', contents: 'export function LoginButton(){ return <section className="region-login" /> }' } } }]],
      ['login-screen', [{ tool: { name: 'edit_file', input: { path: 'src/components/screens/LoginScreen.tsx', contents: layoutSource } } }]],
      ['login-checks', [{ message: 'done' }]]
    ]
    for (const [taskId, turns] of steps) {
      const result = await runGenerationTask({
        spec,
        config,
        graph,
        taskId,
        complete: scripted(turns),
        workspace: memory.workspace,
        emptyBuildPassed: true,
        verified
      })
      assert.equal(result.status, 'verified', taskId)
      verified.add(taskId)
    }
    assert.match(memory.files.get('src/lib/api/auth.ts') ?? '', /POST/)
    assert.match(memory.files.get('src/components/screens/LoginError.tsx') ?? '', /error/)
    assert.match(memory.files.get('src/components/screens/LoginScreen.tsx') ?? '', /\/dashboard/)
  })
})

function scripted(turns: ModelTurn[]): CompleteTurn {
  const pending = [...turns]
  return async () => pending.shift() ?? { message: 'done' }
}
