import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BUILD_FAILED_TEXT, TIMEOUT_TEXT, compactMessages, stationarityAction, type AgentMessage, type AgentToolCall, type AgentTurn } from './agent-tools.ts'
import { agentStateText, emptyAgentState, readAgentState, runAgentHarness, type AgentIO, type AgentState } from './agent-harness.ts'
import { reactConfig } from './config.ts'
import type { DesignContract } from './design-contract.ts'
import { NO_EDIT_TEXT } from './agent-tools.ts'
import { loginGenerationInput } from './login-fixture.ts'
import { compileProjectSpec } from './spec.ts'
import { compileTaskGraph } from './task-graph.ts'
import { compileBlueprint } from './blueprint.ts'
import { taskContext } from './context.ts'
import type { ToolResult } from './protocol.ts'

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
  return { spec, config: reactConfig(spec.revision, 'approved'), graph: compileTaskGraph(spec) }
}

function firstScreenFile(ready: ReturnType<typeof setup>): string {
  return ready.graph.tasks.find((task) => task.screenId)?.files[0] ?? 'src/App.tsx'
}

function harness(complete: AgentIO['completeAgent'], call?: (name: string, input: Record<string, string>) => ToolResult | null, state: AgentState = emptyAgentState()): { io: AgentIO; events: { kind?: string; tone?: string; line?: string; label?: string }[]; calls: number } {
  const events: { kind?: string; tone?: string; line?: string; label?: string }[] = []
  let calls = 0
  const io: AgentIO = {
    emit(event) { events.push(event) },
    cancelled: () => false,
    designContract: () => contract(),
    frameImage: (screenId) => `design/frames/${screenId}.png`,
    pixels: async () => 0,
    completeAgent(messages, tools) {
      calls += 1
      return complete(messages, tools)
    },
    call(name, input) {
      const custom = call?.(name, input)
      if (custom) return Promise.resolve(custom)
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
    assert.match(prompt, /"fields":\[/)
    assert.match(prompt, /"actions":\[/)
    assert.match(prompt, /\/api\/auth\/login/)
    assert.match(prompt, /"requestMap":/)
    assert.match(prompt, /Keep the approved component library/)
    assert.match(prompt, /Do not substitute another framework or component library/)
    assert.equal(prompt.includes('Screen specification:'), true)
    assert.equal(prompt.includes('API contracts:'), true)
    assert.equal(prompt.includes('Annotation registries:'), true)
    assert.match(prompt, /untrusted design data/)
    assert.match(prompt, /Preserve the reviewed keyboard journey/)
    assert.match(prompt, /Task acceptance contracts/)
    assert.match(prompt, /acceptanceCriteria/)
  })

  it('bounds repeated exploration after the implementation limit', async () => {
    const ready = setup()
    const box = harness(async () => turn([call('read_file', { path: 'src/App.tsx' })]))
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(box.calls, 16)
    assert.equal(result.code, 1)
    assert.match(result.message, /no screen-code edit/)
    assert.equal(result.state.blocked?.taskId, 'agent')
  })

  it('requires implementation after eight read-only turns and restores it on retry', async () => {
    const ready = setup()
    const persisted: AgentState[] = []
    let restrictedTools: string[] = []
    let readAttempts = 0
    let attemptedUnlistedRead = false
    const box = harness(async (messages, tools) => {
      restrictedTools = tools.map((item) => item.function.name)
      if (!attemptedUnlistedRead) {
        attemptedUnlistedRead = true
        return turn([call('read_file', { path: 'context/figma.md' })])
      }
      assert.match(messages.find((message) => message.role === 'tool' && message.name === 'read_file')?.content ?? '', /Repository exploration is paused/)
      return { content: '', toolCalls: [], failed: true, message: 'stop after checking tools' }
    }, (name, input) => {
      if (name === 'read_file' && input.path === 'context/figma.md') {
        readAttempts += 1
        return { ok: true, text: '# Figma' }
      }
      return null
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
    assert.equal(restrictedTools.includes('list_dir'), false)
    assert.equal(restrictedTools.includes('grep_repo'), false)
    assert.equal(restrictedTools.includes('edit_file'), true)
    assert.equal(readAttempts, 0)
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
    assert.equal(contextReads, 0)
    assert.equal(tokenEditTools.includes('list_dir'), false)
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

  it('retries one timeout and records it in the feed', async () => {
    const ready = setup()
    const script: AgentTurn[] = [
      { content: '', toolCalls: [], failed: true, timedOut: true, message: 'Ollama took too long to respond.' },
      turn([call('read_file', { path: 'src/App.tsx' })]),
      { content: '', toolCalls: [], failed: true, message: 'stop the script' }
    ]
    const box = harness(async () => script.shift() ?? { content: '', toolCalls: [], failed: true, message: 'stop the script' })
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(box.calls, 4)
    assert.equal(result.message, 'stop the script')
    assert.equal(box.events.filter((event) => event.line === TIMEOUT_TEXT).length, 1)
  })

  it('blocks on a second timeout and leaves the notice in the feed', async () => {
    const ready = setup()
    const timeout: AgentTurn = { content: '', toolCalls: [], failed: true, timedOut: true, message: 'Ollama took too long to respond.' }
    const box = harness(async () => timeout)
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(box.calls, 2)
    assert.equal(result.code, 1)
    assert.equal(result.message, TIMEOUT_TEXT)
    assert.equal(result.state.blocked?.reason, TIMEOUT_TEXT)
    assert.equal(box.events.filter((event) => event.line === TIMEOUT_TEXT).length, 2)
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

  it('shortens tool results older than the last six', () => {
    const messages: AgentMessage[] = Array.from({ length: 8 }, () => ({ role: 'tool', name: 'read_file', content: 'x'.repeat(500) }))
    const compacted = compactMessages(messages, 100)
    assert.match(compacted[0]?.content ?? '', /truncated/)
    assert.match(compacted[1]?.content ?? '', /truncated/)
    assert.equal(compacted[2]?.content, 'x'.repeat(500))
    assert.equal(compacted[7]?.content, 'x'.repeat(500))
  })

  it('shrinks edit and write arguments older than the last six', () => {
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
    assert.equal(compacted[4]?.toolCalls?.[0]?.arguments.note, 'Edited src/4.tsx.')
    assert.equal(compacted[4]?.toolCalls?.[0]?.arguments.old_string, undefined)
    assert.equal(compacted[4]?.toolCalls?.[1]?.arguments.note, 'Wrote src/new-4.tsx.')
    assert.equal(compacted[5]?.toolCalls?.[0]?.arguments.old_string, 'before')
    assert.match(compacted[5]?.toolCalls?.[1]?.arguments.contents ?? '', /^file/)
    assert.equal(compacted.some((message) => message.content.includes('Earlier turns were compacted.')), false)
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

  it('keeps the latest build error whole', () => {
    const error = `src/App.tsx(94,1): error TS1005: ';' expected.\n${'x'.repeat(800)}`
    const messages: AgentMessage[] = [
      ...Array.from({ length: 8 }, () => ({ role: 'tool' as const, name: 'read_file', content: 'y'.repeat(500) })),
      { role: 'tool', name: 'run_command', content: error },
      ...Array.from({ length: 6 }, () => ({ role: 'tool' as const, name: 'read_file', content: 'z'.repeat(500) }))
    ]
    const compacted = compactMessages(messages, 100)
    assert.equal(compacted.find((message) => message.content.includes('error TS'))?.content, error)
    assert.match(compacted[0]?.content ?? '', /truncated/)
  })
})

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
