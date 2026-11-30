import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { compactMessages, stationarityAction, type AgentMessage, type AgentToolCall, type AgentTurn } from './agent-tools.ts'
import { emptyAgentState, readAgentState, runAgentHarness, type AgentIO, type AgentState } from './agent-harness.ts'
import { reactConfig } from './config.ts'
import type { DesignContract } from './design-contract.ts'
import { NO_EDIT_TEXT } from './agent-tools.ts'
import { loginGenerationInput } from './login-fixture.ts'
import { compileProjectSpec } from './spec.ts'
import { compileTaskGraph } from './task-graph.ts'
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

function harness(complete: AgentIO['completeAgent'], call?: (name: string, input: Record<string, string>) => ToolResult | null, state: AgentState = emptyAgentState()): { io: AgentIO; events: { kind?: string; tone?: string; line?: string; label?: string }[]; calls: number } {
  const events: { kind?: string; tone?: string; line?: string; label?: string }[] = []
  let calls = 0
  const io: AgentIO = {
    emit(event) { events.push(event) },
    cancelled: () => false,
    designContract: () => contract(),
    completeAgent(messages, tools) {
      calls += 1
      return complete(messages, tools)
    },
    call(name, input) {
      const custom = call?.(name, input)
      if (custom) return Promise.resolve(custom)
      if (name === 'browser' && input.action === 'measure') return Promise.resolve({ ok: true, text: MEASURED })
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
  it('stops when the same tool call is repeated', async () => {
    const ready = setup()
    const box = harness(async () => turn([call('read_file', { path: 'src/App.tsx' })]))
    const result = await runAgentHarness({ ...ready, state: { ...emptyAgentState(), emptyBuild: true }, io: box.io })
    assert.equal(box.calls, 16)
    assert.equal(result.code, 1)
    assert.match(result.message, /repeated/)
    assert.equal(result.state.blocked?.taskId, 'agent')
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
    let measures = 0
    const script = [
      turn([call('write_file', { path: 'src/App.tsx', contents: 'export {}\n' }, 'write')]),
      turn([call('attempt_completion', { summary: 'first' }, 'first')]),
      turn([call('attempt_completion', { summary: 'second' }, 'second')])
    ]
    const box = harness(async () => script.shift() ?? { content: '', toolCalls: [], failed: true, message: 'extra' }, (name, input) => {
      if (name === 'write_file') return { ok: true, text: 'Wrote src/App.tsx.' }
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
      agentMessages: [{ role: 'user', content: 'keep me' }]
    })
    const box = harness(async () => turn([call('attempt_completion', { summary: 'done' }, 'done')]))
    const result = await runAgentHarness({ ...ready, state: saved, io: box.io })
    assert.equal(result.code, 0)
    assert.equal(result.state.messages[0]?.content, 'keep me')
    assert.equal(result.state.messages.some((message) => message.content.includes('You are a coding agent')), false)
  })
})

describe('agent tool helpers', () => {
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
})
