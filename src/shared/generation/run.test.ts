import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { reactConfig } from './config.ts'
import { loginGenerationInput } from './login-fixture.ts'
import { readRunState, runGenerationSession, type GenerationRunState, type SessionIO } from './run.ts'
import { compileProjectSpec } from './spec.ts'
import { compileTaskGraph } from './task-graph.ts'
import type { GenerationEvent, ToolResult } from './protocol.ts'
import type { CompleteTurn } from './types.ts'

const FORM = 'src/components/screens/LoginForm.tsx'
const formSource = [
  'export function LoginForm() {',
  '  return <form>',
  '    <input name="email" type="email" required />',
  '    <input name="password" type="password" required />',
  '  </form>',
  '}'
].join('\n')

describe('runGenerationSession', () => {
  it('stops scaffold on a failed install and resumes after create', async () => {
    const ready = loginSetup()
    let createCount = 0
    let installOk = false
    const first = harness({
      complete: async () => ({ message: 'done' }),
      call: (name, input) => {
        if (name === 'list_tree' && input.path === '.') return ok('')
        if (name === 'shell' && input.args?.startsWith('create')) {
          createCount += 1
          return ok('created')
        }
        if (name === 'shell' && input.args === 'install') return installOk ? ok('installed') : fail('install failed')
        return sharedCall(name, input, new Map())
      }
    })
    const failed = await runGenerationSession({ ...ready, state: readRunState(null), io: first.io })
    assert.equal(failed.code, 1)
    assert.equal(failed.message, 'install failed')
    assert.deepEqual(failed.state.scaffoldSteps, ['create-project'])
    assert.equal(createCount, 1)

    installOk = true
    const files = new Map<string, string>()
    const second = harness({
      complete: async () => ({ tool: { name: 'edit_file', input: { path: FORM, contents: 'nope' } } }),
      call: (name, input) => {
        if (name === 'list_tree' && input.path === '.') return ok('package.json\nvite.config.ts')
        if (name === 'shell' && input.args?.startsWith('create')) {
          createCount += 1
          return ok('created')
        }
        return sharedCall(name, input, files)
      }
    })
    const resumed = await runGenerationSession({ ...ready, state: failed.state, io: second.io })
    assert.equal(createCount, 1)
    assert.equal(resumed.state.scaffoldSteps.includes('empty-build'), true)
    assert.equal(resumed.state.emptyBuild, true)
    assert.equal(resumed.state.blocked?.taskId, 'login-form')
  })

  it('creates the React project in a folder that already has files', async () => {
    const ready = loginSetup()
    let created = false
    const box = harness({
      complete: async () => ({ message: 'done' }),
      call: (name, input) => {
        if (name === 'list_tree') return ok('context')
        if (name === 'shell' && input.args?.startsWith('create')) {
          created = true
          return ok('created')
        }
        if (name === 'shell' && input.args === 'install') return fail('install failed')
        return ok('passed')
      }
    })
    const result = await runGenerationSession({ ...ready, state: readRunState(null), io: box.io })
    assert.equal(created, true)
    assert.equal(result.message, 'install failed')
    assert.deepEqual(result.state.scaffoldSteps, ['create-project'])
  })

  it('skips create when the React project is already in the folder', async () => {
    const ready = loginSetup()
    let created = false
    const box = harness({
      complete: async () => ({ message: 'done' }),
      call: (name, input) => {
        if (name === 'list_tree') return ok('package.json\nvite.config.ts\ncontext')
        if (name === 'shell' && input.args?.startsWith('create')) created = true
        if (name === 'shell' && input.args === 'install') return fail('install failed')
        return ok('passed')
      }
    })
    const result = await runGenerationSession({ ...ready, state: readRunState(null), io: box.io })
    assert.equal(created, false)
    assert.equal(result.message, 'install failed')
    assert.deepEqual(result.state.scaffoldSteps, ['create-project'])
  })

  it('runs create again when the recorded step left no React project', async () => {
    const ready = loginSetup()
    let created = 0
    const state = readRunState({
      emptyBuild: false,
      verified: [],
      scaffoldSteps: ['create-project'],
      blocked: { taskId: 'install-packages', reason: 'npm error' }
    })
    const box = harness({
      complete: async () => ({ message: 'done' }),
      call: (name, input) => {
        if (name === 'list_tree') return ok('context')
        if (name === 'shell' && String(input.args).startsWith('create')) {
          created += 1
          return ok('created')
        }
        if (name === 'shell' && input.args === 'install') return fail('install failed')
        return ok('passed')
      }
    })
    const result = await runGenerationSession({ ...ready, state, io: box.io })
    assert.equal(created, 1)
    assert.equal(result.message, 'install failed')
    assert.deepEqual(result.state.scaffoldSteps, ['create-project'])
  })

  it('installs again when the empty build is missing a native binding', async () => {
    const ready = loginSetup()
    const calls: string[] = []
    const state = readRunState({
      emptyBuild: false,
      verified: [],
      scaffoldSteps: ['create-project', 'install-packages', 'write-structure', 'write-config'],
      blocked: { taskId: 'empty-build', reason: 'Cannot find native binding.' }
    })
    const box = harness({
      complete: async () => ({ message: 'done' }),
      call: (name, input) => {
        if (name === 'list_tree') return ok('package.json\nvite.config.ts')
        if (name !== 'shell') return sharedCall(name, input, new Map())
        calls.push(input.args || '')
        const builds = calls.filter((args) => args === 'run\nbuild').length
        if (argsIsBuild(input.args) && builds === 1) return fail('Cannot find native binding. npm has a bug related to optional dependencies')
        return ok('passed')
      }
    })
    const result = await runGenerationSession({ ...ready, state, io: box.io })
    assert.deepEqual(calls.slice(0, 3), ['run\nbuild', 'install', 'run\nbuild'])
    assert.equal(result.state.scaffoldSteps.includes('empty-build'), true)
  })

  it('refuses an import of a file that does not exist', async () => {
    const ready = loginSetup()
    const files = new Map<string, string>()
    const bad = `import { createFetchAdapter } from '../api'\n${formSource}`
    const box = harness({
      complete: script([
        { tool: { name: 'edit_file', input: { path: FORM, contents: bad } } },
        { tool: { name: 'edit_file', input: { path: FORM, contents: formSource } } },
        { message: 'done' }
      ]),
      call: (name, input) => {
        if (name === 'edit_file' && input.contents?.includes('../api')) throw new Error('The missing import was written.')
        return sharedCall(name, input, files)
      }
    })
    const result = await runGenerationSession({ ...ready, state: passedScaffold(), io: box.io })
    assert.equal(result.state.verified.includes('login-form'), true)
    assert.equal(files.get(FORM), formSource)
  })

  it('rejects an edit outside the task file list', async () => {
    const ready = loginSetup()
    const files = new Map<string, string>()
    const box = harness({
      complete: script([
        { tool: { name: 'edit_file', input: { path: 'src/App.tsx', contents: 'nope' } } },
        { tool: { name: 'edit_file', input: { path: FORM, contents: formSource } } },
        { message: 'done' }
      ]),
      call: (name, input) => {
        if (input.path === 'src/App.tsx') throw new Error('The port was called for a rejected edit.')
        return sharedCall(name, input, files)
      }
    })
    const result = await runGenerationSession({ ...ready, state: passedScaffold(), io: box.io })
    assert.equal(result.state.verified.includes('login-form'), true)
    assert.equal(files.get(FORM), formSource)
  })

  it('installs a missing package and continues the check', async () => {
    const ready = loginSetup()
    const files = new Map<string, string>()
    let installed = false
    const box = harness({
      complete: script([{ tool: { name: 'edit_file', input: { path: FORM, contents: formSource } } }, { message: 'done' }]),
      call: (name, input) => {
        if (name === 'shell' && input.args === 'install') {
          installed = true
          return ok('installed')
        }
        if (name === 'edit_file' && input.path === 'package.json' && !input.contents?.includes('react-router-dom')) {
          throw new Error('The package was not added.')
        }
        if (name === 'shell' && input.args === 'run\nbuild') {
          return installed ? ok('passed') : fail('Failed to resolve import "react-router-dom" from "src/App.tsx".')
        }
        return sharedCall(name, input, files)
      }
    })
    const result = await runGenerationSession({ ...ready, state: passedScaffold(), io: box.io })
    assert.equal(installed, true)
    assert.equal(result.state.verified.includes('login-form'), true)
    assert.equal(box.events.some((event) => event.line === 'Installing react-router-dom.'), true)
  })

  it('passes a diagnostic from the brief and fails a new one', async () => {
    const baseline = `${FORM}:1:1: old`
    const ready = loginSetup()
    const kept = harness({
      complete: script([{ tool: { name: 'edit_file', input: { path: FORM, contents: formSource } } }, { message: 'done' }]),
      call: (name, input, files) => {
        if (name === 'diagnostics') return ok(baseline)
        return sharedCall(name, input, files)
      }
    })
    const passed = await runGenerationSession({ ...ready, state: passedScaffold(), io: kept.io })
    assert.equal(passed.state.verified.includes('login-form'), true)

    let reads = 0
    const added = harness({
      complete: script([{ tool: { name: 'edit_file', input: { path: FORM, contents: formSource } } }, { message: 'done' }]),
      call: (name, input, files) => {
        if (name === 'diagnostics') {
          reads += 1
          return ok(reads === 1 ? baseline : `${baseline}\n${FORM}:2:1: new`)
        }
        return sharedCall(name, input, files)
      }
    })
    const failed = await runGenerationSession({ ...ready, state: passedScaffold(), io: added.io })
    assert.equal(failed.state.verified.includes('login-form'), false)
    assert.match(failed.message, /new/)
  })

  it('blocks the graph after three attempts', async () => {
    const ready = loginSetup()
    let turns = 0
    const box = harness({
      complete: async () => {
        turns += 1
        if (turns % 2 === 1) return { tool: { name: 'edit_file', input: { path: FORM, contents: 'nope' } } }
        return { message: 'done' }
      }
    })
    const result = await runGenerationSession({ ...ready, state: passedScaffold(), io: box.io })
    assert.equal(result.state.blocked?.taskId, 'login-form')
    assert.equal(result.state.verified.includes('login-submit'), false)
    assert.equal(box.events.filter((event) => event.label?.startsWith('Repair')).length, 4)
  })

  it('asks the user without spending a repair attempt', async () => {
    const ready = loginSetup()
    const box = harness({
      complete: script([
        { tool: { name: 'ask_user', input: { question: 'Which label?' } } },
        { tool: { name: 'edit_file', input: { path: FORM, contents: formSource } } },
        { message: 'done' }
      ])
    })
    box.onQuestion(() => box.reply('Use Email.'))
    const result = await runGenerationSession({ ...ready, state: passedScaffold(), io: box.io })
    assert.equal(result.state.verified.includes('login-form'), true)
    const verifiedAt = box.events.findIndex((event) => event.kind === 'task' && event.id === 'login-form' && event.state === 'verified')
    assert.equal(box.events.some((event) => event.kind === 'question' && event.text === 'Which label?'), true)
    assert.equal(box.events.slice(0, verifiedAt).some((event) => event.label?.startsWith('Repair')), false)
  })

  it('resumes after a verified task', async () => {
    const ready = loginSetup()
    const box = harness({ complete: async () => ({ message: 'done' }) })
    const state = passedScaffold()
    state.verified = ['login-form']
    const result = await runGenerationSession({ ...ready, state, io: box.io })
    const active = box.events.filter((event) => event.kind === 'task' && event.state === 'active').map((event) => event.id)
    assert.equal(active[0], 'login-submit')
    assert.equal(result.state.blocked?.taskId, 'login-submit')
  })

  it('leaves the active task unverified when stopped', async () => {
    const ready = loginSetup()
    let turns = 0
    const box = harness({
      complete: async () => {
        turns += 1
        if (turns === 2) box.cancel()
        return { tool: { name: 'read_file', input: { path: FORM } } }
      }
    })
    const result = await runGenerationSession({ ...ready, state: passedScaffold(), io: box.io })
    assert.equal(result.message, 'Stopped.')
    assert.equal(result.state.verified.includes('login-form'), false)
    assert.equal(box.events.some((event) => event.mode === 'stopped'), true)
  })

  it('fails a missing frame image without calling the judge', async () => {
    const ready = loginSetup()
    let judged = false
    const box = harness({
      complete: async () => ({ message: 'done' }),
      frameImage: () => null,
      judge: async () => {
        judged = true
        return { ok: false, message: 'The screenshot could not be judged.' }
      }
    })
    const result = await runGenerationSession({ ...ready, state: beforeChecks(ready.graph), io: box.io })
    assert.equal(judged, false)
    assert.match(result.message, /Import the frame image again/)
    assert.equal(result.state.verified.includes('login-checks'), false)
  })

  it('fails an unparseable judge response', async () => {
    const ready = loginSetup()
    const box = harness({
      complete: async () => ({ message: 'done' }),
      frameImage: () => '/tmp/frame.png',
      judge: async () => ({ ok: false, message: 'The screenshot could not be judged.' })
    })
    const result = await runGenerationSession({ ...ready, state: beforeChecks(ready.graph), io: box.io })
    assert.match(result.message, /The screenshot could not be judged/)
  })

  it('repairs the file named by an export error', async () => {
    const ready = loginSetup()
    const files = new Map<string, string>()
      let fixed = false
    let diagnosticsSeen = 0
    const box = harness({
      complete: script([
        { message: 'done' },
        { tool: { name: 'edit_file', input: { path: 'src/lib/api/page.ts', contents: 'export function fetchPage() { return fetch("/page", { method: "GET" }) }\n' } } },
        { message: 'done' }
      ]),
      frameImage: () => '/tmp/frame.png',
      call: (name, input) => {
        if (name === 'diagnostics') {
          diagnosticsSeen += 1
          return ok(fixed || diagnosticsSeen === 1 ? '' : `src/lib/api/page.ts:1:1: Module '"./page"' has no exported member 'fetchPage'.`)
        }
        if (name === 'edit_file' && input.path === 'src/lib/api/page.ts') fixed = true
        return sharedCall(name, input, files)
      }
    })
    const result = await runGenerationSession({ ...ready, state: beforeChecks(ready.graph), io: box.io })
    assert.equal(fixed, true)
    assert.match(files.get('src/lib/api/page.ts') ?? '', /export function fetchPage/)
    assert.equal(result.state.verified.includes('login-checks'), true)
  })

  it('writes the missing screen instead of asking the user', async () => {
    const ready = loginSetup()
    const files = new Map<string, string>()
    const screenFile = 'src/components/screens/LoginScreen.tsx'
    const box = harness({
      complete: script([
        { tool: { name: 'ask_user', input: {} } },
        { tool: { name: 'edit_file', input: { path: screenFile, contents: '<main data-screen="screen-login"></main>' } } },
        { message: 'done' }
      ]),
      frameImage: () => '/tmp/frame.png',
      call: (name, input) => sharedCall(name, input, files)
    })
    const result = await runGenerationSession({ ...ready, state: beforeChecks(ready.graph), io: box.io })
    assert.equal(box.events.some((event) => event.kind === 'question'), false)
    assert.equal(files.get(screenFile), '<main data-screen="screen-login"></main>')
    assert.equal(result.state.verified.includes('login-checks'), true)
  })

  it('verifies the task when git cannot commit', async () => {
    const ready = loginSetup()
    const box = harness({
      complete: script([{ tool: { name: 'edit_file', input: { path: FORM, contents: formSource } } }, { message: 'done' }]),
      git: fail('No repository.')
    })
    const result = await runGenerationSession({ ...ready, state: passedScaffold(), io: box.io })
    assert.equal(result.state.verified.includes('login-form'), true)
    assert.equal(box.events.some((event) => event.line === 'No repository.'), true)
  })

  it('reads an older generation state file', () => {
    const state = readRunState({ emptyBuild: true, verified: ['login-form'] })
    assert.equal(state.emptyBuild, true)
    assert.deepEqual(state.verified, ['login-form'])
    assert.deepEqual(state.scaffoldSteps, [])
    assert.equal(state.blocked, null)
  })
})

function loginSetup() {
  const spec = compileProjectSpec(loginGenerationInput())
  return { spec, config: reactConfig(spec.revision, 'approved'), graph: compileTaskGraph(spec) }
}

function passedScaffold(): GenerationRunState {
  return { emptyBuild: true, verified: [], scaffoldSteps: [], blocked: null }
}

function beforeChecks(graph: ReturnType<typeof compileTaskGraph>): GenerationRunState {
  return {
    emptyBuild: true,
    verified: graph.tasks.filter((task) => task.kind !== 'scaffold' && task.id !== 'login-checks').map((task) => task.id),
    scaffoldSteps: [],
    blocked: null
  }
}

function script(turns: Parameters<CompleteTurn> extends never ? never : Awaited<ReturnType<CompleteTurn>>[]): CompleteTurn {
  let index = 0
  return async () => turns[Math.min(index++, turns.length - 1)] ?? { message: 'done' }
}

function ok(text: string): ToolResult {
  return { ok: true, text }
}

function fail(text: string): ToolResult {
  return { ok: false, text }
}

function argsIsBuild(args: string | undefined): boolean {
  return args === 'run\nbuild'
}

function sharedCall(name: string, input: Record<string, string>, files: Map<string, string>): ToolResult {
  if (name === 'browser' && input.action === 'stop') return ok('stopped')
  if (name === 'browser' && input.action === 'url') return ok('http://127.0.0.1:5173/dashboard')
  if (name === 'browser' && input.action === 'visible') return ok('true')
  if (name === 'browser') return ok('ok')
  if (name === 'shell') return ok('The project check passed.')
  if (name === 'diagnostics') return ok('')
  if (name === 'list_tree') return ok('src/main.tsx')
  if (name === 'read_file') return ok(files.get(input.path ?? '') ?? '')
  if (name === 'edit_file') {
    files.set(input.path ?? '', input.contents ?? '')
    return ok(`Wrote ${input.path}.`)
  }
  if (name === 'ensure_dir') return ok('ok')
  if (name === 'git_commit') return ok('Committed.')
  return fail(`Unknown ${name}`)
}

function harness(options: {
  complete: CompleteTurn
  call?: (name: string, input: Record<string, string>, files: Map<string, string>) => ToolResult
  judge?: SessionIO['judge']
  frameImage?: SessionIO['frameImage']
  git?: ToolResult
}): {
  io: SessionIO
  events: GenerationEvent[]
  onQuestion(listener: (text: string) => void): void
  reply(text: string): void
  cancel(): void
} {
  const events: GenerationEvent[] = []
  const files = new Map<string, string>()
  let cancelled = false
  let pending = ''
  let waiting: (() => void) | null = null
  let onQuestion = (_text: string) => undefined
  const io: SessionIO = {
    emit(event) {
      events.push(event)
      if (event.kind === 'question') onQuestion(event.text ?? '')
    },
    call(name, input) {
      if (name === 'git_commit' && options.git) return Promise.resolve(options.git)
      const result = options.call ? options.call(name, input, files) : sharedCall(name, input, files)
      return Promise.resolve(result)
    },
    complete: options.complete,
    judge: options.judge ?? (async () => ({ ok: true, match: true, differences: [] })),
    frameImage: options.frameImage ?? (() => null),
    cancelled: () => cancelled,
    takeAnswer() {
      const value = pending
      pending = ''
      return value
    },
    waitForAnswer() {
      if (pending) return Promise.resolve()
      return new Promise((resolve) => {
        waiting = resolve
      })
    }
  }
  return {
    io,
    events,
    onQuestion(listener) {
      onQuestion = listener
    },
    reply(text) {
      pending = text
      waiting?.()
    },
    cancel() {
      cancelled = true
      waiting?.()
    }
  }
}
