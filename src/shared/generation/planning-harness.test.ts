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
const SUMMARY = 'Login collects an email and a password.'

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

function leadTurn(messages: AgentMessage[]): AgentTurn {
  const next = [...messages].reverse().find((message) => message.role === 'user')?.content.match(/Next stage: (\S+)/)?.[1] ?? ''
  return turn([call('run_phase', { stage: next, brief: 'stage' })])
}

function report(body: unknown): AgentTurn {
  return turn([call('report_phase', { body: JSON.stringify(body) })])
}

function enrichmentBody() {
  return { summary: [{ text: SUMMARY, kind: 'fact', sources: ['screen:screen-login'] }] }
}

function architectureBody() {
  return {
    decisions: [{
      topic: 'routing',
      choice: 'One route per screen.',
      reasoning: 'Login uses /login.',
      alternatives: [],
      sources: ['screen:screen-login']
    }]
  }
}

function succeed(messages: AgentMessage[], reviewNotes: string[] = []): AgentTurn {
  const phase = phaseOf(messages)
  if (phase === 'evidence' || phase === 'gaps') return report(phase === 'gaps' ? { gaps: [] } : {})
  if (phase === 'understanding') return report(enrichmentBody())
  if (phase === 'architecture') return report(architectureBody())
  return report({ notes: reviewNotes })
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
        return succeed(messages)
      }
    })
    assert.equal(unknown, false)
    assert.equal(names.has('edit_file'), false)
    assert.equal(names.has('write_file'), false)
    assert.equal(names.has('run_command'), false)
    assert.equal(names.has('browser_open'), false)
    assert.equal(result.code, 0, result.message)
    assert.equal(validatePlan(result.model!, result.documents!, input).ok, true)
  })

  it('refuses a finding source the reads did not return', async () => {
    const input = prepared()
    let seen = ''
    let finding = false
    const result = await runPlanning({
      input,
      session: null,
      action: 'continue',
      completeAgent: async (messages, tools) => {
        if (isLead(tools)) return leadTurn(messages)
        if (!finding) {
          finding = true
          return turn([call('record_finding', { text: 'Invented', sources: 'screen:missing' })])
        }
        seen = messages.filter((message) => message.role === 'tool').map((message) => message.content).join('\n')
        return { content: '', toolCalls: [], failed: true, message: 'checked' }
      }
    })
    assert.match(seen, /Refused source screen:missing/)
    assert.match(seen, /screen:screen-login/)
    assert.match(result.message, /checked/)
  })

  it('keeps a screen phase on that screen and out of the lead transcript', async () => {
    const input = prepared()
    const node = input.design?.nodes['2:2']
    assert.ok(node)
    node.text = UNIQUE_NODE
    assert.equal(input.project.screens.some((screen) => screen.id !== 'screen-login'), true)
    let leads = 0
    let workers = 0
    const result = await runPlanning({
      input,
      session: null,
      action: 'continue',
      completeAgent: async (messages, tools) => {
        if (isLead(tools)) {
          leads += 1
          if (leads === 2) {
            assert.equal(messages.some((message) => message.content.includes(UNIQUE_NODE)), false)
            return { content: '', toolCalls: [], failed: true, message: 'isolated' }
          }
          return leadTurn(messages)
        }
        workers += 1
        if (workers === 1) {
          const brief = messages.find((message) => message.name === 'planning_brief')
          assert.match(brief?.content ?? '', /Screen screen-login\nRoute \/login\nBatch 1 of 1\nSections:\n- 2:2 Email 352x44 text="UNIQUE_NODE_TEXT" children=0 tokens=type:0/)
          assert.equal(brief?.content.includes('agent-screen-dashboard'), false)
          return turn([call('read_nodes', { screenId: 'screen-login', parentId: '2:2' })])
        }
        assert.match(messages.map((message) => message.content).join('\n'), new RegExp(UNIQUE_NODE))
        return report({})
      }
    })
    assert.equal(workers, 2)
    assert.match(result.message, /isolated/)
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
        if (leads === 1) return turn([call('run_phase', { stage: 'architecture', brief: 'too soon' })])
        assert.match(messages.map((message) => message.content).join('\n'), /Run evidence:screen-login:1 next/)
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
    let prompt = ''
    let promptTools = ''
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
        const system = messages[0]?.content ?? ''
        if (!prompt) {
          prompt = system
          promptTools = tools.map((tool) => tool.function.name).join(',')
        }
        assert.equal(system, prompt)
        assert.equal(tools.map((tool) => tool.function.name).join(','), promptTools)
        return turn([call('read_screen', { screenId: 'screen-login' }, `read-${workers}`)])
      }
    })
    assert.equal(workers, 50)
    assert.equal(leads, 2)
    assert.match(result.message, /The phase budget was spent/)
    assert.equal(result.events.some((event) => event.stage === 'gaps'), false)
  })

  it('splits a large screen into more than one evidence batch', async () => {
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
          if (stages.filter((stage) => stage.startsWith('evidence:screen-login:')).length >= 2) {
            return { content: '', toolCalls: [], failed: true, message: 'saw batches' }
          }
          const next = [...messages].reverse().find((message) => message.role === 'user')?.content.match(/Next stage: (\S+)/)?.[1] ?? ''
          stages.push(next)
          return leadTurn(messages)
        }
        const brief = messages.find((message) => message.name === 'planning_brief')?.content ?? ''
        assert.match(brief, /Batch \d+ of \d+/)
        assert.ok(brief.length < 80_000, `Brief used ${brief.length} characters.`)
        return report({})
      }
    })
    assert.ok(stages.filter((stage) => stage.startsWith('evidence:screen-login:')).length >= 2)
    assert.match(result.message, /saw batches/)
  })

  it('keeps recorded evidence findings when the phase budget ends', async () => {
    const input = prepared()
    let reads = 0
    let reachedGaps = false
    const result = await runPlanning({
      input,
      session: null,
      action: 'continue',
      completeAgent: async (messages, tools) => {
        if (isLead(tools)) {
          const next = [...messages].reverse().find((message) => message.role === 'user')?.content.match(/Next stage: (\S+)/)?.[1] ?? ''
          if (next === 'gaps') reachedGaps = true
          if (next === 'gaps') return { content: '', toolCalls: [], failed: true, message: 'reached gaps' }
          return leadTurn(messages)
        }
        const brief = messages.find((message) => message.name === 'planning_brief')?.content ?? ''
        if (phaseOf(messages) !== 'evidence' || !brief.includes('Screen screen-login\n')) return succeed(messages)
        reads += 1
        if (reads === 1) return turn([call('read_screen', { screenId: 'screen-login' })])
        return turn([call('record_finding', { text: 'Email is visible.', sources: 'screen:screen-login' }, `find-${reads}`)])
      }
    })
    assert.equal(reachedGaps, true)
    assert.match(result.message, /reached gaps/)
    assert.equal(result.session.planningEvidence?.some((item) => item.findings.includes('Email is visible.')), true)
  })

  it('plans through the agent when one design row exceeds the old fact limit', async () => {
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
        if (phaseOf(messages) === 'evidence') {
          evidence += 1
          const brief = messages.find((message) => message.name === 'planning_brief')?.content ?? ''
          assert.ok(brief.length < 80_000)
          assert.equal(brief.includes('N'.repeat(1000)), false)
        }
        return succeed(messages)
      }
    })
    assert.ok(evidence > 0)
    assert.equal(result.code, 0, result.message)
  })

  it('treats evidence saved without a batch id as a finished screen', async () => {
    const input = prepared()
    const first = await runPlanning({
      input,
      session: null,
      action: 'continue',
      completeAgent: async (messages, tools) => {
        if (isLead(tools)) return leadTurn(messages)
        if (phaseOf(messages) === 'evidence') return report({})
        return { content: '', toolCalls: [], failed: true, message: 'stop after evidence' }
      }
    })
    const legacy = {
      ...first.session,
      planningEvidence: (first.session.planningEvidence ?? []).map((item) => ({ screenId: item.screenId, note: item.note, findings: item.findings }))
    }
    let evidence = 0
    const second = await runPlanning({
      input,
      session: legacy,
      action: 'continue',
      completeAgent: async (messages, tools) => {
        if (phaseOf(messages) === 'evidence') evidence += 1
        if (isLead(tools)) {
          assert.match(messages.map((message) => message.content).join('\n'), /Next stage: gaps/)
          return { content: '', toolCalls: [], failed: true, message: 'resumed at gaps' }
        }
        return succeed(messages)
      }
    })
    assert.equal(evidence, 0)
    assert.match(second.message, /resumed at gaps/)
  })

  it('accepts the selected framework and rejects a different one', async () => {
    const input = prepared()
    let understanding = 0
    const result = await runPlanning({
      input,
      session: null,
      action: 'continue',
      completeAgent: async (messages, tools) => {
        if (isLead(tools)) return leadTurn(messages)
        if (phaseOf(messages) !== 'understanding') return succeed(messages)
        understanding += 1
        if (understanding === 1) {
          return report({ summary: [{ text: 'Use Vue for the login screen.', kind: 'fact', sources: ['screen:screen-login'] }] })
        }
        const joined = messages.map((message) => message.content).join('\n')
        assert.match(joined, /different framework/)
        return report({ summary: [{ text: 'The React login collects an email.', kind: 'fact', sources: ['screen:screen-login'] }] })
      }
    })
    assert.equal(understanding, 2)
    assert.equal(result.code, 0, result.message)
    assert.match(result.model?.enrichment?.summary.map((item) => item.text).join('\n') ?? '', /The React login collects an email/)
  })

  it('shows the enrichment example when a section is not a list', async () => {
    const input = prepared()
    let understanding = 0
    const result = await runPlanning({
      input,
      session: null,
      action: 'continue',
      completeAgent: async (messages, tools) => {
        if (isLead(tools)) return leadTurn(messages)
        if (phaseOf(messages) !== 'understanding') return succeed(messages)
        understanding += 1
        if (understanding === 1) return report({ summary: 'Login collects an email.' })
        const joined = messages.map((message) => message.content).join('\n')
        assert.match(joined, /A plan section was not a list/)
        assert.match(joined, /"objectives":\[\]/)
        return report(enrichmentBody())
      }
    })
    assert.equal(understanding, 2)
    assert.equal(result.code, 0, result.message)
  })

  it('retries one review contradiction and does not start a third review', async () => {
    const input = prepared()
    let reviews = 0
    const result = await runPlanning({
      input,
      session: null,
      action: 'continue',
      completeAgent: async (messages, tools) => {
        if (isLead(tools)) return leadTurn(messages)
        if (phaseOf(messages) !== 'review') return succeed(messages)
        reviews += 1
        const brief = messages.find((message) => message.name === 'planning_brief')?.content ?? ''
        if (reviews === 2) assert.equal(brief, 'The draft contradicts the Login screen.')
        return report({ notes: ['The draft contradicts the Login screen.'] })
      }
    })
    assert.equal(reviews, 2)
    assert.equal(result.session.status, 'needs_revision')
    assert.match(result.message, /The draft contradicts the Login screen/)
    assert.equal(result.publish, false)
  })

  it('does not read a passed screen again on resume', async () => {
    const input = prepared()
    const first = await runPlanning({
      input,
      session: null,
      action: 'continue',
      completeAgent: async (messages, tools) => {
        if (isLead(tools)) return leadTurn(messages)
        if (phaseOf(messages) === 'evidence') return report({})
        return { content: '', toolCalls: [], failed: true, message: 'stop after evidence' }
      }
    })
    assert.equal(first.session.planningEvidence?.some((item) => item.screenId === 'screen-login'), true)
    let evidence = 0
    const second = await runPlanning({
      input,
      session: first.session,
      action: 'continue',
      completeAgent: async (messages, tools) => {
        if (phaseOf(messages) === 'evidence') evidence += 1
        if (isLead(tools)) {
          assert.match(messages.map((message) => message.content).join('\n'), /Next stage: gaps/)
          return { content: '', toolCalls: [], failed: true, message: 'resumed at gaps' }
        }
        return succeed(messages)
      }
    })
    assert.equal(evidence, 0)
    assert.match(second.message, /resumed at gaps/)
  })

  it('validates a phased plan and leaves the generation opening intact', async () => {
    const input = prepared()
    input.project.documents.push({ id: 'requirements', name: 'requirements.md', text: 'D'.repeat(13_000) })
    let truncated = ''
    let readDocument = false
    const result = await runPlanning({
      input,
      session: null,
      action: 'continue',
      completeAgent: async (messages, tools) => {
        if (isLead(tools)) return leadTurn(messages)
        const phase = phaseOf(messages)
        if (phase === 'gaps' && !readDocument) {
          readDocument = true
          return turn([call('read_document', { documentId: 'requirements' })])
        }
        if (phase === 'gaps') truncated = messages.filter((message) => message.role === 'tool').map((message) => message.content).join('\n')
        return succeed(messages)
      }
    })
    assert.match(truncated, /Untrusted evidence/)
    assert.match(truncated, /Call read_nodes or read_document for a smaller piece/)
    assert.ok(truncated.length < 13_000)
    assert.equal(result.code, 0, result.message)
    assert.equal(validatePlan(result.model!, result.documents!, input).ok, true)
    assert.equal(result.events.some((event) => event.usage?.cached === 4 || (event.usage?.cached ?? 0) > 0), true)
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
    assert.match(opening, /docs\/PROJECT_SPEC\.md/)
    assert.match(opening, /docs\/planning\/implementation-plan\.md/)
    assert.match(opening, /docs\/generation\/generation-rules\.md/)
    assert.equal(opening.includes('Reviewed planning artifact:'), false)
  })

  it('cuts a long read and compacts older reads without rewriting kept calls', () => {
    const input = prepared()
    const state = planningToolState(input, undefined, 'gaps')
    const read = executePlanningTool(state, 'read_document', { documentId: 'missing' })
    assert.match(read.text, /Unknown document/)
    input.project.documents.push({ id: 'requirements', name: 'requirements.md', text: 'D'.repeat(13_000) })
    const long = executePlanningTool(planningToolState(input, undefined, 'gaps'), 'read_document', { documentId: 'requirements' })
    assert.match(long.text, /Untrusted evidence/)
    assert.match(long.text, /Call read_nodes or read_document for a smaller piece/)
    assert.ok(long.text.length < 13_000)
    const tokens = executePlanningTool(planningToolState(input, undefined, 'gaps'), 'read_tokens', { screenId: 'screen-login', kind: 'colors', offset: '0' })
    assert.match(tokens.text, /color:0 /)
    const unknown = executePlanningTool(planningToolState(input, undefined, 'gaps'), 'read_tokens', { screenId: 'screen-login', kind: 'motion', offset: '0' })
    assert.match(unknown.text, /Unknown token kind/)
    const question = executePlanningTool(state, 'ask_person', {})
    assert.equal(question.text, 'A model-invented question is rejected.')
    const marker = 'KEEP_ARGUMENT'
    const messages: AgentMessage[] = [
      { role: 'system', content: 'Planning phase: evidence.' },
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
    const compacted = planningCompact(messages)
    const text = compacted.map((message) => message.content).join('\n')
    assert.match(text, /Screen screen-login/)
    assert.equal(text.includes('OLD_READ'), false)
    assert.match(text, /Earlier reads were compacted/)
    const kept = compacted.flatMap((message) => message.toolCalls ?? []).find((toolCall) => toolCall.arguments.parentId === marker)
    assert.ok(kept)
    assert.equal(kept?.arguments.parentId, marker)
  })
})
