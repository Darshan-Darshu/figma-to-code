import assert from 'node:assert/strict'
import { readSession, sessionText } from './session.ts'
import { describe, it } from 'node:test'
import type { AgentMessage, AgentToolCall, AgentTurn, ToolDefinition } from './agent-tools.ts'
import { emptyAgentState, runAgentHarness, type AgentIO } from './agent-harness.ts'
import { createArtifact } from './artifact.ts'
import { compileBlueprint } from './blueprint.ts'
import { taskContext } from './context.ts'
import { reactConfig } from './config.ts'
import { loginGenerationInput } from './login-fixture.ts'
import { planningCompact, runPlanningHarness, writerCorrectionMessages } from './planning-harness.ts'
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
  const bundle = compileBlueprint(prepared(), 'approved')
  const graph = bundle.graph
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
  const planned = [...(used.length > 0 ? used : [{ id: 'feature', title: 'Feature', read: '', line: 'Implement the recorded behavior.' }]), ...operations.map((operation) => ({ id: `api-${operation.id}`, title: operation.id, read: `operation:${operation.id}`, line: `${operation.method} ${operation.path}` }))]
  const operationLine = operations.map((operation) => `${operation.method} ${operation.path} fields ${operation.fields.join(' ')} (${`operation:${operation.id}`})`).join('\n')
  const todos = planned.map((step) => {
    const category = step.read.startsWith('screen:') ? 'screen-component' : step.read.startsWith('operation:') ? 'api-client' : 'shared-foundation'
    const graphTaskId = graph.tasks.find((task) => task.screenId === step.id && task.phase === 'screen')?.id
    const nodeId = bundle.spec.screens.find((screen) => screen.id === step.id)?.frames[0]?.nodeId ?? ''
    const operationId = step.read.slice('operation:'.length)
    const operationTaskId = graph.tasks.find((task) => task.operationIds.includes(operationId))?.id ?? ''
    const scope = step.read.startsWith('screen:')
      ? `scope:\n      screens: [${step.id}]\n      nodes: ["${nodeId}"]\n      graphTasks: [${graphTaskId ?? ''}]`
      : step.read.startsWith('operation:') ? `scope:\n      operations: [${operationId}]\n      graphTasks: [${operationTaskId}]` : 'scope: {}'
    return `  - id: ${step.id}\n    behavior: ${step.id}\n    content: Implement ${step.title}.\n    status: pending\n    category: ${category}\n    ${scope}`
  }).join('\n')
  const sections = planned.map((step) => [
    `## Behavior ${step.id}`,
    '',
    'Decision: d-plan',
    `Goal: ${step.line || 'Implement the recorded behavior.'}`,
    '',
    `### ${step.id} ${step.title}`,
    '',
    `Use: ${step.read || 'the attached source.'} ${step.line}`.trim(),
    `Files: src/App.tsx, src/${step.id}.test.ts`,
    `Test cases: ${step.line || 'Recorded behavior'} succeeds; approved error and boundary states are handled without breaking application integration.`,
    'Write:',
    `Exports: ${exportName(step.id)}`,
    `Data: ${step.line || 'Recorded behavior.'}`,
    step.read.startsWith('screen:') ? `Mount: src/App.tsx renders ${exportName(step.id)}` : 'Mount: none',
    'Constraints: Keep the selected framework and styling.',
    `Goal: ${step.line || 'Implement the recorded behavior.'}`,
    step.line,
    operationLine
  ].filter(Boolean).join('\n')).join('\n\n')
  const validation = ['- build: The project builds.', '- test: The application tests pass.', '- read: The whole application satisfies every approved requirement and integration. Decision: d-plan. Files: src/App.tsx', ...planned.filter((step) => step.read.startsWith('screen:')).map((step) => `- measure ${step.read}: The recorded screen matches.`)]
  const checks = planned.map((step) => step.read.startsWith('screen:') ? `- measure ${step.read}` : '- npm run build')
  return [
    '---',
    'name: Feature',
    'overview: Implement the attached feature from the recorded sources.',
    'taskSchemaVersion: 2',
    'testingPolicy: integrated-final',
    'todos:',
    todos,
    'isProject: false',
    '---',
    '',
    '# Feature',
    '',
    '## Architecture',
    '',
    'Shell: src/App.tsx',
    'Tree:',
    '- src/App.tsx — application shell and screen files',
    ...planned.map((step) => `- src/${step.id}.test.ts - tests owned by ${step.id}`),
    'Mounts:',
    ...planned.filter((step) => step.read.startsWith('screen:')).map((step) => `- ${step.id}: ${exportName(step.id)} from src/App.tsx at / in src/App.tsx`),
    'How to write:',
    'The shell renders each mounted screen. Screen state stays in that screen. API calls go through a helper. Keep the selected framework and styling.',
    '',
    '## Decisions',
    '',
    '- d-plan: Framework stays the selected one.',
    '',
    sections,
    '',
    '## Validation',
    '',
    validation.join('\n'),
    '',
    '## Tests',
    '',
    checks.join('\n'),
    ''
  ].join('\n')
}

function exportName(id: string): string {
  const pascal = id.replace(/[^A-Za-z0-9]+/g, ' ').trim().split(/\s+/).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('')
  return /^[A-Za-z_]/.test(pascal) ? pascal : `Screen${pascal}`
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
  for (const framework of ['react', 'vue', 'next', 'angular']) it(`pins and accepts the selected ${framework} architecture instead of React fallback`, async () => {
    const input = prepared()
    input.project.plan.framework = framework
    let writes = 0
    const nativeShell = framework === 'vue' ? 'src/App.vue' : framework === 'angular' ? 'src/app/app.component.ts' : framework === 'next' ? 'app/page.tsx' : 'src/App.tsx'
    const result = await runPlanning({ input, session: null, action: 'continue', completeAgent: async (messages) => {
      if (phaseOf(messages) !== 'write') return research(messages)
      writes += 1
      const system = messages[0]!.content
      assert.ok(system.includes(`Selected framework: ${framework}`))
      assert.match(system, /Approved frontend test profile 1/)
      if (framework === 'vue') assert.match(system, /script setup/)
      if (framework === 'next') assert.match(system, /App Router.*layout.tsx/)
      if (framework === 'angular') assert.match(system, /standalone Angular/)
      return turn([call('write_plan', { body: planFromBrief(briefOf(messages)).replaceAll('src/App.tsx', nativeShell) })])
    } })
    assert.equal(result.code, 0, result.message)
    assert.equal(writes, 1)
    assert.ok(result.documents?.['planning/implementation-plan.md']?.includes(nativeShell))
  })

  for (const mismatch of ['framework', 'contract', 'legacy-invalid'] as const) it(`revalidates ${mismatch} candidates without replaying research or resetting budgets`, async () => {
    const first = await runPlanning({ input: prepared(), session: null, action: 'continue', completeAgent: async (messages) => research(messages) })
    assert.equal(first.code, 0, first.message)
    const saved = readSession(JSON.parse(sessionText(first.session)))!
    saved.planningElapsedMs = 123
    saved.planningRetries = 1
    if (mismatch === 'framework') saved.planningCheckpoint!.framework = 'vue'
    if (mismatch === 'contract') saved.planningCheckpoint!.contractVersion = 999
    if (mismatch === 'legacy-invalid') {
      delete saved.planningCheckpoint!.framework
      delete saved.planningCheckpoint!.contractVersion
      saved.planningCheckpoint!.plan = saved.planningCheckpoint!.plan!.replace('Shell: src/App.tsx\n', '')
    }
    const originalFacts = saved.planningCheckpoint!.facts
    let writes = 0
    const second = await runPlanning({ input: prepared(), session: saved, action: 'retry', completeAgent: async (messages) => {
      assert.equal(phaseOf(messages), 'write', 'Research must not be replayed.')
      writes += 1
      return research(messages)
    } })
    assert.equal(second.code, 0, second.message)
    assert.equal(writes, 1)
    assert.deepEqual(second.session.planningCheckpoint!.facts, originalFacts)
    assert.equal(second.session.planningCheckpoint!.framework, 'react')
    assert.equal(second.session.planningCheckpoint!.contractVersion, 2)
    assert.equal(second.session.planningRetries, 1)
    assert.ok(second.session.planningElapsedMs! >= 123)
    assert.ok(second.session.usage.prompt > saved.usage.prompt)
  })

  it('corrects a missing Shell with formatted architecture within the writer allowance', async () => {
    let writes = 0
    const result = await runPlanning({
      input: prepared(), session: null, action: 'continue',
      completeAgent: async (messages) => {
        if (phaseOf(messages) !== 'write') return research(messages)
        writes += 1
        const system = messages.find((message) => message.role === 'system')?.content ?? ''
        assert.match(system, /Shell means the project UI file/)
        assert.match(system, /## Architecture\nContract: 2\nShell: <shell-file>\nTree:/)
        assert.match(system, /testingPolicy: integrated-final/)
        assert.match(system, /implementation AND test file within that same TODO/)
        assert.match(system, /Behavior goals are coverage criteria, not separate reviewers/)
        const plan = planFromBrief(briefOf(messages))
        if (writes === 1) return turn([call('write_plan', { body: plan.replace('Shell: src/App.tsx\n', '') })])
        const feedback = messages.filter((message) => message.role === 'tool').map((message) => message.content).join('\n')
        assert.match(feedback, /Shell: <project-relative source file>/)
        const formatted = plan.replace(/^(Shell|Tree|Mounts|How to write):/gm, '- **$1:**')
          .replace('- **Shell:** src/App.tsx', '- **Shell:** `src/App.tsx`')
        return turn([call('write_plan', { body: formatted })])
      }
    })
    assert.equal(writes, 2)
    assert.equal(result.publish, true, result.message)
  })

  it('never publishes changing drafts that omit the shell after three attempts', async () => {
    let writes = 0
    const result = await runPlanning({
      input: prepared(), session: null, action: 'continue',
      completeAgent: async (messages) => {
        if (phaseOf(messages) !== 'write') return research(messages)
        writes += 1
        const body = planFromBrief(briefOf(messages)).replace('Shell: src/App.tsx\n', '')
          .replace('name: Feature', `name: Feature ${writes}`)
        return turn([call('write_plan', { body })])
      }
    })
    assert.equal(writes, 3)
    assert.equal(result.publish, false)
    assert.match(result.message, /initial draft and two corrections/)
    assert.match(result.message, /Shell path/)
  })

  it('passes completed semantic findings once without requiring repeated whole-screen prose', async () => {
    const finding = 'Submit binds op-login; authentication failure remains inline.'
    const result = await runPlanning({
      input: prepared(), session: null, action: 'continue',
      completeAgent: async (messages, tools) => {
        if (phaseOf(messages) === 'write') {
          const brief = briefOf(messages)
          assert.equal(brief.split(finding).length - 1, 1)
          assert.match(brief, /Completed research \(untrusted summaries/)
          assert.match(brief, /"screenId":"screen-login"/)
          assert.ok(!JSON.stringify(messages).includes('Copy the facts into Use and the goals'))
          assert.ok(!JSON.stringify(tools).includes('Copy the visible text'))
          return turn([call('write_plan', { body: planFromBrief(brief) })])
        }
        const response = research(messages)
        for (const toolCall of response.toolCalls ?? []) if (toolCall.name === 'report_note' && briefOf(messages).includes('Screen screen-login\n')) toolCall.arguments.text = finding
        return response
      }
    })
    assert.equal(result.publish, true, result.message)
  })

  it('marks oversized research notes as excerpts instead of growing the writer brief', async () => {
    const result = await runPlanning({
      input: prepared(), session: null, action: 'continue',
      completeAgent: async (messages) => {
        if (phaseOf(messages) === 'write') {
          const brief = briefOf(messages)
          assert.match(brief, /"excerpt":true/)
          assert.ok(brief.length < 15_000)
          assert.ok(!brief.includes('UNDISPATCHED_TAIL'))
          return turn([call('write_plan', { body: planFromBrief(brief) })])
        }
        const response = research(messages)
        for (const toolCall of response.toolCalls ?? []) if (toolCall.name === 'report_note') toolCall.arguments.text = `${'x'.repeat(60_000)}UNDISPATCHED_TAIL`
        return response
      }
    })
    assert.equal(result.publish, true)
  })

  it('keeps only the latest complete writer batch across eight large rejected drafts', () => {
    const pinned: AgentMessage[] = [{ role: 'system', content: 'Write a plan.' }, { role: 'user', name: 'planning_brief', content: 'Canonical evidence.' }]
    let messages = [...pinned]
    for (let index = 0; index < 8; index += 1) {
      const id = `draft-${index}`
      messages.push({ role: 'assistant', content: '', toolCalls: [
        { id, name: 'write_plan', arguments: { body: `${id}\n${'x'.repeat(30_000)}` }, thoughtSignature: `signature-${index}` },
        { id: `${id}-second`, name: 'write_plan', arguments: { body: 'Second candidate.' } }
      ] })
      messages.push({ role: 'tool', name: 'write_plan', toolCallId: id, content: '[tests] The Tests section needs a check.' })
      messages.push({ role: 'tool', name: 'write_plan', toolCallId: `${id}-second`, content: '[schema] Invalid candidate.' })
      const latestBatch = messages.slice(-3)
      messages = writerCorrectionMessages(messages)
      assert.deepEqual(messages, [...pinned, ...latestBatch])
      assert.equal(messages[2]?.toolCalls?.[0]?.thoughtSignature, `signature-${index}`)
      assert.ok(JSON.stringify(messages).length < 32_000)
      if (index > 0) assert.ok(!JSON.stringify(messages).includes(`draft-${index - 1}`))
    }
  })

  it('stops identical rejected plans without spending all writer attempts', async () => {
    let writes = 0
    const diagnostics: string[] = []
    const result = await runPlanning({
      input: prepared(), session: null, action: 'continue',
      onEvent: (event) => { if (event.detail?.includes('candidate')) diagnostics.push(event.detail) },
      completeAgent: async (messages) => {
        if (phaseOf(messages) !== 'write') return research(messages)
        writes += 1
        return turn([call('write_plan', { body: planFromBrief(briefOf(messages)).replaceAll('screen:screen-login', 'screen:missing') })])
      }
    })
    assert.equal(writes, 2)
    assert.equal(result.publish, false)
    assert.match(result.message, /same plan and validation issues repeated/)
    assert.ok(diagnostics.some((detail) => /codes:.*unread-source/.test(detail)))
    assert.ok(diagnostics.every((detail) => !detail.includes('screen:missing')))
  })

  it('limits changing writer corrections to three attempts and excludes superseded drafts', async () => {
    let writes = 0
    const result = await runPlanning({
      input: prepared(), session: null, action: 'continue',
      completeAgent: async (messages) => {
        if (phaseOf(messages) !== 'write') return research(messages)
        writes += 1
        if (writes === 3) assert.ok(!JSON.stringify(messages).includes('missing-1'))
        const body = planFromBrief(briefOf(messages)).replaceAll('screen:screen-login', `screen:missing-${writes}`)
        return turn([call('write_plan', { body })])
      }
    })
    assert.equal(writes, 3)
    assert.equal(result.publish, false)
    assert.match(result.message, /initial draft and two corrections/)
    assert.match(result.message, /missing-3/)
    assert.ok(result.session.planningEvidence?.some((entry) => entry.screenId === 'screen-login'))
  })

  it('supplies exact compiler graph and node scope IDs to the plan writer', async () => {
    const input = prepared()
    const expected = compileBlueprint(input, 'approved').model
    let manifest: { graphTasks: { id: string; screenId: string | null; files: string[] }[]; screens: { id: string; nodeIds: string[] }[]; operationIds: string[] } | undefined
    const result = await runPlanning({
      input, session: null, action: 'continue',
      completeAgent: async (messages) => {
        if (phaseOf(messages) === 'write') {
          const brief = briefOf(messages)
          const serialized = brief.split('Scope manifest (compiler metadata, not read-source evidence):\n')[1]?.split('\n')[0]
          assert.ok(serialized)
          manifest = JSON.parse(serialized)
          assert.match(brief, /does not authorize citations to unread sources/)
        }
        return research(messages)
      }
    })
    assert.equal(result.code, 0, result.message)
    assert.ok(manifest)
    assert.deepEqual(manifest.graphTasks.map((task) => task.id), expected.graph.tasks.map((task) => task.id))
    assert.deepEqual(manifest.graphTasks.find((task) => task.id === 'login-form')?.files, expected.graph.tasks.find((task) => task.id === 'login-form')?.files)
    assert.ok(manifest.screens.find((screen) => screen.id === 'screen-login')?.nodeIds.includes('2:2'))
    assert.ok(manifest.operationIds.includes('op-login'))
  })

  it('reports request sizes and elapsed times without including source content', async () => {
    const input = prepared()
    input.project.documents.push({ id: 'private-doc', name: 'Private document', text: 'PRIVATE_SOURCE_SENTINEL' })
    const diagnostics: string[] = []
    let clock = 0
    const result = await runPlanning({
      input, session: null, action: 'continue', now: () => clock,
      onEvent: (event) => {
        if (event.detail?.includes('provider request')) diagnostics.push(event.detail)
      },
      completeAgent: async (messages) => { clock += 7; return research(messages) }
    })
    assert.equal(result.code, 0, result.message)
    assert.ok(diagnostics.some((detail) => /write: write \| provider request 1 \| \d+ serialized chars \| ~\d+ estimated tokens/.test(detail)))
    assert.ok(diagnostics.some((detail) => /completed \| 7 ms elapsed/.test(detail)))
    assert.ok(diagnostics.every((detail) => !detail.includes('PRIVATE_SOURCE_SENTINEL')))
  })

  it('rejects an oversized scope manifest before calling the writer without truncating it', async () => {
    const input = prepared()
    const first = await runPlanning({ input, session: null, action: 'continue', completeAgent: async (messages) => research(messages) })
    assert.equal(first.code, 0, first.message)
    const model = compileBlueprint(input, 'approved').model
    model.graph.tasks[0]!.files = ['x'.repeat(400_000)]
    let calls = 0
    const result = await runPlanningHarness({
      compileInput: input, model, knowledge: { schemaVersion: 1, entries: [] }, allowed: new Set(), skipHigh: false,
      session: {
        ...first.session,
        planningElapsedMs: 0,
        planningEvidence: first.session.planningEvidence?.filter((item) => item.batchId !== 'write'),
        planningCheckpoint: { facts: first.session.planningCheckpoint!.facts }
      },
      completeAgent: async () => { calls += 1; return turn([]) }
    })
    assert.equal(calls, 0)
    assert.equal(result.status, 'failed')
    if (result.status === 'failed') assert.match(result.message, /planning brief is too large.*serialized characters; the limit is/)
  })

  it('does not publish or call the model after cancellation', async () => {
    const controller = new AbortController()
    controller.abort()
    let calls = 0
    const result = await runPlanning({ input: prepared(), session: null, action: 'continue', signal: controller.signal, completeAgent: async (messages) => { calls += 1; return research(messages) } })
    assert.equal(calls, 0)
    assert.equal(result.publish, false)
    assert.match(result.message, /Planning cancelled/)
  })

  it('restores a persisted write checkpoint and never calls the model again', async () => {
    const first = await runPlanning({ input: prepared(), session: null, action: 'continue', completeAgent: async (messages) => research(messages) })
    assert.equal(first.code, 0, first.message)
    const saved = readSession(JSON.parse(sessionText(first.session)))
    assert.ok(saved?.planningCheckpoint?.plan)
    let calls = 0
    const second = await runPlanning({ input: prepared(), session: saved, action: 'retry', completeAgent: async () => { calls += 1; throw new Error('Completed checkpoint should not call the model.') } })
    assert.equal(calls, 0)
    assert.equal(second.code, 0, second.message)
    assert.equal(second.documents?.['planning/implementation-plan.md'], first.documents?.['planning/implementation-plan.md'])
  })

  it('stamps valid metadata-free candidates and clears incompatible ones even when the writer fails', async () => {
    const first = await runPlanning({ input: prepared(), session: null, action: 'continue', completeAgent: async (messages) => research(messages) })
    const legacy = readSession(JSON.parse(sessionText(first.session)))!
    delete legacy.planningCheckpoint!.framework
    delete legacy.planningCheckpoint!.contractVersion
    const restored = await runPlanning({ input: prepared(), session: legacy, action: 'retry', completeAgent: async () => { throw new Error('Valid legacy candidate should restore.') } })
    assert.equal(restored.code, 0, restored.message)
    assert.equal(restored.session.planningCheckpoint!.framework, 'react')
    assert.equal(restored.session.planningCheckpoint!.contractVersion, 2)
    const mismatch = readSession(JSON.parse(sessionText(first.session)))!
    mismatch.planningCheckpoint!.framework = 'vue'
    const failed = await runPlanning({ input: prepared(), session: mismatch, action: 'retry', completeAgent: async () => ({ content: '', toolCalls: [], failed: true, message: 'Writer unavailable.' }) })
    assert.equal(failed.code, 1)
    assert.equal(failed.session.planningCheckpoint!.plan, undefined)
    assert.equal(failed.session.planningEvidence?.some((item) => item.batchId === 'write'), false)
    assert.deepEqual(failed.session.planningCheckpoint!.facts, mismatch.planningCheckpoint!.facts)
  })

  it('stops without publication when checkpoint persistence fails', async () => {
    let calls = 0
    await assert.rejects(runPlanning({ input: prepared(), session: null, action: 'continue', onCheckpoint: async () => { throw new Error('Disk full') }, completeAgent: async (messages) => { calls += 1; return research(messages) } }), /Disk full/)
    assert.equal(calls, 0)
  })

  it('keeps each multi-call assistant batch and all its results together during compaction', () => {
    const messages: AgentMessage[] = [{ role: 'system', content: 'Research.' }, { role: 'user', name: 'planning_brief', content: 'Pinned source.' }]
    for (let index = 0; index < 8; index += 1) {
      const calls = [call('read_document', { documentId: 'a' }, `a-${index}`), call('read_document', { documentId: 'b' }, `b-${index}`)]
      messages.push({ role: 'assistant', content: '', toolCalls: calls }, ...calls.map((item) => ({ role: 'tool' as const, name: item.name, toolCallId: item.id, content: 'D'.repeat(5000) })))
    }
    const compacted = planningCompact(messages, 1000)
    for (let index = 0; index < compacted.length; index += 1) {
      const message = compacted[index]!
      if (message.role === 'assistant') assert.deepEqual(compacted.slice(index + 1, index + 3).map((item) => item.toolCallId), message.toolCalls?.map((item) => item.id))
      if (message.role === 'tool') assert.equal(compacted.some((item) => item.toolCalls?.some((call) => call.id === message.toolCallId)), true)
    }
  })

  it('shares the elapsed budget across calls and Retry without publishing', async () => {
    let clock = 0
    let calls = 0
    const first = await runPlanning({
      input: prepared(), session: null, action: 'continue', runBudgetMs: 100, now: () => clock,
      completeAgent: async (messages) => { calls += 1; clock += 101; return research(messages) }
    })
    assert.equal(first.code, 1)
    assert.equal(first.publish, false)
    assert.match(first.message, /time budget exhausted/)
    assert.equal(first.session.planningElapsedMs, 101)
    const retry = await runPlanning({ input: prepared(), session: first.session, action: 'retry', runBudgetMs: 100, now: () => clock, completeAgent: async (messages) => { calls += 1; return research(messages) } })
    assert.equal(retry.code, 1)
    assert.equal(calls, 1)
  })

  it('aborts a stalled request when the aggregate budget expires', async () => {
    let signal: AbortSignal | undefined
    const result = await runPlanning({ input: prepared(), session: null, action: 'continue', runBudgetMs: 15, completeAgent: async (_messages, _tools, context) => { signal = context?.signal; return new Promise(() => {}) } })
    assert.equal(signal?.aborted, true)
    assert.equal(result.code, 1)
    assert.match(result.message, /time budget exhausted during screen:/)
  })

  it('enforces a request deadline independently of the aggregate budget without refunding Retry', async () => {
    let signal: AbortSignal | undefined
    let limit = 0
    const result = await runPlanning({ input: prepared(), session: null, action: 'continue', runBudgetMs: 250, requestBudgetMs: 15, completeAgent: async (_messages, _tools, context) => {
      signal = context?.signal
      limit = context?.remainingMs ?? 0
      return new Promise(() => {})
    } })
    assert.equal(signal?.aborted, true)
    assert.equal(limit, 15)
    assert.equal(result.code, 1)
    assert.match(result.message, /request deadline exhausted.*15 ms/)
    assert.ok(result.session.planningElapsedMs! < 250)
    const exhausted = { ...result.session, planningElapsedMs: 250 }
    const retry = await runPlanning({ input: prepared(), session: exhausted, action: 'retry', runBudgetMs: 250, requestBudgetMs: 15, completeAgent: async () => { throw new Error('Exhausted Retry must not call the provider.') } })
    assert.match(retry.message, /run time budget exhausted/)
    assert.ok(retry.session.planningElapsedMs! >= 250)
  })

  it('retries one transient provider failure but not authentication errors', async () => {
    let calls = 0
    const result = await runPlanning({ input: prepared(), session: null, action: 'continue', completeAgent: async (messages) => {
      calls += 1
      if (calls === 1) return { content: '', toolCalls: [], failed: true, message: 'Vertex AI request failed: fetch failed' }
      return research(messages)
    } })
    assert.equal(result.code, 0, result.message)
    assert.equal(result.session.planningRetries, 1)
    calls = 0
    const failure = await runPlanning({ input: prepared(), session: null, action: 'continue', completeAgent: async () => { calls += 1; return { content: '', toolCalls: [], failed: true, message: 'Vertex AI authentication failed.' } } })
    assert.equal(calls, 1)
    assert.equal(failure.code, 1)
  })

  it('emits a recognized research stage before waiting for the first model response', async () => {
    const events: { stage?: string; state?: string }[] = []
    const result = await runPlanning({
      input: prepared(), session: null, action: 'continue',
      onEvent: (event) => events.push(event),
      completeAgent: async () => {
        assert.equal(events.some((event) => event.stage === 'requirements' && event.state === 'done'), true)
        assert.equal(events.some((event) => event.stage === 'research' && event.state === 'active'), true)
        return { content: '', toolCalls: [], failed: true, message: 'Deferred provider failure' }
      }
    })
    assert.equal(result.code, 1)
    assert.match(result.message, /Deferred provider failure/)
  })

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
    assert.match(result.documents?.['planning/implementation-plan.md'] ?? '', /## Validation/)
    assert.match(result.documents?.['planning/implementation-plan.md'] ?? '', /- measure screen:screen-login/)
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

  it('runs the known worker stages without lead-model scheduling', async () => {
    const input = prepared()
    let leads = 0
    const result = await runPlanning({
      input,
      session: null,
      action: 'continue',
      completeAgent: async (messages, tools) => {
        if (isLead(tools)) leads += 1
        return research(messages)
      }
    })
    assert.equal(leads, 0)
    assert.equal(result.code, 0, result.message)
  })

  it('ends the phase on the 25th model call without replaying the exhausted phase', async () => {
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
    assert.equal(workers, 25)
    assert.equal(leads, 0)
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
        assert.equal(isLead(tools), false)
        if (phaseOf(messages) !== 'screen') return { content: '', toolCalls: [], failed: true, message: 'saw batches' }
        const brief = briefOf(messages)
        stages.push(`screen:${brief.match(/Screen (\S+)/)?.[1]}:${brief.match(/Batch (\d+)/)?.[1]}`)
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
          if (!toolNames(messages).includes('read_operation')) return turn([call('read_operation', { operationId: 'op-login' })])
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
        assert.equal(isLead(tools), false)
        if (briefOf(messages).includes('Screen screen-login\n')) repeated += 1
        return research(messages)
      }
    })
    assert.equal(repeated, 0)
    assert.equal(second.code, 0, second.message)
    assert.match(second.documents?.['planning/implementation-plan.md'] ?? '', /screen:screen-login/)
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
