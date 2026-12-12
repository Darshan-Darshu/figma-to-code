import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { blueprintFiles, compileBlueprint } from '../../shared/generation/blueprint.ts'
import { planFiles } from '../../shared/generation/snapshot.ts'
import { loginGenerationInput } from '../../shared/generation/login-fixture.ts'
import { writeFile, mkdir } from 'node:fs/promises'
import { runCli, stdioSession } from './cli.ts'
import { PassThrough } from 'node:stream'
import { createInterface } from 'node:readline'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { emptyAgentState, runAgentHarness } from '../../shared/generation/agent-harness.ts'
import { reactConfig } from '../../shared/generation/config.ts'
import { compileTaskGraph } from '../../shared/generation/task-graph.ts'
import type { AgentTurn } from '../../shared/generation/agent-tools.ts'
import { compileProjectSpec } from '../../shared/generation/spec.ts'
import { prepareGeneration } from './prepare.ts'
import { saveProjectFolder } from './project-folder.ts'
import { resolveWorkspaceBlueprint, workspaceBlueprint } from './workspace-plan.ts'
import { createSession } from '../../shared/generation/session.ts'
import type { ChildProcess } from 'node:child_process'

function groundedEnrichment() {
  return {
    summary: [{ text: 'Login collects an email and a password.', kind: 'fact', sources: ['screen:screen-login'] }],
    objectives: [],
    journeys: [],
    nonFunctional: [{ text: 'The login form can be completed from the keyboard.', kind: 'assumption', sources: ['screen:screen-login'] }],
    decisions: [{
      id: 'routing',
      topic: 'routing',
      choice: 'One route per screen.',
      reasoning: 'Login uses /login.',
      alternatives: ['A single page without a route'],
      tradeoffs: 'Each screen keeps its own path.',
      needsApproval: true,
      sources: ['screen:screen-login']
    }]
  }
}

async function statusOf(blueprint: string, target: string) {
  let output = ''
  const original = process.stdout.write
  process.stdout.write = ((chunk: string | Uint8Array) => { output += String(chunk); return true }) as typeof process.stdout.write
  try {
    assert.equal(await runCli(['status', '--blueprint', blueprint, '--target', target]), 0)
  } finally {
    process.stdout.write = original
  }
  return JSON.parse(output.trim().split('\n').at(-1)!)
}

describe('runCli', () => {
  it('labels model request and response traces without inventing an unknown tool', async (context) => {
    const input = new PassThrough()
    const lines: string[] = []
    const cloud = process.env.CLOUD_PROVIDER
    process.env.CLOUD_PROVIDER = 'false'
    context.mock.method(globalThis, 'fetch', async () => new Response(`${JSON.stringify({ done: true, message: { content: 'Reviewed.', tool_calls: [{ function: { name: 'report_goal', arguments: { outcome: 'pass' } } }] } })}\n`))
    const io = stdioSession(async () => ({ failed: true, message: 'Unused' }), '/blue', '/app', compileProjectSpec(loginGenerationInput()), '/blue', { input, write(message) {
      const event = (message as { event?: { line?: string } }).event
      if (event?.line) lines.push(event.line)
    } })
    try {
      const result = await io.completeAgent([{ role: 'user', content: 'Review the completed files.' }], [])
      assert.equal(result.failed, undefined)
      assert.ok(lines.some((line) => line.startsWith('Model: ') && line.includes('"stage":"request"')))
      assert.ok(lines.some((line) => line.startsWith('Model: ') && line.includes('"stage":"response"')))
      assert.equal(lines.some((line) => line.includes('Tool unknown')), false)
    } finally {
      input.end()
      if (cloud === undefined) delete process.env.CLOUD_PROVIDER
      else process.env.CLOUD_PROVIDER = cloud
    }
  })

  it('distinguishes transport diagnostics from numbered tool execution', async () => {
    const input = new PassThrough()
    const lines: string[] = []
    const io = stdioSession(async () => ({ failed: true, message: 'Unused' }), '/blue', '/app', compileProjectSpec(loginGenerationInput()), '/blue', { input, write(message) {
      const record = message as { type?: string; id?: string; event?: { line?: string } }
      if (record.event?.line) lines.push(record.event.line)
      if (record.type === 'tool') queueMicrotask(() => {
        input.write('invalid JSON\n')
        input.write(`${JSON.stringify({ type: 'result', id: record.id, ok: true, text: 'Complete.' })}\n`)
      })
    } })
    try {
      assert.equal((await io.call('read_file', { path: 'src/App.tsx' })).ok, true)
      assert.ok(lines.some((line) => /^Transport: stdin bytes received/.test(line)))
      assert.ok(lines.some((line) => /^Transport: inbound line rejected/.test(line)))
      assert.ok(lines.some((line) => /^Tool \d+: result received/.test(line)))
      assert.equal(lines.some((line) => line.includes('Tool unknown')), false)
    } finally { input.end() }
  })

  it('preserves boolean mutation evidence through JSONL while accepting older tool results', async () => {
    const input = new PassThrough()
    const values: unknown[] = [true, false, 'true', undefined]
    const io = stdioSession(async () => ({ failed: true, message: 'Unused' }), '/blue', '/app', compileProjectSpec(loginGenerationInput()), '/blue', { input, write(message) {
      const record = message as { type?: string; id?: string }
      if (record.type === 'tool') queueMicrotask(() => input.write(`${JSON.stringify({ type: 'result', id: record.id, ok: true, text: 'Tool completed.', changed: values.shift() })}\n`))
    } })
    try {
      for (const expected of [true, false, undefined, undefined]) {
        const result = await io.call('edit_file', { path: 'src/App.tsx' })
        assert.equal(result.ok, true)
        assert.equal(result.changed, expected)
      }
    } finally { input.end() }
  })

  it('preserves Unicode line separators in a result split across child stdin chunks', async () => {
    const cliUrl = new URL('./cli.ts', import.meta.url).href
    const script = `import { stdioSession } from ${JSON.stringify(cliUrl)}; const io = stdioSession(async () => ({ failed: true, message: 'unused' }), '/blue', '/target', {}); io.call('read_file', { path: 'docs/PROJECT_SPEC.md' }).then(result => { process.stdout.write(JSON.stringify({ type: 'done', result: Buffer.from(JSON.stringify(result)).toString('base64') }) + '\\n'); process.exit(result.ok ? 0 : 1) })`
    const child = spawn(process.execPath, ['--experimental-strip-types', '--import', './test-register.mjs', '--input-type=module', '-e', script], { cwd: process.cwd(), env: { ...process.env, CLOUD_PROVIDER: 'false' } })
    const lines = createInterface({ input: child.stdout })
    const content = `before\u2028middle\u2029after café${'x'.repeat(6500)}`
    const page = JSON.stringify({ path: 'docs/PROJECT_SPEC.md', offset: 0, content, total: content.length, next: null })
    const received: string[] = []
    let done: { result: string } | undefined
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => { stderr += chunk })
    try {
      const outcome = await new Promise<{ code: number | null }>((resolve, reject) => {
        const timer = setTimeout(() => { child.kill(); reject(new Error(`CLI subprocess timed out. stderr: ${stderr}`)) }, 3_000)
        child.once('error', reject)
        child.once('close', (code) => { clearTimeout(timer); resolve({ code }) })
        lines.on('line', (line) => {
          received.push(line)
          let message: { type?: string; id?: string }
          try { message = JSON.parse(line) } catch { return }
          if (message.type === 'tool') {
            const response = Buffer.from(JSON.stringify({ type: 'result', id: message.id, ok: true, text: page, code: 'ok' }))
            const separator = response.indexOf(Buffer.from('\u2028'))
            child.stdin.write(response.subarray(0, separator + 1))
            child.stdin.write(response.subarray(separator + 1))
            child.stdin.write('\n')
          }
          if ((message as { type?: string; result?: string }).type === 'done') done = message as { result: string }
        })
      })
      assert.equal(outcome.code, 0, stderr)
      const result = JSON.parse(Buffer.from(done!.result, 'base64').toString('utf8')) as { ok: boolean; text: string }
      assert.equal(result.ok, true)
      assert.equal(result.text, page)
      assert.doesNotMatch(received.join('\n'), /inbound line rejected/)
      assert.match(received.join('\n'), /result received \(\d+ bytes; \d+ characters\)/)
      assert.match(received.join('\n'), /settled ok/)
    } finally {
      lines.close()
      if (child.exitCode === null) child.kill()
    }
  })

  it('settles concurrent extension reads through the real CLI child pipe', async () => {
    const require = createRequire(import.meta.url)
    const { createGenerationPanel } = require('../../../editor-extension/generation-host.js')
    const folder = await mkdtemp(path.join(tmpdir(), 'generation-concurrent-bridge-'))
    await mkdir(path.join(folder, 'docs'))
    const content = `start\u2028middle\u2029${'context-'.repeat(730)}`
    await writeFile(path.join(folder, 'docs/PROJECT_SPEC.md'), content)
    await writeFile(path.join(folder, 'docs/secondary.md'), 'secondary context')
    const cliUrl = new URL('./cli.ts', import.meta.url).href
    const script = `import { stdioSession } from ${JSON.stringify(cliUrl)}; const io = stdioSession(async () => ({ failed: true, message: 'unused' }), '/blue', ${JSON.stringify(folder)}, {}); Promise.all([io.call('read_file', { path: 'docs/PROJECT_SPEC.md', format: 'page', offset: '0' }), io.call('read_file', { path: 'docs/secondary.md', format: 'page', offset: '0' })]).then(results => process.stdout.write(JSON.stringify({ type: 'done', payload: Buffer.from(JSON.stringify(results.map(result => ({ ok: result.ok, text: result.text, code: result.code })))).toString('base64') }) + '\\n', () => process.exit(results.every(result => result.ok) ? 0 : 1)))`
    const child = spawn(process.execPath, ['--experimental-strip-types', '--import', './test-register.mjs', '--input-type=module', '-e', script], { cwd: process.cwd(), env: { ...process.env, CLOUD_PROVIDER: 'false' } })
    const lines = createInterface({ input: child.stdout })
    const panel = createGenerationPanel({ vscode: { window: { showErrorMessage() {} } }, workspaceFolder: () => folder })
    panel.folder = folder
    panel.blueprint = '/blue'
    panel.runId = 1
    let done: { payload: string } | undefined
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => { stderr += chunk })
    panel.child = {
      result(id: string, ok: boolean, text: string, code: string) {
        return new Promise<boolean>((resolve) => child.stdin.write(`${JSON.stringify({ type: 'result', id, ok, text, code })}\r\n`, (error) => resolve(!error)))
      },
      cancel() {},
      stop() { if (child.exitCode === null) child.kill() }
    }
    child.stdout.setEncoding('utf8')
    lines.on('line', (line) => {
      let message: { type?: string; payload?: string }
      try { message = JSON.parse(line) } catch { return }
      if (message.type === 'done') done = message as { payload: string }
      else panel.onLine(line)
    })
    try {
      const code = await new Promise<number | null>((resolve, reject) => {
        const timer = setTimeout(() => { child.kill(); reject(new Error(`Concurrent bridge subprocess timed out. stderr: ${stderr}`)) }, 3_000)
        child.once('error', reject)
        child.once('close', (exitCode) => { clearTimeout(timer); resolve(exitCode) })
      })
      assert.equal(code, 0, stderr)
      const results = JSON.parse(Buffer.from(done!.payload, 'base64').toString('utf8')) as { ok: boolean; text: string; code?: string }[]
      assert.equal(results.length, 2)
      assert.equal(results.every((result) => result.ok), true)
      assert.equal(JSON.parse(results[0]!.text).content, content)
      assert.equal(JSON.parse(results[1]!.text).content, 'secondary context')
    } finally {
      lines.close()
      panel.dispose()
      if (child.exitCode === null) child.kill()
      await rm(folder, { recursive: true, force: true })
    }
  })

  it('roundtrips real paged Markdown reads through the extension and fragmented result transport', async () => {
    const require = createRequire(import.meta.url)
    const { createGenerationPanel } = require('../../../editor-extension/generation-host.js')
    const folder = await mkdtemp(path.join(tmpdir(), 'generation-tool-bridge-'))
    const input = new PassThrough()
    const content = 'Unicode context: café\n' + 'long-line'.repeat(1600)
    await mkdir(path.join(folder, 'docs'))
    await writeFile(path.join(folder, 'docs/PROJECT_SPEC.md'), content)
    const panel = createGenerationPanel({ vscode: { window: { showErrorMessage() {} } }, workspaceFolder: () => folder })
    panel.folder = folder
    panel.blueprint = '/blue'
    panel.child = { result(id: string, ok: boolean, text: string, code: string) {
      const response = Buffer.from(`${JSON.stringify({ type: 'result', id, ok, text, code })}\n`)
      for (let offset = 0; offset < response.length; offset += 37) input.write(response.subarray(offset, offset + 37))
    }, cancel() {} }
    const io = stdioSession(async () => ({ failed: true, message: 'No provider calls' }), '/blue', folder, compileProjectSpec(loginGenerationInput()), '/blue', { input, write: (message) => panel.onLine(JSON.stringify(message)) })
    try {
      let rebuilt = ''
      let offset = 0
      for (;;) {
        const result = await io.call('read_file', { path: 'docs/PROJECT_SPEC.md', format: 'page', offset: String(offset) }, { deadlineMs: 500 })
        assert.equal(result.ok, true, result.text)
        const page = JSON.parse(result.text)
        rebuilt += page.content
        if (page.next === null) break
        offset = page.next
      }
      assert.equal(rebuilt, content)
      const missing = await io.call('read_file', { path: 'docs/missing.md', format: 'page', offset: '0' }, { deadlineMs: 500 })
      assert.equal(missing.code, 'not_found')
    } finally {
      input.destroy()
      await rm(folder, { recursive: true, force: true })
    }
  })

  it('streams deferred model and tool waits from the harness through stdio into the Generate panel', async () => {
    const require = createRequire(import.meta.url)
    const { createGenerationPanel } = require('../../../editor-extension/generation-host.js')
    const panel = createGenerationPanel({ vscode: { window: { showErrorMessage() {} } }, workspaceFolder: () => '/app' })
    panel.folder = '/app'; panel.blueprint = '/blue'
    const input = new PassThrough()
    const events: unknown[] = []
    const tools: { id: string; name: string; input: Record<string, string> }[] = []
    const spec = compileProjectSpec(loginGenerationInput())
    const io = stdioSession(async () => ({ failed: true, message: 'Unused' }), '/blue', '/app', spec, '/blue', { input, write(message) {
      const record = message as { type: string; id: string; name: string; input: Record<string, string>; event: unknown }
      if (record.type === 'event') { events.push(record.event); panel.onLine(JSON.stringify(message)) }
      if (record.type === 'tool') {
        tools.push(record)
        if (record.input.path !== 'docs/planning/task-breakdown.md') queueMicrotask(() => input.write(`${JSON.stringify({ type: 'result', id: record.id, ok: true, text: record.name === 'glob_files' && record.input.format === 'page' ? JSON.stringify({ files: [], next: null }) : record.name === 'read_file' ? '/* tokens */' : 'ok' })}\n`))
      }
    } })
    let release: (turn: AgentTurn) => void = () => {}
    let entered: () => void = () => {}
    const waiting = new Promise<void>((resolve) => { entered = resolve })
    let requests = 0
    io.completeAgent = async (messages) => {
      requests += 1
      assert.match(messages.map((message) => message.content).join('\n'), /Approved task: Set up the API client/)
      if (requests === 1) { entered(); return new Promise((resolve) => { release = resolve }) }
      return { content: '', toolCalls: [], failed: true, message: 'Vertex AI request failed: fetch failed' }
    }
    const cursorPlan = '---\nname: Portfolio\noverview: Build portfolio.\ntodos:\n  - id: api-client\n    content: Set up the API client\n    status: pending\n---\n## Overview\nNarrative only.\n## Decisions\nUse React.\n## Proposed Changes\n### api-client API Client Setup\nFiles: src/api/client.ts\nCheck: npm test\n## Validation\n- test\n## Tests\nAPI client works.'
    const running = runAgentHarness({ spec, graph: compileTaskGraph(spec), config: reactConfig(spec.revision, 'approved'), state: { ...emptyAgentState(), emptyBuild: true }, cursorPlan, io })
    await waiting
    assert.match(panel.state.label, /api-client: Waiting for model/)
    release({ content: '', toolCalls: [{ id: 'read', name: 'read_file', arguments: { path: 'docs/planning/task-breakdown.md' } }] })
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.match(panel.state.label, /Waiting for read_file docs\/planning\/task-breakdown.md/)
    const read = tools.find((tool) => tool.input.path === 'docs/planning/task-breakdown.md')!
    input.write(`${JSON.stringify({ type: 'result', id: read.id, ok: true, text: 'Approved API task' })}\n`)
    const result = await running
    assert.equal(result.code, 1)
    assert.equal(panel.state.mode, 'blocked')
    assert.equal(panel.state.budgetExhausted, false)
    assert.equal(panel.state.feed.some((entry: { line: string }) => entry.line.includes('Vertex AI request failed: fetch failed')), true)
    assert.equal(requests, 3)
    await writeFile('/tmp/generation-panel-real-events.json', JSON.stringify(events))
    input.destroy()
  })
  it('bounds pending tool results and settles all calls on Stop or EOF', async () => {
    const input = new PassThrough()
    const messages: { type?: string; id?: string }[] = []
    const io = stdioSession(async () => ({ failed: true, message: 'Unused' }), '/blue', '/app', compileProjectSpec(loginGenerationInput()), '/blue', { input, write: (message) => messages.push(message as { type?: string; id?: string }) })
    const timeout = await io.call('read_file', { path: 'src/App.tsx' }, { deadlineMs: 10 })
    assert.equal(timeout.code, 'timeout')
    assert.equal(io.cancelled(), false)
    const shell = await io.call('shell', { command: 'npm', args: 'test' }, { deadlineMs: 10 })
    assert.equal(shell.code, 'timeout')
    assert.equal(io.cancelled(), true)
    assert.equal(messages.some((message) => message.type === 'cancel-tools'), true)
    input.destroy()
    const nextInput = new PassThrough()
    const next = stdioSession(async () => ({ failed: true, message: 'Unused' }), '/blue', '/app', compileProjectSpec(loginGenerationInput()), '/blue', { input: nextInput, write() {} })
    const first = next.call('read_file', { path: 'one' })
    const second = next.call('read_file', { path: 'two' })
    nextInput.write('{"type":"cancel"}\n')
    assert.equal((await first).ok, false)
    assert.equal((await second).ok, false)
    nextInput.write('{"type":"result","id":"1","ok":true,"text":"Late"}\n')
    assert.equal((await next.call('read_file', { path: 'three' })).ok, false)
    nextInput.destroy()
    const closed = new PassThrough()
    const eof = stdioSession(async () => ({ failed: true, message: 'Unused' }), '/blue', '/app', compileProjectSpec(loginGenerationInput()), '/blue', { input: closed, write() {} })
    const pending = eof.call('browser', { action: 'stop' })
    closed.end()
    assert.equal((await pending).ok, false)
    const finalInput = new PassThrough()
    const final = stdioSession(async () => ({ failed: true, message: 'Unused' }), '/blue', '/app', compileProjectSpec(loginGenerationInput()), '/blue', { input: finalInput, write() {} })
    const finalResult = final.call('read_file', { path: 'last-result' })
    finalInput.end(JSON.stringify({ type: 'result', id: '1', ok: true, text: 'Final JSONL record without newline' }))
    assert.equal((await finalResult).text, 'Final JSONL record without newline')
  })

  it('uses the shared local deadline and ignores late or duplicate results without logging their bodies', async () => {
    const input = new PassThrough()
    const messages: unknown[] = []
    const previous = process.env.GENERATION_LOCAL_TOOL_TIMEOUT_MS
    process.env.GENERATION_LOCAL_TOOL_TIMEOUT_MS = '5'
    const io = stdioSession(async () => ({ failed: true, message: 'Unused' }), '/blue', '/app', compileProjectSpec(loginGenerationInput()), '/blue', { input, write: (message) => messages.push(message) })
    try {
      assert.equal((await io.call('read_file', { path: 'docs/spec.md' })).code, 'timeout')
      process.env.GENERATION_LOCAL_TOOL_TIMEOUT_MS = '100'
      const next = io.call('read_file', { path: 'docs/next.md' })
      input.write(`${JSON.stringify({ type: 'result', id: '1', ok: true, text: 'PRIVATE_DOCUMENT_BODY' })}\n`)
      input.write(`${JSON.stringify({ type: 'result', id: '2', ok: true, text: 'Current result' })}\n`)
      assert.equal((await next).text, 'Current result')
      input.write(`${JSON.stringify({ type: 'result', id: '2', ok: true, text: 'Duplicate body' })}\n`)
      assert.match(JSON.stringify(messages), /late or unmatched result ignored/)
      assert.doesNotMatch(JSON.stringify(messages), /PRIVATE_DOCUMENT_BODY|Duplicate body|Current result/)
      assert.equal(io.cancelled(), false)
    } finally {
      if (previous === undefined) delete process.env.GENERATION_LOCAL_TOOL_TIMEOUT_MS
      else process.env.GENERATION_LOCAL_TOOL_TIMEOUT_MS = previous
      input.destroy()
    }
  })

  it('persists worker progress and grounding facts before a later provider failure', async (context) => {
    const root = await mkdtemp(path.join(tmpdir(), 'planning-worker-progress-'))
    context.after(() => rm(root, { recursive: true, force: true }))
    const blueprint = path.join(root, 'blueprint')
    const target = path.join(root, 'app')
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    for (const [name, contents] of Object.entries(planFiles(input, 'draft').files)) {
      const file = path.join(blueprint, name)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, contents)
    }
    let observed = false
    let workerReads = 0
    const code = await runCli(['plan', '--continue', '--blueprint', blueprint, '--target', target], {
      completePlanAgent: async (messages, tools) => {
        assert.equal(tools.some((tool) => tool.function.name === 'run_phase'), false)
        const saved = JSON.parse(await readFile(path.join(workspaceBlueprint(blueprint, target), 'planning/session.json'), 'utf8'))
        assert.equal(saved.completedStages.includes('requirements'), true)
        assert.equal(saved.activeProgress.stage, messages[0]?.content.includes('phase: screen') ? 'research' : 'architecture')
        if (messages[0]?.content.includes('phase: screen')) {
          if (!messages.some((message) => message.name === 'read_screen')) {
            workerReads += 1
            const screenId = messages.find((message) => message.name === 'planning_brief')?.content.match(/Screen (\S+)/)?.[1] ?? 'screen-login'
            return { content: '', toolCalls: [{ id: 'screen-read', name: 'read_screen', arguments: { screenId } }] }
          }
          return { content: '', toolCalls: [{ id: 'screen-note', name: 'report_note', arguments: { text: 'Read login screen.' } }] }
        }
        observed = true
        assert.equal(saved.planningCheckpoint.facts.screens['screen-login'].route, '/login')
        assert.equal(saved.planningEvidence.some((item: { batchId: string }) => item.batchId === 'screen:screen-login:1'), true)
        return { content: '', toolCalls: [], failed: true, message: 'Vertex AI request failed: fetch failed' }
      }
    })
    assert.equal(code, 1)
    assert.equal(observed, true)
    assert.equal(workerReads, input.project.screens.length)
    const status = await statusOf(blueprint, target)
    assert.equal(status.message, 'Vertex AI request failed: fetch failed')
    assert.equal(status.canBuild, false)
    assert.equal(status.stages.find((stage: { id: string }) => stage.id === 'architecture').state, 'failed')
    await assert.rejects(readFile(path.join(target, '.figma-plan.json')), { code: 'ENOENT' })
    let retryReads = 0
    await runCli(['plan', '--retry', '--blueprint', blueprint, '--target', target], { completePlanAgent: async (messages) => {
      if (messages[0]?.content.includes('phase: screen')) retryReads += 1
      return { content: '', toolCalls: [], failed: true, message: 'Vertex AI authentication failed.' }
    } })
    assert.equal(retryReads, 0)
  })

  it('owns first-run questions and asks answered questions again on Replan', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'folder-plan-questions-'))
    const blueprint = path.join(root, 'blueprint')
    const target = path.join(root, 'app')
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    input.project.screens[0]!.route = null
    for (const [name, contents] of Object.entries(planFiles(input, 'draft').files)) {
      const file = path.join(blueprint, name)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, contents)
    }
    let calls = 0
    const completePlan = async () => { calls += 1; return { ok: false as const, message: 'Unexpected model call' } }
    assert.equal(await runCli(['plan', '--blueprint', blueprint, '--target', target], { completePlan }), 0)
    const asked = await statusOf(blueprint, target)
    assert.equal(asked.mode, 'questions')
    assert.equal(asked.activeFolder, target)
    const route = asked.questions.find((question: { title: string }) => question.title.includes('What route'))
    assert.ok(route)
    assert.equal(await runCli(['answer', '--blueprint', blueprint, '--target', target, '--question', route.id, '--value', '/signed-in']), 0)
    assert.equal((await statusOf(blueprint, target)).answers.length, 1)
    assert.equal(await runCli(['plan', '--replan', '--blueprint', blueprint, '--target', target], { completePlan }), 0)
    const fresh = await statusOf(blueprint, target)
    assert.equal(fresh.mode, 'questions')
    assert.deepEqual(fresh.answers, [])
    assert.equal(fresh.questions.some((question: { id: string }) => question.id === route.id), true)
    assert.equal(calls, 0)
    assert.equal(await runCli(['undo', '--blueprint', blueprint, '--target', target]), 0)
    assert.equal((await statusOf(blueprint, target)).canPlan, false)
  })

  it('disables useless Retry for exhausted saved planning but keeps request failures retryable', async (context) => {
    const root = await mkdtemp(path.join(tmpdir(), 'planning-time-budget-status-'))
    context.after(() => rm(root, { recursive: true, force: true }))
    const blueprint = path.join(root, 'blueprint')
    const target = path.join(root, 'app')
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    for (const [name, contents] of Object.entries(planFiles(input, 'draft').files)) {
      const file = path.join(blueprint, name)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, contents)
    }
    const scoped = await resolveWorkspaceBlueprint(blueprint, target, true)
    await mkdir(path.join(scoped, 'planning'), { recursive: true })
    const session = { ...createSession(input.project.fileKey, input.project.revision), status: 'failed', activeFolder: target, planningElapsedMs: 1_453_170, failedStage: { stage: 'architecture', message: 'Planning run time budget exhausted during write.', attempts: 1 } }
    await writeFile(path.join(scoped, 'planning/session.json'), JSON.stringify(session))
    const exhausted = await statusOf(blueprint, target)
    assert.equal(exhausted.mode, 'failed')
    assert.equal(exhausted.canRetry, false)
    assert.equal(exhausted.canReplan, true)
    assert.match(exhausted.message, /Retry cannot renew.*Replan starts fresh.*clears generated/s)
    session.planningElapsedMs = 123
    session.failedStage.message = 'Planning request deadline exhausted during write.'
    await writeFile(path.join(scoped, 'planning/session.json'), JSON.stringify(session))
    assert.equal((await statusOf(blueprint, target)).canRetry, true)
  })

  it('keeps completed planning bundles independent when folders share one blueprint', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'folder-plan-isolation-'))
    const blueprint = path.join(root, 'blueprint')
    const first = path.join(root, 'a')
    const second = path.join(root, 'b')
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    input.project.screens = []; input.project.bindings = []; input.project.annotations = []
    input.selectedRootIds = ['2:1']
    const screenId = compileProjectSpec(input).screens[0]!.id
    for (const [name, contents] of Object.entries(planFiles(input, 'draft').files)) {
      const file = path.join(blueprint, name)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, contents)
    }
    const completePlan = async () => ({ ok: true as const, body: { summary: [{ text: 'Preserve the selected layout.', sources: [`screen:${screenId}`] }], decisions: [{ topic: 'routing', choice: 'Use the screen route.', reasoning: 'Keep its recorded route.', sources: [`screen:${screenId}`] }] } })
    assert.equal(await runCli(['plan', '--blueprint', blueprint, '--target', first], { completePlan }), 0)
    const firstBundle = workspaceBlueprint(blueprint, first)
    const session = await readFile(path.join(firstBundle, 'planning/session.json'), 'utf8')
    const artifact = await readFile(path.join(firstBundle, 'planning/artifact.json'), 'utf8')
    assert.equal(await runCli(['status', '--blueprint', blueprint, '--target', second]), 0)
    const empty = await statusOf(blueprint, second)
    assert.equal(empty.mode, 'briefing')
    assert.equal(empty.canPlan, true)
    assert.equal(empty.summary, '')
    assert.equal(empty.stages.every((stage: { state: string }) => stage.state === 'waiting'), true)
    await assert.rejects(readFile(path.join(second, 'docs/PROJECT_SPEC.md')), { code: 'ENOENT' })
    await assert.rejects(readFile(path.join(workspaceBlueprint(blueprint, second), 'planning/session.json')), { code: 'ENOENT' })
    assert.equal(await runCli(['plan', '--blueprint', blueprint, '--target', second], { completePlan }), 0)
    assert.equal(await readFile(path.join(firstBundle, 'planning/session.json'), 'utf8'), session)
    assert.equal(await readFile(path.join(firstBundle, 'planning/artifact.json'), 'utf8'), artifact)
    assert.equal(await runCli(['approve', '--blueprint', blueprint, '--target', first]), 0)
    assert.equal(JSON.parse(await readFile(path.join(firstBundle, 'planning/session.json'), 'utf8')).approvedFolder, first)
    assert.equal(JSON.parse(await readFile(path.join(first, '.figma-blueprint.json'), 'utf8')).blueprintDir, blueprint)
    assert.equal((await statusOf(blueprint, first)).canBuild, true)
    assert.equal((await statusOf(blueprint, second)).canBuild, true)
    const required = path.join(first, 'docs/specs/api-specification.md')
    const apiDoc = await readFile(required, 'utf8')
    await rm(required)
    assert.equal((await statusOf(blueprint, first)).canBuild, false)
    assert.equal((await statusOf(blueprint, first)).mode, 'stale')
    await writeFile(required, apiDoc)
    await writeFile(path.join(first, 'docs/notes.md'), 'Hand-written notes')
    await writeFile(path.join(first, 'docs/specs/obsolete.md'), 'Old generated document')
    const manifestFile = path.join(firstBundle, 'planning/owned-docs.json')
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8'))
    manifest.documents.push('specs/obsolete.md')
    await writeFile(manifestFile, JSON.stringify(manifest))
    let checked = false
    assert.equal(await runCli(['plan', '--replan', '--blueprint', blueprint, '--target', first], {
      completePlan: async () => {
        checked = true
        await assert.rejects(readFile(path.join(first, 'docs/PROJECT_SPEC.md')), { code: 'ENOENT' })
        await assert.rejects(readFile(path.join(first, 'docs/specs/obsolete.md')), { code: 'ENOENT' })
        await assert.rejects(readFile(path.join(firstBundle, 'planning/artifact.json')), { code: 'ENOENT' })
        assert.equal(await readFile(path.join(first, 'docs/notes.md'), 'utf8'), 'Hand-written notes')
        assert.equal((await statusOf(blueprint, first)).canBuild, false)
        assert.equal(await runCli(['plan', '--replan', '--blueprint', blueprint, '--target', first], { completePlan }), 1)
        return { ok: false, message: 'Injected model failure' }
      }
    }), 1)
    assert.equal(checked, true)
    const failed = await statusOf(blueprint, first)
    assert.equal(failed.mode, 'failed')
    assert.equal(failed.canBuild, false)
    assert.equal(failed.approved, false)
    await assert.rejects(readFile(path.join(first, '.figma-plan.json')), { code: 'ENOENT' })
    assert.equal((await statusOf(blueprint, second)).canBuild, true)
    assert.equal(await runCli(['plan', '--retry', '--blueprint', blueprint, '--target', first], { completePlan }), 0)
    assert.equal((await statusOf(blueprint, first)).canBuild, true)
    assert.equal((await statusOf(blueprint, first)).approved, false)
    await assert.rejects(readFile(path.join(first, 'docs/specs/obsolete.md')), { code: 'ENOENT' })
    assert.equal(await readFile(path.join(first, 'docs/notes.md'), 'utf8'), 'Hand-written notes')
    const interruptedFile = path.join(firstBundle, 'planning/session.json')
    const interrupted = JSON.parse(await readFile(interruptedFile, 'utf8'))
    await writeFile(interruptedFile, JSON.stringify({ ...interrupted, status: 'initializing', activeFolder: first, planningFolder: null }))
    const recovery = await statusOf(blueprint, first)
    assert.equal(recovery.canBuild, false)
    assert.match(recovery.message, /interrupted/)
    await writeFile(interruptedFile, JSON.stringify(interrupted))
    let changed = false
    assert.equal(await runCli(['plan', '--replan', '--blueprint', blueprint, '--target', first], {
      completePlan: async () => {
        if (!changed) {
          changed = true
          const sourceFile = path.join(blueprint, 'source/compile-input.json')
          const source = JSON.parse(await readFile(sourceFile, 'utf8'))
          source.design.nodes['2:2'].text = 'Changed during planning'
          await writeFile(sourceFile, JSON.stringify(source))
          assert.equal((await statusOf(blueprint, first)).canBuild, false)
        }
        return completePlan()
      }
    }), 1)
    assert.equal(changed, true)
    assert.equal((await statusOf(blueprint, first)).mode, 'stale')
    await assert.rejects(readFile(path.join(first, '.figma-plan.json')), { code: 'ENOENT' })
    assert.equal(await runCli(['undo', '--blueprint', blueprint, '--target', second]), 0)
    assert.equal((await statusOf(blueprint, second)).canPlan, true)
  })

  it('plans and approves Figma-only selection and preserves the artifact when the editor reopens', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'figma-only-plan-'))
    const blueprint = path.join(root, 'file', 'blueprint')
    const target = path.join(root, 'app')
    const input = loginGenerationInput()
    input.project.screens = []; input.project.bindings = []; input.project.annotations = []
    input.project.plan.framework = 'react'
    input.selectedRootIds = ['2:1']
    const screenId = compileProjectSpec(input).screens[0]!.id
    for (const [name, contents] of Object.entries(planFiles(input, 'draft').files)) {
      const file = path.join(blueprint, name)
      await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, contents)
    }
    assert.equal(await runCli(['plan', '--blueprint', blueprint, '--target', target], { completePlan: async (messages) => {
      if (messages[0]!.content.includes('missing project')) {
        assert.match(messages[1]!.content, /"selectedRootIds":\["2:1"\]/)
        assert.match(messages[1]!.content, /"status":"unlinked"/)
      }
      return { ok: true, body: { summary: [{ text: 'Preserve the selected Figma layout.', sources: [`screen:${screenId}`] }], decisions: [{ topic: 'routing', choice: 'Use the recorded route.', reasoning: 'The selected screen has a route.', sources: [`screen:${screenId}`] }] } }
    } }), 0)
    assert.equal(await runCli(['approve', '--blueprint', blueprint, '--target', target]), 0)
    const bundle = workspaceBlueprint(blueprint, target)
    const artifact = await readFile(path.join(bundle, 'planning/artifact.json'), 'utf8')
    const model = JSON.parse(artifact).model
    assert.equal(model.spec.screens.length, 1)
    assert.deepEqual(model.spec.operations, [])
    assert.deepEqual(input.project.screens, [])
    await saveProjectFolder(root, 'file', target)
    const editor = path.join(root, 'code.sh')
    const request = { action: 'open' as const, project: input.project, design: input.design, edits: null, knownIds: [...input.knownIds!], selectedRootIds: input.selectedRootIds }
    const opened = await prepareGeneration({ root, projectRoot: root, extensionPath: root, request, env: { FIGMA_CODE_EDITOR: editor }, exists: () => true, spawnProcess: () => ({ unref() {} }) as ChildProcess })
    assert.equal(opened.ok, true)
    assert.equal(await readFile(path.join(bundle, 'planning/artifact.json'), 'utf8'), artifact)
    assert.equal(JSON.parse(await readFile(path.join(bundle, 'generation/generation-config.json'), 'utf8')).status, 'approved')
  })

  it('scaffolds from an approved plan and then verifies the login form task', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-cli-'))
    const blueprint = path.join(root, 'blueprint')
    const target = path.join(root, 'app')
    await mkdir(blueprint)
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const files = blueprintFiles(compileBlueprint(input, 'approved'))
    for (const [name, contents] of Object.entries(files)) {
      const file = path.join(blueprint, name)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, contents)
    }

    const scaffold = await runCli(['scaffold', '--blueprint', blueprint, '--target', target], {
      run: async () => ({ code: 0, stdout: '', stderr: '' })
    })
    assert.equal(scaffold, 0)
    const state = JSON.parse(await readFile(path.join(target, 'generation-state.json'), 'utf8')) as { emptyBuild: boolean }
    assert.equal(state.emptyBuild, true)
    assert.match(await readFile(path.join(target, 'src/lib/tokens/tokens.css'), 'utf8'), /Design tokens/)

    const form = [
      'export function LoginForm() {',
      '  return <form><input name="email" type="email" required /><input name="password" required /></form>',
      '}'
    ].join('\n')
    const task = await runCli(['task', '--blueprint', blueprint, '--target', target, '--id', 'login-form'], {
      complete: async () => ({ tool: { name: 'edit_file', input: { path: 'src/components/screens/LoginForm.tsx', contents: form } } })
    })
    assert.equal(task, 0)
    assert.match(await readFile(path.join(target, 'src/components/screens/LoginForm.tsx'), 'utf8'), /type="email"/)
    const after = JSON.parse(await readFile(path.join(target, 'generation-state.json'), 'utf8')) as { verified: string[] }
    assert.deepEqual(after.verified, ['login-form'])
  })

  it('refuses a code task before the empty project check', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-cli-'))
    const blueprint = path.join(root, 'blueprint')
    const target = path.join(root, 'app')
    await mkdir(blueprint)
    await mkdir(target)
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const files = blueprintFiles(compileBlueprint(input, 'approved'))
    for (const [name, contents] of Object.entries(files)) {
      const file = path.join(blueprint, name)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, contents)
    }
    const code = await runCli(['task', '--blueprint', blueprint, '--target', target, '--id', 'login-form'])
    assert.equal(code, 1)
  })

  for (const changedArtifact of [true, false]) it(changedArtifact ? 'reapplies install and config on changed-artifact Restart without recreating the project' : 'renews explicit Restart phase allowances without deleting completed work', async (context) => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-artifact-restart-'))
    context.after(() => rm(root, { recursive: true, force: true }))
    const blueprint = path.join(root, 'blueprint')
    const target = path.join(root, 'app')
    const source = loginGenerationInput()
    source.project.plan.framework = 'react'
    const bundle = compileBlueprint(source, 'approved')
    for (const [name, contents] of Object.entries(blueprintFiles(bundle))) {
      const file = path.join(blueprint, name)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, contents)
    }
    await mkdir(target, { recursive: true })
    const workspace = await resolveWorkspaceBlueprint(blueprint, target, true)
    await mkdir(path.join(workspace, 'planning'), { recursive: true })
    await writeFile(path.join(workspace, 'planning/session.json'), JSON.stringify({ ...createSession(bundle.spec.fileKey, bundle.spec.revision), status: 'approved', approval: 'approved', approvedFolder: target }))
    await mkdir(path.join(target, 'docs'), { recursive: true })
    await writeFile(path.join(target, 'docs/PROJECT_SPEC.md'), 'Approved project specification.')
    await writeFile(path.join(target, '.figma-plan.json'), JSON.stringify({ written: true }))
    await writeFile(path.join(target, 'preserve.txt'), 'existing user content')
    await writeFile(path.join(target, 'generation-state.json'), JSON.stringify({ emptyBuild: true, scaffoldSteps: ['create-project', 'install-packages', 'write-structure', 'write-config', 'empty-build'], agentBudgetArtifactId: changedArtifact ? 'previous-approved-artifact' : 'legacy', agentElapsedMs: 200, agentPendingModelAt: 1, agentPendingModelLimitMs: 180_000, agentIteration: 99, agentPhaseUsage: { prompt: 299999, completion: 0, cached: 0 }, agentTodos: { completed: { stage: 'completed', edits: 1, checks: [] } } }))
    const input = new PassThrough()
    context.after(() => input.destroy())
    const commands: string[] = []
    const edits: string[] = []
    let providerCalls = 0
    const io = stdioSession(async () => { providerCalls += 1; return { failed: true, message: 'Stopped at the fresh attempt.' } }, blueprint, target, bundle.spec, blueprint, {
      input,
      write(message) {
        const request = message as { type?: string; id: string; name: string; input: Record<string, string> }
        if (request.type !== 'tool') return
        if (request.name === 'shell') commands.push(`${request.input.command} ${request.input.args.replaceAll('\n', ' ')}`)
        if (request.name === 'edit_file') edits.push(request.input.path)
        const stopAtEmptyBuild = changedArtifact ? request.name === 'shell' && request.input.args === 'run\nbuild' : request.name === 'edit_file'
        const missingRunnerConfig = request.name === 'read_file' && request.input.path === 'vitest.generation.mts'
        input.write(`${JSON.stringify({ type: 'result', id: request.id, ok: !stopAtEmptyBuild && !missingRunnerConfig, text: missingRunnerConfig ? 'File not found.' : stopAtEmptyBuild ? 'Stopped at the rerun empty build.' : 'ok' })}\n`)
      }
    })
    io.completeAgent = async () => { providerCalls += 1; return { content: '', toolCalls: [], failed: true, message: 'Stopped at the fresh attempt.' } }
    assert.equal(await runCli(['run', '--restart', '--blueprint', blueprint, '--target', target], { sessionIo: io }), 1)
    assert.deepEqual(commands, changedArtifact ? ['npm install', 'npm install --save-dev vitest@4.0.18 jsdom@27.4.0', 'npm run build'] : [])
    assert.equal(edits.length > 0, changedArtifact)
    assert.equal(providerCalls, changedArtifact ? 0 : 1)
    assert.equal(await readFile(path.join(target, 'preserve.txt'), 'utf8'), 'existing user content')
    const state = JSON.parse(await readFile(path.join(target, 'generation-state.json'), 'utf8'))
    assert.equal(state.emptyBuild, !changedArtifact)
    assert.equal(state.scaffoldSteps.includes('write-config'), true)
    assert.equal(state.agentPendingModelAt, undefined)
    assert.equal(state.agentIteration, 0)
    assert.equal(state.agentPhaseUsage.prompt, 0)
    if (!changedArtifact) assert.equal(state.agentTodos.completed.stage, 'completed')
  })

  it('approves the login plan only after React is selected and refuses to scaffold a draft', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-cli-'))
    const blueprint = path.join(root, 'blueprint')
    const target = path.join(root, 'app')
    const files = planFiles(loginGenerationInput(), 'draft').files
    for (const [name, contents] of Object.entries(files)) {
      const file = path.join(blueprint, name)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, contents)
    }
    assert.equal(await runCli(['approve', '--blueprint', blueprint]), 1)
    assert.equal(await runCli(['update', '--blueprint', blueprint, '--kind', 'framework', '--value', 'react']), 0)
    const scaffold = await runCli(['scaffold', '--blueprint', blueprint, '--target', target], {
      run: async () => ({ code: 0, stdout: '', stderr: '' })
    })
    assert.equal(scaffold, 1)
    assert.equal(await runCli(['approve', '--blueprint', blueprint]), 0)
    const config = JSON.parse(await readFile(path.join(blueprint, 'generation', 'generation-config.json'), 'utf8')) as { status: string }
    assert.equal(config.status, 'approved')
  })

  it('writes grounded docs only after the agent returns a draft', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-cli-'))
    const blueprint = path.join(root, 'blueprint')
    const target = path.join(root, 'app')
    const input = loginGenerationInput()
    const writePlan = async () => {
      const files = planFiles(input, 'draft').files
      for (const [name, contents] of Object.entries(files)) {
        const file = path.join(blueprint, name)
        await mkdir(path.dirname(file), { recursive: true })
        await writeFile(file, contents)
      }
    }
    await writePlan()
    let calls = 0
    assert.equal(await runCli(['plan', '--blueprint', blueprint, '--target', target], {
      completePlan: async () => {
        calls += 1
        throw new Error('The model should not be called before a framework is selected.')
      }
    }), 1)
    assert.equal(calls, 0)
    await assert.rejects(readFile(path.join(target, 'docs', 'PROJECT_SPEC.md'), 'utf8'))

    input.project.plan.framework = 'react'
    await writePlan()
    assert.equal(await runCli(['plan', '--blueprint', blueprint, '--target', target], {
      completePlan: async () => {
        calls += 1
        return { ok: false, message: 'Ollama is not running at http://127.0.0.1:11434.' }
      }
    }), 0)
    assert.equal(calls, 0)
    await assert.rejects(readFile(path.join(target, 'docs', 'PROJECT_SPEC.md'), 'utf8'))

    const failed = await runCli(['plan', '--continue', '--blueprint', blueprint, '--target', target], {
      completePlan: async () => ({ ok: false, message: 'Ollama is not running at http://127.0.0.1:11434.' })
    })
    assert.equal(failed, 1)
    await assert.rejects(readFile(path.join(target, 'docs', 'PROJECT_SPEC.md'), 'utf8'))
    await assert.rejects(readFile(path.join(target, '.figma-plan.json'), 'utf8'))

    const rejected = await runCli(['plan', '--continue', '--blueprint', blueprint, '--target', target], {
      completePlan: async () => ({
        ok: true,
        body: {
          summary: [{ text: 'Use Vue and src/pages.', kind: 'fact', sources: ['screen:screen-login'] }]
        }
      })
    })
    assert.equal(rejected, 1)
    await assert.rejects(readFile(path.join(target, 'docs', 'PROJECT_SPEC.md'), 'utf8'))

    const planned = await runCli(['plan', '--continue', '--blueprint', blueprint, '--target', target], {
      completePlan: async () => ({ ok: true, body: groundedEnrichment() })
    })
    assert.equal(planned, 0)
    const spec = await readFile(path.join(target, 'docs', 'PROJECT_SPEC.md'), 'utf8')
    assert.match(spec, /email is required/i)
    assert.match(spec, /Framework: React/)
    assert.match(spec, /2:2/)
    assert.doesNotMatch(spec, /Vue/)
    assert.doesNotMatch(spec, /src\/pages/)
    const pointer = JSON.parse(await readFile(path.join(target, '.figma-blueprint.json'), 'utf8')) as { blueprintDir: string }
    assert.equal(pointer.blueprintDir, blueprint)
    const marker = JSON.parse(await readFile(path.join(target, '.figma-plan.json'), 'utf8')) as { written: boolean }
    assert.equal(marker.written, true)
    const bundle = workspaceBlueprint(blueprint, target)
    const artifactBefore = await readFile(path.join(bundle, 'planning/artifact.json'), 'utf8')
    assert.equal(await runCli(['approve', '--blueprint', blueprint, '--target', target]), 0)
    assert.equal(await readFile(path.join(bundle, 'planning/artifact.json'), 'utf8'), artifactBefore)
    assert.match(await readFile(path.join(bundle, 'PROJECT_SPEC.md'), 'utf8'), /keyboard/)
    assert.equal(await readFile(path.join(bundle, 'PROJECT_SPEC.md'), 'utf8'), await readFile(path.join(target, 'docs/PROJECT_SPEC.md'), 'utf8'))
    const checkpoint = path.join(target, 'generation-state.json')
    await writeFile(checkpoint, '{broken checkpoint')
    let errors = ''
    const originalError = process.stderr.write
    process.stderr.write = ((chunk: string | Uint8Array) => { errors += String(chunk); return true }) as typeof process.stderr.write
    try {
      assert.equal(await runCli(['run', '--blueprint', blueprint, '--target', target]), 1)
    } finally { process.stderr.write = originalError }
    assert.match(errors, /Could not read generation-state\.json/)
    assert.equal(await readFile(checkpoint, 'utf8'), '{broken checkpoint')
    assert.equal(await readFile(path.join(target, 'docs/PROJECT_SPEC.md'), 'utf8'), await readFile(path.join(bundle, 'PROJECT_SPEC.md'), 'utf8'))
    const changed = JSON.parse(await readFile(path.join(blueprint, 'source/compile-input.json'), 'utf8'))
    changed.design.nodes['2:2'].text = 'Changed without annotation revision'
    await writeFile(path.join(blueprint, 'source/compile-input.json'), JSON.stringify(changed))
    assert.equal(await runCli(['approve', '--blueprint', blueprint, '--target', target]), 1)
    assert.equal(await runCli(['run', '--blueprint', blueprint, '--target', target]), 1)
  })

  it('writes the context folder without writing the plan', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-cli-'))
    const blueprint = path.join(root, 'blueprint')
    const target = path.join(root, 'app')
    await mkdir(target)
    const files = planFiles(loginGenerationInput(), 'draft').files
    for (const [name, contents] of Object.entries(files)) {
      const file = path.join(blueprint, name)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, contents)
    }
    assert.equal(await runCli(['context', '--blueprint', blueprint, '--target', target]), 0)
    assert.match(await readFile(path.join(target, 'context', 'figma.md'), 'utf8'), /Login/)
    assert.match(await readFile(path.join(target, 'context', 'annotations.md'), 'utf8'), /screen-login/)
    assert.match(await readFile(path.join(target, 'context', 'api.md'), 'utf8'), /POST \/api\/auth\/login/)
    await assert.rejects(readFile(path.join(target, 'docs', 'PROJECT_SPEC.md'), 'utf8'))
  })

  it('plans a new folder again and generates only in the approved folder', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-cli-'))
    const blueprint = path.join(root, 'blueprint')
    const approved = path.join(root, 'approved')
    const fresh = path.join(root, 'fresh')
    await mkdir(approved, { recursive: true })
    await mkdir(path.join(approved, 'docs'), { recursive: true })
    await writeFile(path.join(approved, 'docs', 'PROJECT_SPEC.md'), '# Plan\n')
    await writeFile(path.join(approved, '.figma-plan.json'), `${JSON.stringify({ written: true })}\n`)
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const files = planFiles(input, 'approved').files
    for (const [name, contents] of Object.entries(files)) {
      const file = path.join(blueprint, name)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, contents)
    }
    const session = {
      schemaVersion: 1,
      id: 'session-file',
      fileKey: input.project.fileKey,
      specRevision: input.project.revision,
      status: 'approved',
      completedStages: [],
      projectModelVersion: 1,
      artifactVersion: 1,
      pendingQuestions: [],
      answers: [],
      approval: 'approved',
      approvedFolder: null,
      planningFolder: null,
      suspendedFolder: null,
      activeFolder: null,
      stale: false,
      reviewNotes: [],
      codebaseSummary: null,
      enrichment: null,
      usage: { prompt: 0, completion: 0 }
    }
    await mkdir(path.join(blueprint, 'planning'), { recursive: true })
    await writeFile(path.join(blueprint, 'planning', 'session.json'), `${JSON.stringify(session)}\n`)

    assert.equal(await runCli(['status', '--blueprint', blueprint, '--target', fresh]), 0)
    const unbound = JSON.parse(await readFile(path.join(blueprint, 'planning', 'session.json'), 'utf8')) as { approvedFolder: string | null }
    assert.equal(unbound.approvedFolder, null)
    assert.equal(await runCli(['status', '--blueprint', blueprint, '--target', approved]), 0)
    const approvedBundle = workspaceBlueprint(blueprint, approved)
    const freshBundle = workspaceBlueprint(blueprint, fresh)
    const bound = JSON.parse(await readFile(path.join(approvedBundle, 'planning', 'session.json'), 'utf8')) as { approvedFolder: string }
    assert.equal(bound.approvedFolder, approved)

    const stderr: string[] = []
    const original = process.stderr.write
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderr.push(String(chunk))
      return true
    }) as typeof process.stderr.write
    try {
      assert.equal(await runCli(['run', '--blueprint', blueprint, '--target', fresh]), 1)
    } finally {
      process.stderr.write = original
    }
    assert.match(stderr.join(''), /Plan this folder before generating/)

    assert.equal(await runCli(['plan', '--blueprint', blueprint, '--target', fresh], {
      completePlan: async () => ({ ok: false, message: 'The model stopped.' })
    }), 0)
    const paused = JSON.parse(await readFile(path.join(freshBundle, 'planning', 'session.json'), 'utf8')) as { approvedFolder: string | null; suspendedFolder: string | null; approval: string }
    assert.equal(paused.approvedFolder, null)
    assert.equal(paused.suspendedFolder, null)
    assert.equal(paused.approval, 'pending')
    const drafted = JSON.parse(await readFile(path.join(freshBundle, 'generation', 'generation-config.json'), 'utf8')) as { status: string }
    assert.equal(drafted.status, 'draft')

    assert.equal(await runCli(['plan', '--continue', '--blueprint', blueprint, '--target', fresh], {
      completePlan: async () => ({ ok: false, message: 'The model stopped.' })
    }), 1)
    const restored = JSON.parse(await readFile(path.join(approvedBundle, 'planning', 'session.json'), 'utf8')) as { approvedFolder: string; approval: string; suspendedFolder: string | null }
    assert.equal(restored.approvedFolder, approved)
    assert.equal(restored.approval, 'approved')
    assert.equal(restored.suspendedFolder, null)
    const config = JSON.parse(await readFile(path.join(approvedBundle, 'generation', 'generation-config.json'), 'utf8')) as { status: string }
    assert.equal(config.status, 'approved')

    assert.equal(await runCli(['undo', '--blueprint', blueprint, '--target', approved]), 0)
    const cleared = JSON.parse(await readFile(path.join(approvedBundle, 'planning', 'session.json'), 'utf8')) as { approvedFolder: string | null; approval: string }
    assert.equal(cleared.approvedFolder, null)
    assert.equal(cleared.approval, 'pending')
    await assert.rejects(readFile(path.join(approved, '.figma-plan.json'), 'utf8'))
  })
})
