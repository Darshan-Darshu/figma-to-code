import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BUILD_FAILED_TEXT, SEARCH_SCATTER_TEXT, TIMEOUT_TEXT, compactMessages, searchScatter, stationarityAction, type AgentMessage, type AgentToolCall, type AgentTurn } from './agent-tools.ts'
import { agentStateText, emptyAgentState, readAgentState, runAgentHarness, type AgentIO, type AgentState } from './agent-harness.ts'
import { frameworkConfig, reactConfig } from './config.ts'
import type { DesignContract } from './design-contract.ts'
import { NO_EDIT_TEXT } from './agent-tools.ts'
import { loginGenerationInput } from './login-fixture.ts'
import { compileProjectSpec } from './spec.ts'
import { compileTaskGraph } from './task-graph.ts'
import { compileBlueprint } from './blueprint.ts'
import { taskContext } from './context.ts'
import type { ToolResult } from './protocol.ts'
import { readCursorPlan, cursorPlanError } from './planning-tools.ts'
import type { GenerationTask, TaskContext } from './types.ts'
import { reviewShell } from './allow.ts'
import { prerequisiteSourceContract, serializedTodoContextSize, taskContextPages, TODO_CONTEXT_CHAR_LIMIT } from './task-context.ts'

describe('prerequisite source contracts', () => {
  it('splits exact escaped source content into bounded addressable packets without truncation', () => {
    const content = 'quoted "value"\n\\next\t'.repeat(2000)
    const pages = taskContextPages([{ label: 'Source: src/exact.ts@version', content }], 4000)
    let restored = ''
    for (const page of pages) {
      assert.ok(JSON.stringify(page).length <= 4000)
      const match = page.match(/^Source: src\/exact.ts@version \[(\d+):(\d+)\/(\d+)\]\n([\s\S]*)$/)!
      assert.equal(Number(match[1]), restored.length)
      restored += match[4]
      assert.equal(Number(match[2]), restored.length)
      assert.equal(Number(match[3]), content.length)
    }
    assert.equal(restored, content)
  })

  it('retains public classes and namespaces rather than silently omitting their APIs', () => {
    const source = 'export class Client { read() { return 42 } }; export namespace Values { export const enabled = true }'
    const contract = prerequisiteSourceContract('src/client.ts', source)
    assert.match(contract, /class Client/)
    assert.match(contract, /read\(\)/)
    assert.match(contract, /return 42/)
    assert.match(contract, /namespace Values/)
  })

  it('retains inferred local exports and JSX exactly instead of guessing their types', () => {
    const contract = prerequisiteSourceContract('src/Widget.jsx', 'const enabled = true; const Widget = () => enabled ? <div data-kind="known" /> : null; export default Widget;')
    assert.match(contract, /const enabled = true/)
    assert.match(contract, /const Widget/)
    assert.match(contract, /<div data-kind="known"/)
    assert.match(contract, /export default Widget/)
  })

  it('removes explicitly typed bodies while preserving referenced types and imports', () => {
    const contract = prerequisiteSourceContract('src/Widget.tsx', "import type { FC } from 'react'; type Value = string; interface Props { value: Value }; export const Widget: FC<Props> = () => 'private-body'; export async function load(value: Value): Promise<Value> { return 'private-body' }")
    assert.match(contract, /import type/)
    assert.match(contract, /type Value = string/)
    assert.match(contract, /interface Props/)
    assert.match(contract, /Widget: FC<Props>/)
    assert.match(contract, /function load\(value: Value\): Promise<Value>/)
    assert.doesNotMatch(contract, /private-body/)
  })

  it('preserves non-TypeScript inputs without inventing declarations', () => {
    const source = '{"value": "exact source"}\n'
    assert.equal(prerequisiteSourceContract('src/data.json', source), source)
  })
})

const MEASURED = JSON.stringify([{ nodeId: '2:2', x: 10, y: 20, width: 80, height: 24, fontSize: '16px' }])
const WIDE = JSON.stringify([{ nodeId: '2:2', x: 10, y: 20, width: 200, height: 24, fontSize: '16px' }])

function contract(): DesignContract {
  return {
    screenId: 'screen-login',
    frame: { nodeId: '2:1', width: 100, height: 100, fill: null },
    tokens: { colors: [], type: [], space: [], radii: [], shadows: [] },
    sections: [],
    nodes: [{
      nodeId: '2:2',
      name: 'Email',
      className: 'email',
      kind: 'text',
      box: { nodeId: '2:2', name: 'Email', x: 10, y: 20, width: 80, height: 24 },
      fill: null,
      typeStyle: { fontFamily: null, fontSize: 16, fontWeight: null, lineHeight: null, letterSpacing: null },
      layout: null,
      componentName: null,
      variants: [],
      asset: null,
      positioned: false,
      radius: null,
      shadows: []
    }]
  }
}

function setup() {
  const spec = compileProjectSpec(loginGenerationInput())
  const config = reactConfig(spec.revision, 'approved')
  delete config.test
  delete config.frontendProfileVersion
  return { spec, config, graph: compileTaskGraph(spec) }
}

function firstScreenFile(ready: ReturnType<typeof setup>): string {
  return ready.graph.tasks.find((task) => task.screenId)?.files[0] ?? 'src/App.tsx'
}

function harness(complete: AgentIO['completeAgent'], call?: (name: string, input: Record<string, string>) => ToolResult | null, state: AgentState = emptyAgentState(), options: { autoLead?: boolean; autoContext?: boolean } = {}): { io: AgentIO; events: { kind?: string; tone?: string; line?: string; label?: string }[]; calls: number } {
  const events: { kind?: string; tone?: string; line?: string; label?: string }[] = []
  let calls = 0
  const io: AgentIO = {
    emit(event) { events.push(event) },
    cancelled: () => false,
    designContract: () => contract(),
    frameImage: (screenId) => `design/frames/${screenId}.png`,
    pixels: async () => 0,
    completeAgent(messages, tools) {
      const task = messages.find((message) => message.name === 'design_context' && message.content.includes('Implement todo '))
      if (options.autoContext !== false && task && !/Implementation approach:\n\S/.test(task.content)) {
        return Promise.resolve(turn([{ id: `prepare-${messages.length}`, name: 'prepare_task', arguments: { documents: '', summary: 'Implement the approved files and behavior, then run each declared validation check.' } }]))
      }
      calls += 1
      const names = tools.map((tool) => tool.function.name)
      if (options.autoLead !== false && names.includes('run_phase') && !names.includes('read_file')) {
        const next = messages.map((message) => message.content).join('\n').match(/Next screen: (\S+)/)?.[1] ?? 'screen-login'
        return Promise.resolve({ content: '', toolCalls: [{ id: 'run_phase', name: 'run_phase', arguments: { screenId: next, brief: 'Implement the screen from the approved design.' } }] })
      }
      return complete(messages, tools)
    },
    call(name, input) {
      const custom = call?.(name, input)
      if (custom) return Promise.resolve(custom.ok && (name === 'write_file' || name === 'edit_file') && custom.changed === undefined ? { ...custom, changed: true } : custom)
      if (name === 'write_file' || name === 'edit_file') return Promise.resolve({ ok: true, changed: true, text: 'Saved content change.' })
      if (name === 'glob_files' && input.format === 'page') return Promise.resolve({ ok: true, text: JSON.stringify({ files: [], next: null }) })
      if (name === 'read_file' && input.format === 'page') return Promise.resolve({ ok: true, text: JSON.stringify({ path: input.path, offset: 0, content: '', total: 0, next: null }) })
      if (name === 'browser' && input.action === 'measure') return Promise.resolve({ ok: true, text: MEASURED })
      if (name === 'browser' && input.action === 'visible') return Promise.resolve({ ok: true, text: 'true' })
      if (name === 'browser' && input.action === 'errors') return Promise.resolve({ ok: true, text: '[]' })
      if (name === 'browser' && input.action === 'url') return Promise.resolve({ ok: true, text: 'http://127.0.0.1:5173/dashboard' })
      if (name === 'read_file') return Promise.resolve({ ok: true, text: '/* tokens */\n' })
      return Promise.resolve({ ok: true, text: 'ok' })
    }
  }
  return { io, events, get calls() { return calls } }
}

function turn(calls: AgentToolCall[], extra: Partial<AgentTurn> = {}): AgentTurn {
  return { content: '', toolCalls: calls, ...extra }
}

function call(name: string, args: Record<string, string>, id = name): AgentToolCall {
  return { id, name, arguments: args }
}

describe('runAgentHarness', () => {
  for (const scenario of ['during-pages', 'before-ack', 'mandatory-overflow'] as const) it(`rejects unsafe required document delivery: ${scenario}`, async () => {
    const ready = setup()
    const content = 'Mandatory exact requirement. '.repeat(scenario === 'mandatory-overflow' ? 2800 : 300)
    const plan = versionedBehaviorPlan().replace('### login-form\n', '### login-form\nContext: custom/required.md\n')
    let turns = 0
    const box = harness(async () => {
      turns += 1
      return turn([call('prepare_task', turns === 1 ? { documents: '' } : { summary: 'Implement the form and owned tests, then validate the whole application after generation.' })])
    }, (name, input) => {
      if (name === 'glob_files') return { ok: true, text: JSON.stringify({ files: ['custom/required.md'], next: null }) }
      if (name === 'read_file' && input.path === 'custom/required.md') {
        const offset = Number(input.offset ?? 0)
        const page = content.slice(offset, offset + 6000)
        return { ok: true, text: JSON.stringify({ path: input.path, offset, total: content.length, content: page, next: offset + page.length < content.length ? offset + page.length : null, version: scenario === 'during-pages' && offset > 0 || scenario === 'before-ack' && turns > 1 ? 'version-2' : 'version-1' }) }
      }
      if (name === 'write_file' || name === 'edit_file') assert.fail('Changed or oversized mandatory evidence must not unlock writes.')
      return null
    }, emptyAgentState(), { autoContext: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: plan, io: box.io, state: { ...emptyAgentState(), emptyBuild: true } })
    assert.equal(result.code, 1)
    assert.equal(result.state.todos['login-form']!.context?.ready, false)
    if (scenario === 'mandatory-overflow') {
      assert.match(result.message, /core=\d+.*documents=\d+.*limit=70000.*Mandatory core cannot fit/)
      assert.equal(result.state.taskProgress?.stopReason, 'context_overflow')
    } else assert.match(result.message, /changed context version|required context.*changed after delivery/i)
  })

  for (const scenario of ['completed-test', 'unapproved', 'future'] as const) it(`validates explicit prerequisite source requests: ${scenario}`, async () => {
    const ready = setup()
    const requested = scenario === 'unapproved' ? 'src/unapproved.ts' : 'src/auth/login-api.test.ts'
    let turns = 0
    let requestedReads = 0
    const box = harness(async (messages) => {
      turns += 1
      if (turns === 1) return turn([call('prepare_task', { documents: '' })])
      if (turns === 2) return turn([call('prepare_task', { sources: requested })])
      if (scenario === 'completed-test') assert.match(messages.find((message) => message.name === 'design_context')!.content, /Source: src\/auth\/login-api.test.ts@/)
      else assert.match(messages.filter((message) => message.role === 'tool').at(-1)!.content, /only from the earlier completed source catalog/)
      return turn([call('report_phase', { outcome: 'blocked', reason: 'Explicit source scope checked.' })])
    }, (name, input) => {
      if (name === 'read_file' && input.path === requested) { requestedReads += 1; return { ok: true, text: 'export const sharedTestValue = true' } }
      return null
    }, emptyAgentState(), { autoContext: false })
    const state: AgentState = { ...emptyAgentState(), emptyBuild: true, screenNotes: scenario === 'future' ? [] : ['login-form', 'login-api'].map((screenId) => ({ screenId, status: 'pass', note: 'Generated.', attempts: 1 })) }
    const result = await runAgentHarness({ ...ready, cursorPlan: scenario === 'future' ? versionedBehaviorPlan() : sequentialArchitecturePlan(), io: box.io, state })
    assert.match(result.message, /Explicit source scope checked/)
    assert.equal(requestedReads, scenario === 'completed-test' ? 1 : 0)
  })

  for (const scenario of ['stable', 'changed-source', 'too-many-packets'] as const) it(`delivers bounded prerequisite packets after eight completed TODOs: ${scenario}`, async () => {
    const ready = setup()
    const completed = ['login-form', ...Array.from({ length: 7 }, (_, index) => `input-${index}`)]
    const state: AgentState = { ...emptyAgentState(), emptyBuild: true, usage: { prompt: 123, completion: 45, cached: 6 }, elapsedMs: 200, screenNotes: completed.map((screenId) => ({ screenId, status: 'pass', note: 'Generated.', attempts: 1 })) }
    const plan = compositePrerequisitePlan().replace('### login-api\n', '### login-api\nContext: src/auth/LoginForm.tsx\n')
    let source = `export const payload = 'PACKET_START${'x'.repeat(scenario === 'too-many-packets' ? 150_000 : 75_000)}PACKET_END'; export function LoginForm() { return payload }`
    let turns = 0
    let packets = 0
    let acknowledged = false
    const box = harness(async (messages) => {
      turns += 1
      assert.ok(serializedTodoContextSize(messages) <= TODO_CONTEXT_CHAR_LIMIT)
      const context = messages.find((message) => message.name === 'design_context')!.content
      if (turns === 1) return turn([call('prepare_task', { documents: '' })])
      const packet = context.match(/Required context packet (\d+)\/(\d+)/)!
      assert.ok(packet)
      if (scenario === 'changed-source') {
        if (turns === 2) { source = source.replace('PACKET_START', 'PACKET_OTHER'); return turn([call('prepare_task', { packet: 'next' })]) }
        assert.match(context, /Required context packet 1\//)
        assert.match(context, /PACKET_OTHER/)
        assert.equal(messages.filter((message) => message.role === 'tool').at(-1)?.content.includes('Required evidence changed'), true)
        return turn([call('report_phase', { outcome: 'blocked', reason: 'Changed packet was reset without advancing.' })])
      }
      packets = Math.max(packets, Number(packet[1]))
      assert.doesNotMatch(messages.filter((message) => message.name !== 'design_context').map((message) => message.content).join('\n'), /PACKET_START|PACKET_END/)
      if (Number(packet[1]) > 1) assert.doesNotMatch(context, /PACKET_START/)
      if (turns === 2) return turn([call('prepare_task', { summary: 'Implement the API and its tests; validate the application at the end.' })])
      if (Number(packet[1]) < Number(packet[2])) return turn([call('prepare_task', { packet: 'next' })])
      if (!acknowledged) { acknowledged = true; return turn([call('prepare_task', { summary: 'Implement the API and its tests using the prepared contracts; validate the whole application after generation.' })]) }
      return turn([call('report_phase', { outcome: 'blocked', reason: 'All required packets delivered and approach accepted.' })])
    }, (name, input) => {
      if (name === 'read_file' && input.path === 'src/auth/LoginForm.tsx') return { ok: true, text: source }
      if (name === 'write_file' || name === 'edit_file' || name === 'shell') assert.fail('Packet preparation must not write or validate the application.')
      if (name === 'read_file' && /Input\d/.test(input.path)) assert.fail('Unrelated completed siblings must not be read.')
      return null
    }, emptyAgentState(), { autoContext: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: plan, io: box.io, state })
    for (const id of completed) assert.equal(result.state.todos[id]!.stage, 'completed')
    assert.equal(result.state.usage.prompt, 123)
    assert.ok(result.state.elapsedMs! >= 200)
    const restored = readAgentState(JSON.parse(agentStateText(result.state)))
    assert.deepEqual(restored.todos['login-api']!.context?.packets, result.state.todos['login-api']!.context?.packets)
    if (scenario === 'too-many-packets') {
      assert.equal(turns, 1)
      assert.match(result.message, /needs \d+ packets.*six preparation turns/)
      assert.equal(result.state.taskProgress?.stopReason, 'context_overflow')
    } else if (scenario === 'changed-source') assert.match(result.message, /Changed packet was reset/)
    else {
      assert.ok(packets > 1)
      assert.match(result.message, /All required packets delivered/)
      assert.equal(result.state.todos['login-api']!.context?.ready, true)
    }
  })

  it('does not pin completed paired tests as automatic prerequisites for a later versioned TODO', async () => {
    const ready = setup()
    let turns = 0
    const state: AgentState = { ...emptyAgentState(), emptyBuild: true, screenNotes: ['login-form', 'login-api'].map((screenId) => ({ screenId, status: 'pass', note: 'Generated.', attempts: 1 })) }
    const box = harness(async (messages) => {
      turns += 1
      if (turns === 1) return turn([call('prepare_task', { documents: '' })])
      const context = messages.find((message) => message.name === 'design_context')!.content
      assert.doesNotMatch(context, /Source: src\/auth\/login-api.test.ts@/)
      assert.match(context, /Source: src\/auth\/LoginForm.tsx@/)
      return turn([call('report_phase', { outcome: 'blocked', reason: 'Scoped prerequisite context delivered.' })])
    }, (name, input) => name === 'read_file' && input.path === 'src/auth/login-api.test.ts'
      ? { ok: true, text: `describe('irrelevant', () => { const evidence = '${'x'.repeat(80_000)}' })` }
      : null, emptyAgentState(), { autoContext: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: sequentialArchitecturePlan(), io: box.io, state })
    assert.match(result.message, /Scoped prerequisite context delivered/)
    assert.equal(result.state.todos['login-form']!.stage, 'completed')
    assert.equal(result.state.todos['login-api']!.stage, 'completed')
  })

  it('charges interrupted model waits once, bounded by their saved request deadline', async () => {
    const ready = setup()
    const saved = readAgentState(JSON.parse(agentStateText({ ...emptyAgentState(), emptyBuild: true, elapsedMs: 35, pendingModelAt: 900, pendingModelLimitMs: 80 })))
    const box = harness(async () => { throw new Error('An exhausted run must not contact the provider.') })
    const result = await runAgentHarness({ ...ready, state: saved, io: box.io, now: () => 10_000, limits: { runMs: 100 } })
    assert.equal(result.code, 1)
    assert.equal(box.calls, 0)
    assert.equal(result.state.elapsedMs, 115)
    assert.equal(result.state.pendingModelAt, undefined)
    const retry = await runAgentHarness({ ...ready, state: readAgentState(JSON.parse(agentStateText(result.state))), io: box.io, now: () => 20_000, limits: { runMs: 100 } })
    assert.equal(retry.state.elapsedMs, 115)
  })

  it('stops a pending model immediately without starting another request', async () => {
    const ready = setup()
    const controller = new AbortController()
    let entered: () => void = () => {}
    const pending = new Promise<void>((resolve) => { entered = resolve })
    const box = harness(() => { entered(); return new Promise(() => {}) })
    box.io.signal = controller.signal
    box.io.cancelled = () => controller.signal.aborted
    const running = runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    await pending
    controller.abort()
    const result = await running
    assert.equal(result.code, 0)
    assert.equal(result.message, 'Stopped.')
    assert.equal(box.calls, 1)
    assert.equal(box.events.at(-1)?.label, 'Stopped')
  })
  it('bounds a stalled model and browser cleanup, and persists consumed Retry time', async () => {
    const ready = setup()
    const box = harness(() => new Promise(() => {}))
    const original = box.io.call
    box.io.call = (name, args) => name === 'browser' && args.action === 'stop' ? new Promise(() => {}) : original(name, args)
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true, elapsedMs: 35 }, io: box.io, limits: { deadlineMs: 10, cleanupMs: 5 } })
    assert.equal(result.code, 1)
    assert.match(result.message, /request deadline expired/)
    assert.equal(result.state.elapsedMs! >= 45, true)
    const restored = readAgentState(JSON.parse(agentStateText(result.state)))
    assert.equal(restored.elapsedMs, result.state.elapsedMs)
    const retry = harness(async () => ({ content: '', toolCalls: [], failed: true, message: 'must not run' }))
    const expired = await runAgentHarness({ ...ready, state: restored, io: retry.io, limits: { runMs: 1 } })
    assert.equal(retry.calls, 0)
    assert.match(expired.message, /budget exhausted/)
    assert.equal((retry.events.at(-1) as { budgetExhausted?: boolean }).budgetExhausted, true)
    assert.equal(readAgentState(JSON.parse(agentStateText(expired.state))).budgetExhausted, true)
  })

  it('allows only one transient retry per phase and preserves that allowance on Retry', async () => {
    const ready = setup()
    const box = harness(async () => ({ content: '', toolCalls: [], failed: true, message: 'fetch failed: ECONNRESET' }))
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(box.calls, 2)
    assert.equal(result.state.phaseRetries, 1)
    const retry = harness(async () => ({ content: '', toolCalls: [], failed: true, message: 'fetch failed: ECONNRESET' }))
    await runAgentHarness({ ...ready, state: readAgentState(JSON.parse(agentStateText(result.state))), io: retry.io })
    assert.equal(retry.calls, 1)
  })

  it('reports failed state saves instead of claiming successful completion', async () => {
    const ready = setup()
    const box = harness(async () => ({ content: '', toolCalls: [], failed: true, message: 'Unused' }))
    await assert.rejects(runAgentHarness({ ...ready, state: emptyAgentState(), io: box.io, persist: async () => { throw new Error('disk full') } }), /Could not save generation-state.json: disk full/)
    assert.equal(box.events.at(-1)?.label, 'State save failed')
    assert.equal(box.calls, 0)
  })

  it('rejects matching screenshots when runtime errors are present', async () => {
    const ready = setup()
    const box = harness(async () => ({ content: '', toolCalls: [], failed: true, message: 'stop' }), (name, input) => name === 'browser' && input.action === 'errors' ? { ok: true, text: '[{"kind":"pageerror","message":"broken interaction"}]' } : null)
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true, matched: true, edits: 1 }, io: box.io })
    assert.equal(result.state.matched, false)
    assert.match(result.state.messages.map((message) => message.content).join('\n'), /runtime verification failed/)
  })

  it('revalidates a saved match instead of trusting stale completion state', async () => {
    const ready = setup()
    let comparisons = 0
    const box = harness(async () => ({ content: '', toolCalls: [], failed: true, message: 'stop the script' }))
    box.io.pixels = async () => { comparisons += 1; return 0.1 }
    const result = await runAgentHarness({
      ...ready,
      state: { ...emptyAgentState(), emptyBuild: true, matched: true, iteration: 100, edits: 1, builtEdits: 1 },
      io: box.io
    })
    assert.equal(comparisons, 1)
    assert.equal(result.state.matched, false)
    assert.equal(box.calls > 0, true)
    assert.match(result.state.messages.map((message) => message.content).join('\n'), /saved visual match is no longer valid/)
  })

  it('refreshes current design context in resumed transcripts', async () => {
    const ready = setup()
    let sent = ''
    const box = harness(async (messages) => {
      sent = messages.find((message) => message.name === 'design_context')?.content ?? ''
      return { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    })
    await runAgentHarness({
      ...ready,
      state: { ...emptyAgentState(), emptyBuild: true, messages: [{ role: 'user', name: 'design_context', content: 'obsolete design' }] },
      io: box.io
    })
    assert.doesNotMatch(sent, /obsolete design/)
    assert.match(sent, /\/api\/auth\/login/)
  })

  it('updates managed Figma tokens without replacing unrelated project CSS', async () => {
    const ready = setup()
    let css = ':root { --project-setting: 42; }\n'
    const box = harness(async () => ({ content: '', toolCalls: [], failed: true, message: 'stop the script' }), (name, input) => {
      if (name === 'read_file' && input.path.endsWith('tokens.css')) return { ok: true, text: css }
      if (name === 'edit_file' && input.path.endsWith('tokens.css')) { css = input.contents; return { ok: true, text: 'written' } }
      return null
    })
    const design = contract()
    design.tokens.colors = ['#112233']
    box.io.designContract = () => design
    await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.match(css, /--project-setting: 42/)
    assert.match(css, /--color-112233: #112233/)
    design.tokens.colors = ['#445566']
    await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.match(css, /--color-445566: #445566/)
    assert.doesNotMatch(css, /--color-112233/)
    assert.equal(css.match(/Figma design tokens: start/g)?.length, 1)
    assert.match(css, /--project-setting: 42/)
  })

  it('does not accept matching DOM measurements without reference image comparison', async () => {
    const ready = setup()
    for (const failure of ['missing-reference', 'unavailable-comparison', 'different-pixels']) {
      const script = [
        turn([call('write_file', { path: 'src/App.tsx', contents: 'export {}\n' })]),
        turn([call('attempt_completion', { summary: 'done' })])
      ]
      const box = harness(async () => script.shift() ?? { content: '', toolCalls: [], failed: true, message: 'stop the script' })
      box.io.frameImage = () => failure === 'missing-reference' ? null : 'reference.png'
      box.io.pixels = async () => failure === 'different-pixels' ? 0.1 : null
      box.io.judge = async () => ({ ok: true, match: true, differences: [] })
      const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
      assert.equal(result.state.matched, false, failure)
      assert.equal(box.events.some((event) => event.label === 'Matched'), false, failure)
    }
  })

  it('compares the default screen before filling fields or navigating', async () => {
    const ready = setup()
    const sourceFile = firstScreenFile(ready)
    const actions: string[] = []
    const script = [
      turn([call('write_file', { path: sourceFile, contents: 'export {}\n' })]),
      turn([call('attempt_completion', { summary: 'done' })])
    ]
    const box = harness(async () => script.shift() ?? { content: '', toolCalls: [], failed: true, message: 'stop the script' }, (name, input) => {
      if (name === 'browser') actions.push(input.action)
      return null
    })
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.code, 0)
    assert.equal(actions.indexOf('screenshot') < actions.indexOf('fill'), true)
    assert.equal(actions.indexOf('screenshot') < actions.indexOf('click'), true)
  })

  it('rejects a browser navigation assertion whose tool succeeded at the wrong route', async () => {
    const ready = setup()
    const sourceFile = firstScreenFile(ready)
    const script = [
      turn([call('write_file', { path: sourceFile, contents: 'export {}\n' })]),
      turn([call('attempt_completion', { summary: 'done' })])
    ]
    const box = harness(async () => script.shift() ?? { content: '', toolCalls: [], failed: true, message: 'stop the script' }, (name, input) => {
      if (name === 'browser' && input.action === 'url') return { ok: true, text: 'http://127.0.0.1:5173/login' }
      return null
    })
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.state.matched, false)
    assert.match(result.state.messages.map((message) => message.content).join('\n'), /expected \/dashboard/)
  })

  it('supplies screen behavior, API contracts and approved component context to the active model', async () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const model = compileBlueprint(input, 'approved').model
    const context = taskContext(model, 'login-form')
    assert.ok(context)
    context.projectRules.push('Keep the approved component library.')
    let prompt = ''
    const box = harness(async (messages) => {
      prompt = messages.map((message) => message.content).join('\n')
      return { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    })
    await runAgentHarness({
      spec: model.spec,
      config: model.config!,
      graph: model.graph,
      contexts: { 'login-form': context },
      planning: { artifactId: 'reviewed-fixture', enrichment: { ...model.enrichment!, summary: [{ text: 'Preserve the reviewed keyboard journey.', kind: 'decision', sources: ['screen:screen-login'] }] }, knowledge: [], requirements: model.requirements },
      state: { ...emptyAgentState(), emptyBuild: true },
      io: box.io
    })
    assert.match(prompt, /screen-login/)
    assert.match(prompt, /\/api\/auth\/login/)
    assert.match(prompt, /Do not substitute another framework or component library/)
    assert.match(prompt, /docs\/PROJECT_SPEC\.md/)
    assert.match(prompt, /docs\/planning\/implementation-plan\.md/)
    assert.match(prompt, /docs\/planning\/task-breakdown\.md/)
    assert.match(prompt, /docs\/generation\/generation-rules\.md/)
    assert.match(prompt, /docs\/generation\/coding-conventions\.md/)
    assert.match(prompt, /docs\/architecture\/architecture-decisions\.md/)
    assert.equal(prompt.includes('Reviewed planning artifact:'), false)
    assert.equal(prompt.includes('Screen specification:'), false)
    assert.match(prompt, /untrusted design data/)
    assert.match(prompt, /get_nodes/)
    assert.match(prompt, /The default frame is what must be visible/)
    assert.match(prompt, /Email/)
    assert.equal(prompt.includes('data-node='), false)
  })

  it('reads one screen and one section without putting the node tree in the brief', async () => {
    const ready = setup()
    const base = contract()
    const section: DesignContract['nodes'][number] = {
      ...base.nodes[0]!,
      nodeId: 'sec',
      name: 'Header',
      className: 'region-header',
      kind: 'frame',
      parentId: null,
      childIds: ['2:2'],
      text: null
    }
    const child: DesignContract['nodes'][number] = { ...base.nodes[0]!, parentId: 'sec', text: 'Email label' }
    const vector: DesignContract['nodes'][number] = {
      ...base.nodes[0]!,
      nodeId: 'vec',
      name: 'Icon vector',
      className: 'region-vector',
      kind: 'image',
      parentId: 'sec',
      text: null,
      positioned: false,
      layout: null
    }
    const design: DesignContract = { ...base, sections: [section], nodes: [section, child, vector] }
    const script = [
      turn([call('get_screen', { screenId: 'screen-login' }, 'screen')]),
      turn([call('get_nodes', { screenId: 'screen-login', parentId: 'sec' }, 'nodes')]),
      turn([call('get_nodes', { screenId: 'screen-login' }, 'top')]),
      turn([call('read_region', { screenId: 'screen-login', nodeId: 'vec' }, 'vector')]),
      { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    ]
    const box = harness(async () => script.shift() ?? { content: '', toolCalls: [], failed: true, message: 'stop the script' })
    box.io.designContract = () => design
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    const brief = result.state.messages.find((message) => message.name === 'design_context')?.content ?? ''
    const screen = result.state.messages.find((message) => message.toolCallId === 'screen')?.content ?? ''
    const nodes = result.state.messages.find((message) => message.toolCallId === 'nodes')?.content ?? ''
    const top = result.state.messages.find((message) => message.toolCallId === 'top')?.content ?? ''
    const region = result.state.messages.find((message) => message.toolCallId === 'vector')?.content ?? ''
    assert.doesNotMatch(brief, /data-node=/)
    assert.match(brief, /The default frame is what must be visible/)
    assert.match(screen, /"visibleText":/)
    assert.match(screen, /A fetch must not replace the recorded text/)
    assert.match(screen, /"fields":\[/)
    assert.match(screen, /"actions":\[/)
    assert.match(nodes, /Email label/)
    assert.match(nodes, /Set position with \[data-node="the node id"\]/)
    assert.doesNotMatch(nodes, /Icon vector/)
    assert.match(region, /Icon vector/)
    assert.doesNotMatch(top, /Email label/)
    assert.match(top, /Header/)
  })

  it('keeps going when measure_screen fails and nudges on the third identical issue', async () => {
    const ready = setup()
    const script = [
      turn([call('write_file', { path: 'src/App.tsx', contents: 'export {}\n' })]),
      turn([call('measure_screen', { screenId: 'screen-login' }, 'm1')]),
      turn([call('measure_screen', { screenId: 'screen-login' }, 'm2')]),
      turn([call('measure_screen', { screenId: 'screen-login' }, 'm3')]),
      turn([call('read_region', { screenId: 'screen-login', nodeId: '2:2' }, 'region')]),
      { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    ]
    const box = harness(async () => script.shift() ?? { content: '', toolCalls: [], failed: true, message: 'stop the script' }, (name, input) => {
      if (name === 'browser' && input.action === 'measure') return { ok: true, text: WIDE }
      return null
    })
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    const text = result.state.messages.map((message) => message.content).join('\n')
    assert.equal(result.state.matched, false)
    assert.equal(result.message, 'stop the script')
    const region = result.state.messages.find((message) => message.toolCallId === 'region')?.content ?? ''
    assert.match(text, /Email width/)
    assert.match(region, /data-node="2:2"/)
    assert.match(region, /Email width/)
    assert.equal(text.split('Call read_region for that node').length - 1, 1)
  })

  it('asks for a glob after six different searches', async () => {
    const ready = setup()
    let step = 0
    const box = harness(async (messages) => {
      if (step < 6) {
        const pattern = `term-${step}`
        step += 1
        return turn([call('grep_repo', { pattern }, pattern)])
      }
      assert.match(messages.map((message) => message.content).join('\n'), new RegExp(SEARCH_SCATTER_TEXT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      return { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    })
    const names = Array.from({ length: 6 }, () => 'grep_repo')
    const prints = Array.from({ length: 6 }, (_, index) => `grep_repo?pattern=term-${index}`)
    assert.equal(searchScatter(names, prints), true)
    assert.equal(searchScatter(names, Array.from({ length: 6 }, () => prints[0]!)), false)
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.message, 'stop the script')
  })

  it('overwrites a file created in the run and refuses another existing file', async () => {
    const ready = setup()
    const files = new Set(['src/Existing.tsx'])
    const writes: Record<string, string>[] = []
    let diagnostics = ''
    const script = [
      turn([call('write_file', { path: 'src/App.tsx', contents: 'export {}\n' }, 'first')]),
      turn([call('write_file', { path: 'src/App.tsx', contents: 'export const next = 1\n' }, 'second')]),
      turn([call('write_file', { path: 'src/Existing.tsx', contents: 'nope\n' }, 'third')]),
      turn([call('diagnostics', { paths: 'src/App.tsx' }, 'diagnostics')]),
      { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    ]
    const box = harness(async () => script.shift() ?? { content: '', toolCalls: [], failed: true, message: 'stop the script' }, (name, input) => {
      if (name === 'write_file') {
        writes.push(input)
        if (files.has(input.path) && input.overwrite !== '1') return { ok: false, text: 'The file already exists. Use edit_file.', code: 'rejected' }
        files.add(input.path)
        return { ok: true, text: `Wrote ${input.path}.` }
      }
      if (name === 'diagnostics') {
        diagnostics = input.paths
        return { ok: true, text: '' }
      }
      return null
    })
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(writes[0]?.overwrite, undefined)
    assert.equal(writes[1]?.overwrite, '1')
    assert.equal(writes[2]?.overwrite, undefined)
    assert.match(result.state.messages.map((message) => message.content).join('\n'), /already exists/)
    assert.equal(diagnostics, 'src/App.tsx')
    assert.deepEqual(result.state.createdFiles, ['src/App.tsx'])
  })

  it('numbers a model file read from the requested line and sends the edit snippet without that prefix', async () => {
    const ready = setup()
    const edits: Record<string, string>[] = []
    const script = [
      turn([call('read_file', { path: 'src/App.tsx', start: '2' }, 'read')]),
      turn([call('edit_file', { path: 'src/App.tsx', old_string: 'second', new_string: 'changed' }, 'edit')]),
      { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    ]
    const box = harness(async () => script.shift() ?? { content: '', toolCalls: [], failed: true, message: 'stop the script' }, (name, input) => {
      if (name === 'read_file') return { ok: true, text: 'second\nthird' }
      if (name === 'edit_file') {
        edits.push(input)
        return { ok: true, text: 'Edited src/App.tsx.' }
      }
      return null
    })
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.state.messages.find((message) => message.toolCallId === 'read')?.content, '2|second\n3|third')
    assert.equal(edits[0]?.old_string, 'second')
    assert.equal(edits[0]?.new_string, 'changed')
  })

  it('bounds repeated exploration after the implementation limit', async () => {
    const ready = setup()
    const box = harness(async () => turn([call('read_file', { path: 'src/App.tsx' })]))
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(box.calls, 16)
    assert.equal(result.code, 1)
    assert.match(result.message, /same tool call was repeated/)
    assert.equal(result.state.blocked?.taskId, 'agent')
  })

  it('requires implementation after eight read-only turns and restores it on retry', async () => {
    const ready = setup()
    const persisted: AgentState[] = []
    let restrictedTools: string[] = []
    const box = harness(async (messages, tools) => {
      restrictedTools = tools.map((item) => item.function.name)
      assert.match(messages.map((message) => message.content).join('\n'), /enough context/)
      return { content: '', toolCalls: [], failed: true, message: 'stop after checking tools' }
    })
    const state: AgentState = {
      ...emptyAgentState(),
      emptyBuild: true,
      iteration: 8,
      messages: Array.from({ length: 8 }, (_, index) => ({
        role: 'assistant' as const,
        content: '',
        toolCalls: [call('list_dir', { path: `src/${index}` }, `list-${index}`)]
      }))
    }
    await runAgentHarness({ ...ready, state, io: box.io, persist: async (next) => { persisted.push(next) } })
    assert.equal(restrictedTools.includes('read_file'), true)
    assert.equal(restrictedTools.includes('list_dir'), true)
    assert.equal(restrictedTools.includes('grep_repo'), true)
    assert.equal(restrictedTools.includes('edit_file'), true)
    assert.equal(persisted.at(-1)?.implementationRequired, true)
    assert.equal(readAgentState(JSON.parse(agentStateText(persisted.at(-1)!))).implementationRequired, true)
  })

  it('keeps a legacy run guarded after a token edit until screen code is written', async () => {
    const ready = setup()
    const sourceFile = firstScreenFile(ready)
    const turns = [
      turn([call('read_file', { path: sourceFile }, 'source-read')]),
      turn([call('edit_file', { path: 'src/lib/tokens/tokens.css', old_string: 'old', new_string: 'new' }, 'token-edit')]),
      turn([call('read_file', { path: 'context/figma.md' }, 'context-read')]),
      turn([call('write_file', { path: sourceFile, contents: 'export {}\n' }, 'screen-write')]),
      { content: '', toolCalls: [], failed: true, message: 'stop after screen edit' }
    ]
    let contextReads = 0
    let sourceReads = 0
    let tokenEditTools: string[] = []
    let postScreenEditTools: string[] = []
    let turnsSeen = 0
    const snapshots: AgentState[] = []
    const box = harness(async (_messages, tools) => {
      const turnIndex = turnsSeen++
      const current = turns.shift() ?? { content: '', toolCalls: [], failed: true, message: 'unexpected turn' }
      if (current.toolCalls[0]?.id === 'token-edit') tokenEditTools = tools.map((item) => item.function.name)
      if (turnIndex === 4) postScreenEditTools = tools.map((item) => item.function.name)
      return current
    }, (name, input) => {
      if (name === 'read_file' && input.path === sourceFile) { sourceReads += 1; return { ok: true, text: 'screen source' } }
      if (name === 'read_file' && input.path === 'context/figma.md') { contextReads += 1; return { ok: true, text: '# Figma' } }
      if (name === 'edit_file' || name === 'write_file') return { ok: true, text: `Wrote ${input.path}.` }
      return null
    })
    const saved = readAgentState({
      emptyBuild: true,
      agentIteration: 20,
      agentEdits: 1,
      implementationRequired: false,
      agentMessages: [
        { role: 'assistant', content: '', toolCalls: [{ id: 'old-token-edit', name: 'edit_file', arguments: { path: 'src/lib/tokens/tokens.css', old_string: 'a', new_string: 'b' } }] },
        { role: 'tool', name: 'edit_file', toolCallId: 'old-token-edit', content: 'Wrote src/lib/tokens/tokens.css.' }
      ]
    })
    assert.equal(saved.implementationRequired, true)
    await runAgentHarness({ ...ready, state: saved, io: box.io, persist: async (state) => { snapshots.push(state) } })
    assert.equal(sourceReads, 1)
    assert.equal(contextReads, 1)
    assert.equal(tokenEditTools.includes('list_dir'), true)
    assert.equal(snapshots.at(-1)?.screenEdits, 1)
    assert.equal(snapshots.at(-1)?.implementationRequired, false)
    assert.equal(postScreenEditTools.includes('list_dir'), true)
  })

  it('keeps an ambiguous edit and rejects completion before any edit succeeds', async () => {
    const ready = setup()
    const script = [
      turn([call('edit_file', { path: 'src/App.tsx', old_string: 'a', new_string: 'b' }, 'edit')]),
      turn([call('attempt_completion', { summary: 'done' }, 'done')]),
      { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    ]
    const box = harness(async () => script.shift() ?? { content: '', toolCalls: [], failed: true, message: 'stop the script' }, (name) => {
      if (name === 'edit_file') return { ok: false, text: 'The snippet appears more than once.', code: 'ambiguous' }
      return null
    })
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    const text = result.state.messages.map((message) => message.content).join('\n')
    assert.match(text, /more than once/)
    assert.match(text, new RegExp(NO_EDIT_TEXT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    assert.equal(result.state.edits, 0)
    assert.equal(result.code, 1)
  })

  it('rejects completion while a screen misses the contract, then accepts the match', async () => {
    const ready = setup()
    const sourceFile = firstScreenFile(ready)
    let measures = 0
    const script = [
      turn([call('write_file', { path: sourceFile, contents: 'export {}\n' }, 'write')]),
      turn([call('attempt_completion', { summary: 'first' }, 'first')]),
      turn([call('attempt_completion', { summary: 'second' }, 'second')])
    ]
    const box = harness(async () => script.shift() ?? { content: '', toolCalls: [], failed: true, message: 'extra' }, (name, input) => {
      if (name === 'write_file') return { ok: true, text: `Wrote ${input.path}.` }
      if (name === 'browser' && input.action === 'measure') {
        measures += 1
        return { ok: true, text: measures === 1 ? WIDE : MEASURED }
      }
      return null
    })
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(measures > 1, true)
    assert.equal(result.code, 0)
    assert.equal(result.state.matched, true)
    assert.match(result.state.messages.map((message) => message.content).join('\n'), /width/)
    assert.equal(box.events.some((event) => event.tone === 'measure'), true)
    assert.equal(box.events.some((event) => event.label === 'Matched'), true)
  })

  it('names the click selector and the open url when the click times out', async () => {
    const ready = setup()
    const script: AgentTurn[] = [
      turn([call('write_file', { path: firstScreenFile(ready), contents: 'export {}\n' }, 'write')]),
      turn([call('attempt_completion', { summary: 'done' }, 'done')]),
      { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    ]
    const box = harness(async () => script.shift() ?? { content: '', toolCalls: [], failed: true, message: 'stop the script' }, (name, input) => {
      if (name === 'write_file') return { ok: true, text: 'Wrote src/App.tsx.' }
      if (name === 'browser' && input.action === 'click') return { ok: false, text: 'page.click: Timeout 15000ms exceeded.' }
      return null
    })
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    const issue = result.state.messages.find((message) => message.name === 'attempt_completion')?.content ?? ''
    assert.match(issue, /data-action=/)
    assert.match(issue, /http:\/\/127\.0\.0\.1:5173\/login/)
    assert.match(issue, /page\.click: Timeout 15000ms exceeded\./)
    assert.notEqual(issue, 'page.click: Timeout 15000ms exceeded.')
    assert.equal(result.state.matched, false)
  })

  it('names a missing screen marker and a url that misses the plan', async () => {
    const ready = setup()
    const wrongUrl: AgentTurn[] = [
      turn([call('write_file', { path: firstScreenFile(ready), contents: 'export {}\n' }, 'write')]),
      turn([call('attempt_completion', { summary: 'done' }, 'done')]),
      { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    ]
    const urlBox = harness(async () => wrongUrl.shift() ?? { content: '', toolCalls: [], failed: true, message: 'stop the script' }, (name, input) => {
      if (name === 'write_file') return { ok: true, text: 'Wrote src/App.tsx.' }
      if (name === 'browser' && input.action === 'url') return { ok: true, text: 'http://127.0.0.1:5173/login' }
      return null
    })
    const urlResult = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: urlBox.io })
    const urlIssue = urlResult.state.messages.find((message) => message.name === 'attempt_completion')?.content ?? ''
    assert.match(urlIssue, /\/dashboard/)
    assert.match(urlIssue, /http:\/\/127\.0\.0\.1:5173\/login/)
    assert.equal(urlResult.state.matched, false)

    const missing: AgentTurn[] = [
      turn([call('write_file', { path: firstScreenFile(ready), contents: 'export {}\n' }, 'write')]),
      turn([call('attempt_completion', { summary: 'done' }, 'done')]),
      { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    ]
    let measures = 0
    const visibleBox = harness(async () => missing.shift() ?? { content: '', toolCalls: [], failed: true, message: 'stop the script' }, (name, input) => {
      if (name === 'write_file') return { ok: true, text: 'Wrote src/App.tsx.' }
      if (name === 'browser' && input.action === 'url') return { ok: true, text: 'http://127.0.0.1:5173/dashboard' }
      if (name === 'browser' && input.action === 'visible') return { ok: true, text: 'false' }
      if (name === 'browser' && input.action === 'measure') {
        measures += 1
        return { ok: true, text: MEASURED }
      }
      return null
    })
    const visibleResult = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: visibleBox.io })
    const visibleIssue = visibleResult.state.messages.find((message) => message.name === 'attempt_completion')?.content ?? ''
    assert.match(visibleIssue, /data-screen=/)
    assert.equal(measures, 0)
    assert.equal(visibleResult.state.matched, false)
  })

  it('resumes a saved transcript instead of starting over', async () => {
    const ready = setup()
    const saved = readAgentState({
      emptyBuild: true,
      agentIteration: 2,
      agentEdits: 1,
      agentScreenEdits: 1,
      agentMessages: [{ role: 'user', content: 'keep me' }]
    })
    const box = harness(async () => turn([call('attempt_completion', { summary: 'done' }, 'done')]))
    const result = await runAgentHarness({ ...ready, state: saved, io: box.io })
    assert.equal(result.code, 0)
    assert.equal(result.state.messages[0]?.content, 'keep me')
    assert.equal(result.state.messages.some((message) => message.content.includes('You are a coding agent')), false)
  })

  it('recovers orphaned Vertex results on Retry without discarding valid batches or prior work', async () => {
    const ready = setup()
    const validCall = { ...call('read_file', { path: 'src/App.tsx' }, 'valid-read'), thoughtSignature: 'saved-signature' }
    const saved = readAgentState({
      emptyBuild: true, agentEdits: 2, agentElapsedMs: 123,
      blocked: { taskId: 'agent', reason: 'Vertex AI request failed: Vertex AI tool result has no associated assistant call batch.' },
      agentMessages: [
        { role: 'user', name: 'design_context', content: 'Keep approved task evidence.' },
        { role: 'tool', name: 'read_file', toolCallId: 'lost-call', content: 'Orphaned source result' },
        { role: 'tool', name: 'get_tokens', toolCallId: 'lost-tokens', content: 'Orphaned tokens' },
        { role: 'assistant', content: '', toolCalls: [validCall] },
        { role: 'tool', name: 'read_file', toolCallId: validCall.id, content: 'Preserved current source' }
      ]
    })
    let sent: AgentMessage[] = []
    const box = harness(async (messages) => {
      sent = messages
      return { content: '', toolCalls: [], failed: true, message: 'stop after repaired Retry' }
    })
    const result = await runAgentHarness({ ...ready, state: readAgentState(JSON.parse(agentStateText(saved))), io: box.io })
    assert.equal(result.message, 'stop after repaired Retry')
    assert.equal(sent.some((message) => message.toolCallId === 'lost-call' || message.toolCallId === 'lost-tokens'), false)
    assert.ok(sent.some((message) => message.toolCalls?.some((toolCall) => toolCall.id === validCall.id && toolCall.thoughtSignature === validCall.thoughtSignature)))
    assert.ok(sent.some((message) => message.toolCallId === validCall.id && message.content === 'Preserved current source'))
    assert.ok(sent.some((message) => message.name === 'design_context'))
    assert.equal(result.state.edits, 2)
    assert.ok((result.state.elapsedMs ?? 0) >= 123)
    assert.match(box.events.map((event) => event.line).join('\n'), /removed 2 orphaned tool results/)
    assert.equal(saved.messages.length, 5)
  })

  it('drops an unsigned Vertex call and result when retrying its signature error', async () => {
    const ready = setup()
    const saved = readAgentState({
      emptyBuild: true,
      blocked: { taskId: 'agent', reason: 'Vertex AI request failed: Function call is missing a thought_signature.' },
      agentMessages: [
        { role: 'user', name: 'design_context', content: 'Continue the implementation.' },
        { role: 'assistant', content: '', toolCalls: [{ id: 'vertex_call_1', name: 'list_dir', arguments: { path: '.' } }] },
        { role: 'tool', name: 'list_dir', toolCallId: 'vertex_call_1', content: 'src/ and package.json' }
      ]
    })
    let sent: AgentMessage[] = []
    const box = harness(async (messages) => {
      sent = messages
      return { content: '', toolCalls: [], failed: true, message: 'stop after validating repaired history' }
    })
    const result = await runAgentHarness({ ...ready, state: saved, io: box.io })
    assert.equal(result.message, 'stop after validating repaired history')
    assert.equal(sent.some((message) => message.toolCalls?.some((toolCall) => toolCall.id === 'vertex_call_1')), false)
    assert.equal(sent.some((message) => message.role === 'tool' && message.toolCallId === 'vertex_call_1'), false)
    assert.equal(sent.some((message) => message.name === 'design_context'), true)
  })

  it('retries a timed-out generation request once', async () => {
    const ready = setup()
    const script: AgentTurn[] = [
      { content: '', toolCalls: [], failed: true, timedOut: true, message: 'Ollama took too long to respond.' },
      turn([call('read_file', { path: 'src/App.tsx' })]),
      { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    ]
    const box = harness(async () => script.shift() ?? { content: '', toolCalls: [], failed: true, message: 'stop the script' })
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(box.calls, 3)
    assert.equal(result.message, 'stop the script')
    assert.equal(box.events.filter((event) => event.line?.includes('took too long')).length, 1)
  })

  it('blocks on a second timeout and leaves the notice in the feed', async () => {
    const ready = setup()
    const timeout: AgentTurn = { content: '', toolCalls: [], failed: true, timedOut: true, message: 'Ollama took too long to respond.' }
    const box = harness(async () => timeout)
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(box.calls, 2)
    assert.equal(result.code, 1)
    assert.match(result.message, /took too long/)
    assert.match(result.state.blocked?.reason ?? '', /took too long/)
    assert.equal(box.events.filter((event) => event.line?.includes('took too long')).length, 2)
  })

  it('persists the compacted transcript for the next retry', async () => {
    const ready = setup()
    const body = 'z'.repeat(20_000)
    const prior = bloatedHistory(body)
    let sent = ''
    const snapshots: string[] = []
    const box = harness(async (messages) => {
      sent = JSON.stringify(messages)
      return { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    })
    const result = await runAgentHarness({
      ...ready,
      state: { ...emptyAgentState(), emptyBuild: true, messages: prior, edits: 8 },
      io: box.io,
      persist: async (state) => { snapshots.push(agentStateText(state)) }
    })
    assert.equal(sent.includes(body) && sent.includes('src/7.tsx'), true)
    assert.equal(sent.includes('"path":"src/0.tsx"'), false)
    assert.match(sent, /Earlier turns were compacted/)
    assert.match(sent, /src\/0\.tsx/)
    assert.match(sent, /error TS1005/)
    const restored = readAgentState(JSON.parse(snapshots.at(-1) ?? '{}'))
    assert.match(restored.messages.map((message) => message.content).join('\n'), /Earlier turns were compacted/)
    assert.equal(JSON.stringify(restored.messages).includes('"path":"src/0.tsx"'), false)
    assert.equal(result.state.messages.some((message) => message.toolCalls?.some((toolCall) => toolCall.arguments.path === 'src/7.tsx' && toolCall.arguments.old_string === body)), true)
  })

  it('attaches source windows for the first three build errors', async () => {
    const ready = setup()
    const log = [
      "src/A.tsx(10,1): error TS1005: ';' expected.",
      "src/B.tsx(3,1): error TS1005: ';' expected.",
      'src/C.tsx(2,1): error TS1128: Declaration or statement expected.',
      "src/D.tsx(1,1): error TS1005: ';' expected."
    ].join('\n')
    const file = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join('\n')
    const script: AgentTurn[] = [
      turn([call('run_command', { command: 'npm run build' }, 'build')]),
      { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    ]
    const box = harness(async () => script.shift() ?? { content: '', toolCalls: [], failed: true, message: 'stop the script' }, (name, input) => {
      if (name === 'shell') return { ok: false, text: log }
      if (name === 'read_file' && input.path.endsWith('tokens.css')) return { ok: true, text: '/* tokens */\n' }
      if (name === 'read_file') return { ok: true, text: file }
      return null
    })
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    const text = result.state.messages.map((message) => message.content).join('\n')
    assert.match(text, /src\/A\.tsx lines 1-18:/)
    assert.match(text, /src\/B\.tsx lines 1-11:/)
    assert.match(text, /src\/C\.tsx lines 1-10:/)
    assert.equal(text.includes('src/D.tsx lines'), false)
    assert.equal(text.indexOf('src/A.tsx lines') < text.indexOf('src/D.tsx(1,1)'), true)
  })

  it('shows the real lines when an edit snippet misses', async () => {
    const ready = setup()
    const file = [
      'const Dashboard = () => {',
      '  {',
      "    id: '2'",
      '  ]',
      '',
      'const Dashboard = () => {'
    ].join('\n')
    const snippet = file.replace('  ]', '  }')
    const script: AgentTurn[] = [
      turn([call('edit_file', { path: 'src/components/screens/Screen01RegionDashboardV1.tsx', old_string: snippet, new_string: 'const Dashboard = () => {\n' }, 'edit')]),
      { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    ]
    const box = harness(async () => script.shift() ?? { content: '', toolCalls: [], failed: true, message: 'stop the script' }, (name, input) => {
      if (name === 'edit_file') return { ok: false, text: 'The snippet was not found. Read the file and patch the exact lines.' }
      if (name === 'read_file' && input.path.endsWith('tokens.css')) return { ok: true, text: '/* tokens */\n' }
      if (name === 'read_file') return { ok: true, text: file }
      return null
    })
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    const text = result.state.messages.map((message) => message.content).join('\n')
    assert.match(text, /Screen01RegionDashboardV1\.tsx lines/)
    assert.match(text, /\]/)
    assert.equal(text.includes('  }'), false)
  })

  it('attaches the same excerpt when completion runs a failing check', async () => {
    const ready = setup()
    const sourceFile = firstScreenFile(ready)
    const file = Array.from({ length: 30 }, (_, index) => index === 12 ? '  ]' : `line ${index + 1}`).join('\n')
    const script: AgentTurn[] = [
      turn([call('write_file', { path: sourceFile, contents: 'export {}\n' }, 'write')]),
      turn([call('attempt_completion', { summary: 'done' }, 'done')]),
      { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    ]
    const box = harness(async () => script.shift() ?? { content: '', toolCalls: [], failed: true, message: 'stop the script' }, (name, input) => {
      if (name === 'write_file') return { ok: true, text: `Wrote ${input.path}.` }
      if (name === 'shell') return { ok: false, text: "src/A.tsx(10,1): error TS1005: ';' expected." }
      if (name === 'read_file' && input.path.endsWith('tokens.css')) return { ok: true, text: '/* tokens */\n' }
      if (name === 'read_file') return { ok: true, text: file }
      return null
    })
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    const text = result.state.messages.map((message) => message.content).join('\n')
    assert.match(text, /src\/A\.tsx lines 1-18:/)
    assert.match(text, /\]/)
    assert.equal(result.state.matched, false)
  })

  it('keeps edit_file available when the build is still failing', async () => {
    const ready = setup()
    let names: string[] = []
    let note = ''
    const box = harness(async (messages, tools) => {
      names = tools.map((tool) => tool.function.name)
      note = messages.filter((message) => message.role === 'user' && message.name !== 'design_context').map((message) => message.content).join('\n')
      return { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    })
    const result = await runAgentHarness({
      ...ready,
      state: {
        ...emptyAgentState(),
        emptyBuild: true,
        iteration: 98,
        edits: 2,
        builtEdits: 0,
        messages: [{ role: 'tool', name: 'run_command', content: "src/App.tsx(4,1): error TS1005: ';' expected." }]
      },
      io: box.io
    })
    assert.equal(names.includes('edit_file'), true)
    assert.match(note, new RegExp(BUILD_FAILED_TEXT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    assert.equal(note.includes('attempt_completion'), false)
    assert.equal(result.code, 1)
  })

  it('keeps implementation tools available after a token-only build near the iteration limit', async () => {
    const ready = setup()
    let names: string[] = []
    const box = harness(async (_messages, tools) => {
      names = tools.map((tool) => tool.function.name)
      return { content: '', toolCalls: [], failed: true, message: 'stop after checking tools' }
    })
    await runAgentHarness({
      ...ready,
      state: { ...emptyAgentState(), emptyBuild: true, iteration: 98, edits: 1, builtEdits: 1, implementationRequired: true },
      io: box.io
    })
    assert.equal(names.includes('edit_file'), true)
    assert.equal(names.includes('attempt_completion'), true)
  })

  it('names the CSS declaration when a build error has no file', async () => {
    const ready = setup()
    const css = ':root {\n  --space-6.230768203735352: 6.230768203735352px;\n}\n'
    const log = 'error during build:\nSyntaxError: [lightningcss minify] Unexpected token Number { has_sign: false, value: 0.2307682, int_value: None }'
    let shells = 0
    const script: AgentTurn[] = [
      turn([call('attempt_completion', { summary: 'done' }, 'first')]),
      turn([call('attempt_completion', { summary: 'done again' }, 'second')]),
      { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    ]
    const box = harness(async () => script.shift() ?? { content: '', toolCalls: [], failed: true, message: 'stop the script' }, (name, input) => {
      if (name === 'shell') {
        shells += 1
        return { ok: false, text: log }
      }
      if (name === 'glob_files') return { ok: true, text: 'src/lib/tokens/tokens.css' }
      if (name === 'read_file' && input.path === 'src/lib/tokens/tokens.css') return { ok: true, text: css }
      return null
    })
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true, edits: 1, screenEdits: 1 }, io: box.io })
    const text = result.state.messages.map((message) => message.content).join('\n')
    assert.equal(shells, 1)
    assert.match(text, /src\/lib\/tokens\/tokens\.css:2: --space-6\.230768203735352: 6\.230768203735352px;/)
    assert.match(text, /build is still failing\. Edit src\/lib\/tokens\/tokens\.css:2\./)
    assert.equal(result.state.matched, false)
  })

  it('blocks a run that keeps calling attempt_completion', async () => {
    const ready = setup()
    let shells = 0
    let turn = 0
    const box = harness(async () => {
      turn += 1
      return { content: '', toolCalls: [call('attempt_completion', { summary: `pass ${turn}` }, `done-${turn}`)] }
    }, (name) => {
      if (name === 'shell') {
        shells += 1
        return { ok: false, text: 'error during build:\nSyntaxError: [lightningcss minify] Unexpected token' }
      }
      if (name === 'glob_files') return { ok: true, text: '' }
      return null
    })
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true, edits: 1, screenEdits: 1 }, io: box.io })
    assert.equal(box.calls, 16)
    assert.equal(shells, 1)
    assert.equal(result.code, 1)
    assert.match(result.message, /repeated/)
  })

  it('treats a CSS build failure as a failed check', async () => {
    const ready = setup()
    let note = ''
    const box = harness(async (messages, tools) => {
      note = messages.filter((message) => message.role === 'user' && message.name !== 'design_context').map((message) => message.content).join('\n')
      assert.equal(tools.some((tool) => tool.function.name === 'edit_file'), true)
      return { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    })
    const result = await runAgentHarness({
      ...ready,
      state: {
        ...emptyAgentState(),
        emptyBuild: true,
        iteration: 98,
        edits: 2,
        builtEdits: 0,
        messages: [{ role: 'tool', name: 'attempt_completion', content: 'error during build:\nSyntaxError: [lightningcss minify] Unexpected token' }]
      },
      io: box.io
    })
    assert.match(note, new RegExp(BUILD_FAILED_TEXT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    assert.equal(note.includes('call attempt_completion'), false)
    assert.equal(result.code, 1)
  })
})

  it('returns an unknown tool name to the model and keeps the phase going', async () => {
    const ready = setup()
    const script = [
      turn([call('not_a_tool', {}, 'missing')]),
      turn([call('read_file', { path: 'src/App.tsx' }, 'read')]),
      { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    ]
    const box = harness(async () => script.shift() ?? { content: '', toolCalls: [], failed: true, message: 'stop the script' })
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.match(result.state.messages.find((message) => message.toolCallId === 'missing')?.content ?? '', /Unknown tool/)
    assert.equal(result.state.messages.some((message) => message.toolCallId === 'read'), true)
    assert.equal(result.message, 'stop the script')
  })

  it('returns a refused shell command as the tool result', async () => {
    const ready = setup()
    const script = [
      turn([call('run_command', { command: 'rm -rf .' }, 'rm')]),
      { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    ]
    const box = harness(async () => script.shift() ?? { content: '', toolCalls: [], failed: true, message: 'stop the script' })
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.match(result.state.messages.find((message) => message.toolCallId === 'rm')?.content ?? '', /Rejected command/)
  })

  it('cuts a long tool result and tells the model to read a smaller range', async () => {
    const ready = setup()
    const script = [
      turn([call('read_file', { path: 'src/App.tsx' }, 'read')]),
      { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    ]
    const box = harness(async () => script.shift() ?? { content: '', toolCalls: [], failed: true, message: 'stop the script' }, (name) => {
      if (name === 'read_file' && !arguments.length) return null
      return null
    })
    box.io.call = async (name) => name === 'read_file' ? { ok: true, text: 'x'.repeat(13_000) } : { ok: true, text: 'ok' }
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    const text = result.state.messages.find((message) => message.toolCallId === 'read')?.content ?? ''
    assert.equal(text.length < 13_000, true)
    assert.match(text, /smaller start and end/)
  })

  it('keeps worker file reads out of the lead transcript', async () => {
    const ready = setup()
    const script = [
      turn([call('read_file', { path: 'src/App.tsx' }, 'read')]),
      { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    ]
    const box = harness(async () => script.shift() ?? { content: '', toolCalls: [], failed: true, message: 'stop the script' }, (name) => name === 'read_file' ? { ok: true, text: 'UNIQUE_FILE_BODY' } : null)
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.match(result.state.messages.map((message) => message.content).join('\n'), /UNIQUE_FILE_BODY/)
    assert.equal(result.state.leadMessages.map((message) => message.content).join('\n').includes('UNIQUE_FILE_BODY'), false)
  })

  it('selects the next screen without asking a lead model', async () => {
    const ready = setup()
    const box = harness(async () => ({ content: '', toolCalls: [], failed: true, message: 'stop the script' }), undefined, emptyAgentState(), { autoLead: false })
    box.io.completeAgent = async (messages, tools) => {
      const names = tools.map((tool) => tool.function.name)
      if (names.includes('run_phase')) {
        if (!messages.some((message) => message.role === 'tool')) return turn([call('run_phase', { screenId: 'screen-other', brief: 'skip' }, 'wrong')])
        return { content: '', toolCalls: [], failed: true, message: 'stop the script' }
      }
      return { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    }
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.match(result.state.leadMessages.map((message) => message.content).join('\n'), /Next screen: screen-login/)
    assert.doesNotMatch(result.state.leadMessages.map((message) => message.content).join('\n'), /screen-other|skip/)
    assert.equal(result.message, 'stop the script')
  })

  it('runs one browser repair after a failed phase and does not start a third', async () => {
    const ready = setup()
    ready.spec.screens = ready.spec.screens.slice(0, 1)
    const source = firstScreenFile(ready)
    let repairCalls = 0
    let codingCalls = 0
    const box = harness(async (_messages, tools) => {
      const names = tools.map((tool) => tool.function.name)
      if (names.includes('browser_open')) {
        repairCalls += 1
        if (repairCalls === 1) return turn([call('browser_click', { selector: 'button.login' }, 'bad-click')])
        if (repairCalls === 2) return turn([call('report_phase', { summary: 'still wrong' }, 'repair-report')])
        return { content: '', toolCalls: [], failed: true, message: 'third phase' }
      }
      codingCalls += 1
      if (codingCalls === 1) return turn([call('write_file', { path: source, contents: 'export {}\n' }, 'write')])
      if (codingCalls === 2) return turn([call('measure_screen', { screenId: 'screen-login' }, 'measure')])
      return turn([call('report_phase', { summary: 'done' }, 'report')])
    }, (name, input) => {
      if (name === 'write_file') return { ok: true, text: `Wrote ${input.path}.` }
      if (name === 'browser' && input.action === 'measure') return { ok: true, text: WIDE }
      return null
    })
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(repairCalls, 2)
    assert.match(result.state.messages.find((message) => message.toolCallId === 'bad-click')?.content ?? '', /Rejected button\.login/)
    assert.match(box.events.map((event) => event.line).join('\n'), /Phase Login repair/)
    assert.equal(result.state.screenNotes.filter((note) => note.screenId === 'screen-login' && note.attempts === 2).length, 1)
    assert.equal(result.state.matched, false)
  })

  it('ends a phase on the 25th model call with a budget note', async () => {
    const ready = setup()
    const source = firstScreenFile(ready)
    let edits = 0
    const box = harness(async () => {
      edits += 1
      return turn([call('edit_file', { path: source, old_string: `before-${edits}`, new_string: `after-${edits}` }, `edit-${edits}`)])
    }, (name, input) => name === 'edit_file' ? { ok: true, text: `Wrote ${input.path}.` } : null)
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.match(result.state.leadMessages.map((message) => message.content).join('\n'), /The phase budget was spent/)
    assert.match(box.events.map((event) => event.line).join('\n'), /Phase Login coding/)
    assert.match(box.events.map((event) => event.line).join('\n'), /Phase Login repair/)
    assert.equal(result.state.screenNotes[0]?.attempts, 2)
  })

  it('starts the next screen after a phase spends more than the old token cap', async () => {
    const ready = setup()
    const login = ready.spec.screens[0]
    assert.ok(login)
    ready.spec.screens.push({ ...login, id: 'screen-dashboard', name: 'Dashboard', route: '/dashboard' })
    let dashboardWorkers = 0
    const box = harness(async (messages, tools) => {
      const names = tools.map((tool) => tool.function.name)
      if (names.includes('run_phase') && !names.includes('read_file')) {
        const matches = [...messages.map((message) => message.content).join('\n').matchAll(/Next screen: (\S+)/g)]
        const next = matches.at(-1)?.[1] ?? 'screen-login'
        return turn([call('run_phase', { screenId: next, brief: 'Implement the screen from the approved plan.' })])
      }
      const text = messages.map((message) => message.content).join('\n')
      if (text.includes('screen-dashboard')) dashboardWorkers += 1
      return turn([call('report_phase', { summary: 'done' })], { usage: { prompt: 300_000, completion: 1, cached: 0 } })
    }, undefined, emptyAgentState(), { autoLead: false })
    await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(dashboardWorkers > 0, true)
  })

describe('agent tool helpers', () => {
  it('preserves Vertex thought signatures when saved agent messages are restored', () => {
    const signature = 'vertex-thought-signature'
    const state = readAgentState({
      agentMessages: [{
        role: 'assistant', content: '',
        toolCalls: [{ id: 'vertex_call_1', name: 'read_file', arguments: { path: 'src/App.tsx' }, thoughtSignature: signature }]
      }]
    })
    assert.equal(state.messages[0]?.toolCalls?.[0]?.thoughtSignature, signature)
    const restored = readAgentState(JSON.parse(agentStateText(state)))
    assert.equal(restored.messages[0]?.toolCalls?.[0]?.thoughtSignature, signature)
  })

  it('pins design context when older tool turns are compacted', () => {
    const messages = bloatedHistory('z'.repeat(20_000))
    messages.splice(1, 0, { role: 'user', name: 'design_context', content: 'Exact Figma text and component mappings' })
    const compacted = compactMessages(messages)
    assert.equal(compacted.some((message) => message.name === 'design_context' && message.content === 'Exact Figma text and component mappings'), true)
    assert.equal(compacted.some((message) => message.content.includes('Earlier turns were compacted')), true)
  })

  it('nudges at eight identical calls and stops at sixteen', () => {
    const prints = Array.from({ length: 8 }, () => 'read_file?path=src/App.tsx')
    assert.equal(stationarityAction(prints), 'nudge')
    assert.equal(stationarityAction([...prints, ...prints]), 'stop')
  })

  it('drops old turns and leaves the latest tool-call arguments unchanged', () => {
    const messages: AgentMessage[] = []
    for (let index = 0; index < 8; index += 1) {
      messages.push({
        role: 'assistant',
        content: '',
        toolCalls: [
          { id: `e${index}`, name: 'edit_file', arguments: { path: `src/${index}.tsx`, old_string: 'before', new_string: 'after'.repeat(40) } },
          { id: `w${index}`, name: 'write_file', arguments: { path: `src/new-${index}.tsx`, contents: 'file'.repeat(40) } }
        ]
      })
    }
    const compacted = compactMessages(messages, 100)
    const latest = compacted.filter((message) => message.toolCalls?.length).at(-1)
    assert.equal(latest?.toolCalls?.[0]?.arguments.old_string, 'before')
    assert.equal(latest?.toolCalls?.[0]?.arguments.path, 'src/7.tsx')
    assert.match(latest?.toolCalls?.[1]?.arguments.contents ?? '', /^file/)
    assert.equal(compacted.some((message) => message.toolCalls?.some((toolCall) => toolCall.arguments.path === 'src/0.tsx')), false)
    assert.match(compacted.map((message) => message.content).join('\n'), /Earlier turns were compacted/)
  })

  it('replaces the prefix with a transcript summary above 85% of the window', () => {
    const body = 'q'.repeat(20_000)
    const compacted = compactMessages(bloatedHistory(body))
    const summary = compacted.find((message) => message.role === 'user')?.content ?? ''
    const calls = compacted.flatMap((message) => message.toolCalls ?? [])
    assert.match(summary, /Earlier turns were compacted/)
    assert.match(summary, /src\/0\.tsx/)
    assert.match(summary, /error TS1005/)
    assert.equal(calls.some((toolCall) => toolCall.arguments.path === 'src/0.tsx'), false)
    assert.equal(calls.find((toolCall) => toolCall.arguments.path === 'src/7.tsx')?.arguments.old_string, body)
    assert.equal(compacted[0]?.role, 'system')
  })

  it('keeps the latest build error in the compaction note', () => {
    const error = `src/App.tsx(94,1): error TS1005: ';' expected.\n${'x'.repeat(800)}`
    const messages: AgentMessage[] = Array.from({ length: 15 }, (_, index) => {
      const toolCall = call(index === 8 ? 'run_command' : 'read_file', {}, `history-${index}`)
      return [
        { role: 'assistant' as const, content: '', toolCalls: [toolCall] },
        { role: 'tool' as const, name: toolCall.name, toolCallId: toolCall.id, content: index === 8 ? error : (index < 8 ? 'y' : 'z').repeat(500) }
      ]
    }).flat()
    const compacted = compactMessages(messages, 100)
    const note = compacted.map((message) => message.content).join('\n')
    assert.match(note, /error TS1005/)
    assert.match(note, /Earlier turns were compacted/)
    const kept = compacted.filter((message) => message.role === 'tool').at(-1)
    assert.equal(kept?.content, 'z'.repeat(500))
  })

  it('does not invent saved files from declared paths during compaction', () => {
    const messages: AgentMessage[] = [{ role: 'user', content: 'Phase brief:\nFiles: src/components/screens/PortfolioScreen.tsx' }]
    for (let index = 0; index < 10; index += 1) {
      const toolCall = call('read_file', { path: `src/input-${index}.tsx` }, `read-${index}`)
      messages.push({ role: 'assistant', content: '', toolCalls: [toolCall] }, { role: 'tool', name: 'read_file', toolCallId: toolCall.id, content: 'export {}' })
    }
    const summary = compactMessages(messages, 1).find((message) => message.content.startsWith('Earlier turns were compacted.'))!.content
    assert.doesNotMatch(summary, /Files edited|PortfolioScreen/)
  })

  it('labels compacted write attempts as unconfirmed rather than saved changes', () => {
    const messages = bloatedHistory('x'.repeat(20_000))
    const summary = compactMessages(messages).find((message) => message.content.startsWith('Earlier turns were compacted.'))!.content
    assert.match(summary, /Write attempts \(not confirmed saves\)/)
    assert.match(summary, /src\/0.tsx/)
    assert.doesNotMatch(summary, /Files edited/)
  })
})

describe('runAgentHarness plan file', () => {
  it('resumes validation with its edit baseline and reruns task commands after a fix', async () => {
    const ready = setup()
    let turns = 0
    let checks = 0
    const saved = {
      ...emptyAgentState(), emptyBuild: true, activeScreen: 'validation', phaseKind: 'validate' as const,
      edits: 5, validationBaseline: 5,
      screenNotes: [{ screenId: 'session-check', status: 'pass' as const, note: 'Previously passed', attempts: 1 }],
      messages: [{ role: 'user' as const, name: 'design_context', content: 'The plan validation failed.' }]
    }
    const box = harness(async (messages) => {
      turns += 1
      assert.equal(messages.some((message) => message.content.includes('Implement todo ')), false)
      if (turns === 1) return turn([call('report_phase', { summary: 'No new fix yet' }, 'premature-report')])
      assert.match(messages.find((message) => message.toolCallId === 'premature-report')?.content ?? '', /Edit a file/)
      if (turns === 2) return turn([call('edit_file', { path: 'src/auth/session.ts', old_string: 'expired', new_string: 'valid' })])
      return turn([call('report_phase', { summary: 'Fixed' })])
    }, (name, input) => {
      if (name === 'shell' && input.args === 'test') checks += 1
      return null
    })
    const restored = readAgentState(JSON.parse(agentStateText(saved)))
    assert.equal(restored.validationBaseline, 5)
    const result = await runAgentHarness({ ...ready, cursorPlan: documentPlan(), state: restored, io: box.io })
    assert.equal(result.code, 0, result.message)
    assert.equal(turns, 3)
    assert.ok(checks > 0)
  })

  it('does not measure a cited screen when Validation only names build', async () => {
    const ready = setup()
    let measurements = 0
    const box = harness(async () => { throw new Error('Passed tasks must not replay') }, (name, input) => {
      if (name === 'browser' && input.action === 'measure') measurements += 1
      return null
    })
    const plan = loginTodoPlan().replace('- measure screen:screen-login', '- build')
    const result = await runAgentHarness({ ...ready, cursorPlan: plan, io: box.io, state: { ...emptyAgentState(), emptyBuild: true, matched: true, screenNotes: [{ screenId: 'login-ui', status: 'pass', note: 'Written', attempts: 1 }] } })
    assert.equal(result.code, 0, result.message)
    assert.equal(measurements, 0)
  })

  it('repairs a final screen regression without replaying completed TODO workers', async () => {
    const ready = setup()
    let measurements = 0
    const box = harness(async (messages) => {
      assert.equal(messages.some((message) => message.content.includes('Implement todo ')), false)
      return messages.some((message) => message.name === 'edit_file')
        ? turn([call('report_phase', { summary: 'Fixed integrated screen' })])
        : turn([call('edit_file', { path: 'src/auth/login.tsx', old_string: 'width: 200', new_string: 'width: 80' })])
    }, (name, input) => name === 'browser' && input.action === 'measure' ? { ok: true, text: ++measurements === 1 ? WIDE : MEASURED } : null)
    const result = await runAgentHarness({
      ...ready, cursorPlan: twoTodoPlan(), io: box.io,
      state: { ...emptyAgentState(), emptyBuild: true, matched: true, activeScreen: 'session-check', screenNotes: ['login-ui', 'session-check'].map((screenId) => ({ screenId, status: 'pass' as const, note: 'Previously passed', attempts: 1 })) }
    })
    assert.equal(result.code, 0, result.message)
    assert.equal(result.state.phaseKind, 'validate')
    assert.equal(result.state.todos['login-ui']?.stage, 'completed')
    assert.equal(measurements, 2)
  })

  it('implements ordered todos and repairs a failed Validation check in the fix worker', async () => {
    const ready = setup()
    const phases: string[] = []
    let checks = 0
    let sawFix = false
    const plan = `---
name: Session
overview: Implement and verify the session.
todos:
  - id: client
    content: Implement the session client
    status: pending
  - id: integration
    content: Connect the session client
    status: pending
  - id: final-check
    content: Verify the integrated session
    status: pending
---
## Decisions
Keep React.
## client
Files: src/auth/session.ts
Acceptance: Session expiry is preserved.
Check: npm test
## integration
Depends on: client
Files: src/App.tsx
Acceptance: The app uses the session client.
Check: npm run build
## final-check
Kind: verification
Depends on: integration
Files: src/session-check.ts
Acceptance: Session behavior passes across the application.
Check: npm test
Check: npm run build
## Tests
- Session integration passes.
## Validation
- build
- test
`
    const box = harness(async (messages) => {
      const implement = messages.find((message) => message.name === 'design_context' && message.content.includes('Implement todo '))
      if (!implement) {
        sawFix = true
        assert.match(messages.map((message) => message.content).join('\n'), /Missing expiry/)
        if (messages.some((message) => message.name === 'edit_file')) return turn([call('report_phase', { summary: 'fixed' })])
        return turn([call('edit_file', { path: 'src/auth/session.ts', old_string: 'export {}', new_string: 'export const session = true' })])
      }
      const id = implement.content.match(/Implement todo ([^.]+)\./)![1]!
      if (phases.at(-1) !== id) phases.push(id)
      if (messages.some((message) => message.name === 'write_file')) return turn([call('report_phase', { summary: `${id} written` })])
      const path = id === 'client' ? 'src/auth/session.ts' : id === 'integration' ? 'src/App.tsx' : 'src/session-check.ts'
      return turn([call('write_file', { path, contents: 'export {}' })])
    }, (name, input) => {
      if (name === 'shell' && input.args === 'test' && ++checks === 1) return { ok: false, text: 'Missing expiry behavior' }
      return null
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: plan, io: box.io, state: { ...emptyAgentState(), emptyBuild: true } })
    assert.equal(result.code, 0, result.message)
    assert.deepEqual(phases, ['client', 'integration', 'final-check'])
    assert.equal(sawFix, true)
    assert.equal(result.state.screenNotes.find((note) => note.screenId === 'client')?.attempts, 1)
    assert.ok((result.state.todos['final-check']?.edits ?? 0) > 0)
    assert.equal(Object.values(result.state.todos).every((todo) => todo.stage === 'completed'), true)
    assert.equal(checks, 2)
  })

  it('does not resume a later-task transcript ahead of the first unfinished todo', async () => {
    const ready = setup()
    let prompt = ''
    const box = harness(async (messages) => { prompt = messages.map((message) => message.content).join('\n'); return { content: '', toolCalls: [], failed: true, message: 'stop' } })
    await runAgentHarness({ ...ready, cursorPlan: twoTodoPlan(), io: box.io, state: { ...emptyAgentState(), emptyBuild: true, activeScreen: 'session-check', messages: [{ role: 'user', content: 'LATER_TASK_TRANSCRIPT' }] } })
    assert.match(prompt, /Implement todo login-ui/)
    assert.doesNotMatch(prompt, /LATER_TASK_TRANSCRIPT/)
  })

  it('rejects forward dependencies and does not gate a todo on its Check line', async () => {
    assert.match(cursorPlanError(twoTodoPlan().replace('## Login screen', '## Login screen\nDepends on: session-check')) ?? '', /not an earlier TODO/)
    const ready = setup()
    const box = harness(async (messages) => messages.some((message) => message.name === 'write_file')
      ? turn([call('report_phase', { summary: 'done' })])
      : turn([call('write_file', { path: 'src/auth/session.ts', contents: 'export {}' })]))
    const result = await runAgentHarness({ ...ready, cursorPlan: documentPlan().replace('Check: npm test', 'Check: curl example.com'), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.code, 0, result.message)
    assert.doesNotMatch(result.message, /Unsupported check/)
    assert.ok(result.state.edits > 0)
  })

  it('rechecks completed work on Retry without replaying its worker', async () => {
    const ready = setup()
    const first = harness(async (messages) => messages.some((message) => message.name === 'write_file') ? turn([call('report_phase', { summary: 'done' })]) : turn([call('write_file', { path: 'src/auth/session.ts', contents: 'export {}' })]))
    const completed = await runAgentHarness({ ...ready, cursorPlan: documentPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: first.io })
    assert.equal(completed.code, 0)
    const retry = harness(async (messages) => {
      assert.equal(messages.some((message) => message.content.includes('Implement todo ')), false)
      assert.match(messages.map((message) => message.content).join('\n'), /Behavior regressed/)
      return { content: '', toolCalls: [], failed: true, message: 'stop in fix worker' }
    }, (name, input) => name === 'shell' && input.args === 'test' ? { ok: false, text: 'Behavior regressed after an external edit' } : null)
    const result = await runAgentHarness({ ...ready, cursorPlan: documentPlan(), state: readAgentState(JSON.parse(agentStateText(completed.state))), io: retry.io })
    assert.equal(result.code, 1)
    assert.equal(result.message, 'stop in fix worker')
    assert.equal(result.state.todos['session-check']?.stage, 'completed')
    assert.equal(result.state.phaseKind, 'validate')
    assert.equal(retry.calls, 1)
    assert.equal(result.state.matched, false)
  })

  it('rejects edits before context preparation and delivers custom Markdown before implementation', async () => {
    const ready = setup()
    const source = '# Session rules\nKeep the exact session expiry behavior.'
    const writes: string[] = []
    let sawContext = false
    const box = harness(async (messages) => {
      const results = messages.filter((message) => message.role === 'tool')
      if (!results.some((message) => message.toolCallId === 'premature')) return turn([call('write_file', { path: 'src/auth/session.ts', contents: 'wrong' }, 'premature')])
      assert.match(results.find((message) => message.toolCallId === 'premature')!.content, /before editing/)
      if (!results.some((message) => message.name === 'prepare_task')) return turn([call('prepare_task', { documents: 'custom/session.md' }, 'request-context')])
      if (!messages.some((message) => message.content.includes('Task context prepared.'))) {
        sawContext = messages.some((message) => message.name === 'design_context' && message.content.includes(source))
        return turn([call('prepare_task', { documents: 'custom/session.md', summary: 'Preserve session expiry, implement the session, and run npm test.' }, 'understood')])
      }
      if (!results.some((message) => message.toolCallId === 'valid-write')) return turn([call('write_file', { path: 'src/auth/session.ts', contents: 'export {}' }, 'valid-write')])
      return turn([call('report_phase', { summary: 'done' })])
    }, (name, input) => {
      if (name === 'glob_files' && input.format === 'page') return { ok: true, text: JSON.stringify({ files: ['custom/session.md'], next: null }) }
      if (name === 'read_file' && input.format === 'page') return { ok: true, text: JSON.stringify({ path: input.path, content: source, offset: 0, total: source.length, next: null }) }
      if (name === 'write_file') writes.push(input.contents!)
      return null
    }, emptyAgentState(), { autoContext: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: documentPlan(), io: box.io, state: { ...emptyAgentState(), emptyBuild: true } })
    assert.equal(result.code, 0, result.message)
    assert.equal(sawContext, true)
    assert.deepEqual(writes, ['export {}'])
    assert.deepEqual(result.state.todos['session-check']?.context?.documents, ['custom/session.md'])
  })

  it('blocks a todo without claiming delivery when PROJECT_SPEC.md exceeds the read deadline', async () => {
    const ready = setup()
    let reads = 0
    let sawStop = false
    const box = harness(async (messages) => {
      sawStop = messages.some((message) => message.content.includes('passed 180 seconds'))
      if (messages.some((message) => message.name === 'write_file')) return turn([call('report_phase', { summary: 'done' })])
      return turn([call('write_file', { path: 'src/auth/session.ts', contents: 'export {}' })])
    }, (name, input) => {
      if (name === 'glob_files' && input.format === 'page') return { ok: true, text: JSON.stringify({ files: ['docs/PROJECT_SPEC.md'], next: null }) }
      if (name === 'read_file' && input.path === 'docs/PROJECT_SPEC.md') {
        reads += 1
        return { ok: false, code: 'timeout', text: 'docs/PROJECT_SPEC.md: tool result deadline expired.' }
      }
      return null
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: documentPlan(), io: box.io, state: { ...emptyAgentState(), emptyBuild: true } })
    assert.equal(result.code, 1, result.message)
    assert.equal(reads, 1)
    assert.equal(sawStop, false)
    assert.equal(result.state.todos['session-check']?.context?.ready, false)
    assert.deepEqual(result.state.todos['session-check']?.context?.documents, [])
    assert.equal(result.state.todos['session-check']?.context?.receipts?.['docs/PROJECT_SPEC.md']?.status, 'failed')
    assert.equal(result.state.todos['session-check']?.edits, 0)
    assert.match(result.message, /Required context was not delivered/)
  })

  it('delivers only the first page of PROJECT_SPEC.md during prepare_task', async () => {
    const ready = setup()
    const offsets: string[] = []
    let sawRemainder = false
    const box = harness(async (messages) => {
      sawRemainder = messages.some((message) => message.content.includes('remainder is still on disk'))
      if (messages.some((message) => message.name === 'write_file')) return turn([call('report_phase', { summary: 'done' })])
      return turn([call('write_file', { path: 'src/auth/session.ts', contents: 'export {}' })])
    }, (name, input) => {
      if (name === 'glob_files' && input.format === 'page') return { ok: true, text: JSON.stringify({ files: ['docs/PROJECT_SPEC.md'], next: null }) }
      if (name === 'read_file' && input.path === 'docs/PROJECT_SPEC.md') {
        offsets.push(input.offset ?? '')
        return { ok: true, text: JSON.stringify({ path: input.path, offset: Number(input.offset || 0), content: 'Spec page', total: 20, next: 9 }) }
      }
      return null
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: documentPlan(), io: box.io, state: { ...emptyAgentState(), emptyBuild: true } })
    assert.equal(result.code, 0, result.message)
    assert.deepEqual(offsets, ['0'])
    assert.equal(sawRemainder, true)
    assert.equal(result.state.todos['session-check']?.context?.receipts?.['docs/PROJECT_SPEC.md']?.status, 'received-excerpt')
  })

  it('admits required documents against the shared serialized context limit', async () => {
    const ready = setup()
    const source = 'x'.repeat(62_000)
    let turns = 0
    const box = harness(async (messages) => {
      turns += 1
      if (turns === 1) return turn([call('prepare_task', { documents: '' })])
      if (turns === 2) return turn([call('prepare_task', { summary: 'Implement and validate the session file.' })])
      if (messages.some((message) => message.name === 'write_file')) return turn([call('report_phase', { summary: 'done' })])
      return turn([call('write_file', { path: 'src/auth/session.ts', contents: 'export {}' })])
    }, (name, input) => {
      if (name === 'glob_files' && input.format === 'page') return { ok: true, text: JSON.stringify({ files: ['docs/PROJECT_SPEC.md'], next: null }) }
      if (name === 'read_file' && input.path === 'docs/PROJECT_SPEC.md') return { ok: true, text: JSON.stringify({ path: input.path, offset: 0, content: source, total: source.length, next: null }) }
      return null
    }, emptyAgentState(), { autoContext: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: documentPlan(), io: box.io, state: { ...emptyAgentState(), emptyBuild: true } })
    assert.equal(result.code, 0, result.message)
    assert.equal(result.state.todos['session-check']?.context?.ready, true)
    assert.equal(result.state.todos['session-check']?.context?.receipts?.['docs/PROJECT_SPEC.md']?.status, 'received-complete')
  })

  it('allows an approach after genuinely new documents arrive late in preparation', async () => {
    const ready = setup()
    let turns = 0
    const box = harness(async () => {
      turns += 1
      if (turns === 1) return turn([call('prepare_task', { documents: '' })])
      if (turns === 2) return turn([call('read_file', { path: 'src/auth/session.ts' })])
      if (turns === 3) return turn([call('prepare_task', { documents: 'custom/extra.md' })])
      if (turns === 4) return turn([call('prepare_task', { summary: 'Implement session expiry and validate the session file.' })])
      if (turns === 5) return turn([call('write_file', { path: 'src/auth/session.ts', contents: 'export {}' })])
      return turn([call('report_phase', { summary: 'done' })])
    }, (name, input) => name === 'glob_files' && input.format === 'page'
      ? { ok: true, text: JSON.stringify({ files: ['docs/PROJECT_SPEC.md', 'custom/extra.md'], next: null }) }
      : null, emptyAgentState(), { autoContext: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: documentPlan(), io: box.io, state: { ...emptyAgentState(), emptyBuild: true } })
    assert.equal(result.code, 0, result.message)
    assert.equal(result.state.todos['session-check']?.edits, 1)
    assert.equal(result.state.todos['session-check']?.context?.ready, true)
  })

  it('reserves the final approach turn for preparation before generating a versioned TODO', async () => {
    const ready = setup()
    let turns = 0
    const box = harness(async (messages, tools) => {
      const context = messages.find((message) => message.name === 'design_context')?.content ?? ''
      if (context.includes('Implement todo login-api.')) return turn([call('report_phase', { outcome: 'blocked', reason: 'Stopped at the next TODO.' })])
      turns += 1
      if (turns === 1) return turn([call('prepare_task', { documents: '' })])
      if (turns === 2) {
        assert.equal(tools.some((tool) => tool.function.name === 'get_screen'), true)
        return turn([call('read_file', { path: 'src/auth/LoginForm.tsx' })])
      }
      if (turns === 3) {
        assert.deepEqual(tools.map((tool) => tool.function.name).sort(), ['prepare_task', 'report_phase'])
        return turn([call('prepare_task', { summary: 'Implement LoginForm and cover its approved cases during final application validation.' })])
      }
      if (turns === 4) return turn([call('write_file', { path: 'src/auth/LoginForm.tsx', contents: 'export const LoginForm = () => null' })])
      return turn([call('report_phase', { summary: 'Implemented the form.' })])
    }, (name, input) => name === 'glob_files' && input.format === 'page'
      ? { ok: true, text: JSON.stringify({ files: ['README.md'], next: null }) }
      : null, emptyAgentState(), { autoContext: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: versionedBehaviorPlan(), io: box.io, state: { ...emptyAgentState(), emptyBuild: true } })
    assert.match(result.message, /Stopped at the next TODO/)
    assert.equal(result.state.todos['login-form']?.stage, 'completed')
    assert.equal(result.state.todos['login-form']?.context?.ready, true)
    assert.equal(result.state.todos['login-form']?.edits, 1)
    assert.equal(result.state.todos['login-form']?.context?.preparationTurns, 3)
    assert.equal(result.state.todos['login-form']?.context?.approachTurns, 2)
  })

  for (const action of ['exploration', 'acknowledge-batch', 'new-documents', 'duplicate-documents', 'blocked', 'false-completion', 'text']) it(`enforces the final v2 approach turn: ${action}`, async () => {
    const ready = setup()
    let turns = 0
    let sourceReads = 0
    let screenReads = 0
    let writes = 0
    const box = harness(async (messages, tools) => {
      if (messages.find((message) => message.name === 'design_context')?.content.includes('Implement todo login-api.')) return turn([call('report_phase', { outcome: 'blocked', reason: 'Stopped at the next TODO.' })])
      turns += 1
      if (turns === 1) return turn([call('prepare_task', { documents: '' })])
      if (turns === 2) return turn([call('read_file', { path: 'src/auth/LoginForm.tsx' })])
      if (turns === 3) {
        assert.deepEqual(tools.map((tool) => tool.function.name).sort(), ['prepare_task', 'report_phase'])
        if (action === 'blocked') return turn([call('report_phase', { outcome: 'blocked', reason: 'Required contract is missing.' })])
        if (action === 'false-completion') return turn([call('report_phase', { summary: 'done' }, 'forged-report')])
        if (action === 'text') return turn([], { content: 'I will implement the form.' })
        if (action === 'duplicate-documents') return turn([call('prepare_task', { documents: '' })])
        const exploration = [call('get_screen', { screenId: 'screen-login' }, 'forged-screen'), call('read_file', { path: 'src/auth/LoginForm.tsx', start: '2', end: '2' }, 'forged-read'), call('write_file', { path: 'src/auth/LoginForm.tsx', contents: 'wrong' }, 'forged-write')]
        if (action === 'exploration') return turn(exploration)
        const prepare = call('prepare_task', action === 'new-documents' ? { documents: 'custom/extra.md' } : { summary: 'Implement LoginForm and defer all application validation.' }, 'approach')
        return turn([prepare, ...exploration, call('prepare_task', { summary: 'Do not accept unread guidance.' }, 'same-turn-ack')])
      }
      if (action === 'new-documents' && turns === 4) {
        assert.match(messages.find((message) => message.toolCallId === 'same-turn-ack')!.content, /next model turn/)
        return turn([call('prepare_task', { summary: 'Follow the additional guidance and implement LoginForm before final application validation.' })])
      }
      assert.match(messages.find((message) => message.toolCallId === 'forged-write')!.content, /Final approach turn/)
      if (writes === 0) return turn([call('write_file', { path: 'src/auth/LoginForm.tsx', contents: 'export const LoginForm = () => null' })])
      return turn([call('report_phase', { summary: 'Implemented the form.' })])
    }, (name, input) => {
      if (name === 'glob_files' && input.format === 'page') return { ok: true, text: JSON.stringify({ files: ['README.md', 'custom/extra.md'], next: null }) }
      if (name === 'read_file' && input.path === 'src/auth/LoginForm.tsx') sourceReads += 1
      if (name === 'get_screen') screenReads += 1
      if (name === 'write_file') writes += 1
      return null
    }, emptyAgentState(), { autoContext: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: versionedBehaviorPlan(), io: box.io, state: { ...emptyAgentState(), emptyBuild: true } })
    assert.equal(screenReads, 0)
    const recovered = action === 'acknowledge-batch' || action === 'new-documents'
    if (recovered) {
      assert.match(result.message, /Stopped at the next TODO/)
      assert.equal(result.state.todos['login-form']?.stage, 'completed')
      assert.equal(writes, 1)
      assert.equal(result.state.todos['login-form']?.context?.preparationTurns, action === 'new-documents' ? 4 : 3)
    } else {
      assert.match(result.message, action === 'blocked' ? /Required contract is missing/ : /3\/6 preparation turns, 2\/2 approach turns/)
      assert.equal(turns, 3)
      assert.equal(sourceReads, 1)
      assert.equal(writes, 0)
      assert.equal(result.state.taskProgress?.turns, 0)
      assert.equal(result.state.taskProgress?.reads, 0)
    }
  })

  it('recovers a serialized v2 preparation block on Retry without replaying two completed TODOs', async () => {
    const ready = setup()
    const plan = sequentialArchitecturePlan()
    const state: AgentState = {
      ...emptyAgentState(), emptyBuild: true, elapsedMs: 1234,
      usage: { prompt: 9876, completion: 54, cached: 100 },
      screenNotes: ['login-form', 'login-api'].map((screenId) => ({ screenId, status: 'pass', note: 'Previously generated.', attempts: 1 })),
      todos: Object.fromEntries(['login-form', 'login-api'].map((id) => [id, { stage: 'completed', edits: 1, checks: [], role: 'file' }]))
    }
    let attempts = 0
    const first = harness(async () => {
      attempts += 1
      if (attempts === 1) return turn([call('prepare_task', { documents: '' }, 'previous-delivery')])
      return turn([call(attempts === 2 ? 'read_file' : 'get_screen', attempts === 2 ? { path: 'docs/planning/implementation-plan.md' } : { screenId: 'screen-login' })])
    }, undefined, emptyAgentState(), { autoContext: false })
    const failed = await runAgentHarness({ ...ready, cursorPlan: plan, io: first.io, state, now: () => 5000 })
    assert.match(failed.message, /3\/6 preparation turns, 2\/2 approach turns/)
    assert.equal(failed.state.taskProgress?.turns, 0)
    const saved = readAgentState(JSON.parse(agentStateText(failed.state)))
    let turns = 0
    let validations = 0
    const retry = harness(async (messages, tools) => {
      assert.match(messages.find((message) => message.name === 'design_context')!.content, /Implement todo app-shell\./)
      assert.equal(messages.some((message) => message.toolCallId === 'previous-delivery'), false)
      turns += 1
      if (turns === 1) return turn([call('prepare_task', { documents: '' })])
      if (turns === 2) return turn([call('read_file', { path: 'src/App.tsx' })])
      if (turns === 3) {
        assert.deepEqual(tools.map((tool) => tool.function.name).sort(), ['prepare_task', 'report_phase'])
        return turn([call('prepare_task', { summary: 'Mount the completed LoginForm and cover routing in final application validation.' })])
      }
      if (turns === 4) return turn([call('write_file', { path: 'src/App.tsx', contents: 'export const App = () => null' })])
      return turn([call('report_phase', { outcome: 'blocked', reason: 'Paused after recovered shell save.' })])
    }, (name, input) => { if (['shell', 'diagnostics'].includes(name) || (name === 'browser' && input.action !== 'stop')) validations += 1; return null }, emptyAgentState(), { autoContext: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: plan, io: retry.io, state: saved, now: () => 5000 })
    assert.match(result.message, /Paused after recovered shell save/)
    for (const id of ['login-form', 'login-api']) {
      assert.equal(result.state.todos[id]?.stage, 'completed')
      assert.equal(result.state.todos[id]?.edits, 1)
    }
    assert.equal(result.state.todos['app-shell']?.context?.ready, true)
    assert.equal(result.state.todos['app-shell']?.edits, 1)
    assert.equal(result.state.elapsedMs, 1234)
    assert.deepEqual(result.state.usage, { prompt: 9876, completion: 54, cached: 100 })
    assert.equal(validations, 0)
  })

  it('gives one approach reminder then blocks a model that keeps browsing delivered context', async () => {
    const ready = setup()
    let turns = 0
    let reminded = false
    const box = harness(async (messages) => {
      turns += 1
      reminded ||= messages.some((message) => message.content.includes('Call prepare_task now with your implementation approach'))
      return turns === 1 ? turn([call('prepare_task', { documents: '' })]) : turn([call('read_file', { path: `src/context-${turns}.ts` })])
    }, (name, input) => name === 'glob_files' && input.format === 'page' ? { ok: true, text: JSON.stringify({ files: ['docs/PROJECT_SPEC.md'], next: null }) } : null, emptyAgentState(), { autoContext: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: documentPlan(), io: box.io, state: { ...emptyAgentState(), emptyBuild: true } })
    assert.equal(result.code, 1)
    assert.equal(turns, 3)
    assert.equal(reminded, true)
    assert.match(result.message, /context preparation did not complete/)
    assert.equal(result.state.todos['session-check']?.edits, 0)
    assert.equal(result.state.todos['session-check']?.context?.approachTurns, 2)
    assert.equal(readAgentState(JSON.parse(agentStateText(result.state))).todos['session-check']?.context?.approachTurns, 2)
  })

  it('does not acknowledge newly delivered documents and write in the same model response', async () => {
    const ready = setup()
    let turns = 0
    const writes: string[] = []
    const box = harness(async (messages) => {
      turns += 1
      if (turns === 1) return turn([
        call('prepare_task', { documents: '' }, 'deliver'),
        call('prepare_task', { summary: 'An unread approach.' }, 'too-early'),
        call('write_file', { path: 'src/auth/session.ts', contents: 'wrong' }, 'premature-write')
      ])
      if (turns === 2) {
        assert.match(messages.find((message) => message.toolCallId === 'too-early')!.content, /next model turn/)
        return turn([call('prepare_task', { summary: 'Implement session expiry and validate the session file.' })])
      }
      if (turns === 3) return turn([call('write_file', { path: './src/auth/session.ts', contents: 'export {}' })])
      return turn([call('report_phase', { summary: 'done' })])
    }, (name, input) => {
      if (name === 'glob_files' && input.format === 'page') return { ok: true, text: JSON.stringify({ files: ['docs/PROJECT_SPEC.md'], next: null }) }
      if (name === 'write_file') writes.push(input.path!)
      return null
    }, emptyAgentState(), { autoContext: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: documentPlan(), io: box.io, state: { ...emptyAgentState(), emptyBuild: true } })
    assert.equal(result.code, 0, result.message)
    assert.deepEqual(writes, ['src/auth/session.ts'])
    assert.equal(result.state.todos['session-check']?.edits, 1)
    assert.equal(box.events.some((event) => event.line?.includes('approach accepted, edits unlocked')), true)
  })

  it('fully delivers an explicitly selected baseline document before approach, owned edit and checks', async () => {
    const ready = setup()
    let turns = 0
    const offsets: string[] = []
    const content = 'Spec page followed by implementation requirements.'
    const box = harness(async () => {
      turns += 1
      if (turns === 1) return turn([call('prepare_task', { documents: 'docs/PROJECT_SPEC.md' })])
      if (turns === 2) return turn([call('prepare_task', { summary: 'Implement the session file and validate with npm test.' })])
      if (turns === 3) return turn([call('write_file', { path: 'src/auth/session.ts', contents: 'export {}' })])
      return turn([call('report_phase', { summary: 'done' })])
    }, (name, input) => {
      if (name === 'glob_files' && input.format === 'page') return { ok: true, text: JSON.stringify({ files: ['docs/PROJECT_SPEC.md'], next: null }) }
      if (name === 'read_file' && input.path === 'docs/PROJECT_SPEC.md') {
        offsets.push(input.offset!)
        const offset = Number(input.offset)
        return { ok: true, text: JSON.stringify({ path: input.path, offset, content: offset === 0 ? content.slice(0, 9) : content.slice(9), total: content.length, next: offset === 0 ? 9 : null }) }
      }
      return null
    }, emptyAgentState(), { autoContext: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: documentPlan(), io: box.io, state: { ...emptyAgentState(), emptyBuild: true } })
    assert.equal(result.code, 0, result.message)
    assert.deepEqual(offsets, ['0', '9'])
    assert.equal(result.state.todos['session-check']?.context?.receipts?.['docs/PROJECT_SPEC.md']?.status, 'received-complete')
    assert.equal(result.state.todos['session-check']?.context?.receipts?.['docs/PROJECT_SPEC.md']?.content, content)
    assert.equal(result.state.todos['session-check']?.edits, 1)
    assert.equal(result.state.todos['session-check']?.checks.every((check) => check.ok), true)
  })

  it('does not unlock edits for an explicit document with a missing continuation', async () => {
    const ready = setup()
    let reads = 0
    const box = harness(async () => turn([call('prepare_task', { documents: 'docs/PROJECT_SPEC.md', summary: 'Implement and test.' })]), (name, input) => {
      if (name === 'glob_files' && input.format === 'page') return { ok: true, text: JSON.stringify({ files: ['docs/PROJECT_SPEC.md'], next: null }) }
      if (name === 'read_file' && input.path === 'docs/PROJECT_SPEC.md') {
        reads += 1
        return reads === 1 ? { ok: true, text: JSON.stringify({ path: input.path, offset: 0, content: 'Spec page', total: 20, next: 9 }) } : { ok: false, code: 'timeout', text: 'Missing continuation result' }
      }
      return null
    }, emptyAgentState(), { autoContext: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: documentPlan(), io: box.io, state: { ...emptyAgentState(), emptyBuild: true } })
    assert.equal(result.code, 1)
    assert.equal(reads, 2)
    assert.deepEqual(result.state.todos['session-check']?.context?.documents, [])
    assert.equal(result.state.todos['session-check']?.context?.receipts?.['docs/PROJECT_SPEC.md']?.content, 'Spec page')
    assert.equal(result.state.todos['session-check']?.context?.ready, false)
    assert.equal(result.state.todos['session-check']?.edits, 0)
  })

  it('bounds a stalled local context read with the local rather than model deadline', async () => {
    const ready = setup()
    const box = harness(async () => turn([call('prepare_task', { documents: '' })]), (name, input) => name === 'glob_files' && input.format === 'page' ? { ok: true, text: JSON.stringify({ files: ['docs/PROJECT_SPEC.md'], next: null }) } : null, emptyAgentState(), { autoContext: false })
    const original = box.io.call
    box.io.call = (name, input) => name === 'read_file' && input.path === 'docs/PROJECT_SPEC.md' ? new Promise(() => {}) : original(name, input)
    const result = await runAgentHarness({ ...ready, cursorPlan: documentPlan(), io: box.io, state: { ...emptyAgentState(), emptyBuild: true }, limits: { localToolMs: 5, deadlineMs: 1000 } })
    assert.equal(result.code, 1)
    assert.match(result.message, /tool result deadline expired/)
    assert.equal(box.events.some((event) => event.kind === 'status' && event.label?.includes('Waiting for read_file') && (event as { limitMs?: number }).limitMs === 5), true)
    assert.deepEqual(result.state.todos['session-check']?.context?.documents, [])
  })

  it('still requires an owned edit when a todo is marked Kind verification', async () => {
    const ready = setup()
    const commands: string[] = []
    const box = harness(async (messages) => {
      if (messages.some((message) => message.name === 'write_file')) return turn([call('report_phase', { summary: 'written' })])
      if (messages.some((message) => message.content.includes(NO_EDIT_TEXT))) return turn([call('write_file', { path: 'src/auth/session.ts', contents: 'export {}' })])
      return turn([call('report_phase', { summary: 'verify' })])
    }, (name, input) => {
      if (name !== 'shell') return null
      const args = (input.args ?? '').split('\n').filter(Boolean)
      const denied = reviewShell(input.role as 'model' | 'session', input.command!, args, ready.config)
      commands.push([input.command, ...args].join(' '))
      return denied ? { ok: false, text: denied } : { ok: true, text: 'Passed real policy' }
    })
    const plan = documentPlan().replace('## Session check', '## Session check\nKind: verification')
    const result = await runAgentHarness({ ...ready, cursorPlan: plan, io: box.io, state: { ...emptyAgentState(), emptyBuild: true } })
    assert.equal(result.code, 0, result.message)
    assert.ok(commands.includes('npm test'))
    assert.equal(result.state.todos['session-check']?.edits, 1)
    assert.equal(result.state.todos['session-check']?.stage, 'completed')
    assert.equal(result.state.messages.length, 0)
    assert.deepEqual(readAgentState(JSON.parse(agentStateText(result.state))).todos, result.state.todos)
  })

  it('does not let earlier edits satisfy a later code task', async () => {
    const ready = setup()
    const box = harness(async (messages) => messages.some((message) => message.content.includes(NO_EDIT_TEXT))
      ? { content: '', toolCalls: [], failed: true, message: 'No task-local implementation' }
      : turn([call('report_phase', { summary: 'done' })]))
    const result = await runAgentHarness({
      ...ready, cursorPlan: twoTodoPlan(), io: box.io,
      state: { ...emptyAgentState(), emptyBuild: true, edits: 5, screenEdits: 5, screenNotes: [{ screenId: 'login-ui', status: 'pass', note: 'done', attempts: 1 }] }
    })
    assert.equal(result.code, 1)
    assert.notEqual(result.state.todos['session-check']?.stage, 'completed')
    assert.equal(result.state.screenNotes.some((note) => note.screenId === 'session-check' && note.status === 'pass'), false)
  })

  it('does not gate a screen todo on Check lines for test or measure', async () => {
    const ready = setup()
    let tests = 0
    const box = harness(async (messages) => {
      if (!messages.some((message) => message.name === 'write_file' || message.name === 'edit_file')) return turn([call('write_file', { path: 'src/auth/login.tsx', contents: 'export {}' })])
      return turn([call('report_phase', { summary: 'done' })])
    }, (name, input) => {
      if (name === 'shell' && input.args === 'test') {
        tests += 1
        return { ok: false, text: 'Session behavior test failed' }
      }
      return null
    })
    const plan = loginTodoPlan().replace('Check: measure screen:screen-login', 'Check: measure screen:screen-login\nCheck: npm test')
    const result = await runAgentHarness({ ...ready, cursorPlan: plan, io: box.io, state: { ...emptyAgentState(), emptyBuild: true } })
    assert.equal(result.code, 0, result.message)
    assert.equal(result.state.matched, true)
    assert.equal(tests, 0)
    assert.equal(result.state.todos['login-ui']?.checks.some((check) => check.check === 'npm test'), false)
    assert.equal(result.state.messages.some((message) => message.name === 'measure_screen'), false)
  })

  it('blocks an exhausted first todo without starting later todos or reporting success', async () => {
    const ready = setup()
    const box = harness(async () => ({ content: '', toolCalls: [], failed: true, message: 'must not run' }))
    const result = await runAgentHarness({
      ...ready, cursorPlan: twoTodoPlan(), io: box.io,
      state: { ...emptyAgentState(), emptyBuild: true, screenNotes: [{ screenId: 'login-ui', status: 'fail', note: 'Validation failed twice', attempts: 2 }] }
    })
    assert.equal(result.code, 1)
    assert.equal(result.state.blocked?.taskId, 'login-ui')
    assert.match(result.message, /implementation and repair/)
    assert.equal(box.calls, 0)
    assert.equal(result.state.matched, false)
  })

  it('rebuilds obsolete active-task context on Retry without losing completed work', async () => {
    const ready = setup()
    let sent = ''
    let tools: string[] = []
    const box = harness(async (messages, available) => {
      sent = messages.map((message) => message.content).join('\n')
      tools = available.map((tool) => tool.function.name)
      return { content: '', toolCalls: [], failed: true, message: 'Script ended' }
    })
    const saved = {
      ...emptyAgentState(), emptyBuild: true, activeScreen: 'session-check', iteration: 5,
      edits: 7, screenEdits: 6, createdFiles: ['src/auth/login.tsx', 'src/auth/session.ts'],
      scaffoldSteps: ready.graph.tasks.filter((task) => task.kind === 'scaffold').map((task) => task.id),
      screenNotes: [{ screenId: 'login-ui', status: 'pass' as const, note: 'Measured and checked', attempts: 1 }],
      messages: [{ role: 'system' as const, content: 'obsolete-context' }, { role: 'user' as const, content: '## Overview\nSELF_STATE_HISTORY' }],
      phaseElapsedMs: 25, elapsedMs: 80, phaseRetries: 1
    }
    const result = await runAgentHarness({ ...ready, cursorPlan: twoTodoPlan(), state: readAgentState(JSON.parse(agentStateText(saved))), io: box.io })
    assert.match(sent, /Approved task: Cover the login test/)
    assert.match(sent, /Files: src\/auth\/session.ts/)
    assert.equal(sent.includes('SELF_STATE_HISTORY'), false)
    assert.equal(sent.includes('obsolete-context'), false)
    assert.equal(tools.includes('measure_screen'), false)
    assert.equal(result.state.edits, 7)
    assert.deepEqual(result.state.createdFiles, saved.createdFiles)
    assert.deepEqual(result.state.scaffoldSteps, saved.scaffoldSteps)
    assert.equal(result.state.screenNotes[0].screenId, 'login-ui')
    assert.equal(result.state.screenNotes[0].status, 'pass')
    assert.equal(result.state.phaseRetries, 1)
    assert.equal(result.state.phaseElapsedMs! >= 25, true)
    assert.equal(box.calls, 1)
  })
  it('maps nested Portfolio tasks instead of Overview and preserves multiline YAML', () => {
    const plan = `---
name: Portfolio
overview: Ship portfolio.
todos:
  - id: setup-api-client
    content: >-
      Set up the API client
      and implement all endpoints.
    status: pending
  - id: implement-portfolio-screen
    content: Build portfolio.
    status: pending
---
# Portfolio
## Overview
General introduction.
## Decisions
Use React.
## Proposed Changes
### 1. API Client Setup
Edit src/lib/api/client.ts. Use the recorded base URL.
Check: npm run build
### 2. Portfolio Screen
Edit src/App.tsx for screen:portfolio.
## Validation

- build

## Tests
- Verify the UI.
`
    const todos = readCursorPlan(plan)
    assert.ok(todos)
    assert.match(todos[0]!.section, /API Client Setup/)
    assert.doesNotMatch(todos[0]!.section, /General introduction|Portfolio Screen/)
    assert.equal(todos[0]!.content, 'Set up the API client and implement all endpoints.')
    assert.equal(todos[0]!.check, 'npm run build')
    assert.equal(todos.length, 2)
    assert.equal(cursorPlanError(plan), null)
    assert.equal(todos[1]!.screenId, 'portfolio')
    const canonical = plan.replace('### 1. API Client Setup', '### implement-portfolio-screen').replace('### 2. Portfolio Screen', '### setup-api-client')
    assert.match(readCursorPlan(canonical)![0]!.section, /src\/App.tsx/)
    assert.match(cursorPlanError(plan.replace('### 2. Portfolio Screen', '### 1. API Client Setup')) ?? '', /unique/)
  })

  it('starts the first todo directly with its approved instructions', async () => {
    const ready = setup()
    let instruction = ''
    const box = harness(async (messages) => {
      if (!instruction) instruction = messages.map((message) => message.content).join('\n')
      return { content: '', toolCalls: [], failed: true, message: 'stop' }
    }, undefined, emptyAgentState(), { autoLead: false })
    await runAgentHarness({ ...ready, cursorPlan: twoTodoPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.match(instruction, /Implement todo login-ui/)
    assert.match(instruction, /Approved task:/)
    assert.doesNotMatch(instruction, /Implement todo session-check|Next screen:/)
  })

  it('ends a screen todo without measuring, then starts the next todo', async () => {
    const ready = setup()
    let brief = ''
    let workerTools: string[] = []
      const box = harness(async (messages, tools) => {
      const names = tools.map((tool) => tool.function.name)
      const text = messages.map((message) => message.content).join('\n')
      if (text.includes('Implement todo session-check.')) return { content: '', toolCalls: [], failed: true, message: 'second todo' }
      if (names.includes('run_phase')) {
        const next = [...text.matchAll(/Next todo: (\S+)/g)].at(-1)?.[1] ?? ''
        if (next !== 'login-ui') return { content: '', toolCalls: [], failed: true, message: 'second todo' }
        return turn([call('run_phase', { screenId: next, brief: 'ignored' })])
      }
      if (!brief) {
        brief = text
        workerTools = names
      }
      const wrote = messages.some((message) => message.role === 'tool' && message.name === 'write_file')
      if (!wrote) return turn([call('write_file', { path: 'src/auth/login.tsx', contents: 'export {}\n' }, 'write-login')])
      return turn([call('report_phase', { summary: 'done' }, 'report-done')])
    }, undefined, emptyAgentState(), { autoLead: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: twoTodoPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.match(brief, /src\/auth\/login\.tsx/)
    assert.doesNotMatch(brief, /src\/auth\/session\.ts/)
    assert.equal(workerTools.includes('measure_screen'), false)
    assert.equal(workerTools.includes('get_nodes'), true)
    assert.equal(workerTools.includes('get_tokens'), true)
    assert.equal(result.state.messages.some((message) => message.name === 'measure_screen'), false)
    const next = result.state.leadMessages.map((message) => message.content).filter((content) => content.startsWith('Next todo:'))
    assert.deepEqual(next, ['Next todo: login-ui', 'Next todo: session-check'])
  })

  it('finishes a document-only todo on the build without measure_screen', async () => {
    const ready = setup()
    const browser: string[] = []
    const shells: string[] = []
    let workerTools: string[] = []
    const box = harness(async (messages, tools) => {
      const names = tools.map((tool) => tool.function.name)
      if (names.includes('run_phase')) {
        const next = messages.map((message) => message.content).join('\n').match(/Next todo: (\S+)/)?.[1] ?? ''
        return turn([call('run_phase', { screenId: next, brief: '' })])
      }
      workerTools = names
      const wrote = messages.some((message) => message.role === 'tool' && message.name === 'write_file')
      if (!wrote) return turn([call('write_file', { path: 'src/auth/session.ts', contents: 'export {}\n' }, 'write-session')])
      return turn([call('report_phase', { summary: 'done' }, 'report-session')])
    }, (name, input) => {
      if (name === 'shell') shells.push(`${input.command} ${input.args}`)
      if (name === 'browser' && input.action !== 'stop') browser.push(`${input.action} ${input.url ?? ''}`)
      return null
    }, emptyAgentState(), { autoLead: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: documentPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.code, 0, result.message)
    assert.match(result.message, /plan checks passed/)
    assert.equal(workerTools.includes('measure_screen'), false)
    assert.equal(workerTools.includes('get_nodes'), false)
    assert.equal(workerTools.includes('get_screen'), false)
    assert.equal(result.state.messages.some((message) => message.name === 'measure_screen'), false)
    assert.match(shells.join('\n'), /npm test/)
    assert.match(shells.join('\n'), /npm run\nbuild/)
    assert.deepEqual(browser, [])
  })

  it('measures only the screens the plan cited', async () => {
    const ready = setup()
    const login = ready.spec.screens[0]
    assert.ok(login)
    ready.spec.screens.push({ ...login, id: 'screen-reset', name: 'Reset', route: '/reset' })
    const urls: string[] = []
    const box = harness(async (messages, tools) => {
      const names = tools.map((tool) => tool.function.name)
      if (names.includes('run_phase')) {
        const next = messages.map((message) => message.content).join('\n').match(/Next todo: (\S+)/)?.[1] ?? ''
        return turn([call('run_phase', { screenId: next, brief: '' })])
      }
      const wrote = messages.some((message) => message.role === 'tool' && message.name === 'write_file')
      if (!wrote) return turn([call('write_file', { path: 'src/auth/login.tsx', contents: 'export {}\n' }, 'write-login')])
      return turn([call('report_phase', { summary: 'done' }, 'report-login')])
    }, (name, input) => {
      if (name === 'browser' && input.action === 'open') urls.push(input.url ?? '')
      return null
    }, emptyAgentState(), { autoLead: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: loginTodoPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.code, 0, result.message)
    assert.equal(urls.some((url) => url.includes('/login')), true)
    assert.equal(urls.some((url) => url.includes('/reset')), false)
  })

  for (const failedAction of ['start', 'open']) it(`rechecks an infrastructure failure at browser ${failedAction} without demanding a source edit`, async () => {
    const ready = setup()
    let unavailable = true
    const box = harness(async (messages) => {
      assert.equal(messages.some((message) => message.content.includes('The plan validation failed')), false)
      if (!messages.some((message) => message.name === 'write_file')) return turn([call('write_file', { path: 'src/auth/login.tsx', contents: 'export {}' })])
      return turn([call('report_phase', { summary: 'done' })])
    }, (name, input) => name === 'browser' && input.action === failedAction && unavailable ? { ok: false, text: failedAction === 'start' ? 'Port 5173 is occupied.' : 'Infrastructure verification failed: an approved API response example is required.' } : null)
    const blocked = await runAgentHarness({ ...ready, cursorPlan: loginTodoPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(blocked.code, 1)
    assert.match(blocked.message, /no source edit is required/)
    const callsBeforeRetry = box.calls
    unavailable = false
    const resumed = await runAgentHarness({ ...ready, cursorPlan: loginTodoPlan(), state: readAgentState(JSON.parse(agentStateText(blocked.state))), io: box.io })
    assert.equal(resumed.code, 0, resumed.message)
    assert.equal(box.calls, callsBeforeRetry)
    assert.equal(resumed.state.edits, blocked.state.edits)
  })

  it('returns every cited screen and operation from one section', () => {
    const plan = `---
name: Both
overview: Build both screens.
todos:
  - id: both-screens
    content: Build both screens
    status: pending
---
## Decisions
Use React.
## Both screens
screen:screen-login
screen:screen-reset
operation:op-login
## Tests
- both render
`
    const todos = readCursorPlan(plan)
    assert.ok(todos)
    assert.deepEqual(todos[0]!.screenIds, ['screen-login', 'screen-reset'])
    assert.deepEqual(todos[0]!.operationIds, ['op-login'])
    assert.equal(todos[0]!.screenId, 'screen-login')
  })

  it('reads the design doc and cited screen, and rejects another screen and a docs edit', async () => {
    const ready = setup()
    const login = ready.spec.screens[0]
    assert.ok(login)
    ready.spec.screens.push({ ...login, id: 'screen-reset', name: 'Reset', route: '/reset' })
    const sample = ready.graph.tasks.find((task) => task.screenId === 'screen-login')
    assert.ok(sample)
    const resetTask: GenerationTask = { ...sample, id: 'reset-screen', title: 'Reset', screenId: 'screen-reset', files: ['src/auth/reset.tsx'], operationIds: [] }
    ready.graph.tasks.push(resetTask)
    let prompt = ''
    let workerTools: string[] = []
    const box = harness(async (messages, tools) => {
      const names = tools.map((tool) => tool.function.name)
      const text = messages.map((message) => message.content).join('\n')
      if (!prompt && text.includes('Implement todo login-ui')) {
        prompt = text
        workerTools = names
      }
      const wroteLogin = messages.some((message) => message.toolCallId === 'write-login')
      const rejectedDocs = messages.some((message) => message.content.includes('Rejected docs/planning/implementation-plan.md'))
      const rejectedScreen = messages.some((message) => message.role === 'tool' && message.name === 'get_nodes' && message.content.includes('Rejected screen-reset'))
      const readDesign = messages.some((message) => message.role === 'tool' && message.name === 'get_nodes' && message.toolCallId === 'nodes-login')
      if (!rejectedScreen) return turn([call('get_nodes', { screenId: 'screen-reset', parentId: '' }, 'nodes-reset')])
      if (!readDesign) return turn([call('get_nodes', { screenId: 'screen-login', parentId: '' }, 'nodes-login')])
      if (!rejectedDocs) return turn([call('write_file', { path: 'docs/planning/implementation-plan.md', contents: '# changed\n' }, 'write-docs')])
      if (!messages.some((message) => message.toolCallId === 'write-reset')) return turn([call('write_file', { path: 'src/auth/reset.tsx', contents: 'export {}\n' }, 'write-reset')])
      if (!wroteLogin) return turn([call('write_file', { path: 'src/auth/login.tsx', contents: 'export {}\n' }, 'write-login')])
      return { content: '', toolCalls: [], failed: true, message: 'stop' }
    }, undefined, emptyAgentState(), { autoLead: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: loginTodoPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.match(prompt, /docs\/planning\/implementation-plan\.md/)
    assert.match(prompt, /docs\/specs\/design-specification\.md/)
    assert.match(prompt, /src\/auth\/login\.tsx/)
    assert.match(prompt, /only for screen-login/)
    assert.equal(workerTools.includes('get_nodes'), true)
    assert.match(result.state.messages.map((message) => message.content).join('\n'), /Rejected screen-reset/)
    assert.match(result.state.messages.find((message) => message.toolCallId === 'nodes-login')?.content ?? '', /Unknown section|Email|region/)
    assert.equal(result.state.messages.find((message) => message.toolCallId === 'nodes-login')?.content.includes('Repository exploration is paused'), false)
    assert.equal(result.state.screenEdits, 1)
    assert.equal(result.state.messages.some((message) => message.content.includes('Rejected docs/planning/implementation-plan.md')), true)
  })

  it('loads task context by the cited screen and starts without context for other tasks', async () => {
    const ready = setup()
    const screenTask = ready.graph.tasks.find((task) => task.screenId === 'screen-login')
    assert.ok(screenTask)
    assert.notEqual(screenTask.id, 'login-ui')
    const context: TaskContext = {
      projectRules: ['Keep the cited login rule.'],
      task: screenTask,
      requirements: [],
      screenSpecifications: [],
      designReferences: [],
      apiContracts: [{ id: 'op-login', name: 'Login', method: 'POST', path: '/api/auth/login', parameters: [], requestFields: ['email'], successStatuses: [200], errorStatuses: [] }],
      relevantComponents: [],
      existingFiles: [],
      dependencyOutputs: [],
      acceptanceCriteria: ['Shows Email'],
      adapterRules: []
    }
    let prompt = ''
    const box = harness(async (messages) => {
      prompt = messages.map((message) => message.content).join('\n')
      return { content: '', toolCalls: [], failed: true, message: 'stop' }
    }, undefined, emptyAgentState(), { autoLead: false })
    const result = await runAgentHarness({
      ...ready,
      config: { ...ready.config, artifactId: 'plan-artifact' },
      contexts: { [screenTask.id]: context },
      cursorPlan: loginTodoPlan(),
      state: { ...emptyAgentState(), emptyBuild: true },
      io: box.io
    })
    assert.match(prompt, /Keep the cited login rule/)
    assert.match(prompt, /POST \/api\/auth\/login/)
    assert.match(prompt, /Shows Email/)
    assert.equal(prompt.includes('No task context for screen:screen-login'), false)
    assert.doesNotMatch(result.message, /planning context is missing/)
  })

  it('keeps plan docs and the cited screen readable while exploration is paused', async () => {
    const ready = setup()
    const reads: string[] = []
    const box = harness(async (messages) => {
      const design = messages.some((message) => message.toolCallId === 'design-doc')
      const nodes = messages.some((message) => message.toolCallId === 'cited-nodes')
      const other = messages.some((message) => message.toolCallId === 'other-file')
      if (!design) return turn([call('read_file', { path: 'docs/specs/design-specification.md' }, 'design-doc')])
      if (!nodes) return turn([call('get_nodes', { screenId: 'screen-login' }, 'cited-nodes')])
      if (!other) return turn([call('read_file', { path: 'src/unrelated.ts' }, 'other-file')])
      return { content: '', toolCalls: [], failed: true, message: 'stop' }
    }, (name, input) => {
      if (name === 'read_file') reads.push(input.path ?? '')
      return null
    })
    const state = readAgentState({
      emptyBuild: true,
      agentActiveScreen: 'login-ui',
      agentIteration: 8,
      agentMessages: [{ role: 'user', content: 'earlier' }]
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: loginTodoPlan(), state, io: box.io })
    assert.deepEqual(reads, ['docs/specs/design-specification.md', 'src/unrelated.ts'])
    assert.match(result.state.messages.map((message) => message.content).join('\n'), /call report_phase/)
    assert.match(result.state.messages.find((message) => message.toolCallId === 'cited-nodes')?.content ?? '', /Unknown section|Email/)
    assert.equal(result.state.messages.find((message) => message.toolCallId === 'other-file')?.content.includes('Repository exploration is paused'), false)
  })

  it('returns a failed validation to the same fix worker and matches on the next pass', async () => {
    const ready = setup()
    let fixTools: string[] = []
    let measures = 0
    const box = harness(async (messages, tools) => {
      const text = messages.map((message) => message.content).join('\n')
      if (text.includes('width')) fixTools = tools.map((tool) => tool.function.name)
      const wrote = messages.some((message) => message.toolCallId === 'write-login')
      const fixed = messages.some((message) => message.toolCallId === 'fix-login')
      if (!wrote) return turn([call('write_file', { path: 'src/auth/login.tsx', contents: 'export {}\n' }, 'write-login')])
      if (!text.includes('width')) return turn([call('report_phase', { summary: 'written' }, 'report-written')])
      if (!fixed) return turn([call('edit_file', { path: 'src/auth/login.tsx', old_string: 'export {}', new_string: 'export const login = true\n' }, 'fix-login')])
      return turn([call('report_phase', { summary: 'fixed' }, 'report-fixed')])
    }, (name, input) => {
      if (name === 'write_file' || name === 'edit_file') return { ok: true, text: `Wrote ${input.path}.` }
      if (name === 'browser' && input.action === 'measure') {
        measures += 1
        return { ok: true, text: measures === 1 ? WIDE : MEASURED }
      }
      return null
    }, emptyAgentState(), { autoLead: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: loginTodoPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.code, 0, result.message)
    assert.equal(result.state.matched, true)
    assert.equal(measures >= 2, true)
    assert.equal(fixTools.includes('measure_screen'), false)
    assert.equal(fixTools.includes('get_nodes'), true)
    assert.equal(fixTools.includes('edit_file'), true)
    assert.equal(result.state.messages.some((message) => message.name === 'report_phase' && message.content.includes('match the design')), true)
    assert.equal(result.state.messages.some((message) => message.toolCallId === 'fix-login'), true)
  })

  it('blocks before todos when the Validation section is missing or unknown', async () => {
    const ready = setup()
    const missing = harness(async () => ({ content: '', toolCalls: [], failed: true, message: 'should not run' }))
    const missingResult = await runAgentHarness({
      ...ready,
      cursorPlan: loginTodoPlan().replace(/## Validation[\s\S]*$/, '## Tests\n\n- login renders Email\n'),
      state: { ...emptyAgentState(), emptyBuild: true },
      io: missing.io
    })
    assert.equal(missing.calls, 0)
    assert.match(missingResult.message, /Validation section/)
    const unknown = harness(async () => ({ content: '', toolCalls: [], failed: true, message: 'should not run' }))
    const unknownResult = await runAgentHarness({
      ...ready,
      cursorPlan: loginTodoPlan().replace('- measure screen:screen-login', '- lint'),
      state: { ...emptyAgentState(), emptyBuild: true },
      io: unknown.io
    })
    assert.equal(unknown.calls, 0)
    assert.match(unknownResult.message, /Unknown validation check: lint/)
  })
})

function twoTodoPlan(): string {
  return `---
name: Login
overview: Ship the login flow.
todos:
  - id: login-ui
    content: Build the login screen
    status: pending
  - id: session-check
    content: Cover the login test
    status: pending
---

## Decisions

Use the approved React app.

## Login screen

screen:screen-login
Route /login
Visible text Email
Files: src/auth/login.tsx
Check: measure screen:screen-login

## Session check

Files: src/auth/session.ts
Check: npm test

## Validation

- measure screen:screen-login
- test

## Tests

- login renders Email
`
}

function loginTodoPlan(): string {
  return `---
name: Login
overview: Ship the login screen.
todos:
  - id: login-ui
    content: Build the login screen
    status: pending
---

## Decisions

Use the approved React app.

## Login screen

screen:screen-login
Route /login
Visible text Email
Files: src/auth/login.tsx
Check: measure screen:screen-login

## Validation

- measure screen:screen-login

## Tests

- login renders Email
`
}

function documentPlan(): string {
  return `---
name: Session
overview: Save the session.
todos:
  - id: session-check
    content: Cover the login test
    status: pending
---

## Decisions

Keep the React app.

## Session check

Files: src/auth/session.ts
Check: npm test

## Validation

- build
- test

## Tests

- npm test covers the session
`
}

function bloatedHistory(body: string): AgentMessage[] {
  const messages: AgentMessage[] = [{ role: 'system', content: 'system prompt' }]
  for (let index = 0; index < 8; index += 1) {
    messages.push({
      role: 'assistant',
      content: '',
      toolCalls: [{ id: `e${index}`, name: 'edit_file', arguments: { path: `src/${index}.tsx`, old_string: body, new_string: body } }]
    })
    messages.push({
      role: 'tool',
      name: 'edit_file',
      toolCallId: `e${index}`,
      content: index === 7 ? "src/App.tsx(94,1): error TS1005: ';' expected." : 'Wrote.'
    })
  }
  return messages
}

function behaviorPlan(readCheck = false): string {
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
Goal: The form posts email and password and shows the API error under the form.
### login-form
Use: TextField and Button
Files: src/auth/LoginForm.tsx
Goal: Renders Email, Password, and Sign in.
### login-api
Depends on: login-form
Use: POST /api/auth/login with email and password
Files: src/auth/login-api.ts, src/auth/login-api.test.ts
Goal: Returns the API error text for the form.
## Validation
- build: The auth files compile.
${readCheck ? '- read: The API error is visible under the form. Decision: d-auth. Files: src/auth/LoginForm.tsx\n' : ''}## Tests
- The form shows the API error.
`
}

function architecturePlan(): string {
  return behaviorPlan().replace('Use: TextField and Button', 'Use: screen:screen-login, TextField and Button').replace('## Decisions', `## Architecture
Shell: src/App.tsx
Tree:
- src/App.tsx — shell
- src/auth/LoginForm.tsx — login form
- src/auth/login-api.ts — login request
- src/auth/login-api.test.ts — login test
Mounts:
- screen-login: LoginForm from src/auth/LoginForm.tsx at /login in src/App.tsx
How to write:
The shell renders LoginForm at /login. Keep React and CSS.
## Decisions`).replace('Files: src/auth/LoginForm.tsx\nGoal:', `Files: src/auth/LoginForm.tsx
Write:
Exports: LoginForm
Data: Email and password stay in the form.
Mount: src/App.tsx renders LoginForm at /login
Constraints: Keep React and CSS.
Goal:`).replace('Files: src/auth/login-api.ts, src/auth/login-api.test.ts\nGoal:', `Files: src/auth/login-api.ts, src/auth/login-api.test.ts
Write:
Exports: login
Data: Returns the API error text.
Mount: none
Constraints: Keep React and CSS.
Goal:`)
}

function versionedBehaviorPlan(): string {
  return behaviorPlan().replace('todos:\n', 'taskSchemaVersion: 2\ntodos:\n').replace(
    '    content: Render the login form\n    status: pending\n',
    '    content: Render the login form\n    status: pending\n    category: screen-component\n    scope:\n      screens: [screen-login]\n      components: [login-form]\n      nodes: ["2:2"]\n      graphTasks: [login-form]\n'
  ).replace(
    '    content: Call the login API\n    status: pending\n',
    '    content: Call the login API\n    status: pending\n    category: api-client\n    scope:\n      operations: [op-login]\n      graphTasks: [login-submit]\n'
  )
}

function compositePrerequisitePlan(): string {
  const inputs = Array.from({ length: 7 }, (_, index) => `input-${index}`)
  const yaml = inputs.map((id, index) => `  - id: ${id}\n    behavior: input-group-${Math.floor(index / 3)}\n    content: Render ${id}\n    status: pending\n    category: screen-component\n    scope:\n      screens: [screen-login]\n      graphTasks: [login-form]\n      nodes: ["2:2"]\n`).join('')
  const sections = inputs.map((id, index) => `${index % 3 === 0 ? `## Behavior input-group-${Math.floor(index / 3)}\nDecision: d-auth\nDepends on: login-submit\nGoal: Provide the input group.\n` : ''}### ${id}\nUse: screen:screen-login\nFiles: src/auth/Input${index}.tsx\nGoal: Render input ${index}.\nWrite:\nExports: Input${index}\nData: Receive a value prop.\nMount: src/App.tsx renders CompositeScreen\nConstraints: Keep React.\n`).join('')
  return sequentialArchitecturePlan().replace('  - id: login-api', `${yaml}  - id: login-api`).replace('  - id: app-shell', `  - id: composite-screen\n    behavior: screen-view\n    content: Compose the completed inputs\n    status: pending\n    category: screen-component\n    scope:\n      screens: [screen-login]\n      graphTasks: [login-form]\n      nodes: ["2:2"]\n  - id: app-shell`)
    .replace('## Behavior api-helper', `${sections}## Behavior api-helper`)
    .replace('### app-shell', '### composite-screen\nUse: screen:screen-login\nFiles: src/auth/CompositeScreen.tsx\nGoal: Compose all seven input components with the API client.\nWrite:\nExports: CompositeScreen\nData: Pass API values to the completed inputs.\nMount: src/App.tsx renders CompositeScreen\nConstraints: Keep React.\n### app-shell')
    .replace('- src/auth/LoginForm.tsx - login screen', `- src/auth/LoginForm.tsx - login screen\n- src/auth/CompositeScreen.tsx - composed screen\n${inputs.map((_, index) => `- src/auth/Input${index}.tsx - input component`).join('\n')}`)
    .replace('screen-login: LoginForm from src/auth/LoginForm.tsx', 'screen-login: CompositeScreen from src/auth/CompositeScreen.tsx')
}

function sequentialArchitecturePlan(): string {
  return versionedBehaviorPlan().replace('behavior: login-submit\n    content: Call', 'behavior: api-helper\n    content: Call').replace('Depends on: login-form\n', '').replace('### login-api\n', '## Behavior api-helper\nDecision: d-auth\nDepends on: login-submit\nGoal: Provide the API helper.\n### login-api\n').replace('\n---\n## Decisions', `
  - id: app-shell
    behavior: screen-view
    content: Mount the completed screen
    status: pending
    category: frontend-route
    scope:
      screens: [screen-login]
      graphTasks: [login-form]
---
## Architecture
Shell: src/App.tsx
Tree:
- src/App.tsx - application shell
- src/auth/LoginForm.tsx - login screen
- src/auth/login-api.ts - API helper
- src/auth/login-api.test.ts - API helper test
Mounts:
- screen-login: LoginForm from src/auth/LoginForm.tsx at /login in src/App.tsx
How to write:
Render LoginForm in App after implementing the screen and API helper.
## Decisions`).replace('## Validation\n', `## Behavior screen-view
Decision: d-auth
Depends on: api-helper
Goal: The shell renders LoginForm at /login.
### app-shell
Use: screen:screen-login
Files: src/App.tsx
Goal: Mount LoginForm in App.
Write:
Exports: App
Data: Use the completed login screen.
Mount: src/App.tsx renders LoginForm at /login
Constraints: Keep React.
## Validation
`)
}

describe('behavior generation', () => {
  for (const framework of ['react', 'vue', 'next', 'angular']) it(`validates restored ${framework} work with its native runner and mount evidence`, async () => {
    const ready = setup()
    const shell = framework === 'vue' ? 'src/App.vue' : framework === 'next' ? 'app/layout.tsx' : framework === 'angular' ? 'src/app/app.component.ts' : 'src/App.tsx'
    const screen = framework === 'vue' ? 'src/auth/LoginForm.vue' : framework === 'next' ? 'app/login/page.tsx' : framework === 'angular' ? 'src/app/screens/login/login.component.ts' : 'src/auth/LoginForm.tsx'
    const plan = sequentialArchitecturePlan().replaceAll('src/App.tsx', shell).replaceAll('src/auth/LoginForm.tsx', screen).replace('- build: The auth files compile.', '- build: The auth files compile.\n- test: The application tests pass.')
    const shellSource = framework === 'vue' ? '<script setup>import LoginForm from "./auth/LoginForm.vue"</script><template><LoginForm /></template>'
      : framework === 'next' ? 'export default function Layout({ children }) { return <html><body>{children}</body></html> }'
        : framework === 'angular' ? 'import { Component } from "@angular/core"; import { LoginForm } from "./screens/login/login.component"; @Component({ imports: [LoginForm], template: "<app-login />" }) export class App {}'
          : 'import { LoginForm } from "./auth/LoginForm"; export function App() { return <LoginForm /> }'
    const screenSource = framework === 'vue' ? '<script setup lang="ts">const error = ""</script><template><form>{{ error }}</form></template>'
      : framework === 'angular' ? 'import { Component } from "@angular/core"; @Component({ selector: "app-login", template: "<form />" }) export class LoginForm {}'
        : 'export default function LoginForm() { return <form /> }'
    const files = new Map([[shell, shellSource], [screen, screenSource], ['src/auth/login-api.ts', 'export const login = true'], ['src/auth/login-api.test.ts', 'export {}']])
    const config = frameworkConfig(framework, ready.spec.revision, 'approved')!
    const commands: string[] = []
    const state = readAgentState(JSON.parse(agentStateText({ ...emptyAgentState(), emptyBuild: true, generationPolicy: 'sequential-final', screenNotes: ['login-form', 'login-api', 'app-shell'].map((screenId) => ({ screenId, status: 'pass', note: 'Previously generated.', attempts: 1 })) } as AgentState)))
    const box = harness(async (messages) => {
      assert.match(messages.find((message) => message.name === 'design_context')!.content, /Whole-application review/)
      if (!messages.some((message) => message.toolCallId === 'native-reads')) return turn([call('read_file', { path: 'docs/planning/implementation-plan.md' }, 'native-reads'), ...[...files.keys()].map((path) => call('read_file', { path }, path))])
      return turn([call('report_phase', { summary: 'pass: Native generated application satisfies the approved contract.' })])
    }, (name, input) => {
      if (name === 'shell') { commands.push(`${input.command} ${input.args.replaceAll('\n', ' ')}`); return { ok: true, text: 'Passed.' } }
      if (name === 'read_file' && input.path === 'package.json') return { ok: true, text: '{"devDependencies":{"vitest":"4.0.18","jsdom":"27.4.0"}}' }
      if (name === 'read_file' && input.format !== 'page') return { ok: true, text: input.path === 'docs/planning/implementation-plan.md' ? plan : files.get(input.path!) ?? '{}' }
      return null
    })
    const result = await runAgentHarness({ ...ready, config, cursorPlan: plan, state, io: box.io })
    assert.equal(result.code, 0, result.message)
    assert.equal(result.state.matched, true)
    assert.ok(commands.includes([config.test!.command, ...config.test!.args].join(' ')))
    assert.ok(commands.some((command) => command.includes('exec --no --')))
    assert.equal(result.state.screenNotes.filter((note) => ['login-form', 'login-api', 'app-shell'].includes(note.screenId)).every((note) => note.attempts === 1), true)
  })

  it('blocks a missing native runner as infrastructure without downloading or source repair', async () => {
    const ready = setup()
    const config = reactConfig(ready.spec.revision, 'approved')
    const state: AgentState = { ...emptyAgentState(), emptyBuild: true, generationPolicy: 'sequential-final', screenNotes: ['login-form', 'login-api', 'app-shell'].map((screenId) => ({ screenId, status: 'pass', note: 'Generated.', attempts: 1 })) }
    let tests = 0
    const box = harness(async () => { throw new Error('Missing native tooling must not start source repair.') }, (name, input) => {
      if (name === 'read_file' && input.path === 'package.json') return { ok: true, text: '{}' }
      if (name === 'shell' && input.args.includes('vitest')) tests += 1
      return null
    })
    const plan = sequentialArchitecturePlan().replace('- build: The auth files compile.', '- build: The auth files compile.\n- test: The application tests pass.')
    const result = await runAgentHarness({ ...ready, config, cursorPlan: plan, state, io: box.io })
    assert.equal(result.code, 1)
    assert.match(result.message, /Infrastructure verification failed.*approved frontend runner/)
    assert.equal(tests, 0)
  })

  it('reviews the whole v2 application without scheduling behavior validation tasks', async () => {
    const ready = setup()
    const state: AgentState = { ...emptyAgentState(), generationPolicy: 'sequential-final', emptyBuild: true, screenNotes: ['login-form', 'login-api', 'app-shell'].map((screenId) => ({ screenId, status: 'pass', note: 'Generated.', attempts: 1 })) }
    const box = harness(async (messages, tools) => {
      const context = messages.find((message) => message.name === 'design_context')?.content ?? ''
      assert.match(context, /Whole-application review/)
      for (const id of ['login-submit', 'api-helper', 'screen-view']) assert.ok(context.includes(id))
      assert.equal(tools.some((tool) => tool.function.name === 'report_goal'), false)
      return { content: '', toolCalls: [], failed: true, message: 'Stopped after checking application review.' }
    }, (name, input) => name === 'read_file' && input.format !== 'page' ? { ok: true, text: input.path === 'src/App.tsx' ? 'import { LoginForm } from "./auth/LoginForm"; export function App() { return <LoginForm /> }' : 'export function LoginForm() { return null }' } : null)
    const result = await runAgentHarness({ ...ready, cursorPlan: sequentialArchitecturePlan(), state, io: box.io })
    assert.equal(result.message, 'Stopped after checking application review.')
    assert.equal(Object.keys(result.state.todos).some((id) => id.startsWith('goal:')), false)
  })

  it('repairs a whole-application semantic failure without replaying file workers', async () => {
    const ready = setup()
    const plan = sequentialArchitecturePlan().replace('- build: The auth files compile.', '- build: The auth files compile.\n- test: The application tests pass.')
    const files = new Map([['src/App.tsx', 'import { LoginForm } from "./auth/LoginForm"; export function App() { return <LoginForm /> }'], ['src/auth/LoginForm.tsx', 'export function LoginForm() { return "missing-error" }'], ['src/auth/login-api.ts', 'export const login = true'], ['src/auth/login-api.test.ts', 'export {}']])
    let goals = 0
    let repairs = 0
    let builds = 0
    let tests = 0
    const state: AgentState = { ...emptyAgentState(), generationPolicy: 'sequential-final', emptyBuild: true, screenNotes: ['login-form', 'login-api', 'app-shell'].map((screenId) => ({ screenId, status: 'pass', note: 'Generated.', attempts: 1 })) }
    const box = harness(async (messages) => {
      const context = messages.find((message) => message.name === 'design_context')?.content ?? ''
      assert.doesNotMatch(context, /Implement todo/)
      if (context.includes('The plan validation failed')) {
        if (!messages.some((message) => message.toolCallId === 'repair-error')) {
          repairs += 1
          return turn([call('edit_file', { path: 'src/auth/LoginForm.tsx', old_string: 'missing-error', new_string: 'API error shown' }, 'repair-error'), call('write_file', { path: 'src/auth/error-message.ts', contents: 'export const errorMessage = "API error shown"' }, 'repair-helper')])
        }
        return turn([call('report_phase', { summary: 'Fixed the final behavior defect.' })])
      }
      assert.match(context, /Whole-application review/)
      const paths = readCursorPlan(plan)!.flatMap((todo) => todo.files)
      if (!messages.some((message) => message.toolCallId === 'goal-reads')) return turn([call('read_file', { path: 'docs/planning/implementation-plan.md' }, 'goal-reads'), ...paths.map((path) => call('read_file', { path }, path))])
      if (repairs > 0) {
        if (!messages.some((message) => message.toolCallId === 'early-repair-pass')) return turn([call('report_phase', { summary: 'pass: Attempt without reading the repaired helper.' }, 'early-repair-pass')])
        assert.match(messages.find((message) => message.toolCallId === 'early-repair-pass')!.content, /Complete-read evidence is missing for: src\/auth\/error-message.ts/)
        if (!messages.some((message) => message.toolCallId === 'read-helper')) return turn([call('read_file', { path: 'src/auth/error-message.ts' }, 'read-helper')])
      }
      goals += 1
      return turn([call('report_phase', { summary: goals === 1 ? 'fail: The API error is missing.' : 'pass: The generated application satisfies all approved behaviors.' })])
    }, (name, input) => {
      if (name === 'shell' && input.args === 'run\nbuild') builds += 1
      if (name === 'shell' && input.args === 'test') tests += 1
      if (name === 'read_file' && input.path === 'package.json') return { ok: true, text: JSON.stringify({ scripts: { test: 'vitest run' } }) }
      if (name === 'write_file') { files.set(input.path!, input.contents!); return { ok: true, changed: true, text: 'Saved repair helper.' } }
      if (name === 'edit_file') { files.set(input.path!, files.get(input.path!)!.replace(input.old_string!, input.new_string!)); return { ok: true, changed: true, text: 'Saved final repair.' } }
      if (name === 'read_file' && input.format !== 'page') return { ok: true, text: input.path === 'docs/planning/implementation-plan.md' ? plan : files.get(input.path!) ?? '{}' }
      return null
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: plan, state, io: box.io })
    assert.equal(result.code, 0, result.message)
    assert.equal(repairs, 1)
    assert.equal(goals, 2)
    assert.equal(builds, 2)
    assert.equal(tests, 2)
    assert.equal(result.state.matched, true)
    assert.equal(result.state.screenNotes.filter((note) => ['login-form', 'login-api', 'app-shell'].includes(note.screenId)).every((note) => note.status === 'pass' && note.attempts === 1), true)
  })

  it('resumes saved v2 behavior review as one fresh application review while preserving generated work and run budgets', async () => {
    const ready = setup()
    const state: AgentState = {
      ...emptyAgentState(), generationPolicy: 'sequential-final', emptyBuild: true, phaseKind: 'goal', activeScreen: 'goal:login-submit', elapsedMs: 1234,
      usage: { prompt: 9876, completion: 54, cached: 100 },
      screenNotes: ['login-form', 'login-api', 'app-shell', 'goal:api-helper'].map((screenId) => ({ screenId, status: 'pass', note: 'Previously generated or reviewed.', attempts: 1 })),
      messages: [{ role: 'user', name: 'design_context', content: 'Obsolete behavior-only review.' }],
      todos: { 'goal:login-submit': { stage: 'validating', edits: 0, checks: [], role: 'goal' } }
    }
    let builds = 0
    const box = harness(async (messages) => {
      assert.match(messages.find((message) => message.name === 'design_context')!.content, /Whole-application review/)
      assert.equal(messages.some((message) => message.content.includes('Obsolete behavior-only review')), false)
      return { content: '', toolCalls: [], failed: true, message: 'Paused in application validation.' }
    }, (name, input) => {
      if (name === 'shell' && input.args === 'run\nbuild') builds += 1
      if (name === 'read_file' && input.format !== 'page') return { ok: true, text: input.path === 'src/App.tsx' ? 'import { LoginForm } from "./auth/LoginForm"; export function App() { return <LoginForm /> }' : 'export function LoginForm() { return null }' }
      return null
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: sequentialArchitecturePlan(), state: readAgentState(JSON.parse(agentStateText(state))), now: () => 5000, io: box.io })
    assert.equal(result.message, 'Paused in application validation.')
    assert.equal(builds, 1)
    assert.equal(result.state.elapsedMs, 1234)
    assert.deepEqual(result.state.usage, state.usage)
    assert.equal(Object.keys(result.state.todos).some((id) => id.startsWith('goal:')), false)
    assert.deepEqual(result.state.screenNotes.map((note) => note.screenId), ['login-form', 'login-api', 'app-shell'])
    assert.equal(result.state.matched, false)
  })

  it('requires complete paged application contracts when the whole specification exceeds pinned context space', async () => {
    const ready = setup()
    ready.spec.screens[0]!.name = 'Approved screen '.repeat(2000)
    const plan = versionedBehaviorPlan()
    const contracts = new Map([['docs/contracts/project-spec.json', JSON.stringify(ready.spec)], ['docs/contracts/requirements.json', '[]']])
    const state: AgentState = { ...emptyAgentState(), generationPolicy: 'sequential-final', emptyBuild: true, screenNotes: ['login-form', 'login-api'].map((screenId) => ({ screenId, status: 'pass', note: 'Generated.', attempts: 1 })) }
    const box = harness(async (messages) => {
      const context = messages.find((message) => message.name === 'design_context')!.content
      assert.match(context, /Whole-application review/)
      assert.match(context, /docs\/contracts\/requirements.json/)
      assert.ok(context.length < 20_000)
      const saw = (id: string) => messages.some((message) => message.toolCallId === id)
      if (!saw('sources')) return turn([call('read_file', { path: 'docs/planning/implementation-plan.md' }, 'sources'), ...readCursorPlan(plan)!.flatMap((todo) => todo.files).map((path) => call('read_file', { path }, path))])
      if (!saw('early-contract-pass')) return turn([call('report_phase', { summary: 'pass: Attempt without the application contracts.' }, 'early-contract-pass')])
      assert.match(messages.find((message) => message.toolCallId === 'early-contract-pass')!.content, /Complete-read evidence is missing for: docs\/contracts\/project-spec.json, docs\/contracts\/requirements.json/)
      for (const [path, content] of contracts) {
        for (let offset = 0; offset < content.length; offset += 6000) {
          if (!saw(`${path}-${offset}`)) return turn([call('read_file', { path, format: 'page', offset: String(offset) }, `${path}-${offset}`)])
        }
      }
      return turn([call('report_phase', { summary: 'pass: All approved application contracts and sources are covered.' })])
    }, (name, input) => {
      if (name === 'read_file' && contracts.has(input.path!)) {
        const source = contracts.get(input.path!)!
        const offset = Number(input.offset)
        const content = source.slice(offset, offset + 6000)
        return { ok: true, text: JSON.stringify({ path: input.path, offset, content, total: source.length, next: offset + content.length < source.length ? offset + content.length : null }) }
      }
      return null
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: plan, state, io: box.io })
    assert.equal(result.code, 0, result.message)
    assert.equal(result.state.matched, true)
    assert.equal(result.state.edits, 0)
  })

  it('rejects behavior reports and bounds repeated whole-application failures after repair', async () => {
    const ready = setup()
    const plan = versionedBehaviorPlan()
    const state: AgentState = { ...emptyAgentState(), generationPolicy: 'sequential-final', emptyBuild: true, screenNotes: ['login-form', 'login-api'].map((screenId) => ({ screenId, status: 'pass', note: 'Generated.', attempts: 1 })) }
    let reviews = 0
    let repairs = 0
    const box = harness(async (messages) => {
      const context = messages.find((message) => message.name === 'design_context')!.content
      const saw = (id: string) => messages.some((message) => message.toolCallId === id)
      if (context.includes('The plan validation failed')) {
        if (!saw('repair')) { repairs += 1; return turn([call('edit_file', { path: 'src/auth/LoginForm.tsx', old_string: 'missing', new_string: 'still-missing' }, 'repair')]) }
        return turn([call('report_phase', { summary: 'Repaired application.' })])
      }
      assert.match(context, /Whole-application review/)
      if (!saw('forged-goal')) return turn([call('report_goal', { outcome: 'pass', summary: 'Only this behavior passed.' }, 'forged-goal')])
      assert.match(messages.find((message) => message.toolCallId === 'forged-goal')!.content, /Separate behavior reports cannot complete application validation/)
      if (!saw('read-all')) return turn([call('read_file', { path: 'docs/planning/implementation-plan.md' }, 'read-all'), ...readCursorPlan(plan)!.flatMap((todo) => todo.files).map((path) => call('read_file', { path }, path))])
      reviews += 1
      return turn([call('report_phase', { summary: 'fail: The API error still does not reach the form.' })])
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: plan, state, io: box.io })
    assert.equal(result.code, 1)
    assert.match(result.message, /whole application failed validation after repair/)
    assert.equal(reviews, 2)
    assert.equal(repairs, 1)
    assert.equal(result.state.matched, false)
    assert.equal(result.state.screenNotes.filter((note) => note.screenId !== 'application').every((note) => note.attempts === 1), true)
  })

  it('reports a missing approved test script only during final v2 validation without requesting source repairs', async () => {
    const ready = setup()
    const plan = sequentialArchitecturePlan().replace('- build: The auth files compile.', '- build: The auth files compile.\n- test: The application tests pass.')
    const ids = ['login-form', 'login-api', 'app-shell', 'goal:login-submit', 'goal:api-helper', 'goal:screen-view']
    const state: AgentState = { ...emptyAgentState(), generationPolicy: 'sequential-final', emptyBuild: true, screenNotes: ids.map((screenId) => ({ screenId, status: 'pass', note: 'Generated and reviewed.', attempts: 1 })) }
    let modelCalls = 0
    let testCalls = 0
    const box = harness(async () => { modelCalls += 1; throw new Error('Verification setup failures must not invoke source repair.') }, (name, input) => {
      if (name === 'read_file' && input.path === 'package.json') return { ok: true, text: JSON.stringify({ scripts: { build: 'tsc' } }) }
      if (name === 'shell' && input.args === 'test') testCalls += 1
      return null
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: plan, state, io: box.io })
    assert.equal(result.code, 1)
    assert.match(result.message, /approved npm test.*requires a test script/)
    assert.equal(modelCalls, 0)
    assert.equal(testCalls, 0)
    assert.equal(result.state.matched, false)
    assert.equal(ids.filter((id) => !id.startsWith('goal:')).every((id) => result.state.todos[id]!.stage === 'completed'), true)
    assert.equal(Object.keys(result.state.todos).some((id) => id.startsWith('goal:')), false)
  })

  it('resumes final v2 read validation without reopening generated files or completed goals', async () => {
    const ready = setup()
    const ids = ['login-form', 'login-api', 'goal:login-submit']
    const state: AgentState = {
      ...emptyAgentState(), generationPolicy: 'sequential-final', emptyBuild: true, phaseKind: 'validate', activeScreen: 'validation-read',
      screenNotes: ids.map((screenId) => ({ screenId, status: 'pass', note: 'Generated and reviewed.', attempts: 1 })),
      messages: [{ role: 'user', name: 'design_context', content: 'Read these validation checks.' }]
    }
    const box = harness(async (messages, tools) => {
      assert.match(messages.find((message) => message.name === 'design_context')!.content, /Whole-application review/)
      assert.equal(tools.some((tool) => ['write_file', 'edit_file', 'run_command'].includes(tool.function.name)), false)
      if (!messages.some((message) => message.toolCallId === 'read-plan')) return turn([call('read_file', { path: 'docs/planning/implementation-plan.md' }, 'read-plan'), ...['src/auth/LoginForm.tsx', 'src/auth/login-api.ts', 'src/auth/login-api.test.ts'].map((path) => call('read_file', { path }, path))])
      return turn([call('report_phase', { summary: 'pass: The application displays the API error.' })])
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: versionedBehaviorPlan().replace('- build: The auth files compile.', '- build: The auth files compile.\n- read: The API error is visible. Decision: d-auth. Files: src/auth/LoginForm.tsx'), state: readAgentState(JSON.parse(agentStateText(state))), io: box.io })
    assert.equal(result.code, 0, result.message)
    assert.equal(result.state.matched, true)
  })

  it('does not dispatch application checks or out-of-scope writes during v2 generation', async () => {
    const ready = setup()
    const dispatched: string[] = []
    let rounds = 0
    const box = harness(async (messages) => {
      rounds += 1
      if (rounds === 1) return turn([call('run_command', { command: 'npm run build' }, 'early-build'), call('diagnostics', { paths: 'src/App.tsx' }, 'early-diagnostics'), call('write_file', { path: 'src/App.tsx', contents: 'export {}' }, 'wrong-owner')])
      for (const id of ['early-build', 'early-diagnostics', 'wrong-owner']) assert.match(messages.find((message) => message.toolCallId === id)!.content, /validation is deferred|declared Files/)
      return turn([call('report_phase', { outcome: 'blocked', reason: 'Stopped after checking generation tool boundaries.' })])
    }, (name, input) => { if (name === 'run_command' || name === 'diagnostics' || name === 'write_file' && input.path === 'src/App.tsx') dispatched.push(name); return null })
    const result = await runAgentHarness({ ...ready, cursorPlan: sequentialArchitecturePlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.match(result.message, /generation tool boundaries/)
    assert.deepEqual(dispatched, [])
  })

  for (const repair of [false, true]) it(`defers v2 mounts to final validation and repairs without regenerating todos: repair=${repair}`, async () => {
    const ready = setup()
    const plan = sequentialArchitecturePlan()
    assert.equal(cursorPlanError(plan), null)
    const files = new Map<string, string>()
    const implemented: string[] = []
    let builds = 0
    let repairs = 0
    let reviews = 0
    const box = harness(async (messages, tools) => {
      const context = messages.find((message) => message.name === 'design_context')?.content ?? ''
      const wrote = (id: string) => messages.some((message) => message.toolCallId === id)
      if (context.includes('The plan validation failed')) {
        assert.deepEqual(implemented, ['login-form', 'login-api', 'app-shell'])
        if (!wrote('fix-shell')) {
          repairs += 1
          return turn([call('edit_file', { path: 'src/App.tsx', old_string: 'Starter', new_string: 'LoginForm' }, 'fix-shell')])
        }
        return turn([call('report_phase', { summary: 'The completed application is repaired.' })])
      }
      if (context.includes('Whole-application review')) {
        assert.deepEqual(implemented, ['login-form', 'login-api', 'app-shell'])
        assert.doesNotMatch(context, /Pass only when the shell/)
        const paths = [...files.keys()]
        if (!wrote('goal-reads')) return turn([call('read_file', { path: 'docs/planning/implementation-plan.md' }, 'goal-reads'), ...paths.map((path) => call('read_file', { path }, path))])
        reviews += 1
        return turn([call('report_phase', { summary: 'pass: The generated application satisfies all approved behaviors.' })])
      }
      assert.equal(tools.some((tool) => ['run_command', 'diagnostics', 'measure_screen'].includes(tool.function.name)), false)
      const id = context.match(/Implement todo ([\w-]+)/)?.[1]!
      if (!wrote('save')) {
        implemented.push(id)
        const paths = id === 'login-form' ? ['src/auth/LoginForm.tsx'] : id === 'login-api' ? ['src/auth/login-api.ts', 'src/auth/login-api.test.ts'] : ['src/App.tsx']
        return turn(paths.map((path, index) => call('write_file', { path, contents: path.endsWith('App.tsx') ? `import { LoginForm } from './auth/LoginForm'; export function App() { return <${repair ? 'Starter' : 'LoginForm'} /> }` : 'export function LoginForm() { return null }' }, index === 0 ? 'save' : 'save-test')))
      }
      return turn([call('report_phase', { summary: 'Saved the owned files.' })])
    }, (name, input) => {
      if (name === 'write_file') { files.set(input.path!, input.contents!); return { ok: true, changed: true, text: 'Saved.' } }
      if (name === 'edit_file') { files.set(input.path!, files.get(input.path!)!.replace(input.old_string!, input.new_string!)); return { ok: true, changed: true, text: 'Saved repair.' } }
      if (name === 'read_file' && input.format !== 'page') return input.path === 'docs/planning/implementation-plan.md' ? { ok: true, text: plan } : files.has(input.path!) ? { ok: true, text: files.get(input.path!)! } : { ok: false, code: 'not_found', text: 'File not found.' }
      if (name === 'shell' && input.args === 'run\nbuild') { builds += 1; assert.deepEqual(implemented, ['login-form', 'login-api', 'app-shell']) }
      return null
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: plan, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.code, 0, result.message)
    assert.equal(result.state.matched, true)
    assert.equal(repairs, repair ? 1 : 0)
    assert.equal(reviews, 1)
    assert.equal(builds, repair ? 2 : 1)
  })

  for (const missing of [false, true]) it(`recovers only saved files from premature v2 mount repair on Retry: missing=${missing}`, async () => {
    const ready = setup()
    const plan = sequentialArchitecturePlan()
    const issue = 'The shell file src/App.tsx does not mount LoginForm and still contains the default starter template.'
    const saved: AgentState = {
      ...emptyAgentState(), emptyBuild: true, activeScreen: 'login-form', phaseKind: 'coding', elapsedMs: 1234,
      usage: { prompt: 9876, completion: 54, cached: 100 }, phaseUsage: { prompt: 321, completion: 4 },
      lastVerdict: issue, blocked: { taskId: 'login-form', reason: issue },
      behaviors: { 'login-submit': { stage: 'blocked', written: ['src/auth/LoginForm.tsx'], summary: issue } },
      screenNotes: [{ screenId: 'goal:login-submit', status: 'fail', note: `goal failed\n${issue}`, attempts: 1 }, { screenId: 'login-form', status: 'fail', note: issue, attempts: 1 }],
      messages: [{ role: 'user', content: 'Obsolete premature mount repair.' }]
    }
    const expectedNext = missing ? 'login-form' : 'login-api'
    const box = harness(async (messages) => {
      const context = messages.find((message) => message.name === 'design_context')?.content ?? ''
      assert.match(context, new RegExp(`Implement todo ${expectedNext}`))
      assert.equal(messages.some((message) => message.content.includes('Obsolete premature')), false)
      return { content: '', toolCalls: [], failed: true, message: 'Stopped after checking recovered scheduling.' }
    }, (name, input) => name === 'read_file' && input.path === 'src/auth/LoginForm.tsx' && input.format !== 'page' ? { ok: !missing, code: missing ? 'not_found' : 'ok', text: missing ? 'Missing file.' : 'export function LoginForm() { return null }' } : null)
    const result = await runAgentHarness({ ...ready, cursorPlan: plan, state: readAgentState(JSON.parse(agentStateText(saved))), now: () => 5000, io: box.io })
    assert.equal(result.message, 'Stopped after checking recovered scheduling.')
    assert.equal(result.state.todos['login-form']!.stage, missing ? 'blocked' : 'completed')
    assert.equal(result.state.todos['goal:login-submit'], undefined)
    assert.equal(result.state.elapsedMs, 1234)
    assert.deepEqual(result.state.usage, saved.usage)
    assert.equal(result.state.generationPolicy, 'sequential-final')
    const restored = readAgentState(JSON.parse(agentStateText(result.state)))
    const retry = harness(async (messages) => {
      assert.match(messages.find((message) => message.name === 'design_context')!.content, new RegExp(`Implement todo ${expectedNext}`))
      return { content: '', toolCalls: [], failed: true, message: 'Stopped after checking idempotence.' }
    })
    const again = await runAgentHarness({ ...ready, cursorPlan: plan, state: restored, now: () => 5000, io: retry.io })
    assert.equal(again.state.generationPolicy, 'sequential-final')
    assert.equal(retry.events.some((event) => event.line?.includes('premature shell validation')), false)
    assert.deepEqual(again.state.usage, saved.usage)
  })

  it('records unchanged v2 files without an intermediate build or independent review', async () => {
    const ready = setup()
    let builds = 0
    const box = harness(async (messages) => {
      const context = messages.find((message) => message.name === 'design_context')?.content ?? ''
      assert.doesNotMatch(context, /Independent no-change verification|Behavior goal for/)
      if (context.includes('Implement todo login-api')) return { content: '', toolCalls: [], failed: true, message: 'Stopped at next generated TODO.' }
      if (!messages.some((message) => message.toolCallId === 'existing')) return turn([call('read_file', { path: 'src/auth/LoginForm.tsx' }, 'existing')])
      return turn([call('report_phase', { outcome: 'unchanged', summary: 'The current saved implementation already exists.' })])
    }, (name, input) => {
      if (name === 'shell' && input.args === 'run\nbuild') builds += 1
      return null
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: versionedBehaviorPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.message, 'Stopped at next generated TODO.')
    assert.equal(builds, 0)
    assert.equal(result.state.todos['login-form']!.edits, 0)
    assert.equal(result.state.todos['login-form']!.stage, 'completed')
    assert.equal(result.state.todos['goal:login-submit'], undefined)
    assert.equal(result.state.matched, false)
  })

  it('prepares v2 prerequisite source contracts before consuming implementation turns', async () => {
    const ready = setup()
    const state: AgentState = { ...emptyAgentState(), emptyBuild: true, screenNotes: ['login-form', 'login-api'].map((screenId) => ({ screenId, status: 'pass', note: 'Generated.', attempts: 1 })) }
    const files = new Map([
      ['src/auth/LoginForm.tsx', "type Label = string; export interface LoginFormProps { label: Label }; export const LoginForm: React.FC<LoginFormProps> = () => { return 'private implementation body'; }"],
      ['src/auth/login-api.ts', 'export interface LoginOptions { email: string }; export async function login(options: LoginOptions): Promise<boolean> { return true }'],
      ['src/auth/login-api.test.ts', 'export {}']
    ])
    let implementationTurns = 0
    const box = harness(async (messages) => {
      const context = messages.find((message) => message.name === 'design_context')!.content
      if (context.includes('Whole-application review')) return { content: '', toolCalls: [], failed: true, message: 'Stopped at final application review.' }
      implementationTurns += 1
      assert.match(context, /Prerequisite source contracts/)
      assert.match(context, /interface LoginFormProps/)
      assert.match(context, /type Label = string/)
      assert.doesNotMatch(context, /Source: src\/auth\/login-api.ts@/)
      assert.doesNotMatch(context, /private implementation body|You may edit the shell and other project files/)
      assert.match(messages.find((message) => message.name === 'task_progress')!.content, /8 turns/)
      assert.equal(implementationTurns, 1)
      return turn([call('write_file', { path: 'src/App.tsx', contents: "import { LoginForm } from './auth/LoginForm'; export default function App() { return <LoginForm label='Email' /> }" }, 'saved-shell'), call('report_phase', { summary: 'Composed the known prerequisite exports.' })])
    }, (name, input) => {
      if (name === 'write_file') { files.set(input.path!, input.contents!); return { ok: true, changed: true, text: 'Saved.' } }
      if (name === 'read_file' && files.has(input.path!) && input.format !== 'page') return { ok: true, text: files.get(input.path!)! }
      return null
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: sequentialArchitecturePlan(), state, io: box.io })
    assert.equal(result.message, 'Stopped at final application review.')
    assert.equal(result.state.todos['app-shell']!.stage, 'completed')
    assert.equal(result.state.todos['app-shell']!.edits, 1)
    assert.equal(result.state.todos['goal:screen-view'], undefined)
    assert.equal(result.state.matched, false)
  })

  it('generates a missing composite from long prepared prerequisites then mounts and finally validates', async () => {
    const ready = setup()
    const plan = compositePrerequisitePlan().replace('### composite-screen\n', `### composite-screen\nContext: ${[...Array.from({ length: 7 }, (_, index) => `src/auth/Input${index}.tsx`), 'src/auth/login-api.ts'].join(', ')}\n`).replace('### app-shell\n', '### app-shell\nContext: src/auth/CompositeScreen.tsx\n')
    assert.equal(cursorPlanError(plan), null)
    const earlier = readCursorPlan(plan)!.filter((todo) => !['composite-screen', 'app-shell'].includes(todo.id))
    const files = new Map<string, string>(earlier.flatMap((todo) => todo.files.map((path) => [path, path.endsWith('.tsx') ? `export interface ${path.includes('Input') ? path.match(/Input\d/)![0] : 'LoginForm'}Props { value: string }; export const ${path.includes('Input') ? path.match(/Input\d/)![0] : 'LoginForm'}: React.FC<${path.includes('Input') ? path.match(/Input\d/)![0] : 'LoginForm'}Props> = () => '${'x'.repeat(18_000)}'` : 'export interface ApiOptions { value: string }; export const login: (options: ApiOptions) => Promise<boolean> = async () => true'])))
    const state: AgentState = { ...emptyAgentState(), emptyBuild: true, screenNotes: earlier.map((todo) => ({ screenId: todo.id, status: 'pass', note: 'Generated.', attempts: 1 })), messages: [{ role: 'user', content: 'Earlier turns were compacted.\n\nFiles edited:\nFiles: src/auth/CompositeScreen.tsx' }] }
    const generated: string[] = []
    let builds = 0
    const box = harness(async (messages) => {
      const context = messages.find((message) => message.name === 'design_context')!.content
      assert.doesNotMatch(messages.map((message) => message.content).join('\n'), /Files edited:/)
      if (context.includes('Whole-application review')) {
        assert.deepEqual(generated, ['composite-screen', 'app-shell'])
        if (!messages.some((message) => message.toolCallId === 'review-plan')) return turn([call('read_file', { path: 'docs/planning/implementation-plan.md' }, 'review-plan'), ...[...files].flatMap(([path, content]) => Array.from({ length: Math.max(1, Math.ceil(content.length / 6000)) }, (_, index) => call('read_file', { path, format: 'page', offset: String(index * 6000) }, `${path}-${index}`)))])
        return turn([call('report_phase', { summary: 'pass: The completed application satisfies all approved behaviors.' })])
      }
      assert.match(context, /Prerequisite source contracts/)
      assert.equal(JSON.stringify(messages.filter((message) => message.name === 'design_context')).length < 70_000, true)
      const id = context.includes('Implement todo composite-screen') ? 'composite-screen' : 'app-shell'
      if (id === 'composite-screen') {
        for (let index = 0; index < 7; index += 1) assert.match(context, new RegExp(`interface Input${index}Props`))
        assert.doesNotMatch(context, /x{100}/)
        assert.equal(files.has('src/auth/CompositeScreen.tsx'), false)
      }
      generated.push(id)
      const composite = `import React, { useEffect, useState } from 'react'; import { login } from './login-api'; ${Array.from({ length: 7 }, (_, index) => `import { Input${index} } from './Input${index}';`).join(' ')} export function CompositeScreen(): React.JSX.Element { const [value, setValue] = useState(''); useEffect(() => { login({value: 'ready'}).then(() => setValue('ready')); }, []); return <div data-screen='screen-login'>${Array.from({ length: 7 }, (_, index) => `<Input${index} value={value} />`).join('')}</div> }`
      return turn([call('write_file', { path: id === 'composite-screen' ? 'src/auth/CompositeScreen.tsx' : 'src/App.tsx', contents: id === 'composite-screen' ? composite : "import { CompositeScreen } from './auth/CompositeScreen'; export default function App() { return <CompositeScreen /> }" }, `saved-${id}`), call('report_phase', { summary: 'Saved the approved implementation.' })])
    }, (name, input) => {
      if (name === 'write_file') { files.set(input.path!, input.contents!); return { ok: true, changed: true, text: 'Saved.' } }
      if (name === 'read_file' && input.path === 'docs/planning/implementation-plan.md') return { ok: true, text: plan }
      if (name === 'read_file' && files.has(input.path!)) {
        const content = files.get(input.path!)!
        if (input.format === 'page') {
          const offset = Number(input.offset)
          const page = content.slice(offset, offset + 6000)
          return { ok: true, text: JSON.stringify({ path: input.path, offset, content: page, total: content.length, next: offset + page.length < content.length ? offset + page.length : null }) }
        }
        return { ok: true, text: content }
      }
      if (name === 'shell' && input.args === 'run\nbuild') { assert.deepEqual(generated, ['composite-screen', 'app-shell']); builds += 1 }
      return null
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: plan, state, io: box.io })
    assert.equal(result.code, 0, result.message)
    assert.deepEqual(generated, ['composite-screen', 'app-shell'])
    assert.equal(builds, 1)
    assert.equal(result.state.todos['composite-screen']!.edits, 1)
    assert.equal(result.state.todos['app-shell']!.edits, 1)
    assert.equal(result.state.matched, true)
    assert.equal(Object.keys(result.state.todos['composite-screen']!.context!.sources!).length >= 8, true)
    const restored = readAgentState(JSON.parse(agentStateText(result.state)))
    assert.deepEqual(restored.todos['composite-screen']!.context!.sources, result.state.todos['composite-screen']!.context!.sources)
  })

  it('rejects a report against changed prerequisite sources without renewing implementation allowance', async () => {
    const ready = setup()
    const state: AgentState = { ...emptyAgentState(), emptyBuild: true, screenNotes: ['login-form', 'login-api'].map((screenId) => ({ screenId, status: 'pass', note: 'Generated.', attempts: 1 })) }
    let source = 'export interface LoginFormProps { value: string }; export const LoginForm: React.FC<LoginFormProps> = () => null'
    let turns = 0
    let rejected: AgentState | undefined
    const box = harness(async (messages) => {
      const context = messages.find((message) => message.name === 'design_context')!.content
      assert.match(context, /Implement todo app-shell/)
      turns += 1
      if (turns === 1) {
        assert.match(context, /value: string/)
        source = source.replace('value: string', 'value: number')
        return turn([call('report_phase', { outcome: 'unchanged', summary: 'Attempt to complete using the old contract.' }, 'stale-report')])
      }
      assert.match(context, /value: number/)
      assert.match(messages.find((message) => message.name === 'task_progress')!.content, /7 turns/)
      return turn([call('report_phase', { outcome: 'blocked', reason: 'Stopped after checking refreshed source contracts.' })])
    }, (name, input) => name === 'read_file' && input.path === 'src/auth/LoginForm.tsx' ? { ok: true, text: source } : null)
    const result = await runAgentHarness({ ...ready, cursorPlan: sequentialArchitecturePlan(), state, io: box.io, persist: async (current) => {
      if (!current.todos['app-shell']?.context?.ready && current.messages.some((message) => message.toolCallId === 'stale-report')) rejected = readAgentState(JSON.parse(agentStateText(current)))
    } })
    assert.equal(turns, 2)
    assert.ok(rejected)
    assert.equal(rejected.todos['app-shell']!.context!.ready, false)
    assert.equal(rejected.taskProgress!.turns, 1)
    assert.equal(rejected.taskProgress!.revision, 0)
    assert.equal(result.state.todos['app-shell']!.edits, 0)
    assert.equal(result.state.todos['goal:screen-view'], undefined)
    assert.equal(result.state.matched, false)
  })

  it('prepares only explicitly selected earlier prerequisite files, without widening writable scope', async () => {
    const ready = setup()
    const plan = versionedBehaviorPlan().replace('### login-api\n', '### login-api\nDepends on: login-form\n')
    assert.equal(cursorPlanError(plan), null)
    const state: AgentState = { ...emptyAgentState(), emptyBuild: true, screenNotes: [{ screenId: 'login-form', status: 'pass', note: 'Generated.', attempts: 1 }] }
    const box = harness(async (messages) => {
      const context = messages.find((message) => message.name === 'design_context')!.content
      assert.match(context, /Source: src\/auth\/LoginForm.tsx@/)
      assert.doesNotMatch(context, /Source: src\/auth\/login-api/)
      assert.match(context, /Files: src\/auth\/login-api.ts/)
      return turn([call('report_phase', { outcome: 'blocked', reason: 'Stopped after checking prerequisite selection.' })])
    }, (name, input) => name === 'read_file' && input.path === 'src/auth/LoginForm.tsx' ? { ok: true, text: 'export interface LoginFormProps { value: string }' } : null)
    const result = await runAgentHarness({ ...ready, cursorPlan: plan, state, io: box.io })
    assert.deepEqual(Object.keys(result.state.todos['login-api']!.context!.sources!), ['src/auth/LoginForm.tsx'])
    assert.equal(result.state.todos['login-api']!.edits, 0)
    assert.equal(result.state.matched, false)
  })

  for (const scenario of ['missing', 'empty', 'timeout']) it(`blocks prerequisite preparation safely: ${scenario}`, async () => {
    const ready = setup()
    const state: AgentState = { ...emptyAgentState(), emptyBuild: true, screenNotes: ['login-form', 'login-api'].map((screenId) => ({ screenId, status: 'pass', note: 'Generated.', attempts: 1 })) }
    const box = harness(async () => { throw new Error('Unsafe prerequisites must not enter implementation.') }, (name, input) => {
      if (name === 'read_file' && input.path === 'src/auth/LoginForm.tsx' && input.format !== 'page') return scenario === 'missing' ? { ok: false, code: 'not_found', text: 'Missing.' } : { ok: true, text: scenario === 'empty' ? ' \n' : `export interface Oversized { value: '${'x'.repeat(70_000)}' }` }
      return null
    })
    if (scenario === 'timeout') {
      const original = box.io.call
      box.io.call = (name, input) => name === 'read_file' && input.path === 'src/auth/LoginForm.tsx' ? new Promise(() => {}) : original(name, input)
    }
    const result = await runAgentHarness({ ...ready, cursorPlan: sequentialArchitecturePlan(), state, io: box.io, ...(scenario === 'timeout' ? { limits: { localToolMs: 5 } } : {}) })
    assert.equal(result.code, 1)
    assert.match(result.message, /prerequisite.*missing|contracts exceed.*limit|read_file.*deadline expired/i)
    assert.equal(box.calls, 0)
    assert.equal(result.state.todos['app-shell']!.edits, 0)
    assert.equal(result.state.taskProgress!.turns, 0)
    assert.equal(result.state.matched, false)
  })

  it('migrates misleading compaction notes on same-task Retry without claiming saves or losing signed batches', async () => {
    const ready = setup()
    const plan = sequentialArchitecturePlan()
    const state: AgentState = { ...emptyAgentState(), emptyBuild: true, screenNotes: ['login-form', 'login-api'].map((screenId) => ({ screenId, status: 'pass', note: 'Generated.', attempts: 1 })) }
    const first = harness(async () => ({ content: '', toolCalls: [], failed: true, message: 'Paused before the shell edit.' }))
    const paused = await runAgentHarness({ ...ready, cursorPlan: plan, state, io: first.io })
    assert.equal(paused.state.activeScreen, 'app-shell')
    const key = paused.state.taskContextKey
    const attempt = { ...call('write_file', { path: 'src/App.tsx', contents: 'not saved' }, 'failed-save'), thoughtSignature: 'retained-signature' }
    paused.state.messages.push({ role: 'user', content: 'Earlier turns were compacted.\n\nFiles edited:\nFiles: src/App.tsx' }, { role: 'assistant', content: '', toolCalls: [attempt] }, { role: 'tool', name: 'write_file', toolCallId: attempt.id, content: 'Save failed.' })
    const resumed = readAgentState(JSON.parse(agentStateText(paused.state)))
    const retry = harness(async (messages) => {
      const note = messages.find((message) => message.content.startsWith('Earlier turns were compacted.'))!.content
      assert.doesNotMatch(note, /Files edited:/)
      assert.match(note, /Unverified historical file references \(not saved-file evidence\)/)
      assert.equal(messages.find((message) => message.toolCalls?.[0]?.id === attempt.id)!.toolCalls![0]!.thoughtSignature, 'retained-signature')
      assert.equal(messages.find((message) => message.toolCallId === attempt.id)!.content, 'Save failed.')
      return turn([call('report_phase', { outcome: 'blocked', reason: 'Stopped after checking honest resumed progress.' })])
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: plan, state: resumed, io: retry.io })
    assert.equal(result.state.taskContextKey, key)
    assert.equal(result.state.todos['app-shell']!.edits, 0)
    assert.equal(result.state.todos['goal:screen-view'], undefined)
    assert.equal(result.state.matched, false)
  })

  it('records a long unchanged v2 file after partial line reads without forcing more model reads', async () => {
    const ready = setup()
    const source = Array.from({ length: 500 }, (_, index) => `export const savedValue${index} = ${index};`).join('\n')
    let reports = 0
    let savedReads = 0
    const box = harness(async (messages) => {
      const context = messages.find((message) => message.name === 'design_context')?.content ?? ''
      if (context.includes('Implement todo login-api')) return { content: '', toolCalls: [], failed: true, message: 'Advanced past the long existing file.' }
      if (!messages.some((message) => message.toolCallId === 'partial-source')) return turn([call('read_file', { path: 'src/auth/LoginForm.tsx', start: '1', end: '200' }, 'partial-source')])
      reports += 1
      if (reports > 1) return { content: '', toolCalls: [], failed: true, message: 'Unchanged report was incorrectly rejected.' }
      return turn([call('report_phase', { outcome: 'unchanged', summary: 'The existing saved component implements this TODO; application review remains deferred.', files: 'src/unowned.ts' })])
    }, (name, input) => {
      if (name === 'shell' || name === 'write_file' || name === 'edit_file') throw new Error('Unchanged completion must not build or invent edits.')
      if (name === 'read_file' && input.path === 'src/auth/LoginForm.tsx') {
        if (input.start) return { ok: true, text: source.split('\n').slice(0, 200).join('\n') }
        savedReads += 1
        return { ok: true, text: source }
      }
      return null
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: versionedBehaviorPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.message, 'Advanced past the long existing file.')
    assert.equal(reports, 1)
    assert.equal(savedReads, 4)
    assert.equal(result.state.todos['login-form']!.stage, 'completed')
    assert.equal(result.state.todos['login-form']!.edits, 0)
    assert.deepEqual(result.state.behaviors['login-submit']!.written, ['src/auth/LoginForm.tsx'])
    assert.match(result.state.todos['login-form']!.checks[0]!.detail!, /src\/auth\/LoginForm.tsx@/)
    assert.equal(result.state.todos['goal:login-submit'], undefined)
    assert.equal(result.state.matched, false)
  })

  it('reserves the last v2 task turn for edits or reporting an unchanged long file', async () => {
    const ready = setup()
    const source = Array.from({ length: 500 }, (_, index) => `export const savedValue${index} = ${index};`).join('\n')
    let turns = 0
    const box = harness(async (messages, tools) => {
      const context = messages.find((message) => message.name === 'design_context')?.content ?? ''
      if (context.includes('Implement todo login-api')) return { content: '', toolCalls: [], failed: true, message: 'Advanced after the completion turn.' }
      turns += 1
      if (turns <= 7) return turn([call('read_file', { path: 'src/auth/LoginForm.tsx', start: String(turns * 50), end: String(turns * 50 + 49) }, `window-${turns}`)])
      assert.deepEqual(tools.map((tool) => tool.function.name).sort(), ['edit_file', 'report_phase', 'write_file'])
      assert.match(messages.find((message) => message.name === 'task_progress')!.content, /last.*turn|final.*turn/i)
      assert.doesNotMatch(messages.find((message) => message.name === 'prepare_task')?.content ?? '', /Validation runs after every todo/)
      return turn([call('report_phase', { outcome: 'unchanged', summary: 'The saved implementation already exists; defer application validation.' })])
    }, (name, input) => name === 'read_file' && input.path === 'src/auth/LoginForm.tsx' ? { ok: true, text: source } : null)
    const result = await runAgentHarness({ ...ready, cursorPlan: versionedBehaviorPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.message, 'Advanced after the completion turn.')
    assert.equal(turns, 8)
    assert.equal(result.state.todos['login-form']!.stage, 'completed')
    assert.equal(result.state.todos['login-form']!.edits, 0)
    assert.equal(result.state.todos['goal:login-submit'], undefined)
    assert.equal(result.state.matched, false)
  })

  for (const action of ['edit-existing', 'reject-existing-write', 'recover-rejected-write']) it(`handles existing source and a new test on the final v2 turn: ${action}`, async () => {
    const ready = setup()
    const sourcePath = 'src/auth/LoginForm.tsx'
    const testPath = 'src/auth/LoginForm.test.tsx'
    const original = 'export const LoginForm = true\n'
    const replacement = 'export const LoginForm = () => null\n'
    const files = new Map([[sourcePath, original]])
    const writes: Record<string, string>[] = []
    const plan = versionedBehaviorPlan().replace(`Files: ${sourcePath}\n`, `Files: ${sourcePath}, ${testPath}\n`)
    assert.deepEqual(readCursorPlan(plan)![0]!.files, [sourcePath, testPath])
    let turns = 0
    let validations = 0
    let savedProgress = false
    const box = harness(async (messages) => {
      if (messages.find((message) => message.name === 'design_context')!.content.includes('Implement todo login-api')) return { content: '', toolCalls: [], failed: true, message: 'Advanced with source and test saved.' }
      turns += 1
      if (action === 'recover-rejected-write' && turns === 2) return turn([call('write_file', { path: sourcePath, contents: replacement }, 'invalid-create')])
      if (action === 'recover-rejected-write' && turns === 3) {
        const progress = messages.find((message) => message.name === 'task_progress')!.content
        assert.match(progress, /Implementation allowance: 6 turns/)
        assert.match(progress, /Last save failed: write_file src\/auth\/LoginForm.tsx: The file already exists\. Use edit_file\./)
      } else if (turns <= 7) return turn([call('read_file', { path: sourcePath, start: String(turns), end: String(turns) }, `read-${turns}`)])
      assert.equal(turns, action === 'recover-rejected-write' ? 3 : 8)
      if (action === 'reject-existing-write') return turn([call('write_file', { path: sourcePath, contents: replacement }, 'invalid-create')])
      assert.match(messages.find((message) => message.role === 'system')!.content, /Use edit_file for existing files/)
      const progress = messages.find((message) => message.name === 'task_progress')!.content
      assert.match(progress, /Existing owned file: src\/auth\/LoginForm.tsx\. Use edit_file/)
      assert.match(progress, /Unconfirmed owned file: src\/auth\/LoginForm.test.tsx/)
      return turn([
        call('edit_file', { path: sourcePath, old_string: original, new_string: replacement }),
        call('write_file', { path: testPath, contents: 'export const verifiesLoginForm = true\n' }),
        call('report_phase', { summary: 'Implemented the form and its test cases.' })
      ])
    }, (name, input) => {
      if (name === 'read_file') {
        const content = files.get(input.path!)
        if (content === undefined) return { ok: false, code: 'not_found', text: `File not found: ${input.path}.` }
        return { ok: true, text: input.format === 'page' ? JSON.stringify({ path: input.path, offset: 0, content, total: content.length, next: null }) : content }
      }
      if (name === 'write_file') {
        writes.push(input)
        if (files.has(input.path!) && input.overwrite !== '1') return { ok: false, code: 'rejected', text: 'The file already exists. Use edit_file.' }
        files.set(input.path!, input.contents!)
        return { ok: true, changed: true, text: `Wrote ${input.path}.` }
      }
      if (name === 'edit_file') {
        assert.equal(files.get(input.path!), input.old_string)
        files.set(input.path!, input.new_string!)
        return { ok: true, changed: true, text: `Wrote ${input.path}.` }
      }
      if (['shell', 'diagnostics'].includes(name) || (name === 'browser' && input.action !== 'stop')) validations += 1
      return null
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: plan, io: box.io, state: { ...emptyAgentState(), emptyBuild: true }, persist: async (state) => {
      if (state.taskProgress?.taskId === 'login-form' && state.taskProgress.revision > 0) {
        assert.equal(state.taskProgress.lastSaveFailure, undefined)
        savedProgress = true
      }
    } })
    assert.equal(turns, action === 'recover-rejected-write' ? 3 : 8)
    assert.equal(validations, 0)
    assert.equal(writes.length, action === 'recover-rejected-write' ? 2 : 1)
    assert.equal(writes.every((input) => input.overwrite === undefined), true)
    if (action !== 'reject-existing-write') {
      assert.equal(result.message, 'Advanced with source and test saved.')
      assert.equal(savedProgress, true)
      assert.equal(files.get(sourcePath), replacement)
      assert.equal(files.has(testPath), true)
      assert.equal(result.state.todos['login-form']!.stage, 'completed')
      assert.equal(result.state.todos['login-form']!.edits, 2)
    } else {
      assert.match(result.message, /Last save failed: write_file src\/auth\/LoginForm.tsx: The file already exists\. Use edit_file\./)
      assert.match(result.message, /no implementation allowance remaining/)
      assert.equal(files.get(sourcePath), original)
      assert.equal(files.has(testPath), false)
      assert.equal(result.state.todos['login-form']!.edits, 0)
      const restored = readAgentState(JSON.parse(agentStateText(result.state)))
      assert.match(restored.taskProgress!.lastSaveFailure!, /already exists/)
      assert.equal(restored.taskProgress!.turns, 8)
    }
  })

  for (const batchSize of [7, 9]) it(`reserves v2 completion when only one exploratory call remains: batch ${batchSize}`, async () => {
    const ready = setup()
    let turns = 0
    let reads = 0
    const box = harness(async (messages, tools) => {
      if (messages.find((message) => message.name === 'design_context')!.content.includes('Implement todo login-api')) return { content: '', toolCalls: [], failed: true, message: 'Advanced at the read limit.' }
      turns += 1
      if (turns <= 2) return turn(Array.from({ length: turns === 1 ? 8 : batchSize }, (_, index) => call('read_file', { path: 'src/auth/LoginForm.tsx', start: String(turns * 100 + index), end: String(turns * 100 + index) }, `read-${turns}-${index}`)))
      assert.deepEqual(tools.map((tool) => tool.function.name).sort(), ['edit_file', 'report_phase', 'write_file'])
      assert.match(messages.find((message) => message.name === 'task_progress')!.content, /Final task turn/)
      return turn([call('report_phase', { outcome: 'unchanged', summary: 'Record the existing saved implementation.' })])
    }, (name, input) => {
      if (name === 'read_file' && input.path === 'src/auth/LoginForm.tsx') {
        reads += 1
        return { ok: true, text: 'export const LoginForm = true' }
      }
      return null
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: versionedBehaviorPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.message, 'Advanced at the read limit.')
    assert.equal(turns, 3)
    assert.equal(reads, 19)
    assert.equal(result.state.todos['login-form']!.edits, 0)
    assert.equal(result.state.todos['goal:login-submit'], undefined)
  })

  for (const action of ['blocked', 'missing-unchanged', 'edit', 'unowned-edit', 'forged-read', 'forged-tokens', 'forged-prepare']) it(`enforces the final v2 task turn: ${action}`, async () => {
    const ready = setup()
    let turns = 0
    let reads = 0
    let source = 'export const LoginForm = true'
    const box = harness(async (messages, tools) => {
      if (messages.find((message) => message.name === 'design_context')!.content.includes('Implement todo login-api')) return { content: '', toolCalls: [], failed: true, message: 'Advanced after the final edit.' }
      turns += 1
      if (turns <= 7) return turn([call('read_file', { path: 'src/auth/LoginForm.tsx', start: String(turns), end: String(turns) }, `window-${turns}`)])
      if (turns > 8) throw new Error('The last task turn must not grant additional model allowance.')
      assert.deepEqual(tools.map((tool) => tool.function.name).sort(), ['edit_file', 'report_phase', 'write_file'])
      if (action === 'blocked') return turn([call('report_phase', { outcome: 'blocked', reason: 'The declared implementation file is missing.' })])
      if (action === 'missing-unchanged') return turn([call('report_phase', { outcome: 'unchanged', summary: 'Attempt to record the missing implementation.' }, 'missing-report')])
      if (action === 'edit') return turn([call('edit_file', { path: 'src/auth/LoginForm.tsx', old_string: source, new_string: 'export const LoginForm = false' }, 'final-edit'), call('report_phase', { summary: 'Saved the concrete correction.' })])
      if (action === 'unowned-edit') return turn([call('edit_file', { path: 'src/auth/unowned.ts', old_string: source, new_string: 'export const unowned = true' }, 'unowned')])
      if (action === 'forged-read') return turn([call('read_file', { path: 'src/auth/LoginForm.tsx' }, 'forged')])
      if (action === 'forged-prepare') return turn([call('prepare_task', { summary: 'Reopen preparation instead of completing.' }, 'forged')])
      return turn([call('get_tokens', { screenId: 'screen-login', kind: 'colors' }, 'forged')])
    }, (name, input) => {
      if (name === 'read_file' && input.path === 'src/auth/LoginForm.tsx') {
        reads += 1
        return action === 'blocked' || action === 'missing-unchanged' ? { ok: false, code: 'not_found', text: 'File not found.' } : { ok: true, text: source }
      }
      if (name === 'edit_file') {
        source = input.new_string!
        return { ok: true, changed: true, text: 'Saved.' }
      }
      return null
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: versionedBehaviorPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(turns, 8)
    assert.equal(result.state.todos['goal:login-submit'], undefined)
    assert.equal(result.state.matched, false)
    if (action === 'edit') {
      assert.equal(result.message, 'Advanced after the final edit.')
      assert.equal(result.state.todos['login-form']!.stage, 'completed')
      assert.equal(result.state.todos['login-form']!.edits, 1)
      assert.equal(reads, 10)
    } else {
      assert.equal(reads, action === 'missing-unchanged' ? 8 : 7)
      assert.equal(result.state.todos['login-form']!.edits, 0)
      assert.equal(result.state.todos['login-form']!.stage, 'blocked')
      if (action === 'blocked') assert.match(result.message, /implementation file is missing/)
      else {
        assert.match(result.message, /no implementation progress/)
        if (action === 'missing-unchanged') {
          assert.match(result.state.messages.find((message) => message.toolCallId === 'missing-report')!.content, /missing, empty or unreadable/)
          assert.deepEqual(result.state.todos['login-form']!.checks, [])
        } else if (action === 'unowned-edit') assert.match(result.state.messages.find((message) => message.toolCallId === 'unowned')!.content, /may only write its declared Files/)
        else assert.match(result.state.messages.find((message) => message.toolCallId === 'forged')!.content, /final task turn is reserved/)
        assert.equal(result.state.taskProgress!.turns, 8)
        assert.equal(result.state.taskProgress!.stopReason, 'nonprogress')
        if (action === 'forged-read') {
          const metadata = box.events.filter((event) => event.line?.startsWith('Model tools ')).map((event) => JSON.parse(event.line!.slice('Model tools '.length)))
          const rejected = metadata.find((entry) => entry.stage === 'response' && entry.constrained && entry.rejected.includes('read_file'))
          assert.ok(rejected)
          assert.equal(rejected.turns, 7)
          assert.deepEqual(rejected.offered.slice().sort(), ['edit_file', 'report_phase', 'write_file'])
          assert.deepEqual(rejected.returned, ['read_file'])
          assert.equal('arguments' in rejected, false)
          assert.match(result.message, /Provider tool violation: read_file/)
          assert.deepEqual(readAgentState(JSON.parse(agentStateText(result.state))).taskProgress!.toolViolations, ['read_file'])
        }
      }
    }
  })

  for (const scenario of ['missing', 'empty', 'unreadable', 'changed', 'oversized', 'missing-reason', 'missing-second-file']) it(`rejects unsafe v2 saved-file completion: ${scenario}`, async () => {
    const ready = setup()
    const state: AgentState = { ...emptyAgentState(), emptyBuild: true }
    if (scenario === 'missing-second-file') state.screenNotes = [{ screenId: 'login-form', status: 'pass', note: 'Already generated.', attempts: 1 }]
    const activeId = scenario === 'missing-second-file' ? 'login-api' : 'login-form'
    let reads = 0
    const box = harness(async (messages) => {
      assert.match(messages.find((message) => message.name === 'design_context')!.content, new RegExp(`Implement todo ${activeId}`))
      if (!messages.some((message) => message.toolCallId === 'existing-report')) return turn([call('report_phase', { outcome: 'unchanged', summary: scenario === 'missing-reason' ? '' : 'The saved files already implement this TODO.' }, 'existing-report')])
      const rejection = messages.find((message) => message.toolCallId === 'existing-report')!.content
      assert.match(rejection, /missing|empty|unreadable|changed|bounded|requires/)
      return turn([call('report_phase', { outcome: 'blocked', reason: 'Stopped after checking unsafe saved-file evidence.' })])
    }, (name, input) => {
      if (name === 'read_file' && input.path?.startsWith('src/auth/') && input.format !== 'page') {
        reads += 1
        if (scenario === 'missing' || scenario === 'missing-second-file' && input.path.endsWith('.test.ts')) return { ok: false, code: 'not_found', text: 'File not found.' }
        if (scenario === 'unreadable') return { ok: false, code: 'failed', text: 'Cannot read the file.' }
        if (scenario === 'empty') return { ok: true, text: '  \n' }
        if (scenario === 'oversized') return { ok: true, text: 'x'.repeat(70_001) }
        return { ok: true, text: scenario === 'changed' && reads > 1 ? 'export const changed = true' : 'export const saved = true' }
      }
      return null
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: versionedBehaviorPlan(), state, io: box.io })
    assert.match(result.message, /unsafe saved-file evidence/)
    assert.equal(result.state.todos[activeId]!.stage, 'blocked')
    assert.equal(result.state.todos[activeId]!.edits, 0)
    assert.deepEqual(result.state.todos[activeId]!.checks, [])
    assert.deepEqual(result.state.behaviors['login-submit']!.written, [])
    assert.equal(result.state.matched, false)
    if (scenario === 'missing-reason') assert.equal(reads, 0)
  })

  it('bounds v2 saved-file readback with the existing local deadline', async () => {
    const ready = setup()
    const box = harness(async () => turn([call('report_phase', { outcome: 'unchanged', summary: 'Use the saved implementation.' })]))
    const original = box.io.call
    box.io.call = (name, input) => name === 'read_file' && input.path === 'src/auth/LoginForm.tsx' ? new Promise(() => {}) : original(name, input)
    const result = await runAgentHarness({ ...ready, cursorPlan: versionedBehaviorPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io, limits: { localToolMs: 5 } })
    assert.equal(result.code, 1)
    assert.match(result.message, /read_file.*deadline expired/)
    assert.equal(result.state.todos['login-form']!.edits, 0)
    assert.equal(result.state.matched, false)
  })

  it('does not renew exhausted v2 allowance to record an unchanged file on Retry', async () => {
    const ready = setup()
    const plan = versionedBehaviorPlan()
    const todo = readCursorPlan(plan)![0]!
    const key = JSON.stringify(['', todo.id, todo.content, todo.section])
    const state: AgentState = {
      ...emptyAgentState(), emptyBuild: true, generationPolicy: 'sequential-final', activeScreen: todo.id, phaseKind: 'coding', taskContextKey: key,
      messages: [{ role: 'user', name: 'design_context', content: 'Implement todo login-form.' }],
      taskProgress: { taskId: todo.id, contextKey: key, pass: 1, stage: 'blocked', turns: 8, reads: 11, revision: 0, warned: true, evidence: [], recentActions: [], stopReason: 'nonprogress' }
    }
    const box = harness(async () => { throw new Error('Retry must not grant another model allowance.') })
    const result = await runAgentHarness({ ...ready, cursorPlan: plan, state: readAgentState(JSON.parse(agentStateText(state))), io: box.io })
    assert.match(result.message, /Restart generation explicitly/)
    assert.equal(box.calls, 0)
    assert.equal(result.state.taskProgress!.turns, 8)
  })

  it('generates every v2 source and test todo before one application review and build', async () => {
    const ready = setup()
    const plan = versionedBehaviorPlan().replace('behavior: login-submit\n    content: Call', 'behavior: api-helper\n    content: Call').replace('Depends on: login-form\n', '').replace('### login-api\n', '## Behavior api-helper\nDecision: d-auth\nDepends on: login-submit\nGoal: Provide the API helper.\n### login-api\n')
    assert.equal(cursorPlanError(plan), null)
    const implemented: string[] = []
    let goals = 0
    const box = harness(async (messages) => {
      const context = messages.find((message) => message.name === 'design_context')?.content ?? ''
      if (context.includes('Whole-application review')) {
        assert.deepEqual(implemented, ['login-form', 'login-api'])
        const paths = ['src/auth/LoginForm.tsx', 'src/auth/login-api.ts', 'src/auth/login-api.test.ts']
        if (!messages.some((message) => message.toolCallId === 'review-reads')) return turn([call('read_file', { path: 'docs/planning/implementation-plan.md' }, 'review-reads'), ...paths.map((path) => call('read_file', { path }, path))])
        goals += 1
        return turn([call('report_phase', { summary: 'pass: All application requirements and integration satisfy the approved plan.' })])
      }
      const id = context.includes('Implement todo login-form') ? 'login-form' : 'login-api'
      if (!messages.some((message) => message.toolCallId === 'saved')) {
        implemented.push(id)
        return turn(id === 'login-form' ? [call('write_file', { path: 'src/auth/LoginForm.tsx', contents: 'export const LoginForm = true', }, 'saved')] : [call('write_file', { path: 'src/auth/login-api.ts', contents: 'export const login = true' }, 'saved'), call('write_file', { path: 'src/auth/login-api.test.ts', contents: 'export {}' }, 'saved-test')])
      }
      return turn([call('report_phase', { summary: 'Generated the owned files.' })])
    }, (name, input) => {
      if (name === 'shell' && input.args === 'run\nbuild' || name === 'browser' && input.action !== 'stop') assert.deepEqual(implemented, ['login-form', 'login-api'])
      return null
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: plan, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.code, 0, result.message)
    assert.equal(goals, 1)
    assert.equal(result.state.matched, true)
  })

  it('reads menu labels and independent tokens in one bounded batch before writing the owned file', async () => {
    const ready = setup()
    const menu = contract()
    const template = menu.nodes[0]!
    menu.nodes = [{ ...template, nodeId: 'menu', className: 'menu', kind: 'section', childIds: [] }]
    const labels = ['Home', 'Case Studies', 'Testimonials', 'Recent work', 'Get In Touch']
    for (const [index, label] of labels.entries()) {
      menu.nodes[0]!.childIds!.push(`wrapper-${index}`)
      menu.nodes.push({ ...template, nodeId: `wrapper-${index}`, className: `wrapper-${index}`, parentId: 'menu', kind: 'section', childIds: [`label-${index}`] })
      menu.nodes.push({ ...template, nodeId: `label-${index}`, className: `label-${index}`, parentId: `wrapper-${index}`, text: label })
    }
    menu.sections = [menu.nodes[0]!]
    let implementationTurns = 0
    const box = harness(async (messages, tools) => {
      const context = messages.find((message) => message.name === 'design_context')?.content ?? ''
      if (context.includes('Implement todo login-api')) return { content: '', toolCalls: [], failed: true, message: 'Stopped after verifying menu implementation.' }
      if (!/Implementation approach:\n\S/.test(context)) return turn([call('prepare_task', { summary: 'Read the complete menu and token categories together, implement the owned component and verify its goal.' })])
      implementationTurns += 1
      if (implementationTurns === 1) {
        assert.match(JSON.stringify(messages), /Batch independent/)
        assert.ok(tools.find((tool) => tool.function.name === 'get_nodes')!.function.parameters.properties.depth)
        return turn([call('get_nodes', { screenId: 'screen-login', parentId: 'menu', depth: '2', offset: '0' }, 'menu-evidence'), call('read_file', { path: 'src/auth/LoginForm.tsx' }, 'owned-source'), ...['colors', 'type', 'space'].map((kind) => call('get_tokens', { screenId: 'screen-login', kind }, `tokens-${kind}`))])
      }
      if (implementationTurns === 2) {
        const page = JSON.parse(messages.find((message) => message.toolCallId === 'menu-evidence')!.content)
        assert.equal(page.next, null)
        for (const label of labels) assert.ok(page.nodes.some((line: string) => line.includes(label)))
        assert.match(messages.find((message) => message.toolCallId === 'owned-source')!.content, /not found/)
        return turn([call('write_file', { path: 'src/auth/LoginForm.tsx', contents: `export const labels = ${JSON.stringify(labels)}` })])
      }
      return turn([call('report_phase', { summary: 'The owned navigation component is implemented.' })])
    }, (name, input) => name === 'read_file' && input.path === 'src/auth/LoginForm.tsx' ? { ok: false, code: 'not_found', text: 'File not found.' } : null, emptyAgentState(), { autoContext: false })
    box.io.designContract = () => menu
    const result = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan().replace('Use: TextField and Button', 'Use: screen:screen-login, TextField and Button'), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.message, 'Stopped after verifying menu implementation.')
    assert.equal(implementationTurns, 3)
    assert.equal(result.state.todos['login-form']?.stage, 'completed')
    assert.equal(result.state.todos['login-form']?.edits, 1)
  })

  it('rejects invalid component read depth, offsets, roots and uncited screens', async () => {
    const ready = setup()
    let turns = 0
    const box = harness(async (messages) => {
      turns += 1
      if (turns === 1) return turn([
        call('get_nodes', { screenId: 'screen-login', parentId: '2:2', depth: '3' }, 'invalid-depth'),
        call('get_nodes', { screenId: 'screen-login', parentId: '2:2', depth: '2', offset: '-1' }, 'invalid-offset'),
        call('get_nodes', { screenId: 'screen-login', parentId: 'unknown', depth: '2' }, 'invalid-root'),
        call('get_nodes', { screenId: 'other-screen', parentId: '2:2', depth: '2' }, 'uncited-screen')
      ])
      for (const id of ['invalid-depth', 'invalid-offset', 'invalid-root', 'uncited-screen']) assert.match(messages.find((message) => message.toolCallId === id)!.content, /depth|offset|exact known|Rejected/)
      return turn([call('report_phase', { outcome: 'blocked', reason: 'Missing approved component evidence after invalid read checks.', summary: 'No guessed node mapping.' })])
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan().replace('Use: TextField and Button', 'Use: screen:screen-login, TextField and Button'), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.state.todos['login-form']?.edits, 0)
    assert.equal(result.state.taskProgress?.reads, 4)
  })

  it('explicitly rehydrates preparation on Retry instead of replaying obsolete delivery success', async () => {
    const ready = setup()
    let paused = false
    const first = harness(async () => turn([call('prepare_task', { documents: '' }, 'previous-delivery')]), (name, input) => name === 'glob_files' && input.format === 'page' ? { ok: true, text: JSON.stringify({ files: ['README.md'], next: null }) } : null, emptyAgentState(), { autoContext: false })
    first.io.cancelled = () => paused
    const saved = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: first.io, persist: async (state) => { if (state.todos['login-form']?.context?.documents.includes('README.md')) paused = true } })
    assert.equal(saved.state.todos['login-form']?.context?.ready, false)
    const retry = harness(async (messages, tools) => {
      assert.equal(messages.some((message) => message.toolCallId === 'previous-delivery'), false)
      const progress = messages.find((message) => message.name === 'task_progress')?.content ?? ''
      assert.match(progress, /prepare_task.*documents|documents.*prepare_task/i)
      assert.equal(tools.some((tool) => tool.function.name === 'prepare_task'), true)
      return turn([call('report_phase', { outcome: 'blocked', reason: 'Stopped after verifying consistent preparation recovery.', summary: 'Regression check complete.' })])
    }, undefined, emptyAgentState(), { autoContext: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan(), state: readAgentState(JSON.parse(agentStateText(saved.state))), io: retry.io })
    assert.match(result.message, /consistent preparation recovery/)
    const exploring = harness(async () => turn([call('read_file', { path: 'src/auth/LoginForm.tsx' })]), undefined, emptyAgentState(), { autoContext: false })
    const staleReason = readAgentState(JSON.parse(agentStateText(saved.state)))
    staleReason.taskProgress!.stopReason = 'time'
    const exhausted = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan(), state: staleReason, io: exploring.io })
    assert.match(exhausted.message, /6\/6 preparation turns, 0\/2 approach turns/)
    assert.equal(exhausted.state.taskProgress?.stopReason, 'preparation')
  })

  for (const action of ['prepare', 'diagnostics', 'empty', 'noop-edit', 'noop-write', 'failed-edit']) it(`does not renew implementation allowance for ${action}`, async () => {
    const ready = setup()
    let turns = 0
    const box = harness(async () => {
      turns += 1
      if (turns > 8) return { content: '', toolCalls: [], failed: true, message: 'Unexpected allowance refill.' }
      if (action === 'empty') return turn([])
      if (action === 'prepare') return turn([call('prepare_task', { summary: 'Implement the approved form, then validate the behavior.' }, `prepare-again-${turns}`)])
      if (action === 'diagnostics') return turn([call('diagnostics', { paths: 'src/auth/LoginForm.tsx' }, `diagnostics-${turns}`)])
      if (action === 'noop-write') return turn([call('write_file', { path: 'src/auth/LoginForm.tsx', contents: 'existing content' }, `noop-${turns}`)])
      return turn([call('edit_file', { path: 'src/auth/LoginForm.tsx', old_string: 'existing content', new_string: action === 'noop-edit' ? 'existing content' : 'updated content' }, `edit-${turns}`)])
    }, (name, input) => {
      if (name === 'read_file' && input.path === 'src/auth/LoginForm.tsx') return { ok: true, text: 'existing content' }
      if (name === 'edit_file') return { ok: false, text: 'The current replacement could not be saved.' }
      return null
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.match(result.message, /no implementation progress/)
    assert.equal(turns, 8)
    assert.equal(result.state.taskProgress?.turns, 8)
    assert.equal(result.state.taskProgress?.revision, 0)
    assert.equal(result.state.todos['login-form']?.edits, 0)
    assert.deepEqual(result.state.phaseFiles, [])
  })

  it('preserves consumed allowance and compact progress across Stop and repeated Retry', async () => {
    const ready = setup()
    let stopped = false
    const first = harness(async () => turn([call('diagnostics', { paths: 'src/auth/LoginForm.tsx' })]))
    first.io.cancelled = () => stopped
    const paused = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: first.io, persist: async (state) => { if (state.taskProgress?.turns === 4) stopped = true } })
    assert.equal(paused.code, 0)
    assert.equal(paused.state.taskProgress?.turns, 4)
    const retry = harness(async (messages, tools) => {
      assert.match(messages.find((message) => message.name === 'task_progress')?.content ?? '', /remaining|allowance/i)
      assert.equal(tools.some((tool) => ['glob_files', 'grep_repo', 'list_dir'].includes(tool.function.name)), false)
      return turn([call('diagnostics', { paths: 'src/auth/LoginForm.tsx' })])
    })
    const restored = readAgentState(JSON.parse(agentStateText(paused.state)))
    restored.messages = compactMessages([...restored.messages, ...bloatedHistory('x'.repeat(20_000))], 12_000)
    assert.equal(restored.messages.filter((message) => message.name === 'task_progress').length, 1)
    const exhausted = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan(), state: restored, io: retry.io })
    assert.equal(retry.calls, 4)
    assert.equal(exhausted.state.taskProgress?.turns, 8)
    let rediscovery = 0
    const again = harness(async () => { throw new Error('Retry must not renew an exhausted implementation allowance.') }, (name) => { if (name === 'glob_files') rediscovery += 1; return null }, emptyAgentState(), { autoContext: false })
    const blocked = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan(), state: readAgentState(JSON.parse(agentStateText(exhausted.state))), io: again.io })
    assert.equal(again.calls, 0)
    assert.equal(rediscovery, 0)
    assert.match(blocked.message, /Restart generation/)
    assert.equal((again.events.at(-1) as { restartRequired?: boolean }).restartRequired, true)
    assert.equal(blocked.state.budgetExhausted, false)
    assert.equal(blocked.state.taskProgress?.stopReason, 'nonprogress')
  })

  it('renews allowance only after a real owned content change', async () => {
    const ready = setup()
    let steps = 0
    const box = harness(async () => {
      steps += 1
      if (steps <= 7) return turn([call('diagnostics', { paths: 'src/auth/LoginForm.tsx' }, `diagnostic-${steps}`)])
      if (steps === 8) return turn([call('write_file', { path: 'src/auth/LoginForm.tsx', contents: 'corrected form' })])
      return turn([call('report_phase', { outcome: 'blocked', reason: 'Missing approved response schema after the form correction.', summary: 'Form corrected.' })])
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(steps, 9)
    assert.equal(result.state.taskProgress?.revision, 1)
    assert.equal(result.state.taskProgress?.turns, 1)
    assert.equal(result.state.taskProgress?.reads, 0)
    assert.equal(result.state.taskProgress?.warned, false)
    assert.equal(result.state.todos['login-form']?.edits, 1)
  })

  for (const changed of [true, false]) it(`compares saved content for an older tool response without mutation metadata: changed=${changed}`, async () => {
    const ready = setup()
    let current = 'existing form'
    let steps = 0
    const box = harness(async () => {
      steps += 1
      return turn([steps === 1 ? call('write_file', { path: 'src/auth/LoginForm.tsx', contents: 'corrected form' }) : call('report_phase', { outcome: 'blocked', reason: 'Missing approved response schema.', summary: 'Stopped for missing evidence.' })])
    })
    const original = box.io.call
    box.io.call = async (name, input, options) => {
      if (name === 'read_file' && input.path === 'src/auth/LoginForm.tsx') return { ok: true, text: current }
      if (name === 'write_file') { if (changed) current = input.contents!; return { ok: true, text: 'Tool completed.' } }
      return original(name, input, options)
    }
    const result = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.state.todos['login-form']?.edits, changed ? 1 : 0)
    assert.equal(result.state.taskProgress?.revision, changed ? 1 : 0)
  })

  it('reuses retained complete evidence only after fresh content confirms it is unchanged', async () => {
    const ready = setup()
    let steps = 0
    let current = 'original source'
    const box = harness(async (messages) => {
      steps += 1
      if (steps === 3) current = 'externally updated source'
      if (steps === 4) {
        assert.match(messages.find((message) => message.toolCallId === 'read-2')?.content ?? '', /unchanged.*read-1/)
        assert.match(messages.find((message) => message.toolCallId === 'read-3')?.content ?? '', /externally updated source/)
        return turn([call('report_phase', { outcome: 'blocked', reason: 'Missing approved response schema.', summary: 'Evidence reviewed.' })])
      }
      return turn([call('read_file', { path: 'src/auth/LoginForm.tsx' }, `read-${steps}`)])
    }, (name, input) => name === 'read_file' && input.path === 'src/auth/LoginForm.tsx' ? { ok: true, text: current } : null)
    const result = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.state.taskProgress?.reads, 3)
    assert.equal(result.state.taskProgress?.evidence.length, 2)
  })

  for (const scenario of ['pass', 'build-failure', 'review-failure', 'review-unavailable', 'changed-during-review', 'missing-reads']) it(`independently verifies unchanged files: ${scenario}`, async () => {
    const ready = setup()
    let reviewed = false
    let builds = 0
    let writes = 0
    const box = harness(async (messages, tools) => {
      const context = messages.find((message) => message.name === 'design_context')?.content ?? ''
      if (context.includes('Independent no-change verification')) {
        reviewed = true
        assert.deepEqual(tools.map((tool) => tool.function.name), ['report_goal'])
        assert.match(context, /Existing file contents/)
        if (scenario === 'review-unavailable') return { content: '', toolCalls: [], failed: true, message: 'Verification provider unavailable.' }
        return turn([call('report_goal', { outcome: scenario === 'review-failure' ? 'fail' : 'pass', summary: scenario === 'review-failure' ? 'Missing approved error state.' : 'The owned files satisfy the approved goal.' })])
      }
      if (context.includes('Implement todo login-api')) return { content: '', toolCalls: [], failed: true, message: 'Stopped after verifying the existing form.' }
      if (scenario !== 'missing-reads' && !messages.some((message) => message.toolCallId === 'current-form')) return turn([call('read_file', { path: 'src/auth/LoginForm.tsx' }, 'current-form')])
      return turn([call('report_phase', { outcome: 'unchanged', summary: 'The current form already implements the approved behavior.' })])
    }, (name, input) => {
      if (name === 'write_file' || name === 'edit_file') writes += 1
      if (name === 'shell') { builds += 1; if (scenario === 'build-failure') return { ok: false, text: 'The current project does not build.' } }
      if (name === 'read_file' && input.path === 'src/auth/LoginForm.tsx') return { ok: true, text: scenario === 'changed-during-review' && reviewed ? 'changed externally' : 'existing approved form implementation' }
      return null
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(writes, 0)
    if (scenario === 'pass') {
      assert.equal(result.state.todos['login-form']?.stage, 'completed')
      assert.equal(result.state.todos['login-form']?.edits, 0)
      assert.equal(result.state.todos['login-form']?.checks.some((check) => check.ok && check.check.includes('no-change')), true)
      assert.equal(builds, 1)
    } else assert.notEqual(result.state.todos['login-form']?.stage, 'completed')
    if (scenario === 'missing-reads') assert.equal(reviewed, false)
    if (scenario === 'review-unavailable') {
      assert.equal(result.state.taskProgress?.stopReason, 'verification_unavailable')
      assert.equal(result.state.taskProgress?.pass, 1)
      assert.equal(box.calls, 3)
    }
  })

  for (const mixed of [false, true]) it(`completes owned-file accounting, behavior review and final validation with verified unchanged files: mixed=${mixed}`, async () => {
    const ready = setup()
    let reviews = 0
    const box = harness(async (messages) => {
      const context = messages.find((message) => message.name === 'design_context')?.content ?? ''
      const has = (id: string) => messages.some((message) => message.toolCallId === id)
      if (context.includes('Independent no-change verification')) { reviews += 1; return turn([call('report_goal', { outcome: 'pass', summary: 'Every current owned file satisfies the approved goal.' })]) }
      if (context.includes('Behavior goal for')) {
        if (!has('goal-files')) return turn(['docs/planning/implementation-plan.md', 'src/auth/LoginForm.tsx', 'src/auth/login-api.ts', 'src/auth/login-api.test.ts'].map((path, index) => call('read_file', { path }, index === 0 ? 'goal-files' : `goal-${index}`)))
        return turn([call('report_goal', { outcome: 'pass', summary: 'The current files satisfy the complete behavior goal.' })])
      }
      const form = context.includes('Implement todo login-form')
      if (mixed && !form && !has('changed-api')) return turn([call('write_file', { path: 'src/auth/login-api.ts', contents: 'corrected API implementation' }, 'changed-api')])
      if (mixed && !form && !has('early-report')) return turn([call('report_phase', { summary: 'Only one owned file changed.' }, 'early-report')])
      if (mixed && !form) assert.match(messages.find((message) => message.toolCallId === 'early-report')?.content ?? '', /login-api\.test\.ts/)
      if (!has('owned-files')) return turn((form ? ['src/auth/LoginForm.tsx'] : ['src/auth/login-api.ts', 'src/auth/login-api.test.ts']).map((path, index) => call('read_file', { path }, index === 0 ? 'owned-files' : `owned-${index}`)))
      return turn([call('report_phase', { outcome: 'unchanged', summary: 'The remaining owned files already satisfy their approved goals.' })])
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.code, 0, result.message)
    assert.equal(result.state.matched, true)
    assert.equal(reviews, 2)
    assert.equal(result.state.edits, mixed ? 1 : 0)
    assert.equal(result.state.todos['login-api']?.stage, 'completed')
    assert.equal(result.state.behaviors['login-submit']?.stage, 'completed')
    assert.equal(result.state.behaviors['login-submit']?.written.length, 3)
  })

  it('bounds a real automatic repair even after the first pass wrote its owned files', async () => {
    const ready = setup()
    let goals = 0
    let repairReads = 0
    const box = harness(async (messages) => {
      const context = messages.find((message) => message.name === 'design_context')?.content ?? ''
      const has = (id: string) => messages.some((message) => message.toolCallId === id)
      if (context.includes('Behavior goal for')) {
        if (!has('goal-files')) return turn(['docs/planning/implementation-plan.md', 'src/auth/LoginForm.tsx', 'src/auth/login-api.ts', 'src/auth/login-api.test.ts'].map((path, index) => call('read_file', { path }, index === 0 ? 'goal-files' : `goal-${index}`)))
        goals += 1
        return turn([call('report_goal', { outcome: 'fail', summary: 'The approved API error is not displayed.' })])
      }
      if (goals > 0) {
        repairReads += 1
        if (repairReads > 8) return { content: '', toolCalls: [], failed: true, message: 'Repair did not enforce progress.' }
        return turn([call('read_file', { path: `src/variation-${repairReads}.ts` }, `repair-${repairReads}`)])
      }
      const files = context.includes('Implement todo login-form') ? ['src/auth/LoginForm.tsx'] : ['src/auth/login-api.ts', 'src/auth/login-api.test.ts']
      if (!has('first-write')) return turn(files.map((path, index) => call('write_file', { path, contents: 'first implementation' }, index === 0 ? 'first-write' : `first-${index}`)))
      return turn([call('report_phase', { summary: 'Initial implementation written.' })])
    })
    const result = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.code, 1)
    assert.match(result.message, /no implementation progress/)
    assert.equal(repairReads, 8)
    assert.equal(goals, 1)
    assert.equal(result.state.todos['login-form']?.edits, 1)
    assert.deepEqual(result.state.phaseFiles, [])
    assert.equal(result.state.taskProgress?.revision, 0)
  })

  it('preflights oversized read batches and settles every call without dispatching the rejected tail', async () => {
    const ready = setup()
    let reads = 0
    const box = harness(async (messages) => {
      const context = messages.find((message) => message.name === 'design_context')?.content ?? ''
      if (!/Implementation approach:\n\S/.test(context)) return turn([call('prepare_task', { summary: 'Inspect the existing form and implement the error state.' })])
      return turn(Array.from({ length: 24 }, (_, index) => call('read_file', { path: `src/file-${index}.tsx` }, `batch-${index}`)))
    }, (name, input) => { if (name === 'read_file' && input.path.startsWith('src/file-')) reads += 1; return null }, emptyAgentState(), { autoContext: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(reads, 16)
    assert.match(result.message, /no implementation progress/)
    for (let index = 0; index < 24; index += 1) assert.equal(result.state.messages.filter((message) => message.role === 'tool' && message.toolCallId === `batch-${index}`).length, 1)
    assert.equal(result.state.taskProgress?.reads, 16)
  })

  it('stops on an explicit missing-evidence blocker without replaying automatic repair', async () => {
    const ready = setup()
    const box = harness(async () => turn([call('report_phase', { outcome: 'blocked', reason: 'Missing approved contact response schema.', summary: 'Cannot implement safely.' })]))
    const result = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.code, 1)
    assert.match(result.message, /Missing approved contact response schema/)
    assert.equal(box.calls, 1)
    assert.equal(result.state.taskProgress?.stopReason, 'information_missing')
    assert.equal(result.state.todos['login-form']?.stage, 'blocked')
    assert.equal(result.state.todos['login-api']?.stage, 'pending')
  })

  it('bounds mixed exploration in a resumed pass despite edit credit from an earlier pass', async () => {
    const ready = setup()
    let exploration = 0
    let writes = 0
    const box = harness(async (messages) => {
      const context = messages.find((message) => message.name === 'design_context')?.content ?? ''
      if (!/Implementation approach:\n\S/.test(context)) return turn([call('prepare_task', { summary: 'Read the existing form, implement the approved API error handling, then validate the form.' })])
      exploration += 1
      if (exploration > 8) return { content: '', toolCalls: [], failed: true, message: 'The harness allowed another unproductive request.' }
      const tools = ['read_file', 'glob_files', 'grep_repo']
      return turn([call(tools[(exploration - 1) % tools.length]!, { path: `src/variation-${exploration}.tsx`, pattern: `variation-${exploration}` }, `explore-${exploration}`)])
    }, (name) => { if (name === 'write_file' || name === 'edit_file') writes += 1; return null }, emptyAgentState(), { autoContext: false })
    const result = await runAgentHarness({
      ...ready, cursorPlan: behaviorPlan(), io: box.io,
      state: { ...emptyAgentState(), emptyBuild: true, activeScreen: 'login-form', phaseKind: 'coding', screenEdits: 2, edits: 2, todos: { 'login-form': { stage: 'repairing', edits: 1, checks: [] } }, messages: [{ role: 'user', name: 'design_context', content: 'Resume the approved form task.' }] }
    })
    assert.equal(result.code, 1)
    assert.match(result.message, /no .*progress|without .*change/i)
    assert.equal(exploration, 8)
    assert.equal(writes, 0)
    assert.equal(result.state.blocked?.taskId, 'login-form')
    assert.equal(box.events.some((event) => /remaining|without .*change/i.test(event.line ?? '')), true)
    assert.equal(result.state.todos['login-api']?.stage, 'pending')
  })

  it('starts fresh bounded preparation after a failed goal without inheriting exhausted approach turns', async () => {
    const ready = setup()
    let goals = 0
    const box = harness(async (messages) => {
      const context = messages.find((message) => message.name === 'design_context')?.content ?? ''
      const read = (id: string) => messages.some((message) => message.toolCallId === id)
      if (context.includes('Behavior goal for')) {
        if (!read('goal-files')) return turn([
          call('read_file', { path: 'docs/planning/implementation-plan.md' }, 'goal-files'),
          call('read_file', { path: 'src/auth/LoginForm.tsx' }, 'goal-form'),
          call('read_file', { path: 'src/auth/login-api.ts' }, 'goal-api'),
          call('read_file', { path: 'src/auth/login-api.test.ts' }, 'goal-test')
        ])
        goals += 1
        return turn([call('report_goal', { outcome: goals === 1 ? 'fail' : 'pass', summary: goals === 1 ? 'Missing API error.' : 'Error shown.' })])
      }
      if (!context.includes('Document: README.md')) return turn([call('prepare_task', { documents: '' })])
      if (!read('inspect-current')) return turn([call('read_file', { path: 'src/auth/LoginForm.tsx' }, 'inspect-current')])
      if (!/Implementation approach:\n\S/.test(context)) return turn([call('prepare_task', { summary: 'Implement the approved file and API error handling, then validate the behavior.' })])
      const form = context.includes('Implement todo login-form')
      if (!read('owned-write')) return turn([call('write_file', { path: form ? 'src/auth/LoginForm.tsx' : 'src/auth/login-api.ts', contents: 'export {}' }, 'owned-write')])
      if (!form && !read('owned-test')) return turn([call('write_file', { path: 'src/auth/login-api.test.ts', contents: 'export {}' }, 'owned-test')])
      return turn([call('report_phase', { summary: 'done' })])
    }, (name, input) => name === 'glob_files' && input.format === 'page' ? { ok: true, text: JSON.stringify({ files: ['README.md'], next: null }) } : null, emptyAgentState(), { autoContext: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.code, 0, result.message)
    assert.equal(goals, 2)
    assert.equal(result.state.todos['login-form']?.edits, 2)
    assert.equal(result.state.todos['login-form']?.context?.preparationTurns, 2)
  })

  it('rejects a v2 todo write outside its declared file list', async () => {
    const ready = setup()
    const attempted: string[] = []
    let sawRejectedWrite = false
    const box = harness(async (messages) => {
      const text = messages.map((message) => message.content).join('\n')
      const wrote = (id: string) => messages.some((message) => message.toolCallId === id)
      if (text.includes('Implement todo login-form')) {
        sawRejectedWrite = messages.some((message) => message.toolCallId === 'out-of-scope' && message.content.includes('may only write its declared Files'))
        if (!wrote('out-of-scope')) return turn([call('write_file', { path: 'src/auth/login-api.ts', contents: 'wrong' }, 'out-of-scope')])
        if (!wrote('write-form')) return turn([call('write_file', { path: 'src/auth/LoginForm.tsx', contents: 'export {}\n' }, 'write-form')])
        return turn([call('report_phase', { summary: 'form done' })])
      }
      if (text.includes('Implement todo login-api')) {
        return { content: '', toolCalls: [], failed: true, message: 'Stopped after verifying file ownership.' }
      }
      if (text.includes('Behavior goal for')) return turn([call('report_goal', { outcome: 'pass', summary: 'done' })])
      return turn([call('attempt_completion', { summary: 'done' })])
    }, (name, input) => {
      if (name === 'write_file') attempted.push(input.path ?? '')
      return name === 'write_file' ? { ok: true, text: `Wrote ${input.path}.` } : null
    }, emptyAgentState(), { autoLead: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: versionedBehaviorPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.code, 1)
    assert.equal(result.message, 'Stopped after verifying file ownership.')
    assert.equal(sawRejectedWrite, true)
    assert.deepEqual(attempted, ['src/auth/LoginForm.tsx'])
  })

  it('writes both file todos, rejects an early report, and passes the goal only after the created files and decision are read', async () => {
    const ready = setup()
    const rejected: string[] = []
    const box = harness(async (messages) => {
      const text = messages.map((message) => message.content).join('\n')
      if (text.includes('Write every file for this todo')) rejected.push(text)
      const wrote = (id: string) => messages.some((message) => message.toolCallId === id)
      if (text.includes('Behavior goal for')) {
        if (!wrote('goal-early')) return turn([call('report_goal', { outcome: 'pass', summary: 'too early' }, 'goal-early')])
        if (!wrote('read-plan')) return turn([call('read_file', { path: 'docs/planning/implementation-plan.md' }, 'read-plan')])
        if (!wrote('read-form')) return turn([call('read_file', { path: 'src/auth/LoginForm.tsx' }, 'read-form')])
        if (!wrote('read-api')) return turn([call('read_file', { path: 'src/auth/login-api.ts' }, 'read-api')])
        if (!wrote('read-test')) return turn([call('read_file', { path: 'src/auth/login-api.test.ts' }, 'read-test')])
        return turn([call('report_goal', { outcome: 'pass', summary: 'The API error is shown.' }, 'goal-pass')])
      }
      if (text.includes('Implement todo login-form')) {
        if (!wrote('report-form-early')) return turn([call('report_phase', { summary: 'early' }, 'report-form-early')])
        if (!wrote('write-form')) return turn([call('write_file', { path: 'src/auth/LoginForm.tsx', contents: 'export {}\n' }, 'write-form')])
        return turn([call('report_phase', { summary: 'form' }, 'report-form')])
      }
      if (!wrote('write-api')) return turn([call('write_file', { path: 'src/auth/login-api.ts', contents: 'export {}\n' }, 'write-api')])
      if (!wrote('report-api-early')) return turn([call('report_phase', { summary: 'early api' }, 'report-api-early')])
      if (!wrote('write-test')) return turn([call('write_file', { path: 'src/auth/login-api.test.ts', contents: 'test("api", () => {})\n' }, 'write-test')])
      return turn([call('report_phase', { summary: 'api' }, 'report-api')])
    }, (name, input) => {
      if (name === 'write_file' || name === 'edit_file') return { ok: true, text: `Wrote ${input.path}.` }
      return null
    }, emptyAgentState(), { autoLead: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.code, 0, result.message)
    assert.match(rejected.join('\n'), /Write every file for this todo before report_phase: src\/auth\/login-api\.test\.ts/)
    assert.equal(result.state.behaviors['login-submit']?.stage, 'completed')
    assert.equal(result.state.screenNotes.find((note) => note.screenId === 'goal:login-submit')?.status, 'pass')
  })

  it('repairs a failed behavior goal once', async () => {
    const ready = setup()
    let goals = 0
    let formWrites = 0
    const box = harness(async (messages) => {
      const text = messages.map((message) => message.content).join('\n')
      const wrote = (id: string) => messages.some((message) => message.toolCallId === id)
      if (text.includes('Behavior goal for')) {
        if (!wrote('read-plan')) return turn([call('read_file', { path: 'docs/planning/implementation-plan.md' }, 'read-plan')])
        if (!wrote('read-form')) return turn([call('read_file', { path: 'src/auth/LoginForm.tsx' }, 'read-form')])
        if (!wrote('read-api')) return turn([call('read_file', { path: 'src/auth/login-api.ts' }, 'read-api')])
        if (!wrote('read-test')) return turn([call('read_file', { path: 'src/auth/login-api.test.ts' }, 'read-test')])
        goals += 1
        return turn([call('report_goal', { outcome: goals === 1 ? 'fail' : 'pass', summary: goals === 1 ? 'The error is missing.' : 'The error is shown.' }, `goal-${goals}`)])
      }
      if (text.includes('Implement todo login-form')) {
        formWrites += 1
        if (!wrote('write-form')) return turn([call('write_file', { path: 'src/auth/LoginForm.tsx', contents: `export const version = ${formWrites}\n` }, 'write-form')])
        return turn([call('report_phase', { summary: 'form' }, 'report-form')])
      }
      if (!wrote('write-api')) return turn([call('write_file', { path: 'src/auth/login-api.ts', contents: 'export {}\n' }, 'write-api')])
      if (!wrote('write-test')) return turn([call('write_file', { path: 'src/auth/login-api.test.ts', contents: 'test("api", () => {})\n' }, 'write-test')])
      return turn([call('report_phase', { summary: 'api' }, 'report-api')])
    }, (name, input) => name === 'write_file' ? { ok: true, text: `Wrote ${input.path}.` } : null, emptyAgentState(), { autoLead: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.code, 0, result.message)
    assert.equal(goals, 2)
    assert.equal(formWrites >= 2, true)
  })

  it('resumes a goal checkpoint without replaying a completed file todo', async (context) => {
    const ready = setup()
    context.mock.timers.enable({ apis: ['setInterval'] })
    const seen: string[] = []
    const box = harness(async (messages) => {
      if (seen.length === 0) context.mock.timers.tick(15_000)
      const text = messages.map((message) => message.content).join('\n')
      seen.push(text)
      const wrote = (id: string) => messages.some((message) => message.toolCallId === id)
      if (!wrote('read-plan')) return turn([call('read_file', { path: 'docs/planning/implementation-plan.md' }, 'read-plan')])
      if (!wrote('read-form')) return turn([call('read_file', { path: 'src/auth/LoginForm.tsx' }, 'read-form')])
      if (!wrote('read-api')) return turn([call('read_file', { path: 'src/auth/login-api.ts' }, 'read-api')])
      if (!wrote('read-test')) return turn([call('read_file', { path: 'src/auth/login-api.test.ts' }, 'read-test')])
      return turn([call('report_goal', { outcome: 'pass', summary: 'The API error is shown.' }, 'goal-pass')])
    }, () => null, emptyAgentState(), { autoLead: false })
    const saved = {
      ...emptyAgentState(),
      emptyBuild: true,
      phaseKind: 'goal' as const,
      activeScreen: 'goal:login-submit',
      behaviors: { 'login-submit': { stage: 'goal' as const, written: ['src/auth/LoginForm.tsx', 'src/auth/login-api.ts', 'src/auth/login-api.test.ts'], summary: '' } },
      screenNotes: [
        { screenId: 'login-form', status: 'pass' as const, note: 'written', attempts: 1 },
        { screenId: 'login-api', status: 'pass' as const, note: 'written', attempts: 1 }
      ],
      messages: [{ role: 'user' as const, name: 'design_context' as const, content: 'Behavior goal for login-submit.\nGoal: Show the API error under the form.' }]
    }
    const result = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan(), state: readAgentState(JSON.parse(agentStateText(saved))), io: box.io })
    assert.equal(result.code, 0, result.message)
    assert.equal(seen.some((text) => text.includes('Implement todo login-form')), false)
    assert.match(seen[0]!, /Behavior goal for login-submit/)
    assert.match(seen[0]!, /Show the API error under the form/)
    assert.match(seen[0]!, /format: page/)
    assert.match(seen[0]!, /offset 0/)
    const waits = box.events.filter((event) => event.operation === 'model' && event.taskId === 'goal:login-submit')
    assert.ok(waits.length > 0)
    assert.ok(waits.some((event) => /Waiting for model \(/.test(event.label ?? '')))
    assert.ok(waits.every((event) => event.label?.includes('login-submit: Checking goal: Waiting for model')))
    assert.equal(result.state.screenNotes.find((note) => note.screenId === 'login-form')?.attempts, 1)
  })

  it('keeps whole-application validation visible while a long-plan review recovers complete evidence', async (context) => {
    const ready = setup()
    const plan = versionedBehaviorPlan()
    const paths = readCursorPlan(plan)!.flatMap((todo) => todo.files)
    const sources = new Map(paths.map((path) => [path, `export const source = '${'x'.repeat(13_000)}';`]))
    sources.set('docs/planning/implementation-plan.md', `${plan}\n<!--${' approved guidance '.repeat(800)}-->`)
    const state: AgentState = {
      ...emptyAgentState(), emptyBuild: true,
      screenNotes: ['login-form', 'login-api'].map((screenId) => ({ screenId, status: 'pass', note: 'Generated.', attempts: 1 })),
      behaviors: { 'login-submit': { stage: 'files', written: paths, summary: '' } }
    }
    context.mock.timers.enable({ apis: ['setInterval'] })
    let turns = 0
    let builds = 0
    const box = harness(async (messages) => {
      const opening = messages.find((message) => message.name === 'design_context')!.content
      assert.match(opening, /Whole-application review/)
      assert.match(messages[0]!.content, /format: page from offset 0/)
      const read = (id: string) => messages.some((message) => message.toolCallId === id)
      turns += 1
      if (turns === 1) context.mock.timers.tick(15_000)
      if (!read('partial-plan')) return turn([call('read_file', { path: 'docs/planning/implementation-plan.md' }, 'partial-plan')])
      if (!read('early-goal')) return turn([call('report_phase', { summary: 'pass: Premature pass.' }, 'early-goal')])
      const rejection = messages.find((message) => message.toolCallId === 'early-goal')!.content
      assert.match(rejection, /Complete-read evidence is missing/)
      assert.match(rejection, /format: page from offset 0/)
      assert.match(rejection, /Line windows and truncated reads/)
      for (let offset = 0; offset < Math.max(...[...sources.values()].map((source) => source.length)); offset += 6000) {
        const pending = [...sources].filter(([path, source]) => offset < source.length && !read(`${path}-${offset}`))
        if (pending.length > 0) return turn(pending.map(([path]) => call('read_file', { path, format: 'page', offset: String(offset) }, `${path}-${offset}`)))
      }
      return turn([call('report_phase', { summary: 'pass: All current files and the complete application were reviewed.' }, 'complete-goal')])
    }, (name, input) => {
      if (name === 'write_file' || name === 'edit_file') throw new Error('Review must not regenerate completed files.')
      if (name === 'read_file' && sources.has(input.path!)) {
        const source = sources.get(input.path!)!
        if (input.format !== 'page') return { ok: true, text: source }
        const offset = Number(input.offset)
        const content = source.slice(offset, offset + 6000)
        return { ok: true, text: JSON.stringify({ path: input.path, offset, content, total: source.length, next: offset + content.length < source.length ? offset + content.length : null }) }
      }
      if (name === 'shell' && input.args === 'run\nbuild') {
        assert.equal(box.events.some((event) => event.kind === 'task' && event.id?.startsWith('goal:')), false)
        builds += 1
      }
      return null
    }, state, { autoLead: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: plan, state, io: box.io })
    assert.equal(result.code, 0, result.message)
    assert.equal(result.state.matched, true)
    assert.equal(builds, 1)
    assert.equal(result.state.edits, 0)
    assert.equal(result.state.validation?.status, 'passed')
    assert.equal(result.state.validation?.review.status, 'passed')
    assert.equal(result.state.validation?.checks.find((check) => check.name === 'Production build')?.status, 'passed')
    assert.ok(box.events.some((event) => event.kind === 'validation' && event.validation?.review.status === 'running'))
    assert.ok(box.events.some((event) => event.kind === 'validation' && event.validation?.review.status === 'passed'))
    const restoredValidation = readAgentState(JSON.parse(agentStateText(result.state))).validation
    assert.deepEqual(restoredValidation, result.state.validation)
    const waits = box.events.filter((event) => event.operation === 'model' && event.taskId === 'validation-read')
    assert.ok(waits.some((event) => /Waiting for model \(/.test(event.label ?? '')))
    assert.ok(waits.every((event) => event.label?.startsWith('Validating application: Waiting for model')))
  })

  for (const paged of [false, true]) it(`resumes final read validation without source edits${paged ? ' and rejects partial evidence until every page is delivered' : ''}`, async () => {
    const ready = setup()
    const box = harness(async (messages) => {
      const read = (id: string) => messages.some((message) => message.toolCallId === id)
      assert.match(messages.find((message) => message.name === 'design_context')!.content, /Read these validation checks/)
      if (!read('read-plan')) return turn([call('read_file', { path: 'docs/planning/implementation-plan.md' }, 'read-plan')])
      if (paged) {
        if (!read('read-range')) return turn([call('read_file', { path: 'src/auth/LoginForm.tsx', start: '1', end: '1' }, 'read-range')])
        if (!read('range-report')) return turn([call('report_phase', { summary: 'pass' }, 'range-report')])
        assert.match(messages.find((message) => message.toolCallId === 'range-report')!.content, /Read the Decisions section/)
        if (!read('page-one')) return turn([call('read_file', { path: 'src/auth/LoginForm.tsx', format: 'page', offset: '0' }, 'page-one')])
        if (!read('page-report')) return turn([call('report_phase', { summary: 'pass' }, 'page-report')])
        assert.match(messages.find((message) => message.toolCallId === 'page-report')!.content, /Read the Decisions section/)
        if (!read('page-two')) return turn([call('read_file', { path: 'src/auth/LoginForm.tsx', format: 'page', offset: '6' }, 'page-two')])
      } else if (!read('read-form')) return turn([call('read_file', { path: 'src/auth/LoginForm.tsx' }, 'read-form')])
      return turn([call('report_phase', { summary: 'pass' })])
    }, (name, input) => name === 'read_file' && input.format === 'page' ? { ok: true, text: JSON.stringify({ path: input.path, offset: Number(input.offset), total: 10, content: input.offset === '0' ? 'export' : ' {};', next: input.offset === '0' ? 6 : null }) } : null, emptyAgentState(), { autoContext: false })
    const saved: AgentState = {
      ...emptyAgentState(), emptyBuild: true, phaseKind: 'validate', activeScreen: 'validation-read', edits: 1, builtEdits: 1,
      screenNotes: ['login-form', 'login-api', 'goal:login-submit'].map((screenId) => ({ screenId, status: 'pass', note: 'passed', attempts: 1 })),
      messages: [{ role: 'user', name: 'design_context', content: 'Read these validation checks.' }]
    }
    const result = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan(true), state: saved, io: box.io })
    assert.equal(result.code, 0, result.message)
    assert.equal(result.state.edits, 1)
    assert.equal(result.state.matched, true)
  })

  it('sends a failed read check outcome to the validation fix worker', async () => {
    const ready = setup()
    let readPasses = 0
    let goalPasses = 0
    let builds = 0
    let fixText = ''
    const box = harness(async (messages) => {
      const text = messages.map((message) => message.content).join('\n')
      const wrote = (id: string) => messages.some((message) => message.toolCallId === id)
      if (text.includes('The plan validation failed')) {
        fixText = text
        if (!wrote('fix-form')) return turn([call('edit_file', { path: 'src/auth/LoginForm.tsx', old_string: 'export {}', new_string: 'export const error = true\n' }, 'fix-form')])
        return turn([call('report_phase', { summary: 'fixed' }, 'report-fixed')])
      }
      if (text.includes('Read these validation checks')) {
        if (!wrote('read-plan')) return turn([call('read_file', { path: 'docs/planning/implementation-plan.md' }, 'read-plan')])
        if (!wrote('read-form')) return turn([call('read_file', { path: 'src/auth/LoginForm.tsx' }, 'read-form')])
        readPasses += 1
        return turn([call('report_phase', { summary: readPasses === 1 ? 'fail: missing error' : 'pass' }, `read-${readPasses}`)])
      }
      if (text.includes('Behavior goal for')) {
        if (!wrote('read-plan')) return turn([call('read_file', { path: 'docs/planning/implementation-plan.md' }, 'read-plan')])
        if (!wrote('read-form')) return turn([call('read_file', { path: 'src/auth/LoginForm.tsx' }, 'read-form')])
        if (!wrote('read-api')) return turn([call('read_file', { path: 'src/auth/login-api.ts' }, 'read-api')])
        if (!wrote('read-test')) return turn([call('read_file', { path: 'src/auth/login-api.test.ts' }, 'read-test')])
        goalPasses += 1
        return turn([call('report_goal', { outcome: 'pass', summary: 'shown' }, 'goal-pass')])
      }
      if (text.includes('Implement todo login-form')) {
        if (!wrote('write-form')) return turn([call('write_file', { path: 'src/auth/LoginForm.tsx', contents: 'export {}\n' }, 'write-form')])
        return turn([call('report_phase', { summary: 'form' }, 'report-form')])
      }
      if (!wrote('write-api')) return turn([call('write_file', { path: 'src/auth/login-api.ts', contents: 'export {}\n' }, 'write-api')])
      if (!wrote('write-test')) return turn([call('write_file', { path: 'src/auth/login-api.test.ts', contents: 'test("api", () => {})\n' }, 'write-test')])
      return turn([call('report_phase', { summary: 'api' }, 'report-api')])
    }, (name, input) => {
      if (name === 'shell' && input.args === 'run\nbuild') builds += 1
      if (name === 'write_file' || name === 'edit_file') return { ok: true, text: `Wrote ${input.path}.` }
      return null
    }, emptyAgentState(), { autoLead: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: behaviorPlan(true).replace('- build: The auth files compile.\n', ''), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.code, 0, result.message)
    assert.match(fixText, /The API error is visible under the form/)
    assert.equal(readPasses >= 2, true)
    assert.equal(goalPasses, 2)
    assert.equal(builds >= 2, true)
  })

  it('lets an architecture plan change files and passes the goal when the shell contains the mounted export', async () => {
    const ready = setup()
    const files = new Map<string, string>()
    let sawRecipe = false
    const box = harness(async (messages) => {
      const text = messages.map((message) => message.content).join('\n')
      const wrote = (id: string) => messages.some((message) => message.toolCallId === id)
      if (text.includes('Implement todo login-form')) {
        sawRecipe = text.includes('Project architecture:') && text.includes('Exports: LoginForm')
        if (!wrote('write-shell')) return turn([call('write_file', { path: 'src/App.tsx', contents: 'export function LoginForm() { return null }\n' }, 'write-shell')])
        return turn([call('report_phase', { summary: 'shell renders LoginForm' }, 'report-form')])
      }
      if (text.includes('Implement todo login-api')) return turn([call('report_phase', { summary: 'api helper is not needed for this goal' }, 'report-api')])
      if (!wrote('read-plan')) return turn([call('read_file', { path: 'docs/planning/implementation-plan.md' }, 'read-plan')])
      if (!wrote('read-shell')) return turn([call('read_file', { path: 'src/App.tsx' }, 'read-shell')])
      return turn([call('report_goal', { outcome: 'pass', summary: 'LoginForm is mounted.' }, 'goal-pass')])
    }, (name, input) => {
      if (name === 'write_file') {
        files.set(input.path ?? '', input.contents ?? '')
        return { ok: true, text: `Wrote ${input.path}.` }
      }
      if (name === 'read_file') return { ok: true, text: files.get(input.path ?? '') ?? 'export {}\n' }
      return null
    }, emptyAgentState(), { autoLead: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: architecturePlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.code, 0, result.message)
    assert.equal(sawRecipe, true)
    assert.equal(files.has('src/auth/LoginForm.tsx'), false)
    assert.equal(result.state.behaviors['login-submit']?.stage, 'completed')
  })

  it('fails an architecture goal when the shell does not contain the mounted name', async () => {
    const ready = setup()
    const files = new Map<string, string>([['src/App.tsx', 'export function Other() { return null }\n']])
    const box = harness(async (messages) => {
      const text = messages.map((message) => message.content).join('\n')
      const wrote = (id: string) => messages.some((message) => message.toolCallId === id)
      if (text.includes('Implement todo login-form') || text.includes('Implement todo login-api')) return turn([call('report_phase', { summary: 'files changed' }, 'report-files')])
      if (!wrote('read-plan')) return turn([call('read_file', { path: 'docs/planning/implementation-plan.md' }, 'read-plan')])
      if (!wrote('read-shell')) return turn([call('read_file', { path: 'src/App.tsx' }, 'read-shell')])
      return turn([call('report_goal', { outcome: 'pass', summary: 'LoginForm is mounted.' }, 'goal-pass')])
    }, (name, input) => {
      if (name === 'write_file') {
        files.set(input.path ?? '', input.contents ?? '')
        return { ok: true, text: `Wrote ${input.path}.` }
      }
      if (name === 'read_file') return { ok: true, text: files.get(input.path ?? '') ?? 'export {}\n' }
      return null
    }, emptyAgentState(), { autoLead: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: architecturePlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.code, 1)
    assert.match(result.message, /does not contain LoginForm/)
  })

  it('accepts a renamed export when the reported shell contains it and a project file exports it', async () => {
    const ready = setup()
    const files = new Map<string, string>()
    const box = harness(async (messages) => {
      const text = messages.map((message) => message.content).join('\n')
      const wrote = (id: string) => messages.some((message) => message.toolCallId === id)
      if (text.includes('Implement todo login-form')) {
        if (!wrote('write-home')) return turn([call('write_file', { path: 'src/screens/Home.tsx', contents: 'export function HomeScreen() { return null }\n' }, 'write-home')])
        if (!wrote('write-shell')) return turn([call('write_file', { path: 'src/App.tsx', contents: 'export function App() { return HomeScreen() }\n' }, 'write-shell')])
        return turn([call('report_phase', { summary: 'renamed the screen' }, 'report-form')])
      }
      if (text.includes('Implement todo login-api')) return turn([call('report_phase', { summary: 'unchanged api' }, 'report-api')])
      if (!wrote('read-plan')) return turn([call('read_file', { path: 'docs/planning/implementation-plan.md' }, 'read-plan')])
      if (!wrote('read-shell')) return turn([call('read_file', { path: 'src/App.tsx' }, 'read-shell')])
      if (!wrote('read-home')) return turn([call('read_file', { path: 'src/screens/Home.tsx' }, 'read-home')])
      return turn([call('report_goal', { outcome: 'pass', summary: 'HomeScreen is mounted.', shell: 'src/App.tsx', export: 'HomeScreen' }, 'goal-pass')])
    }, (name, input) => {
      if (name === 'write_file') {
        files.set(input.path ?? '', input.contents ?? '')
        return { ok: true, text: `Wrote ${input.path}.` }
      }
      if (name === 'read_file') return { ok: true, text: files.get(input.path ?? '') ?? 'export {}\n' }
      return null
    }, emptyAgentState(), { autoLead: false })
    const result = await runAgentHarness({ ...ready, cursorPlan: architecturePlan(), state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(result.code, 0, result.message)
    assert.equal(result.state.behaviors['login-submit']?.stage, 'completed')
  })
})

