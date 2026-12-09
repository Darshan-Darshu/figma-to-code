import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { AgentMessage, AgentToolCall, AgentTurn, ToolDefinition } from './agent-tools.ts'
import { emptyAgentState, runAgentHarness, type AgentIO } from './agent-harness.ts'
import { createArtifact } from './artifact.ts'
import { taskContext } from './context.ts'
import { reactConfig } from './config.ts'
import { loginGenerationInput } from './login-fixture.ts'
import { planningCompact } from './planning-harness.ts'
import { executePlanningTool, planningToolState } from './planning-tools.ts'
import { runPlanning } from './orchestrator.ts'
import { validatePlan } from './validate.ts'
import type { ToolResult } from './protocol.ts'

const UNIQUE_NODE = 'UNIQUE_NODE_TEXT'

function prepared() {
  const input = loginGenerationInput()
  input.project.plan.framework = 'react'
  return input
}

function turn(calls: AgentToolCall[], extra: Partial<AgentTurn> = {}): AgentTurn {
  return { content: '', toolCalls: calls, usage: { prompt: 2, completion: 1, cached: 4 }, ...extra }
}

function call(name: string, args: Record<string, string>, id = name): AgentToolCall {
  return { id, name, arguments: args }
}

function isLead(tools: ToolDefinition[]): boolean {
  return tools.length === 1 && tools[0]?.function.name === 'run_phase'
}

function phaseOf(messages: AgentMessage[]): string {
  return messages.find((message) => message.role === 'system')?.content.match(/Planning phase: (\w+)/)?.[1] ?? ''
}

function briefOf(messages: AgentMessage[]): string {
  return messages.find((message) => message.name === 'planning_brief')?.content ?? ''
}

function leadTurn(messages: AgentMessage[]): AgentTurn {
  const next = [...messages].reverse().find((message) => message.role === 'user')?.content.match(/Next stage: (\S+)/)?.[1] ?? ''
  return turn([call('run_phase', { stage: next, brief: 'stage' })])
}

function toolNames(messages: AgentMessage[]): string[] {
  return messages.filter((message) => message.role === 'tool').map((message) => message.name ?? '')
}

function planFromBrief(brief: string): string {
  const facts = brief.slice(brief.indexOf('Facts:\n') + 'Facts:\n'.length)
  const screens = [...facts.matchAll(/^screen:(\S+) route=(\S+) frame=\S+ text=(.*)$/gm)].map((match) => ({
    id: match[1] ?? '',
    route: match[2] === 'none' ? '' : match[2] ?? '',
    text: quoted(match[3] ?? '')
  }))
  const operations = [...facts.matchAll(/^operation:(\S+) (\S+) (\S+) fields=(.*)$/gm)].map((match) => ({
    id: match[1] ?? '',
    method: match[2] ?? '',
    path: match[3] ?? '',
    fields: (match[4] ?? '').split(',').filter((field) => field && field !== 'none')
  }))
  const documents = [...facts.matchAll(/^(document:\S+) excerpt="((?:\\.|[^"\\])*)"/gm)].map((match) => ({
    id: match[1] ?? '',
    excerpt: JSON.parse(`"${match[2] ?? ''}"`) as string
  }))
  const steps = screens.length > 0
    ? screens.map((screen) => ({ id: screen.id, title: screen.id, read: `screen:${screen.id}`, line: [screen.route, ...screen.text].filter(Boolean).join(' ') }))
    : documents.map((document) => ({ id: 'feature', title: 'Feature', read: document.id, line: document.excerpt.slice(0, 80) }))
  const documentSteps = documents.map((document) => ({ id: document.id.replace(/[:#]/g, '-'), title: 'Document', read: document.id, line: document.excerpt.slice(0, 80) }))
  const used = [...steps, ...documentSteps]
  const planned = used.length > 0 ? used : [{ id: 'feature', title: 'Feature', read: '', line: 'Implement the recorded behavior.' }]
  const operationLine = operations.map((operation) => `${operation.method} ${operation.path} fields ${operation.fields.join(' ')} (${`operation:${operation.id}`})`).join('\n')
  const todos = planned.map((step) => `  - id: ${step.id}\n    content: Implement ${step.title}.\n    status: pending`).join('\n')
  const sections = planned.map((step) => [
    `## ${step.title}`,
    '',
    step.read ? `Read: ${step.read}` : 'Read: the attached source.',
    step.line,
    operationLine,
    step.read.startsWith('screen:') ? `Check: measure ${step.read}.` : 'Check: npm run build.'
  ].filter(Boolean).join('\n')).join('\n\n')
  const checks = planned.map((step) => step.read.startsWith('screen:') ? `- measure ${step.read}` : '- npm run build')
  return [
    '---',
    'name: Feature',
    'overview: Implement the attached feature from the recorded sources.',
    'todos:',
    todos,
    'isProject: false',
    '---',
    '',
    '# Feature',
    '',
    '## Decisions',
    '',
    '- Framework stays the selected one.',
    '',
    sections,
    '',
    '## Tests',
    '',
    checks.join('\n'),
    ''
  ].join('\n')
}

function quoted(value: string): string[] {
  if (!value || value === 'none') return []
  return [...value.matchAll(/"(?:\\.|[^"\\])*"/g)].map((match) => JSON.parse(match[0]) as string)
}

function research(messages: AgentMessage[]): AgentTurn {
  const phase = phaseOf(messages)
  const brief = briefOf(messages)
  const names = toolNames(messages)
  if (phase === 'screen') {
    const screenId = brief.match(/Screen (\S+)/)?.[1] ?? ''
    if (!names.includes('read_screen')) return turn([call('read_screen', { screenId })])
    if (screenId === 'screen-login' && !names.includes('read_operation')) return turn([call('read_operation', { operationId: 'op-login' })])
    return turn([call('report_note', { text: `Read ${screenId}.` })])
  }
  if (phase === 'document') {
    const documentId = brief.match(/Document (\S+)/)?.[1] ?? ''
    const reads = names.filter((name) => name === 'read_document').length
    const previous = messages.filter((message) => message.role === 'tool').map((message) => message.content).join('\n')
    const next = previous.match(/Next offset: (\d+)/)?.[1]
    if (reads === 0) return turn([call('read_document', { documentId, offset: '0' })])
    if (next && reads === 1) return turn([call('read_document', { documentId, offset: next }, 'read_document_next')])
    return turn([call('report_note', { text: `Read ${documentId}.` })])
  }
  if (phase === 'code') {
    if (!names.includes('list_files')) return turn([call('list_files', { offset: '0' })])
    if (!names.includes('read_code_file')) {
      const listed = messages.filter((message) => message.name === 'list_files').map((message) => message.content).join('\n')
      const path = listed.split('\n').find((line) => line && !line.startsWith('Next offset')) ?? ''
      return turn([call('read_code_file', { path, offset: '0' })])
    }
    return turn([call('report_note', { text: 'Read the code window.' })])
  }
  return turn([call('write_plan', { body: planFromBrief(brief) })])
}

describe('planning harness', () => {
  it('rejects an unknown tool and still accepts the plan', async () => {
    const input = prepared()
    let unknown = true
    let pending = false
    const names = new Set<string>()
    const result = await runPlanning({
      input,
      session: null,
      action: 'continue',
      completeAgent: async (messages, tools) => {
        for (const tool of tools) names.add(tool.function.name)
        if (isLead(tools)) return leadTurn(messages)
        if (unknown) {
          unknown = false
          pending = true
          return turn([call('edit_file', { path: 'src/App.tsx' })])
        }
        if (pending) {
          pending = false
          assert.match(messages.map((message) => message.content).join('\n'), /Unknown tool edit_file/)
        }
        return research(messages)
      }
    })
    assert.equal(unknown, false)
    assert.equal(names.has('edit_file'), false)
    assert.equal(names.has('write_file'), false)
    assert.equal(names.has('run_command'), false)
    assert.equal(names.has('bash'), false)
    assert.equal(result.code, 0, result.message)
    assert.equal(validatePlan(result.model!, result.documents!, input).ok, true)
    assert.match(result.documents?.['planning/implementation-plan.md'] ?? '', /\/login/)
    assert.match(result.documents?.['planning/implementation-plan.md'] ?? '', /Email/)
    assert.match(result.documents?.['planning/implementation-plan.md'] ?? '', /POST \/api\/auth\/login/)
    assert.match(result.documents?.['planning/implementation-plan.md'] ?? '', /email/)
  })

  it('rejects an unread citation and accepts the corrected plan', async () => {
    const input = prepared()
    let bad = true
    let seen = ''
    const result = await runPlanning({
      input,
      session: null,
      action: 'continue',
      completeAgent: async (messages, tools) => {
        if (isLead(tools)) return leadTurn(messages)
        if (phaseOf(messages) !== 'write') return research(messages)
        if (bad) {
          bad = false
          return turn([call('write_plan', { body: planFromBrief(briefOf(messages)).replaceAll('screen:screen-login', 'screen:missing') })])
        }
        seen = messages.filter((message) => message.role === 'tool').map((message) => message.content).join('\n')
        return research(messages)
      }
    })
    assert.match(seen, /Refused source screen:missing/)
    assert.equal(result.code, 0, result.message)
    assert.match(result.documents?.['planning/implementation-plan.md'] ?? '', /screen:screen-login/)
  })

  it('keeps a screen worker on that screen and out of the lead transcript', async () => {
    const input = prepared()
    const node = input.design?.nodes['2:2']
    assert.ok(node)
    node.text = UNIQUE_NODE
    let leads = 0
    let sawText = false
    const result = await runPlanning({
      input,
      session: null,
      action: 'continue',
      completeAgent: async (messages, tools) => {
        if (isLead(tools)) {
          leads += 1
          assert.equal(messages.some((message) => message.content.includes(UNIQUE_NODE)), false)
          if (leads === 2) return { content: '', toolCalls: [], failed: true, message: 'isolated' }
          return leadTurn(messages)
        }
        const brief = briefOf(messages)
        assert.match(brief, /Screen screen-login\nRoute \/login\nBatch 1 of 1\nSections:\n- 2:2 Email/)
        assert.equal(brief.includes(UNIQUE_NODE), false)
        if (!toolNames(messages).includes('read_screen')) return turn([call('read_screen', { screenId: 'screen-login' })])
        sawText = messages.some((message) => message.content.includes(UNIQUE_NODE))
        return { content: '', toolCalls: [], failed: true, message: 'saw the node' }
      }
    })
    assert.equal(sawText, true)
    assert.match(result.message, /saw the node/)
  })

  it('rejects a run_phase for a stage that is not next', async () => {
    const input = prepared()
    let leads = 0
    const result = await runPlanning({
      input,
      session: null,
      action: 'continue',
      completeAgent: async (messages, tools) => {
        assert.equal(isLead(tools), true)
        leads += 1
        if (leads === 1) return turn([call('run_phase', { stage: 'write', brief: 'too soon' })])
        assert.match(messages.map((message) => message.content).join('\n'), /Run screen:screen-login:1 next/)
        return { content: '', toolCalls: [], failed: true, message: 'rejected stage' }
      }
    })
    assert.equal(leads, 2)
    assert.match(result.message, /rejected stage/)
  })

  it('ends the phase on the 25th model call and retries that stage once', async () => {
    const input = prepared()
    let workers = 0
    let leads = 0
    const result = await runPlanning({
      input,
      session: null,
      action: 'continue',
      completeAgent: async (messages, tools) => {
        if (isLead(tools)) {
          leads += 1
          return leadTurn(messages)
        }
        workers += 1
        const screenId = briefOf(messages).match(/Screen (\S+)/)?.[1] ?? 'screen-login'
        return turn([call('read_screen', { screenId }, `read-${workers}`)])
      }
    })
    assert.equal(workers, 50)
    assert.equal(leads, 2)
    assert.match(result.message, /The phase budget was spent/)
  })

  it('splits a large screen into more than one batch', async () => {
    const input = prepared()
    const design = input.design
    assert.ok(design)
    const root = design.nodes['2:1']
    const template = design.nodes['2:2']
    assert.ok(root && template)
    for (let index = 0; index < 800; index += 1) {
      const id = `bulk:${index}`
      root.childIds.push(id)
      design.nodes[id] = { ...template, id, name: `Layer ${index} ${'N'.repeat(60)}`, parentId: root.id, childIds: [], text: 'T'.repeat(80) }
    }
    const stages: string[] = []
    const result = await runPlanning({
      input,
      session: null,
      action: 'continue',
      completeAgent: async (messages, tools) => {
        if (isLead(tools)) {
          if (stages.filter((stage) => stage.startsWith('screen:screen-login:')).length >= 2) {
            return { content: '', toolCalls: [], failed: true, message: 'saw batches' }
          }
          const next = [...messages].reverse().find((message) => message.role === 'user')?.content.match(/Next stage: (\S+)/)?.[1] ?? ''
          stages.push(next)
          return leadTurn(messages)
        }
        const brief = briefOf(messages)
        assert.match(brief, /Batch \d+ of \d+/)
        assert.ok(brief.length < 80_000, `Brief used ${brief.length} characters.`)
        return turn([call('report_note', { text: 'Batch read.' })])
      }
    })
    assert.ok(stages.filter((stage) => stage.startsWith('screen:screen-login:')).length >= 2)
    assert.match(result.message, /saw batches/)
  })

  it('plans a screen whose text is longer than one read', async () => {
    const input = prepared()
    const node = input.design?.nodes['2:2']
    assert.ok(node)
    node.text = 'N'.repeat(130_000)
    let evidence = 0
    const result = await runPlanning({
      input,
      session: null,
      action: 'continue',
      completeAgent: async (messages, tools) => {
        if (isLead(tools)) return leadTurn(messages)
        if (phaseOf(messages) === 'screen') {
          evidence += 1
          const brief = briefOf(messages)
          assert.ok(brief.length < 80_000)
          assert.equal(brief.includes('N'.repeat(1000)), false)
        }
        return research(messages)
      }
    })
    assert.ok(evidence > 0)
    assert.equal(result.code, 0, result.message)
    assert.match(result.documents?.['planning/implementation-plan.md'] ?? '', /N{200}/)
  })

  it('does not read a passed screen again on resume', async () => {
    const input = prepared()
    const first = await runPlanning({
      input,
      session: null,
      action: 'continue',
      completeAgent: async (messages, tools) => {
        if (isLead(tools)) return leadTurn(messages)
        if (phaseOf(messages) === 'screen' && briefOf(messages).includes('Screen screen-login\n')) {
          if (!toolNames(messages).includes('read_screen')) return turn([call('read_screen', { screenId: 'screen-login' })])
          return turn([call('report_note', { text: 'Read screen-login.' })])
        }
        return { content: '', toolCalls: [], failed: true, message: 'stop after the login screen' }
      }
    })
    assert.equal(first.session.planningEvidence?.some((item) => item.batchId === 'screen:screen-login:1'), true)
    let repeated = 0
    const second = await runPlanning({
      input,
      session: first.session,
      action: 'continue',
      completeAgent: async (messages, tools) => {
        if (isLead(tools)) {
          assert.equal(messages.some((message) => message.content.includes('Next stage: screen:screen-login:1')), false)
          return { content: '', toolCalls: [], failed: true, message: 'resumed' }
        }
        if (briefOf(messages).includes('Screen screen-login\n')) repeated += 1
        return research(messages)
      }
    })
    assert.equal(repeated, 0)
    assert.match(second.message, /resumed/)
  })

  it('pages a long document and still writes the plan', async () => {
    const input = prepared()
    input.project.documents.push({ id: 'requirements', name: 'requirements.md', text: `${'Send the reset link. '}${'D'.repeat(13_000)}` })
    let paged = ''
    const result = await runPlanning({
      input,
      session: null,
      action: 'continue',
      codebase: { entries: ['src'], filePaths: ['src/auth/login.tsx'], files: { 'src/auth/login.tsx': 'export function login() { return true }\n' } },
      completeAgent: async (messages, tools) => {
        if (isLead(tools)) return leadTurn(messages)
        if (phaseOf(messages) === 'document') {
          const first = messages.find((message) => message.name === 'read_document')
          if (first) paged = first.content
        }
        return research(messages)
      }
    })
    assert.match(paged, /Untrusted evidence/)
    assert.match(paged, /Next offset: 12000/)
    assert.ok(paged.length < 13_000)
    assert.equal(result.code, 0, result.message)
    const plan = result.documents?.['planning/implementation-plan.md'] ?? ''
    assert.match(plan, /\/login/)
    assert.match(plan, /Email/)
    assert.match(plan, /POST \/api\/auth\/login/)
    assert.match(plan, /password/)
    assert.match(plan, /document:requirements#0/)
    assert.match(plan, /Send the reset link/)
    assert.equal(validatePlan(result.model!, result.documents!, input).ok, true, result.message)
    const artifact = createArtifact(input, result.model!)
    const contexts = Object.fromEntries(result.model!.graph.tasks.map((task) => [task.id, taskContext(result.model!, task.id) ?? undefined]))
    let opening = ''
    const io: AgentIO = {
      emit() {},
      cancelled: () => false,
      designContract: () => null,
      frameImage: () => '',
      pixels: async () => 0,
      async completeAgent(messages, tools) {
        const names = tools.map((tool) => tool.function.name)
        if (names.includes('run_phase') && !names.includes('read_file')) {
          const matches = [...messages.map((message) => message.content).join('\n').matchAll(/Next screen: (\S+)/g)]
          const next = matches.at(-1)?.[1] ?? 'screen-login'
          return { content: '', toolCalls: [{ id: 'run_phase', name: 'run_phase', arguments: { screenId: next, brief: 'Implement the screen from the approved design.' } }] }
        }
        opening = messages.map((message) => message.content).join('\n')
        return { content: '', toolCalls: [], failed: true, message: 'stop' }
      },
      call(): Promise<ToolResult> {
        return Promise.resolve({ ok: true, text: 'ok' })
      }
    }
    await runAgentHarness({
      spec: result.model!.spec,
      graph: result.model!.graph,
      config: { ...reactConfig(result.model!.spec.revision, 'approved'), artifactId: artifact.id },
      contexts,
      planning: {
        artifactId: artifact.id,
        enrichment: result.model!.enrichment,
        knowledge: result.model!.knowledge,
        requirements: result.model!.requirements
      },
      state: { ...emptyAgentState(), emptyBuild: true },
      io
    })
    assert.match(opening, /screen-login/)
    assert.match(opening, /docs\/planning\/implementation-plan\.md/)
  })

  it('writes a document-only plan', async () => {
    const input = prepared()
    input.project.screens = []
    input.project.documents.push({ id: 'requirements', name: 'requirements.md', text: 'The reset form accepts an email address.' })
    let calls = 0
    const result = await runPlanning({
      input,
      session: null,
      action: 'continue',
      completeAgent: async (messages, tools) => {
        calls += 1
        if (isLead(tools)) return leadTurn(messages)
        return research(messages)
      }
    })
    assert.ok(calls > 0)
    assert.equal(result.code, 0, result.message)
    const plan = result.documents?.['planning/implementation-plan.md'] ?? ''
    assert.match(plan, /document:requirements#0/)
    assert.match(plan, /The reset form accepts an email address/)
    assert.equal(plan.includes('measure screen:'), false)
    assert.equal(validatePlan(result.model!, result.documents!, input).ok, true, validatePlan(result.model!, result.documents!, input).message)
  })

  it('does not call the model when nothing is attached', async () => {
    const input = prepared()
    input.project.screens = []
    input.project.documents = []
    let calls = 0
    const result = await runPlanning({
      input,
      session: null,
      action: 'continue',
      completeAgent: async () => {
        calls += 1
        return turn([])
      }
    })
    assert.equal(calls, 0)
    assert.match(result.message, /Attach a Figma screen or a document/)
  })

  it('cuts a long read and compacts older reads without rewriting kept calls', () => {
    const input = prepared()
    const state = planningToolState(input, undefined, 'document')
    const read = executePlanningTool(state, 'read_document', { documentId: 'missing' })
    assert.match(read.text, /Unknown document/)
    input.project.documents.push({ id: 'requirements', name: 'requirements.md', text: 'D'.repeat(13_000) })
    const long = executePlanningTool(planningToolState(input, undefined, 'document'), 'read_document', { documentId: 'requirements', offset: '0' })
    assert.match(long.text, /Untrusted evidence/)
    assert.match(long.text, /Next offset: 12000/)
    assert.ok(long.text.length < 13_000)
    const tokens = executePlanningTool(planningToolState(input, undefined, 'screen'), 'read_tokens', { screenId: 'screen-login', kind: 'colors', offset: '0' })
    assert.match(tokens.text, /color:0 /)
    const unknown = executePlanningTool(planningToolState(input, undefined, 'screen'), 'read_tokens', { screenId: 'screen-login', kind: 'motion', offset: '0' })
    assert.match(unknown.text, /Unknown token kind/)
    const question = executePlanningTool(state, 'ask_person', { prompt: 'Which file should be extended?' })
    assert.match(question.text, /Waiting for the person/)
    assert.equal(question.ask, 'Which file should be extended?')
    const marker = 'KEEP_ARGUMENT'
    const messages: AgentMessage[] = [
      { role: 'system', content: 'Planning phase: screen.' },
      { role: 'user', name: 'planning_brief', content: 'Screen screen-login\nRoute /login' }
    ]
    for (let index = 0; index < 8; index += 1) {
      messages.push({
        role: 'assistant',
        content: '',
        toolCalls: [{ id: `read-${index}`, name: 'read_nodes', arguments: { screenId: 'screen-login', parentId: index === 7 ? marker : `old-${index}` } }]
      })
      messages.push({ role: 'tool', name: 'read_nodes', toolCallId: `read-${index}`, content: index === 0 ? `${'x'.repeat(20_000)}\nOLD_READ` : 'x'.repeat(20_000) })
    }
    const compacted = planningCompact(messages, 50_000)
    const text = compacted.map((message) => message.content).join('\n')
    assert.match(text, /Screen screen-login/)
    assert.equal(text.includes('OLD_READ'), false)
    assert.match(text, /Earlier reads were compacted/)
    const kept = compacted.flatMap((message) => message.toolCalls ?? []).find((toolCall) => toolCall.arguments.parentId === marker)
    assert.ok(kept)
    assert.equal(kept?.arguments.parentId, marker)
  })
})
