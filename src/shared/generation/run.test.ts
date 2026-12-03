import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { compileBlueprint } from './blueprint.ts'
import { evaluateChecks } from './checks.ts'
import { reactConfig } from './config.ts'
import { loginGenerationInput } from './login-fixture.ts'
import { knownRequestSource } from './request-client.ts'
import { sectionClassOf, type DesignContract } from './design-contract.ts'
import { codingGuidance, nextStall, readRunState, runGenerationSession, type GenerationRunState, type SessionIO } from './run.ts'
import { compileProjectSpec } from './spec.ts'
import { compileTaskGraph, pascalName, screenComponentFile, screenStyleFile } from './task-graph.ts'
import type { GenerationEvent, ToolResult } from './protocol.ts'
import type { CompleteTurn } from './types.ts'

const FORM = 'src/components/screens/LoginForm.tsx'
const ERROR_FILE = 'src/components/screens/LoginError.tsx'
const SCREEN_FILE = 'src/components/screens/LoginScreen.tsx'
const formSource = [
  'export function LoginForm() {',
  '  return <form>',
  '    <input name="email" type="email" required />',
  '    <input name="password" type="password" required />',
  '  </form>',
  '}'
].join('\n')

describe('runGenerationSession', () => {
  it('writes token custom properties before the next screen', async () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const bundle = compileBlueprint(input, 'approved')
    const tokenFile = 'src/lib/tokens/tokens.css'
    const files = new Map<string, string>([[tokenFile, '/* Design tokens are filled from the approved spec. */\n']])
    let tokensReady = false
    const box = harness({
      complete: async () => {
        tokensReady = (files.get(tokenFile) ?? '').includes('--color-ffffff: #ffffff;')
        return { tool: { name: 'edit_file', input: { path: FORM, contents: formSource } } }
      },
      call: (name, callInput) => {
        if (name === 'shell' && argsIsBuild(callInput.args)) return fail('src/App.tsx:1:1: Cannot find module \'react-router-dom\'.')
        return sharedCall(name, callInput, files)
      }
    })
    await runGenerationSession({ spec: bundle.spec, config: bundle.config!, graph: bundle.graph, state: passedScaffold(), io: box.io })
    assert.match(files.get(tokenFile) ?? '', /--color-ffffff: #ffffff;/)
    assert.equal(tokensReady, true)
  })

  it('does not start the next screen when the token file cannot be written', async () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const bundle = compileBlueprint(input, 'approved')
    const tokenFile = 'src/lib/tokens/tokens.css'
    const files = new Map<string, string>([[tokenFile, '/* Design tokens are filled from the approved spec. */\n']])
    let prompt = ''
    const box = harness({
      complete: async (messages) => {
        prompt = messages.map((message) => message.content).join('\n')
        return { tool: { name: 'edit_file', input: { path: FORM, contents: formSource } } }
      },
      call: (name, callInput) => {
        if (name === 'edit_file' && callInput.path === tokenFile) return fail('Could not write the token file.')
        if (name === 'shell' && argsIsBuild(callInput.args)) return fail('src/App.tsx:1:1: Cannot find module \'react-router-dom\'.')
        return sharedCall(name, callInput, files)
      }
    })
    await runGenerationSession({ spec: bundle.spec, config: bundle.config!, graph: bundle.graph, state: passedScaffold(), io: box.io })
    assert.equal(files.has(FORM), false)
    assert.match(prompt, /--color-ffffff: #ffffff;/)
  })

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
    assert.equal(result.state.written.includes('login-form'), true)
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
    assert.equal(result.state.written.includes('login-form'), true)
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
    assert.equal(result.state.written.includes('login-form'), true)
    assert.equal(box.events.some((event) => event.line === 'Installing react-router-dom.'), true)
  })

  it('checks the first file before writing the next one', async () => {
    const ready = loginSetup()
    const files = new Map<string, string>()
    let diagnostics = 0
    let builds = 0
    const box = harness({
      complete: script([
        { tool: { name: 'edit_file', input: { path: FORM, contents: 'not valid yet' } } },
        { tool: { name: 'edit_file', input: { path: ERROR_FILE, contents: 'error' } } },
        { message: 'done' }
      ]),
      call: (name, input) => {
        if (name === 'diagnostics') diagnostics += 1
        if (name === 'shell' && input.args === 'run\nbuild') {
          builds += 1
          return fail(`${FORM}:1:1: new\n${ERROR_FILE}:2:1: later`)
        }
        return sharedCall(name, input, files)
      }
    })
    const result = await runGenerationSession({ ...ready, state: passedScaffold(), io: box.io })
    assert.equal(files.get(FORM), 'not valid yet')
    assert.equal(files.has(ERROR_FILE), false)
    assert.equal(diagnostics > 0, true)
    assert.equal(builds > 0, true)
    assert.match(result.message, /new/)
    assert.doesNotMatch(result.message, /later/)
    assert.equal(box.events.some((event) => event.label === 'Fixing'), true)
  })

  it('sticks when the same errors survive three edits', async () => {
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
    assert.equal(result.code, 2)
    assert.equal(result.state.blocked?.taskId, 'login-form')
    assert.equal(result.state.verified.includes('login-submit'), false)
    assert.equal(box.events.some((event) => event.mode === 'stuck'), true)
    assert.equal(box.events.some((event) => event.label?.startsWith('Repair')), false)
    assert.equal(result.state.transcript?.taskId, 'login-form')
  })

  it('patches the reported line and continues from the same messages', async () => {
    const ready = loginSetup()
    const broken = 'export function LoginForm(){ return <form><input name="emial" type="text" required /><input name="password" type="password" required /></form> }'
    const files = new Map<string, string>()
    const first = harness({
      complete: script([{ tool: { name: 'edit_file', input: { path: FORM, contents: broken } } }, { message: 'done' }]),
      call: (name, input) => sharedCall(name, input, files)
    })
    const stuck = await runGenerationSession({ ...ready, state: passedScaffold(), io: first.io })
    assert.equal(stuck.code, 2)
    assert.match(stuck.message, /email/)
    let resumed = ''
    const second = harness({
      complete: async (messages) => {
        const text = messages.map((message) => message.content).join('\n')
        if (!resumed) resumed = text
        if (text.includes('Continue')) {
          return { tool: { name: 'apply_patch', input: { path: FORM, search: 'name="emial" type="text"', replace: 'name="email" type="email"' } } }
        }
        return { message: 'done' }
      },
      call: (name, input) => sharedCall(name, input, files)
    })
    const result = await runGenerationSession({ ...ready, state: stuck.state, io: second.io })
    assert.match(resumed, /Continue/)
    assert.match(resumed, /email is missing/)
    assert.match(files.get(FORM) ?? '', /name="email"/)
    assert.equal(result.state.phase, 'fix')
    assert.equal(result.state.written.includes('login-form'), true)
  })

  it('shows the fixer the first build error and runs the build again before the next', async () => {
    const ready = loginSetup()
    const files = new Map<string, string>([[FORM, 'nope']])
    let builds = 0
    const seen: string[] = []
    const box = harness({
      complete: async (messages) => {
        const text = messages.map((message) => message.content).join('\n')
        seen.push(text)
        if (seen.length === 1) return { tool: { name: 'apply_patch', input: { path: FORM, search: 'nope', replace: 'email required email' } } }
        if (seen.length === 2) assert.ok(builds >= 2)
        return { message: 'done' }
      },
      call: (name, input) => {
        if (name === 'shell' && input.args === 'run\nbuild') {
          builds += 1
          if (builds === 1) return fail(`${FORM}:1:1: first build error\n${ERROR_FILE}:2:1: second build error`)
          return ok('passed')
        }
        return sharedCall(name, input, files)
      }
    })
    await runGenerationSession({ ...ready, state: runState({ phase: 'fix' }), io: box.io })
    assert.match(seen[0] ?? '', /first build error/)
    assert.doesNotMatch(seen[0] ?? '', /second build error/)
    assert.match(seen[1] ?? '', /password is missing/)
    assert.doesNotMatch(seen[1] ?? '', /email is missing from the form/)
    assert.doesNotMatch(seen[1] ?? '', /first build error/)
    assert.doesNotMatch(seen[1] ?? '', /nope/)
  })

  it('keeps the end of a long build error', async () => {
    const ready = loginSetup()
    const head = 'HEAD_MARKER'
    const diagnostic = `${FORM}:1:1: ${head}${'A'.repeat(6_000)}TAIL_MARKER`
    const seen: string[] = []
    const box = harness({
      complete: async (messages) => {
        seen.push(messages.filter((message) => message.role === 'user').map((message) => message.content).join('\n'))
        return { message: 'done' }
      },
      call: (name, input) => (name === 'shell' && input.args === 'run\nbuild' ? fail(diagnostic) : sharedCall(name, input, new Map()))
    })
    await runGenerationSession({ ...ready, state: runState({ phase: 'fix' }), io: box.io })
    const observation = seen[0] ?? ''
    assert.ok(observation.length <= 4_000)
    assert.match(observation, /TAIL_MARKER/)
    assert.doesNotMatch(observation, /HEAD_MARKER/)
  })

  it('shows the fixer every visual difference and the region list', async () => {
    const ready = loginSetup()
    const files = passingFiles(ready)
    const cssFile = 'src/components/screens/LoginScreen.css'
    let prompt = ''
    let regions = ''
    const box = harness({
      complete: async (messages) => {
        prompt = messages.map((message) => message.content).join('\n')
        return { tool: { name: 'edit_file', input: { path: cssFile, contents: '.region-email { color: #111111; }\n' } } }
      },
      frameImage: () => '/tmp/frame.png',
      pixels: async () => 0.02,
      judge: async (_screenshot, _reference, named) => {
        regions = named ?? ''
        return { ok: true, match: false, differences: ['Spacing is wider.', 'The title is missing.'] }
      },
      call: (name, input) => sharedCall(name, input, files)
    })
    const result = await runGenerationSession({ ...ready, state: beforeChecks(ready.graph), io: box.io })
    assert.match(regions, /region-email header/)
    assert.match(prompt, /Spacing is wider/)
    assert.doesNotMatch(prompt, /The title is missing/)
    assert.match(prompt, /region-email/)
    assert.equal(box.events.some((event) => event.line?.includes('The title is missing')), true)
    assert.match(files.get(cssFile) ?? '', /region-email/)
    assert.equal(result.state.verified.includes('login-checks'), false)
  })

  it('names the measured box before asking the judge', async () => {
    const ready = loginSetup()
    const files = passingFiles(ready)
    let judged = false
    let prompt = ''
    const contract: DesignContract = {
      screenId: 'screen-login',
      frame: { nodeId: '2:1', width: 400, height: 640, fill: '#ffffff' },
      tokens: { colors: [], type: [], space: [], radii: [], shadows: [] },
      nodes: [{
        nodeId: '2:2',
        name: 'Email',
        className: 'region-email',
        kind: 'text',
        box: { nodeId: '2:2', name: 'Email', x: 24, y: 120, width: 352, height: 44 },
        fill: null,
        typeStyle: null,
        layout: null,
        componentName: null,
        variants: [],
        asset: null,
        positioned: true,
        radius: null,
        shadows: []
      }],
      sections: []
    }
    const box = harness({
      complete: async (messages) => {
        prompt = messages.map((message) => message.content).join('\n')
        return { message: 'done' }
      },
      frameImage: () => '/tmp/frame.png',
      designContract: () => contract,
      judge: async () => {
        judged = true
        return { ok: true, match: false, differences: ['The judge should not run.'] }
      },
      call: (name, input) => {
        if (name === 'browser' && input.action === 'measure') {
          return ok(JSON.stringify([{ nodeId: '2:2', x: 48, y: 120, width: 352, height: 44 }]))
        }
        return sharedCall(name, input, files)
      }
    })
    await runGenerationSession({ ...ready, state: beforeChecks(ready.graph), io: box.io })
    assert.equal(judged, false)
    assert.match(prompt, /Email x: expected 24, actual 48, delta 24px/)
  })

  it('reads the visible labels and the screenshot description', async () => {
    const ready = loginSetup()
    let evidence = ''
    const box = harness({
      complete: async (messages) => {
        if (!messages.some((message) => message.role === 'assistant')) return { tool: { name: 'read_screen', input: {} } }
        if (!evidence) evidence = messages.map((message) => message.content).join('\n')
        return { message: 'done' }
      },
      frameTree: () => '[{"name":"Email"}]',
      describeFrame: async () => 'A form with Email and Password.'
    })
    await runGenerationSession({ ...ready, state: passedScaffold(), io: box.io })
    assert.match(evidence, /Labels\n\nEmail\nPassword\nLogin/)
    assert.doesNotMatch(evidence, /\[\{"name":"Email"\}\]/)
    assert.match(evidence, /A form with Email and Password/)
  })

  it('puts the Figma labels in the screen prompt', async () => {
    const ready = loginSetup()
    let prompt = ''
    const box = harness({
      complete: async (messages) => {
        if (!prompt) prompt = messages.map((message) => message.content).join('\n')
        return { message: 'done' }
      }
    })
    const state = passedScaffold()
    state.verified = ready.graph.tasks.filter((task) => task.kind !== 'scaffold' && task.id !== 'login-screen' && task.id !== 'login-checks').map((task) => task.id)
    await runGenerationSession({ ...ready, state, io: box.io })
    assert.match(prompt, /Render the Figma frame 400x640 fill #ffffff/)
    assert.match(prompt, /Visible labels: Email, Password, Login/)
    assert.match(prompt, /Do not replace the screen with a loading message or JSON\.stringify of the response/)
    assert.match(prompt, /Style the screen in its CSS file/)
    assert.match(prompt, /region-email/)
    assert.match(prompt, /Do not add a chart library/)
  })

  it('runs the browser only after the build and spec checks, and the screenshot only after the browser', async () => {
    const ready = loginSetup()
    const files = passingFiles(ready)
    let stage = 'build'
    let browserCalls = 0
    let judgeCalls = 0
    const box = harness({
      complete: async (messages) => {
        const text = messages.map((message) => message.content).join('\n')
        if (text.includes('build is broken')) {
          assert.equal(browserCalls, 0)
          assert.equal(judgeCalls, 0)
          stage = 'spec'
          files.set(FORM, '')
          return { tool: { name: 'edit_file', input: { path: 'src/App.tsx', contents: 'export {}' } } }
        }
        if (text.includes('email is missing')) {
          assert.equal(browserCalls, 0)
          assert.equal(judgeCalls, 0)
          stage = 'browser'
          files.set(FORM, formSource)
          return { tool: { name: 'edit_file', input: { path: FORM, contents: formSource } } }
        }
        if (text.includes('page did not match')) {
          assert.equal(judgeCalls, 0)
          stage = 'shot'
          return { tool: { name: 'edit_file', input: { path: SCREEN_FILE, contents: files.get(SCREEN_FILE) ?? '' } } }
        }
        assert.match(text, /Spacing is wider/)
        assert.doesNotMatch(text, /The title is missing/)
        return { message: 'done' }
      },
      frameImage: () => '/tmp/frame.png',
      pixels: async () => 0.02,
      judge: async () => {
        judgeCalls += 1
        return { ok: true, match: false, differences: ['Spacing is wider.', 'The title is missing.'] }
      },
      call: (name, input) => {
        if (name === 'shell' && input.args === 'run\nbuild') return stage === 'build' ? fail('src/App.tsx:1:1: build is broken') : ok('passed')
        if (name === 'browser') {
          browserCalls += 1
          if (stage !== 'shot') return fail('The page did not match.')
        }
        return sharedCall(name, input, files)
      }
    })
    const result = await runGenerationSession({ ...ready, state: runState({ phase: 'fix' }), io: box.io })
    assert.equal(judgeCalls > 0, true)
    assert.match(result.message, /Spacing is wider/)
    assert.match(result.message, /The title is missing/)
  })

  it('counts three unchanged edits and three refusals to edit', () => {
    let state = { fingerprint: '', edits: 0, idle: 0 }
    for (let index = 0; index < 2; index += 1) {
      const next = nextStall(state, 'TS2345 setError', true)
      state = next.state
      assert.equal(next.stuck, false)
    }
    assert.equal(nextStall(state, 'TS2345 setError', true).stuck, true)
    state = { fingerprint: '', edits: 0, idle: 0 }
    for (let index = 0; index < 2; index += 1) {
      const next = nextStall(state, 'TS2345 setError', false)
      state = next.state
      assert.equal(next.stuck, false)
    }
    assert.equal(nextStall(state, 'TS2345 setError', false).stuck, true)
    assert.equal(nextStall({ fingerprint: 'TS2345 setError', edits: 2, idle: 0 }, 'UseQueryOptions', true).state.edits, 1)
  })

  it('tells a query screen to call useQuery', () => {
    const query = { id: 'page', name: 'Page', route: '/page', frames: [], fields: [], actions: [], queries: [{ id: 'q', name: 'Page', operationId: 'op', method: 'GET', path: '/page', requestMap: [] }], visibleText: [] }
    assert.match(codingGuidance(query), /useQuery\(\{ queryKey, queryFn \}\)/)
    assert.match(codingGuidance({ ...query, queries: [] }), /Use fetch/)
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
    assert.equal(result.state.written.includes('login-form'), true)
    const writtenAt = box.events.findIndex((event) => event.kind === 'task' && event.id === 'login-form' && event.state === 'written')
    assert.equal(box.events.some((event) => event.kind === 'question' && event.text === 'Which label?'), true)
    assert.equal(writtenAt >= 0 && box.events.slice(0, writtenAt).some((event) => event.label?.startsWith('Repair')), false)
  })

  it('resumes after a verified task', async () => {
    const ready = loginSetup()
    const box = harness({ complete: async () => ({ message: 'done' }) })
    const state = passedScaffold()
    state.verified = ['login-form']
    const result = await runGenerationSession({ ...ready, state, io: box.io })
    const active = box.events.filter((event) => event.kind === 'task' && event.state === 'active').map((event) => event.id)
    assert.equal(active[0], 'login-submit')
    assert.equal(result.state.written.includes('login-submit'), true)
    assert.equal(result.state.blocked?.taskId === 'login-submit', false)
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
    const files = passingFiles(ready)
    let judged = false
    const box = harness({
      complete: async () => ({ message: 'done' }),
      frameImage: () => null,
      judge: async () => {
        judged = true
        return { ok: false, message: 'The screenshot could not be judged.' }
      },
      call: (name, input) => sharedCall(name, input, files)
    })
    const result = await runGenerationSession({ ...ready, state: beforeChecks(ready.graph), io: box.io })
    assert.equal(judged, false)
    assert.match(result.message, /import the Figma reference frame again/)
    assert.equal(result.state.verified.includes('login-checks'), false)
  })

  it('fails an unparseable judge response', async () => {
    const ready = loginSetup()
    const files = passingFiles(ready)
    const box = harness({
      complete: async () => ({ message: 'done' }),
      frameImage: () => '/tmp/frame.png',
      pixels: async () => 0.02,
      judge: async () => ({ ok: false, message: 'The screenshot could not be judged.' }),
      call: (name, input) => sharedCall(name, input, files)
    })
    const result = await runGenerationSession({ ...ready, state: beforeChecks(ready.graph), io: box.io })
    assert.match(result.message, /The screenshot could not be judged/)
    assert.equal(result.state.verified.includes('login-checks'), false)
  })

  it('repairs the file named by an export error', async () => {
    const ready = loginSetup()
    const files = passingFiles(ready)
    const untouched = files.get(FORM)
    let fixed = false
    const box = harness({
      complete: async (messages) => {
        const text = messages.map((message) => message.content).join('\n')
        if (text.includes('no exported member')) {
          return { tool: { name: 'edit_file', input: { path: 'src/lib/api/page.ts', contents: 'export function fetchPage() { return fetch("/page", { method: "GET" }) }\n' } } }
        }
        return { message: 'done' }
      },
      frameImage: () => '/tmp/frame.png',
      call: (name, input) => {
        if (name === 'shell' && input.args === 'run\nbuild') {
          return fixed ? ok('passed') : fail(`src/lib/api/page.ts:1:1: Module './page' has no exported member 'fetchPage'.`)
        }
        if (name === 'edit_file' && input.path === 'src/lib/api/page.ts') fixed = true
        return sharedCall(name, input, files)
      }
    })
    const result = await runGenerationSession({ ...ready, state: beforeChecks(ready.graph), io: box.io })
    assert.equal(fixed, true)
    assert.match(files.get('src/lib/api/page.ts') ?? '', /export function fetchPage/)
    assert.equal(files.get(FORM), untouched)
    assert.equal(result.state.verified.includes('login-checks'), true)
  })

  it('writes a missing API client during correction without asking the model', async () => {
    const ready = loginSetup()
    const files = passingFiles(ready)
    files.delete('src/lib/api/auth.ts')
    let called = false
    const box = harness({
      complete: async () => {
        called = true
        return { message: 'done' }
      },
      frameImage: () => '/tmp/frame.png',
      call: (name, input) => sharedCall(name, input, files)
    })
    await runGenerationSession({ ...ready, state: beforeChecks(ready.graph), io: box.io })
    assert.match(files.get('src/lib/api/auth.ts') ?? '', /method: 'POST'/)
    assert.match(files.get('src/lib/api/auth.ts') ?? '', /\/api\/auth\/login/)
    assert.equal(called, false)
  })

  it('writes a missing section during correction without asking the model', async () => {
    const ready = loginSetup()
    const files = passingFiles(ready)
    const section = 'src/components/screens/LoginRegionPassword.tsx'
    files.delete(section)
    let called = false
    const box = harness({
      complete: async () => {
        called = true
        return { message: 'done' }
      },
      frameImage: () => '/tmp/frame.png',
      call: (name, input) => sharedCall(name, input, files)
    })
    await runGenerationSession({ ...ready, state: beforeChecks(ready.graph), io: box.io })
    assert.match(files.get(section) ?? '', /className="region-password"/)
    assert.equal(called, false)
  })

  it('writes missing form, error, and screen files during correction without asking the model', async () => {
    const ready = loginSetup()
    const files = passingFiles(ready)
    for (const path of [FORM, ERROR_FILE, SCREEN_FILE, 'src/components/screens/LoginScreen.css']) files.delete(path)
    let called = false
    const box = harness({
      complete: async () => {
        called = true
        return { message: 'done' }
      },
      frameImage: () => '/tmp/frame.png',
      call: (name, input) => sharedCall(name, input, files)
    })
    await runGenerationSession({ ...ready, state: beforeChecks(ready.graph), io: box.io })
    for (const id of ['login-form', 'error-frame', 'success-navigation', 'login-screen']) {
      const task = ready.graph.tasks.find((item) => item.id === id)
      assert.ok(task)
      const failed = evaluateChecks(task, ready.spec, files, 0).find((check) => !check.passed)
      assert.equal(failed, undefined, failed?.detail)
    }
    assert.equal(called, false)
  })

  it('writes the missing screen instead of asking the user', async () => {
    const ready = loginSetup()
    const files = passingFiles(ready)
    files.set(SCREEN_FILE, '')
    const screen = 'import \'./LoginScreen.css\'\n<main data-screen="screen-login">Email Password Login <a href="/dashboard">Dashboard</a></main>'
    const box = harness({
      complete: script([
        { tool: { name: 'ask_user', input: { question: 'Which label?' } } },
        { tool: { name: 'edit_file', input: { path: SCREEN_FILE, contents: screen } } },
        { message: 'done' }
      ]),
      frameImage: () => '/tmp/frame.png',
      call: (name, input) => sharedCall(name, input, files)
    })
    const result = await runGenerationSession({ ...ready, state: beforeChecks(ready.graph), io: box.io })
    assert.equal(box.events.some((event) => event.kind === 'question'), false)
    assert.equal(files.get(SCREEN_FILE), screen)
    assert.equal(result.state.verified.includes('login-checks'), true)
  })

  it('verifies the task when git cannot commit', async () => {
    const ready = loginSetup()
    const files = passingFiles(ready)
    const box = harness({
      complete: async () => {
        throw new Error('The fixer ran after the project was valid.')
      },
      frameImage: () => '/tmp/frame.png',
      git: fail('No repository.'),
      call: (name, input) => sharedCall(name, input, files)
    })
    const result = await runGenerationSession({ ...ready, state: beforeChecks(ready.graph), io: box.io })
    assert.equal(result.state.verified.includes('login-form'), true)
    assert.equal(box.events.some((event) => event.line === 'No repository.'), true)
  })

  it('writes the fetch client when a request file does not typecheck', async () => {
    const ready = loginSetup()
    const task = ready.graph.tasks.find((item) => item.id === 'login-submit')
    assert.ok(task)
    const known = knownRequestSource(task, ready.spec)
    assert.equal(known?.path, 'src/lib/api/auth.ts')
    assert.match(known?.contents ?? '', /method: 'POST'/)
    assert.match(known?.contents ?? '', /\/api\/auth\/login/)
    let calls = 0
    const files = new Map<string, string>()
    const box = harness({
      complete: async () => {
        calls += 1
        if (calls === 1) return { tool: { name: 'edit_file', input: { path: 'src/lib/api/auth.ts', contents: 'import { createApi } from "@reduxjs/toolkit/query/react"\n' } } }
        return { message: 'Ollama took too long to respond.', failed: true, timedOut: true }
      },
      call: (name, input) => diagnoseAuth(name, input, files)
    })
    const result = await runGenerationSession({ ...ready, state: verifiedUntil(ready.graph, 'login-submit'), io: box.io })
    assert.equal(result.state.written.includes('login-submit'), true)
    assert.match(files.get('src/lib/api/auth.ts') ?? '', /fetch\('\/api\/auth\/login'/)
    assert.doesNotMatch(files.get('src/lib/api/auth.ts') ?? '', /createApi/)
    assert.equal(result.state.blocked?.taskId === 'login-submit', false)
  })

  it('finishes a request task without resending a long conversation', async () => {
    const ready = loginSetup()
    let calls = 0
    const files = new Map<string, string>([['src/lib/api/auth.ts', 'import { createApi } from "@reduxjs/toolkit/query/react"\n']])
    const prompts: string[] = []
    const box = harness({
      complete: async (messages) => {
        calls += 1
        prompts.push(messages.map((message) => message.content).join('\n'))
        return { message: 'Ollama took too long to respond.', failed: true, timedOut: true }
      },
      call: (name, input) => diagnoseAuth(name, input, files)
    })
    const state = verifiedUntil(ready.graph, 'login-submit')
    state.transcript = {
      taskId: 'login-submit',
      messages: Array.from({ length: 30 }, () => ({ role: 'user' as const, content: 'patch the file again' }))
    }
    const result = await runGenerationSession({ ...ready, state, io: box.io })
    assert.equal(result.state.written.includes('login-submit'), true)
    assert.match(files.get('src/lib/api/auth.ts') ?? '', /fetch\('\/api\/auth\/login'/)
    assert.equal(prompts.some((prompt) => prompt.includes('patch the file again')), false)
  })

  it('stops after three missed patches', async () => {
    const ready = loginSetup()
    let calls = 0
    const prompts: string[] = []
    const box = harness({
      complete: async (messages) => {
        calls += 1
        prompts.push(messages.map((message) => message.content).join('\n'))
        return { tool: { name: 'apply_patch', input: { path: FORM, search: 'missing snippet', replace: 'x' } } }
      },
      call: (name, input) => {
        if (name === 'shell' && argsIsBuild(input.args)) return fail(`${FORM}:1:1: the build failed`)
        return sharedCall(name, input, new Map())
      }
    })
    const result = await runGenerationSession({ ...ready, state: runState({ phase: 'fix' }), io: box.io })
    assert.equal(calls, 3)
    assert.equal(result.code, 2)
    assert.match(result.message, /the build failed/)
    assert.equal(box.events.some((event) => event.line?.includes('snippet was not found')), true)
    assert.match(prompts[1] ?? '', /Rejected attempts/)
    assert.match(prompts[1] ?? '', /not found/)
  })

  it('blocks the next screen when a file is missed', async () => {
    const ready = loginSetup()
    let earlyCheck = false
    const files = new Map<string, string>()
    const box = harness({
      complete: async () => ({ message: 'done' }),
      call: (name, input) => {
        const checking = name === 'diagnostics' || (name === 'browser' && input.action !== 'stop') || (name === 'shell' && argsIsBuild(input.args))
        if (checking) earlyCheck = true
        return sharedCall(name, input, files)
      }
    })
    const result = await runGenerationSession({ ...ready, state: passedScaffold(), io: box.io })
    assert.equal(earlyCheck, false)
    assert.equal(result.state.missed.includes('login-form'), true)
    assert.equal(result.state.written.includes('login-submit'), false)
    assert.equal(result.state.blocked?.taskId, 'login-form')
    assert.equal(files.has('src/lib/api/auth.ts'), false)
  })

  it('stops after 24 different build errors', async () => {
    const ready = loginSetup()
    let calls = 0
    let builds = 0
    const box = harness({
      complete: async () => {
        calls += 1
        return { tool: { name: 'edit_file', input: { path: 'src/App.tsx', contents: `export const n = ${calls}\n` } } }
      },
      call: (name, input) => {
        if (name === 'shell' && argsIsBuild(input.args)) {
          builds += 1
          return fail(`src/App.tsx:1:1: error ${builds}`)
        }
        return sharedCall(name, input, new Map())
      }
    })
    const result = await runGenerationSession({ ...ready, state: runState({ phase: 'fix' }), io: box.io })
    assert.equal(calls, 24)
    assert.equal(result.code, 2)
    assert.equal(result.state.phase, 'fix')
  })

  it('installs a missing package without calling the model', async () => {
    const ready = loginSetup()
    const files = passingFiles(ready)
    let installed = false
    const box = harness({
      complete: async () => {
        throw new Error('The model ran during the package install.')
      },
      frameImage: () => '/tmp/frame.png',
      call: (name, input) => {
        if (name === 'shell' && input.args === 'install') {
          installed = true
          return ok('installed')
        }
        if (name === 'shell' && argsIsBuild(input.args)) {
          return installed ? ok('passed') : fail('Failed to resolve import "react-router-dom" from "src/App.tsx".')
        }
        return sharedCall(name, input, files)
      }
    })
    const result = await runGenerationSession({ ...ready, state: runState({ phase: 'fix' }), io: box.io })
    assert.equal(installed, true)
    assert.equal(box.events.some((event) => event.line === 'Installing react-router-dom.'), true)
    assert.equal(result.state.verified.includes('login-form'), true)
  })

  it('rewrites a missing import to the exported function without calling the model', async () => {
    const ready = loginSetup()
    const files = passingFiles(ready)
    const page = "export function getPage(): Promise<Response> {\n  return fetch('/page', { method: 'GET' })\n}\n"
    const screenFile = 'src/components/screens/Screen02Screen.tsx'
    files.set('src/lib/api/page.ts', page)
    files.set(screenFile, [
      "import { useQuery } from '@tanstack/react-query';",
      "import { fetchPage } from '../../lib/api/page';",
      'const Screen02Screen = () => {',
      "  const { data } = useQuery(['page'], fetchPage);",
      '  return <div>{String(data)}</div>',
      '}',
      ''
    ].join('\n'))
    const box = harness({
      complete: async () => {
        throw new Error('The model ran before the known repair.')
      },
      frameImage: () => '/tmp/frame.png',
      call: (name, input) => {
        if (name === 'shell' && argsIsBuild(input.args)) {
          const current = files.get(screenFile) ?? ''
          return current.includes('fetchPage')
            ? fail(`${screenFile}:2:10: error TS2305: Module '"../../lib/api/page"' has no exported member 'fetchPage'.`)
            : ok('passed')
        }
        return sharedCall(name, input, files)
      }
    })
    await runGenerationSession({ ...ready, state: runState({ phase: 'fix' }), io: box.io })
    const next = files.get(screenFile) ?? ''
    assert.match(next, /import \{ getPage \} from '\.\.\/\.\.\/lib\/api\/page'/)
    assert.match(next, /useQuery\(\{ queryKey: \['page'\], queryFn: getPage \}\)/)
    assert.equal(next.includes('fetchPage'), false)
    assert.equal(files.get('src/lib/api/page.ts'), page)
  })

  it('drops an unused query binding without calling the model', async () => {
    const ready = loginSetup()
    const files = passingFiles(ready)
    const screenFile = 'src/components/screens/Screen02Screen.tsx'
    files.set(screenFile, [
      "import { useQuery } from '@tanstack/react-query';",
      "import { getPage } from '../../lib/api/page';",
      'const Screen02Screen = () => {',
      "  const { data } = useQuery({ queryKey: ['page'], queryFn: getPage });",
      '  return <div data-screen="screen-47jzsk4m"></div>',
      '}',
      ''
    ].join('\n'))
    const box = harness({
      complete: async () => {
        throw new Error('The model ran before the known repair.')
      },
      frameImage: () => '/tmp/frame.png',
      call: (name, input) => {
        if (name === 'shell' && argsIsBuild(input.args)) {
          const current = files.get(screenFile) ?? ''
          return current.includes('const { data }')
            ? fail(`${screenFile}:4:11: error TS6133: 'data' is declared but its value is never read.`)
            : ok('passed')
        }
        return sharedCall(name, input, files)
      }
    })
    await runGenerationSession({ ...ready, state: runState({ phase: 'fix' }), io: box.io })
    const next = files.get(screenFile) ?? ''
    assert.match(next, /useQuery\(\{ queryKey: \['page'\], queryFn: getPage \}\)/)
    assert.equal(next.includes('const { data }'), false)
    assert.match(next, /data-screen="screen-47jzsk4m"/)
  })

  it('shows the model the module when it has no exported function', async () => {
    const ready = loginSetup()
    const files = new Map<string, string>([
      ['src/components/screens/Screen02Screen.tsx', "import { fetchPage } from '../../lib/api/page';\nexport function Screen() { return fetchPage() }\n"],
      ['src/lib/api/page.ts', 'export const ready = true\n']
    ])
    let prompt = ''
    const box = harness({
      complete: async (messages) => {
        if (!prompt) prompt = messages.map((message) => message.content).join('\n')
        return { message: 'done' }
      },
      call: (name, input) => {
        if (name === 'shell' && argsIsBuild(input.args)) {
          return fail(`src/components/screens/Screen02Screen.tsx:1:10: error TS2305: Module '"../../lib/api/page"' has no exported member 'fetchPage'.`)
        }
        return sharedCall(name, input, files)
      }
    })
    await runGenerationSession({ ...ready, state: runState({ phase: 'fix' }), io: box.io })
    assert.match(prompt, /src\/lib\/api\/page\.ts/)
    assert.match(prompt, /export const ready = true/)
    assert.match(files.get('src/components/screens/Screen02Screen.tsx') ?? '', /fetchPage/)
  })

  it('adds the missing click target and runs the browser again', async () => {
    const ready = loginSetup()
    const files = passingFiles(ready)
    const action = ready.spec.screens[0]?.actions.find((item) => item.call) ?? ready.spec.screens[0]?.actions[0]
    assert.ok(action)
    let clicks = 0
    const box = harness({
      complete: async () => {
        throw new Error('The model ran before the missing control was added.')
      },
      frameImage: () => '/tmp/frame.png',
      call: (name, input) => {
        if (name === 'browser' && input.action === 'click') {
          clicks += 1
          const screen = files.get(SCREEN_FILE) ?? ''
          if (!screen.includes(`data-action="${action.id}"`)) return fail('page.click: Timeout 15000ms exceeded.')
        }
        return sharedCall(name, input, files)
      }
    })
    await runGenerationSession({ ...ready, state: runState({ phase: 'fix' }), io: box.io })
    const screen = files.get(SCREEN_FILE) ?? ''
    assert.match(screen, new RegExp(`<button type="button" data-action="${action.id}">${action.name}</button>`))
    assert.equal(clicks >= 2, true)
    assert.equal(box.events.some((event) => event.line?.includes(`Selector [data-action="${action.id}"]`)), true)
  })

  it('renders the screen at its route when the click target is not on the page', async () => {
    const ready = loginSetup()
    const files = passingFiles(ready)
    const screen = ready.spec.screens[0]
    assert.ok(screen)
    const action = screen.actions.find((item) => item.call) ?? screen.actions[0]
    assert.ok(action)
    const component = `${pascalName(screen.name)}Screen`
    files.set(SCREEN_FILE, `import './LoginScreen.css'\n<main data-screen="${screen.id}">Email Password Login <a href="/dashboard">Dashboard</a><button type="button" data-action="${action.id}">${action.name}</button></main>`)
    files.set('src/App.tsx', 'export default function App(){ return <h1>Get started</h1> }')
    let clicks = 0
    const box = harness({
      complete: async () => {
        throw new Error('The model ran before the route was mounted.')
      },
      frameImage: () => '/tmp/frame.png',
      call: (name, input) => {
        if (name === 'browser' && input.action === 'click') {
          clicks += 1
          const app = files.get('src/App.tsx') ?? ''
          if (!app.includes(`path="${screen.route}"`) || !app.includes(`<${component}`)) return fail('page.click: Timeout 15000ms exceeded.')
        }
        return sharedCall(name, input, files)
      }
    })
    await runGenerationSession({ ...ready, state: runState({ phase: 'fix' }), io: box.io })
    const app = files.get('src/App.tsx') ?? ''
    assert.match(app, new RegExp(`path="${screen.route}"`))
    assert.match(app, new RegExp(`<${component}`))
    assert.equal(clicks >= 2, true)
  })

  it('keeps the original failure when Ollama returns no tool call', async () => {
    const ready = loginSetup()
    const box = harness({
      complete: async () => ({ message: 'Ollama did not return a generation tool call.', failed: true }),
      call: (name, input) => {
        if (name === 'shell' && argsIsBuild(input.args)) return fail(`${FORM}:1:1: the build failed`)
        return sharedCall(name, input, new Map())
      }
    })
    const result = await runGenerationSession({ ...ready, state: runState({ phase: 'fix' }), io: box.io })
    assert.equal(result.code, 2)
    assert.match(result.message, /the build failed/)
    assert.equal(result.state.blocked?.reason?.includes('Ollama did not return'), false)
  })

  it('blocks when the model times out during a fix', async () => {
    const ready = loginSetup()
    const box = harness({
      complete: async () => ({ message: 'Ollama took too long to respond.', failed: true, timedOut: true }),
      call: (name, input) => {
        if (name === 'shell' && argsIsBuild(input.args)) return fail(`${FORM}:1:1: the build failed`)
        return sharedCall(name, input, new Map())
      }
    })
    const result = await runGenerationSession({ ...ready, state: runState({ phase: 'fix' }), io: box.io })
    assert.equal(result.code, 1)
    assert.match(result.message, /took too long/)
    assert.equal(result.state.blocked?.reason, 'Ollama took too long to respond.')
  })

  it('repairs only the file named by an unused import', async () => {
    const ready = loginSetup()
    const files = passingFiles(ready)
    const form = files.get(FORM)
    files.set('src/lib/api/page.ts', "import React from 'react'\nexport function fetchPage(){ return null }\n")
    let repaired = false
    const box = harness({
      complete: async () => {
        throw new Error('The model ran before the known repair.')
      },
      frameImage: () => '/tmp/frame.png',
      call: (name, input) => {
        if (name === 'shell' && argsIsBuild(input.args)) {
          const current = files.get('src/lib/api/page.ts') ?? ''
          return current.includes('React')
            ? fail(`src/lib/api/page.ts:1:1: error TS6133: 'React' is declared but its value is never read.`)
            : ok('passed')
        }
        if (name === 'edit_file' && input.path === 'src/lib/api/page.ts') repaired = true
        return sharedCall(name, input, files)
      }
    })
    const result = await runGenerationSession({ ...ready, state: runState({ phase: 'fix' }), io: box.io })
    assert.equal(repaired, true)
    assert.equal(files.get('src/lib/api/page.ts')?.includes('React'), false)
    assert.equal(files.get(FORM), form)
    assert.equal(result.state.verified.includes('login-checks'), true)
  })

  it('resumes the fix pass without rewriting the app', async () => {
    const ready = loginSetup()
    const files = new Map<string, string>([[FORM, formSource]])
    const written = ready.graph.tasks.filter((task) => task.kind === 'ui' || task.kind === 'integration').map((task) => task.id)
    let writes = 0
    const first = harness({
      complete: async () => ({ message: 'done' }),
      call: (name, input) => {
        if (name === 'edit_file') writes += 1
        if (name === 'shell' && argsIsBuild(input.args)) return fail(`${FORM}:1:1: email is missing from the form.`)
        return sharedCall(name, input, files)
      }
    })
    const stuck = await runGenerationSession({ ...ready, state: runState({ phase: 'fix', written }), io: first.io })
    assert.equal(stuck.code, 2)
    assert.equal(stuck.state.phase, 'fix')
    assert.equal(writes, 0)
    const before = files.get(FORM)
    let resumed = ''
    const second = harness({
      complete: async (messages) => {
        if (!resumed) resumed = messages.map((message) => message.content).join('\n')
        return { message: 'done' }
      },
      call: (name, input) => {
        if (name === 'edit_file' && input.path === FORM && input.contents !== before) throw new Error('The resume rewrote the file.')
        if (name === 'shell' && argsIsBuild(input.args)) return fail(`${FORM}:1:1: email is missing from the form.`)
        return sharedCall(name, input, files)
      }
    })
    const result = await runGenerationSession({ ...ready, state: stuck.state, io: second.io })
    assert.match(resumed, /Continue/)
    assert.equal(result.state.phase, 'fix')
    assert.equal(files.get(FORM), before)
    assert.equal(result.state.written.includes('login-form'), true)
  })

  it('asks the model once when a generation stops answering', async () => {
    const ready = loginSetup()
    let calls = 0
    const box = harness({
      complete: async () => {
        calls += 1
        return { message: 'Ollama took too long to respond.', failed: true, timedOut: true }
      }
    })
    const result = await runGenerationSession({ ...ready, state: passedScaffold(), io: box.io })
    assert.equal(calls, 1)
    assert.equal(result.state.blocked?.taskId, 'login-form')
    assert.match(result.message, /took too long/)
  })

  it('asks the model again when a generation fails before it starts answering', async () => {
    const ready = loginSetup()
    let calls = 0
    const box = harness({
      complete: async () => {
        calls += 1
        return { message: 'Ollama is not running at http://127.0.0.1:11434.', failed: true }
      }
    })
    const result = await runGenerationSession({ ...ready, state: passedScaffold(), io: box.io })
    assert.equal(calls, 2)
    assert.match(result.message, /not running/)
  })

  it('stops instead of blocking when the run is cancelled during the model call', async () => {
    const ready = loginSetup()
    let calls = 0
    let cancel = () => undefined
    const box = harness({
      complete: async () => {
        calls += 1
        cancel()
        return { message: 'Ollama took too long to respond.', failed: true, timedOut: true }
      }
    })
    cancel = () => box.cancel()
    const result = await runGenerationSession({ ...ready, state: passedScaffold(), io: box.io })
    assert.equal(calls, 1)
    assert.equal(result.code, 0)
    assert.equal(result.message, 'Stopped.')
    assert.equal(result.state.blocked, null)
  })

  it('reads an older generation state file', () => {
    const state = readRunState({ emptyBuild: true, verified: ['login-form'] })
    assert.equal(state.emptyBuild, true)
    assert.deepEqual(state.verified, ['login-form'])
    assert.equal(state.phase, 'write')
    assert.deepEqual(state.written, ['login-form'])
    assert.deepEqual(state.missed, [])
    assert.deepEqual(state.scaffoldSteps, [])
    assert.equal(state.blocked, null)
  })
})

function passingFiles(ready: ReturnType<typeof loginSetup>): Map<string, string> {
  const submit = ready.graph.tasks.find((task) => task.id === 'login-submit')
  const known = submit ? knownRequestSource(submit, ready.spec) : null
  const files = new Map<string, string>([
    [FORM, formSource],
    [known?.path ?? 'src/lib/api/auth.ts', known?.contents ?? ''],
    [ERROR_FILE, 'export function LoginError(){ return <p>error</p> }']
  ])
  for (const screen of ready.spec.screens) {
    const classes = (screen.regions ?? []).map((region) => region.className).join(' ')
    const fill = screen.frames.find((frame) => frame.role === 'default')?.fill ?? ''
    const labels = screen.visibleText.map((label) => label.text).join(' ')
    const extra = screen.name === 'Login' ? '<a href="/dashboard">Dashboard</a>' : ''
    files.set(screenComponentFile(screen.name), [
      `import './${pascalName(screen.name)}Screen.css'`,
      `<main data-screen="${screen.id}">${labels} ${extra} ${fill} ${classes}</main>`
    ].join('\n'))
    files.set(screenStyleFile(screen.name), `${fill ? `.screen { background: ${fill}; }\n` : ''}${classes}\n`)
  }
  for (const task of ready.graph.tasks) {
    const className = sectionClassOf(task.id)
    const file = task.files[0]
    if (!className || !file) continue
    files.set(file, `export function Section(){ return <section className="${className}" data-node="${className}" /> }\n`)
  }
  return files
}

function loginSetup() {
  const spec = compileProjectSpec(loginGenerationInput())
  return { spec, config: reactConfig(spec.revision, 'approved'), graph: compileTaskGraph(spec) }
}

function runState(extra: Partial<GenerationRunState> = {}): GenerationRunState {
  return {
    emptyBuild: true,
    verified: [],
    written: [],
    missed: [],
    phase: 'write',
    scaffoldSteps: [],
    blocked: null,
    transcript: null,
    units: {},
    ...extra
  }
}

function verifiedUntil(graph: ReturnType<typeof compileTaskGraph>, id: string): GenerationRunState {
  const index = graph.tasks.findIndex((task) => task.id === id)
  const verified = graph.tasks.slice(0, Math.max(index, 0)).filter((task) => task.kind !== 'scaffold').map((task) => task.id)
  return runState({
    verified,
    written: [...verified],
    scaffoldSteps: graph.tasks.filter((task) => task.kind === 'scaffold').map((task) => task.id)
  })
}

function diagnoseAuth(name: string, input: Record<string, string>, files: Map<string, string>): ToolResult {
  if (name === 'diagnostics') {
    const text = files.get('src/lib/api/auth.ts') ?? ''
    return text.includes('createApi') ? fail('src/lib/api/auth.ts:1:1: error TS1005: bad api client') : ok('')
  }
  return sharedCall(name, input, files)
}

function passedScaffold(): GenerationRunState {
  return runState()
}

function beforeChecks(graph: ReturnType<typeof compileTaskGraph>): GenerationRunState {
  const verified = graph.tasks.filter((task) => task.kind !== 'scaffold' && task.id !== 'login-checks').map((task) => task.id)
  return runState({ verified, written: [...verified], phase: 'fix' })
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
  if (name === 'edit_file' || name === 'apply_patch') {
    files.set(input.path ?? '', input.contents ?? '')
    return ok(`${name === 'apply_patch' ? 'Patched' : 'Wrote'} ${input.path}.`)
  }
  if (name === 'ensure_dir') return ok('ok')
  if (name === 'git_commit') return ok('Committed.')
  return fail(`Unknown ${name}`)
}

function harness(options: {
  complete: CompleteTurn
  call?: (name: string, input: Record<string, string>, files: Map<string, string>) => ToolResult
  judge?: SessionIO['judge']
  designContract?: SessionIO['designContract']
  frameImage?: SessionIO['frameImage']
  pixels?: SessionIO['pixels']
  frameTree?: SessionIO['frameTree']
  describeFrame?: SessionIO['describeFrame']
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
    designContract: options.designContract,
    frameImage: options.frameImage ?? (() => null),
    pixels: options.pixels ?? (async () => 0),
    frameTree: options.frameTree ?? (() => ''),
    describeFrame: options.describeFrame ?? (async () => 'Import the frame image again.'),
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
