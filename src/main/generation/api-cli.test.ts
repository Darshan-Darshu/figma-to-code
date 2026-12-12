import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { it } from 'node:test'
import { runCli } from './cli.ts'
import { prepareApiEditor } from './api-prepare.ts'
import { buildApiContextBundle } from './api-context-chunks.ts'
import type { AgentIO } from '../../shared/generation/agent-harness.ts'
import { apiFingerprint, type BackendPlan } from '../../shared/generation/backend-plan.ts'
import type { ApiContextInput } from '../../shared/generation/api-source.ts'
import type { AgentMessage, ToolDefinition } from '../../shared/generation/agent-tools.ts'

const candidate: BackendPlan = { overview: 'Public items API without persistence.', specification: 'GET /items is public, returns an array of items and does not use a database.', operations: [{ id: 'items', method: 'GET', path: '/items', description: 'List items', sourceId: 'source' }], tasks: [
  { id: 'foundation', title: 'Configure Go dependencies', file: 'go.mod', testRationale: 'Module configuration is checked by native build and tests.', goal: 'Configure Gin and the native test runner.', testCases: 'Go module builds and tests.', dependsOn: [], operations: [], sources: ['source'] },
  { id: 'items', title: 'Implement items API', file: 'routes.go', test: 'routes_test.go', goal: 'GET /items returns the approved items array.', testCases: 'GET /items returns 200 and an array; unmatched paths return 404.', dependsOn: ['foundation'], operations: ['items'], sources: ['source'] }
] }

it('opens an API project independently, plans with questions, publishes, approves, generates and invalidates stale input', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'api-lifecycle-')))
  try {
    const target = path.join(root, 'app')
    const projectRoot = path.join(root, 'tool')
    await mkdir(target); await mkdir(path.join(projectRoot, 'editor-extension'), { recursive: true })
    const editor = path.join(root, 'editor'); await writeFile(editor, '')
    const input: ApiContextInput = { kind: 'api', schemaVersion: 1, target, framework: null, reviewed: true, mappings: [], sources: [{ id: 'source', hash: 'original', name: 'API.docx', kind: 'word', sheets: [], sections: [{ reference: 'Paragraph 1', text: 'GET /items is public; no database; response is an array of items.' }] }] }
    let launched = false
    const opened = await prepareApiEditor({ root, projectRoot, input, env: { FIGMA_CODE_EDITOR: editor }, launch: (options) => { assert.equal(options.projectDir, target); launched = true } })
    assert.equal(launched, true)
    const flags = ['--blueprint', opened.blueprintDir, '--target', target]
    let providerCalls = 0
    const planningDeps = { completePlanAgent: async (_messages: unknown, tools: { function: { name: string } }[]) => {
      providerCalls++
      const name = tools[0]?.function.name === 'report_review' ? 'report_review' : 'write_plan'
      return { content: '', toolCalls: [{ id: `plan-${providerCalls}`, name, arguments: name === 'write_plan' ? { body: JSON.stringify(candidate) } : { outcome: 'pass', summary: 'All source endpoints, public access, no persistence and native tests are covered.' } }] }
    } }
    assert.equal(await runCli(['update', ...flags, '--kind', 'framework', '--value', 'gin']), 0)
    assert.equal(await runCli(['plan', ...flags], planningDeps), 0)
    assert.equal(providerCalls, 0)
    assert.equal(await runCli(['answer', ...flags, '--question', 'database', '--value', 'sadasdasd saas']), 1)
    for (const question of ['database', 'authentication']) assert.equal(await runCli(['answer', ...flags, '--question', question, '--not-decided']), 0)
    const deferredSession = JSON.parse(await readFile(path.join(opened.blueprintDir, 'planning', 'api-session.json'), 'utf8'))
    assert.ok(deferredSession.answers.every((answer: { deferred?: boolean; value: string }) => answer.deferred === true && answer.value.includes('Do not invent')))
    assert.equal(await runCli(['answer', ...flags, '--question', 'unknown', '--not-decided']), 1)
    assert.equal(await runCli(['plan', ...flags, '--continue'], planningDeps), 0)
    assert.equal(providerCalls, 2)
    assert.ok(JSON.parse(await readFile(path.join(opened.blueprintDir, 'planning', 'api-session.json'), 'utf8')).answers.every((answer: { deferred?: boolean }) => answer.deferred === true))
    assert.match(await readFile(path.join(target, 'docs', 'PROJECT_SPEC.md'), 'utf8'), /Deferred by user/)
    providerCalls = 0
    for (const question of ['database', 'authentication']) assert.equal(await runCli(['answer', ...flags, '--question', question, '--value', 'None; public API.']), 0)
    assert.equal(await runCli(['plan', ...flags, '--continue'], planningDeps), 0)
    assert.equal(providerCalls, 2)
    const markdown = await readFile(path.join(target, 'docs', 'IMPLEMENTATION_PLAN.md'), 'utf8')
    assert.match(markdown, /taskSchemaVersion: 2/)
    assert.match(markdown, /routes_test.go/)
    assert.doesNotMatch(markdown, /measure screen/)
    assert.equal(await runCli(['approve', ...flags]), 0)
    const sessionFile = path.join(opened.blueprintDir, 'planning', 'api-session.json')
    assert.equal(JSON.parse(await readFile(sessionFile, 'utf8')).approved, true)

    const files = new Map<string, string>()
    for (const file of ['docs/API_CONTEXT.md', 'docs/PROJECT_SPEC.md', 'docs/IMPLEMENTATION_PLAN.md', 'docs/planning/implementation-plan.md']) files.set(file, await readFile(path.join(target, file), 'utf8'))
    const taskTurns = new Map<string, number>()
    let reviewRead = false
    const commands: string[] = []
    const io: AgentIO = {
      emit() {}, cancelled: () => false, designContract: () => null, frameImage: () => null, pixels: async () => 0,
      completeAgent: async (messages, tools) => {
        const context = messages.find((message) => message.name === 'design_context')?.content ?? ''
        const task = candidate.tasks.find((item) => context.includes(`Implement todo ${item.id}`))
        if (task) {
          const turn = (taskTurns.get(task.id) ?? 0) + 1; taskTurns.set(task.id, turn)
          if (turn <= 2) return { content: '', toolCalls: [{ id: `prepare-${task.id}-${turn}`, name: 'prepare_task', arguments: turn === 1 ? { documents: '' } : { summary: 'Implement the owned Go files and their native tests from the approved context; final build/tests validate all API contracts.' } }] }
          return { content: '', toolCalls: [...[task.file, task.test].filter((file): file is string => !!file).map((file) => ({ id: `save-${file}`, name: 'write_file', arguments: { path: file, contents: file === 'go.mod' ? 'module example\n\ngo 1.24\n' : 'package main\n' } })), { id: `done-${task.id}`, name: 'report_phase', arguments: { outcome: 'pass', summary: 'Saved all owned files and native test cases.' } }] }
        }
        assert.equal(tools.some((tool) => tool.function.name === 'measure_screen'), false)
        if (!reviewRead) {
          reviewRead = true
          return { content: '', toolCalls: [...files.keys()].map((file) => ({ id: `review-${file}`, name: 'read_file', arguments: { path: file, format: 'page', offset: '0' } })) }
        }
        return { content: '', toolCalls: [{ id: 'application-reviewed', name: 'report_phase', arguments: { outcome: 'pass', summary: 'Pass. The complete application source, context, plan and native tests implement GET /items with public access and no persistence.' } }] }
      },
      call: async (name, args) => {
        if (name === 'shell') { commands.push(`${args.command} ${args.args?.replaceAll('\n', ' ')}`); return { ok: true, text: 'Native check passed.' } }
        if (name === 'glob_files') return { ok: true, text: JSON.stringify({ files: [...files.keys()].filter((file) => file.endsWith('.md')), next: null }) }
        if (name === 'read_file') {
          const content = files.get(args.path ?? '')
          if (content === undefined) return { ok: false, text: 'File not found.' }
          if (args.format === 'page') return { ok: true, text: JSON.stringify({ path: args.path, offset: 0, content, total: content.length, next: null, version: `v-${content}` }) }
          return { ok: true, text: content }
        }
        if (name === 'write_file') {
          if (files.has(args.path!)) return { ok: false, text: 'The file already exists. Use edit_file.' }
          files.set(args.path!, args.content ?? args.contents ?? ''); return { ok: true, changed: true, text: 'Saved.' }
        }
        if (name === 'browser' || name === 'diagnostics') assert.fail('A Go backend cannot use browser/TypeScript checks.')
        return { ok: true, text: '' }
      }
    }
    assert.equal(await runCli(['run', ...flags], { sessionIo: io as never }), 0)
    assert.ok(commands.includes('go build ./...'))
    assert.ok(commands.includes('go test ./...'))
    assert.ok(commands.includes('go mod download'))
    assert.ok(reviewRead)
    const state = JSON.parse(await readFile(path.join(target, 'generation-state.json'), 'utf8'))
    assert.equal(state.agentMatched, true)
    assert.equal(state.agentTodos.items.stage, 'completed')

    const specificationFile = path.join(target, 'docs', 'PROJECT_SPEC.md')
    const specification = await readFile(specificationFile, 'utf8')
    await writeFile(specificationFile, 'User edited this approved specification.')
    assert.equal(await runCli(['run', ...flags], { sessionIo: io as never }), 1)
    assert.equal(await readFile(specificationFile, 'utf8'), 'User edited this approved specification.')
    const ownershipFile = path.join(opened.blueprintDir, 'planning', 'api-owned-docs.json')
    const ownership = await readFile(ownershipFile, 'utf8')
    await writeFile(ownershipFile, JSON.stringify(['PROJECT_SPEC.md']))
    assert.equal(await runCli(['publish', ...flags]), 1)
    assert.equal(await readFile(specificationFile, 'utf8'), 'User edited this approved specification.')
    await writeFile(ownershipFile, ownership)
    await writeFile(specificationFile, specification)

    assert.equal(await runCli(['answer', ...flags, '--question', 'database', '--value', 'None; public API.']), 0)
    assert.equal(JSON.parse(await readFile(sessionFile, 'utf8')).approved, true)
    assert.equal(await runCli(['answer', ...flags, '--question', 'database', '--value', 'No persistence.']), 0)
    assert.equal(JSON.parse(await readFile(sessionFile, 'utf8')).approved, false)
    assert.equal(await runCli(['approve', ...flags]), 1)
    assert.equal(await runCli(['run', ...flags], { sessionIo: io as never }), 1)
    assert.equal(await runCli(['plan', ...flags, '--continue'], planningDeps), 0)
    assert.equal(await runCli(['approve', ...flags]), 0)

    const inputFile = path.join(opened.blueprintDir, 'source', 'api-input.json')
    const changed = JSON.parse(await readFile(inputFile, 'utf8')) as ApiContextInput
    changed.sources[0]!.hash = 'changed'
    await writeFile(inputFile, JSON.stringify(changed))
    assert.notEqual(apiFingerprint(changed), JSON.parse(await readFile(sessionFile, 'utf8')).fingerprint)
    assert.equal(await runCli(['approve', ...flags]), 1)
    assert.equal(await runCli(['run', ...flags], { sessionIo: io as never }), 1)
    assert.equal(await runCli(['plan', ...flags, '--replan'], planningDeps), 0)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('completes eight API parts with quote normalization and malformed Vertex synthesis recovery across exhausted passes', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'api-large-')))
  try {
    const target = path.join(root, 'app'); const blueprint = path.join(root, 'blueprint')
    await mkdir(path.join(target, 'context'), { recursive: true }); await mkdir(path.join(blueprint, 'source'), { recursive: true })
    const input: ApiContextInput = { kind: 'api', schemaVersion: 1, target, framework: 'gin', reviewed: true, mappings: [], sources: [{ id: 'source', hash: 'large-source', name: 'API.docx', kind: 'word', sheets: [], sections: Array.from({ length: 87 }, (_, index) => ({ reference: `Paragraph ${index + 1}`, text: 'GET /items is public; no database; response array.\n'.repeat(7) })) }] }
    await writeFile(path.join(blueprint, 'source', 'api-input.json'), JSON.stringify(input))
    await writeFile(path.join(target, 'context', 'api.md'), 'Original source must remain untouched.')
    const flags = ['--blueprint', blueprint, '--target', target]
    let providerCalls = 0
    let trackLarge = true
    let malformedSynthesisReturned = false
    const researched = new Set<string>()
    const completePlanAgent = async (messages: AgentMessage[], tools: ToolDefinition[]) => {
      providerCalls++
      assert.equal(messages.length, 2)
      assert.ok(JSON.stringify({ messages, tools }).length + 30_000 < 300_000)
      const data = JSON.parse(messages.at(-1)!.content)
      const name = tools[0]!.function.name
      let args: Record<string, string>
      if (name === 'record_research') {
        if (trackLarge) { assert.ok(!researched.has(data.part.id)); researched.add(data.part.id) }
        args = { body: JSON.stringify({ partId: data.part.id, findings: data.part.units.map((unit: { id: string; reference: string; start: number; end: number }) => ({ unitId: unit.id, kind: unit.reference === 'Document' ? 'reference' : 'requirement', facts: unit.reference === 'Document' ? 'Source identification.' : 'Public GET /items returns an array without persistence.', quote: data.part.content.slice(unit.start - data.part.start, unit.end - data.part.start).trim().slice(0, unit.id === 'unit-88' ? 244 : 80) })) }) }
      }
      else if (name === 'write_plan') {
        if (trackLarge && !malformedSynthesisReturned) {
          malformedSynthesisReturned = true
          return { content: '', toolCalls: [], failed: true, message: 'Vertex AI request failed: Vertex AI stopped before completing the response (MALFORMED_FUNCTION_CALL). No tool call was accepted.' }
        }
        const evidence = [...new Set([...(data.candidate?.tasks[0]?.evidence ?? []), data.record.partId])]
        args = { body: JSON.stringify({ ...candidate, tasks: candidate.tasks.map((task) => ({ ...task, evidence })), coverage: [...(data.candidate?.coverage ?? []), ...data.record.findings.filter((finding: { kind: string }) => finding.kind === 'requirement').map((finding: { unitId: string }) => ({ partId: data.record.partId, unitId: finding.unitId, taskIds: ['items'] }))] }) }
      } else args = { outcome: 'pass', summary: 'All supplied source and native plan requirements are covered.' }
      return { content: '', toolCalls: [{ id: `large-${providerCalls}`, name, arguments: args }] }
    }
    assert.equal(await runCli(['plan', ...flags], { completePlanAgent }), 0)
    assert.equal(providerCalls, 0)
    for (const question of ['database', 'authentication']) assert.equal(await runCli(['answer', ...flags, '--question', question, '--value', 'None; public API.']), 0)
    const sessionFile = path.join(blueprint, 'planning', 'api-session.json')
    const initial = JSON.parse(await readFile(sessionFile, 'utf8')); initial.turns = 23
    initial.contextCheckpoint = { schemaVersion: 1, fingerprint: 'legacy-four-unit-layout', totalParts: 29, research: [{ partId: 'part-001', findings: [], reviewed: true }], synthesisIndex: 0, reviewIndex: 0 }
    const rebuiltBundle = buildApiContextBundle(input, initial.answers)
    assert.equal(rebuiltBundle.parts.length, 8)
    assert.ok(rebuiltBundle.parts[7]!.units.some((unit) => unit.id === 'unit-88'))
    await writeFile(sessionFile, JSON.stringify({ ...initial, turns: 0, elapsedMs: 600_000 }))
    assert.equal(await runCli(['plan', ...flags], { completePlanAgent }), 1)
    assert.equal(providerCalls, 0)
    const migratedSession = JSON.parse(await readFile(sessionFile, 'utf8'))
    assert.equal(migratedSession.stopReason, 'time_exhausted')
    assert.equal(migratedSession.contextCheckpoint.fingerprint, rebuiltBundle.fingerprint)
    assert.equal(migratedSession.contextCheckpoint.totalParts, rebuiltBundle.parts.length)
    assert.equal(migratedSession.contextCheckpoint.research.length, 0)
    assert.match(await readFile(path.join(target, 'docs', 'api-context', 'INDEX.md'), 'utf8'), /API Context Index/)
    await writeFile(sessionFile, JSON.stringify(initial))
    assert.equal(await runCli(['plan', ...flags], { completePlanAgent }), 1)
    const stopped = JSON.parse(await readFile(sessionFile, 'utf8'))
    assert.equal(stopped.turns, 25)
    assert.equal(stopped.stopReason, 'turns_exhausted')
    assert.equal(stopped.contextCheckpoint.research[0].reviewed, true)
    assert.equal(providerCalls, 2)
    assert.equal(await runCli(['plan', ...flags, '--retry'], { completePlanAgent }), 1)
    assert.equal(providerCalls, 2)
    assert.equal(await runCli(['plan', ...flags, '--new-pass'], { completePlanAgent }), 1)
    const secondPass = JSON.parse(await readFile(sessionFile, 'utf8'))
    assert.equal(secondPass.stopReason, 'turns_exhausted')
    assert.equal(secondPass.turns, 25)
    assert.equal(secondPass.contextCheckpoint.synthesisIndex, 8)
    const callsBeforeRetry = providerCalls
    assert.equal(await runCli(['plan', ...flags, '--retry'], { completePlanAgent }), 1)
    assert.equal(providerCalls, callsBeforeRetry)
    assert.equal(await runCli(['plan', ...flags, '--new-pass'], { completePlanAgent }), 0)
    const completed = JSON.parse(await readFile(sessionFile, 'utf8'))
    assert.equal(completed.pass, 3)
    assert.equal(completed.lifetimeTurns, 50)
    assert.equal(providerCalls, 33)
    assert.equal(completed.contextCheckpoint.malformedRetries.length, 1)
    assert.equal(researched.size, 8)
    assert.equal(completed.contextCheckpoint.research[7].findings.find((finding: { unitId: string }) => finding.unitId === 'unit-88').quote.length, 240)
    assert.equal(completed.contextCheckpoint.reviewIndex, completed.contextCheckpoint.totalParts)
    assert.equal(await readFile(path.join(target, 'context', 'api.md'), 'utf8'), 'Original source must remain untouched.')
    const contextIndex = await readFile(path.join(target, 'docs', 'API_CONTEXT.md'), 'utf8')
    assert.match(contextIndex, /API Context Index/)
    assert.ok(contextIndex.length < 5000)
    assert.match(await readFile(path.join(target, 'docs', 'IMPLEMENTATION_PLAN.md'), 'utf8'), /docs\/api-context\/part-/)
    assert.equal(await runCli(['approve', ...flags]), 0)
    const calls = providerCalls
    assert.equal(await runCli(['plan', ...flags, '--new-pass'], { completePlanAgent }), 1)
    assert.equal(providerCalls, calls)
    completed.contextCheckpoint.research[0].findings[0].quote = 'Invented source evidence'
    await writeFile(sessionFile, JSON.stringify(completed))
    assert.equal(await runCli(['plan', ...flags, '--retry'], { completePlanAgent }), 1)
    assert.equal(providerCalls, calls)
    trackLarge = false
    input.sources[0]!.sections = [{ reference: 'Paragraph 1', text: 'GET /items is public, no database, returns an array.' }]
    await writeFile(path.join(blueprint, 'source', 'api-input.json'), JSON.stringify(input))
    assert.equal(await runCli(['plan', ...flags, '--replan'], { completePlanAgent }), 0)
    for (const question of ['database', 'authentication']) assert.equal(await runCli(['answer', ...flags, '--question', question, '--value', 'None; public API.']), 0)
    let overflowCalls = 0
    const overflowingProvider = async (messages: AgentMessage[], tools: ToolDefinition[]) => {
      if (++overflowCalls === 1) return { content: 'Oversized provider reasoning. '.repeat(15_000), toolCalls: [] }
      return completePlanAgent(messages, tools)
    }
    assert.equal(await runCli(['plan', ...flags], { completePlanAgent: overflowingProvider }), 0)
    const recovered = JSON.parse(await readFile(sessionFile, 'utf8'))
    assert.equal(recovered.chunked, true)
    assert.equal(recovered.contextCheckpoint.reviewIndex, recovered.contextCheckpoint.totalParts)
    const partFile = path.join(target, 'docs', 'api-context', 'part-001.md')
    await writeFile(partFile, 'Edited source evidence')
    assert.equal(await runCli(['approve', ...flags]), 1)
    assert.equal(await readFile(partFile, 'utf8'), 'Edited source evidence')
  } finally { await rm(root, { recursive: true, force: true }) }
})