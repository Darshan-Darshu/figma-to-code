import assert from 'node:assert/strict'
import { it } from 'node:test'
import { mkdtemp, mkdir, readFile, rm, writeFile, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { buildApiContextBundle, contextHash, writeApiContextBundle } from './api-context-chunks.ts'
import { apiContextText, type ApiContextInput } from '../../shared/generation/api-source.ts'
import { ApiPlanningFailure, apiArchitectureAnswerValid, apiSourceDecisionQuestions, emptyApiContextCheckpoint, planApiContext, validateApiContextCheckpoint } from './api-context-planning.ts'
import type { AgentMessage, AgentTurn, ToolDefinition } from '../../shared/generation/agent-tools.ts'

export function contextFixture(text = 'GET /items returns an array'): ApiContextInput {
  return { schemaVersion: 1, kind: 'api', target: '/project', framework: 'gin', reviewed: true, mappings: [], sources: [{ id: 'source', hash: contextHash(text), name: 'requirements.docx', kind: 'word', sheets: [], sections: [{ reference: 'Paragraph 1', text }] }] }
}

it('reconstructs oversized, escaped and Unicode source text exactly within serialized part bounds', () => {
  const input = contextFixture(('SELECT "value"\r\nJSON {"emoji":"\ud83d\ude00","quote":"\\\\"}\n').repeat(3000))
  const bundle = buildApiContextBundle(input)
  assert.ok(bundle.parts.length > 3)
  assert.equal(bundle.parts.map((part) => part.content).join(''), apiContextText(input))
  assert.equal(bundle.hash, contextHash(apiContextText(input)))
  let position = 0
  for (const part of bundle.parts) {
    assert.equal(part.start, position)
    assert.equal(part.end, part.start + part.content.length)
    assert.equal(part.hash, contextHash(part.content))
    assert.equal(Buffer.from(part.content).toString('utf8'), part.content)
    assert.ok(JSON.stringify(part).length <= 16_000)
    position = part.end
  }
  assert.deepEqual(buildApiContextBundle(input), bundle)
  assert.notEqual(buildApiContextBundle(input, ['different decision']).fingerprint, bundle.fingerprint)
})

it('splits a 17548-character source entry into bounded research parts and at most twelve evidence units', () => {
  const input = contextFixture('Requirement detail. '.repeat(878))
  const bundle = buildApiContextBundle(input)
  assert.ok(bundle.parts.length > 1)
  assert.equal(bundle.parts.map((part) => part.content).join(''), apiContextText(input))
  for (const part of bundle.parts) {
    assert.ok(JSON.stringify(part).length <= 16_000)
    assert.ok(part.units.length <= 12)
  }
})

it('packs many workbook-like requirement rows together instead of creating one part per four units', () => {
  const input = contextFixture('')
  input.sources[0]!.sections = Array.from({ length: 40 }, (_, index) => ({ reference: `Requirement ${index + 1}`, text: `Requirement ${index + 1}: ${'Validate the selected store and preserve its access rules. '.repeat(7)}` }))
  const bundle = buildApiContextBundle(input)
  assert.ok(bundle.parts.length <= 5)
  assert.ok(bundle.parts.every((part) => part.units.length <= 12))
  assert.equal(bundle.parts.map((part) => part.content).join(''), apiContextText(input))
})

it('packs escaped newline-heavy source near the configured part limit without excessive fragmentation', () => {
  const input = contextFixture('GET /items is public; no database; response array.\n'.repeat(1200))
  const bundle = buildApiContextBundle(input)
  assert.ok(bundle.parts.length <= 5)
  assert.equal(bundle.parts.map((part) => part.content).join(''), apiContextText(input))
  assert.ok(bundle.parts.every((part) => JSON.stringify(part).length <= 16_000))
})

it('distinguishes a wrong research part citation from an oversized research receipt', async () => {
  const input = contextFixture()
  const bundle = buildApiContextBundle(input)
  const options = { input, answers: [], bundle, state: emptyApiContextCheckpoint(bundle), progress() {}, save: async () => {} }
  const respond = (body: string) => async (messages: AgentMessage[], tools: ToolDefinition[]) => ({ content: '', toolCalls: [{ id: 'research', name: tools[0]!.function.name, arguments: { body } }] })
  await assert.rejects(planApiContext({ ...options, complete: respond(JSON.stringify({ partId: 'part-999', findings: [] })) }), /cited part-999; the active part is part-001/)
  const oversized = JSON.stringify({ partId: bundle.parts[0]!.id, findings: [], extra: 'x'.repeat(16_000) })
  await assert.rejects(planApiContext({ ...options, state: emptyApiContextCheckpoint(bundle), complete: respond(oversized) }), /is \d+ serialized characters; the limit is 16000/)
})

it('gives one precise correction attempt for a rejected research quote before checkpointing', async () => {
  const input = contextFixture()
  const bundle = buildApiContextBundle(input)
  const state = emptyApiContextCheckpoint(bundle)
  const options = { input, answers: [], bundle, state, progress() {}, save: async () => {} }
  let researchAttempts = 0
  const complete = async (messages: AgentMessage[], tools: ToolDefinition[]) => {
    if (tools[0]!.function.name !== 'record_research') return mockContextTurn(messages, tools)
    const data = JSON.parse(messages.at(-1)!.content)
    researchAttempts++
    if (researchAttempts === 1) {
      const findings = data.part.units.map((unit: { id: string }) => ({ unitId: unit.id, kind: 'requirement', facts: 'A source requirement.', quote: 'not present in this part' }))
      return { content: '', toolCalls: [{ id: 'invalid-research', name: 'record_research', arguments: { body: JSON.stringify({ partId: data.part.id, findings }) } }] }
    }
    assert.match(data.validationFeedback, /not an exact excerpt/)
    assert.match(data.rejectedBody, /not present in this part/)
    return mockContextTurn(messages, tools)
  }
  await planApiContext({ ...options, complete })
  assert.equal(researchAttempts, 2)
  assert.equal(state.research.length, 1)
  assert.ok(state.research[0]!.reviewed)
})

it('normalizes verified 240, 241 and 244 character quotes without another model call', async () => {
  for (const quoteLength of [240, 241, 244]) {
    const text = 'GET /items is public; no database. ' + 'x'.repeat(300)
    const input = contextFixture(text)
    const bundle = buildApiContextBundle(input)
    const state = emptyApiContextCheckpoint(bundle)
    let researchCalls = 0
    let originalBody = ''
    await planApiContext({ input, answers: [], bundle, state, progress() {}, save: async () => {}, complete: async (messages, tools) => {
      const turn = mockContextTurn(messages, tools)
      if (tools[0]!.function.name === 'record_research') {
        researchCalls++
        const body = JSON.parse(turn.toolCalls[0]!.arguments.body!)
        body.findings.find((finding: { kind: string }) => finding.kind === 'requirement').quote = text.slice(0, quoteLength)
        originalBody = JSON.stringify(body)
        turn.toolCalls[0]!.arguments.body = originalBody
      }
      return turn
    } })
    assert.equal(researchCalls, 1)
    assert.equal(state.research[0]!.findings.find((finding) => finding.kind === 'requirement')!.quote, text.slice(0, 240))
    assert.equal(JSON.parse(originalBody).findings.find((finding: { kind: string }) => finding.kind === 'requirement').quote.length, quoteLength)
    validateApiContextCheckpoint(bundle, JSON.parse(JSON.stringify(state)))
    const invalidSaved = JSON.parse(JSON.stringify(state))
    invalidSaved.research[0].findings.find((finding: { kind: string }) => finding.kind === 'requirement').quote = text.slice(0, 244)
    assert.throws(() => validateApiContextCheckpoint(bundle, invalidSaved), /Saved quote/)
  }
})

it('checks the entire original quote before truncation and preserves Unicode boundaries', async () => {
  const text = 'GET /items ' + 'x'.repeat(228) + '\ud83d\ude00tail'
  const input = contextFixture(text)
  const bundle = buildApiContextBundle(input)
  const state = emptyApiContextCheckpoint(bundle)
  const options = { input, answers: [], bundle, state, progress() {}, save: async () => {} }
  const respond = (quote: string) => async (messages: AgentMessage[], tools: ToolDefinition[]) => {
    const turn = mockContextTurn(messages, tools)
    if (tools[0]!.function.name === 'record_research') {
      const body = JSON.parse(turn.toolCalls[0]!.arguments.body!)
      body.findings.find((finding: { kind: string }) => finding.kind === 'requirement').quote = quote
      turn.toolCalls[0]!.arguments.body = JSON.stringify(body)
    }
    return turn
  }
  await assert.rejects(planApiContext({ ...options, complete: respond(text.slice(0, 241) + 'fake') }), /not an exact excerpt/)
  assert.equal(state.research.length, 0)
  await planApiContext({ ...options, complete: respond(text) })
  const quote = state.research[0]!.findings.find((finding) => finding.kind === 'requirement')!.quote
  assert.equal(quote, text.slice(0, 239))
  assert.equal(Buffer.from(quote).toString('utf8'), quote)
})

it('repairs a compiler-invalid operation citation once using exact diagnostics and imported source evidence', async () => {
  const input = contextFixture('GET /items is public; no database; response array.')
  const bundle = buildApiContextBundle(input)
  const state = emptyApiContextCheckpoint(bundle)
  state.compilerVersion = 1
  state.corrections = ['compile']
  const options = { input, answers: [], bundle, state, progress() {}, save: async () => {} }
  let invalidPlanReturned = false
  let repairCalls = 0
  const complete = async (messages: AgentMessage[], tools: ToolDefinition[]) => {
    const data = JSON.parse(messages.at(-1)!.content)
    if (tools[0]!.function.name === 'write_plan' && !invalidPlanReturned) {
      invalidPlanReturned = true
      const turn = mockContextTurn(messages, tools)
      const body = JSON.parse(turn.toolCalls[0]!.arguments.body!)
      body.operations[0].sourceId = 'part-001'
      turn.toolCalls[0]!.arguments.body = JSON.stringify(body)
      return turn
    }
    if (tools[0]!.function.name === 'write_plan' && data.validationError) {
      repairCalls++
      assert.match(data.validationError, /unknown source ID part-001/)
      assert.deepEqual(data.importedSources.sources, [{ id: 'source', name: 'requirements.docx' }])
      assert.ok(data.importedSources.endpoints.some((endpoint: string) => endpoint.includes('GET /items')))
      assert.equal(data.reviewedEvidence.length, bundle.parts.length)
    }
    return mockContextTurn(messages, tools)
  }
  await planApiContext({ ...options, complete })
  assert.equal(repairCalls, 1)
  assert.equal(state.candidate?.operations[0]?.sourceId, 'source')
  assert.equal(state.reviewIndex, bundle.parts.length)
  assert.equal(state.compilerVersion, 2)
  assert.deepEqual(state.corrections, ['compile'])
})

export function mockContextTurn(messages: AgentMessage[], tools: ToolDefinition[]): AgentTurn {
  const data = JSON.parse(messages.at(-1)!.content)
  const name = tools[0]!.function.name
  let args: Record<string, string>
  if (name === 'record_research') {
    args = { body: JSON.stringify({ partId: data.part.id, findings: data.part.units.map((unit: { id: string; reference: string; start: number; end: number }) => ({ unitId: unit.id, kind: unit.reference === 'Document' ? 'reference' : 'requirement', facts: unit.reference === 'Document' ? 'Source identification.' : 'GET /items is public and returns an array; no database.', quote: data.part.content.slice(unit.start - data.part.start, unit.end - data.part.start).slice(0, 80).trim() })) }) }
  } else if (name === 'write_plan') {
    const partId = data.record?.partId ?? data.candidate?.coverage?.[0]?.partId ?? 'part-001'
    const findings = data.record?.findings ?? []
    const evidence = [...new Set([...(data.candidate?.tasks[0]?.evidence ?? []), partId])]
    args = { body: JSON.stringify({ overview: 'Public items API.', specification: 'GET /items returns an array with public access and no database.', operations: [{ id: 'items', method: 'GET', path: '/items', description: 'List items', sourceId: 'source' }], tasks: [
      { id: 'foundation', title: 'Configure Go', file: 'go.mod', testRationale: 'Native build verifies module configuration.', goal: 'Configure Gin.', testCases: 'Build and test the module.', dependsOn: [], operations: [], sources: ['source'], evidence },
      { id: 'items', title: 'Implement items', file: 'routes.go', test: 'routes_test.go', goal: 'GET /items returns an array.', testCases: 'GET /items returns 200 and an array.', dependsOn: ['foundation'], operations: ['items'], sources: ['source'], evidence }
    ], coverage: [...(data.candidate?.coverage ?? []), ...findings.filter((finding: { kind: string }) => finding.kind === 'requirement').map((finding: { unitId: string }) => ({ partId, unitId: finding.unitId, taskIds: ['items'] }))] }) }
  } else args = { outcome: 'pass', summary: 'All supplied source units and native requirements are covered without invented behavior.' }
  return { content: '', toolCalls: [{ id: 'bounded-tool', name, arguments: args }] }
}

it('recovers once from a Vertex malformed synthesis call without replaying research', async () => {
  const input = contextFixture()
  const bundle = buildApiContextBundle(input)
  const state = emptyApiContextCheckpoint(bundle)
  let planCalls = 0
  let researchCalls = 0
  let originalRequest = ''
  let savedRetry = false
  await planApiContext({ input, answers: [], bundle, state, progress() {}, save: async () => { savedRetry ||= Boolean(state.malformedRetries?.length) }, complete: async (messages, tools) => {
    if (tools[0]!.function.name === 'record_research') researchCalls++
    if (tools[0]!.function.name === 'write_plan') {
      planCalls++
      if (planCalls === 1) {
        originalRequest = messages[1]!.content
        return { content: '', toolCalls: [], failed: true, message: 'Vertex AI request failed: Vertex AI stopped before completing the response (MALFORMED_FUNCTION_CALL). No tool call was accepted.' }
      }
      assert.equal(savedRetry, true)
      assert.equal(messages.length, 2)
      assert.equal(messages[1]!.content, originalRequest)
      assert.match(messages[0]!.content, /none of it was accepted/)
      assert.equal(state.synthesisIndex, 0)
      assert.equal(state.candidate, undefined)
      assert.equal(state.research[0]!.reviewed, true)
    }
    return mockContextTurn(messages, tools)
  } })
  assert.equal(planCalls, 2)
  assert.equal(researchCalls, 1)
  assert.equal(state.reviewIndex, bundle.parts.length)
  assert.equal(state.malformedRetries!.length, 1)
})

it('persists the malformed-call retry limit across serialized resume', async () => {
  const input = contextFixture()
  const bundle = buildApiContextBundle(input)
  const state = emptyApiContextCheckpoint(bundle)
  let calls = 0
  const complete = async (messages: AgentMessage[], tools: ToolDefinition[]) => {
    if (tools[0]!.function.name === 'write_plan') {
      calls++
      return { content: '', toolCalls: [], failed: true, message: 'Vertex AI stopped before completing the response (MALFORMED_FUNCTION_CALL). No tool call was accepted.' }
    }
    return mockContextTurn(messages, tools)
  }
  const options = { input, answers: [], bundle, state, progress() {}, save: async () => {}, complete }
  await assert.rejects(planApiContext(options), /MALFORMED_FUNCTION_CALL/)
  assert.equal(calls, 2)
  const resumed = JSON.parse(JSON.stringify(state))
  validateApiContextCheckpoint(bundle, resumed)
  await assert.rejects(planApiContext({ ...options, state: resumed }), /MALFORMED_FUNCTION_CALL/)
  assert.equal(calls, 3)
  assert.equal(resumed.synthesisIndex, 0)
  assert.equal(resumed.candidate, undefined)
  assert.equal(resumed.research[0].reviewed, true)
})

it('does not retry unrelated provider failures or bypass the remaining pass budget', async () => {
  for (const message of ['Vertex AI stopped before completing the response (MAX_TOKENS). No tool call was accepted.', 'Vertex AI request denied: permission denied.', 'Vertex AI planning request timed out.']) {
    const input = contextFixture()
    const bundle = buildApiContextBundle(input)
    const state = emptyApiContextCheckpoint(bundle)
    let calls = 0
    await assert.rejects(planApiContext({ input, answers: [], bundle, state, progress() {}, save: async () => {}, complete: async () => {
      calls++
      return { content: '', toolCalls: [], failed: true, message }
    } }), (error: unknown) => error instanceof ApiPlanningFailure && error.message === message)
    assert.equal(calls, 1)
    assert.equal(state.malformedRetries, undefined)
  }
  const input = contextFixture()
  const bundle = buildApiContextBundle(input)
  const state = emptyApiContextCheckpoint(bundle)
  let calls = 0
  await assert.rejects(planApiContext({ input, answers: [], bundle, state, progress() {}, save: async () => {}, complete: async () => {
    if (++calls === 2) throw new ApiPlanningFailure('turns_exhausted', 'Pass exhausted.')
    return { content: '', toolCalls: [], failed: true, message: 'Vertex AI stopped before completing the response (MALFORMED_FUNCTION_CALL). No tool call was accepted.' }
  } }), (error: unknown) => error instanceof ApiPlanningFailure && error.reason === 'turns_exhausted')
  assert.equal(calls, 2)
  assert.equal(state.research.length, 0)
})

it('keeps research prompts compact and distinguishes document sources from evidence parts', async () => {
  const input = contextFixture()
  const bundle = buildApiContextBundle(input)
  const state = emptyApiContextCheckpoint(bundle)
  await planApiContext({ input, answers: [{ questionId: 'database', value: 'None', deferred: true }], bundle, state, progress() {}, save: async () => {}, complete: async (messages, tools) => {
    const data = JSON.parse(messages.at(-1)!.content)
    const tool = tools[0]!.function
    if (tool.name === 'record_research') {
      assert.equal(data.decisions, undefined)
      assert.doesNotMatch(messages[0]!.content, /Decisions marked deferred/)
      assert.notEqual(tool.parameters.properties.body!.description, tool.description)
    } else {
      assert.ok(data.decisions.length)
      assert.match(messages[0]!.content, /Decisions marked deferred/)
    }
    if (tool.name === 'write_plan') {
      assert.deepEqual(data.sources, [{ id: 'source', name: 'requirements.docx' }])
      assert.match(tool.description, /imported document IDs/)
    }
    return mockContextTurn(messages, tools)
  } })
})

it('corrects malformed synthesis and coverage once without losing completed research', async () => {
  for (const invalidBody of ['{', JSON.stringify({ overview: '', specification: '', tasks: [null], operations: [], coverage: [null] }), 'coverage']) {
    const input = contextFixture()
    const bundle = buildApiContextBundle(input)
    const state = emptyApiContextCheckpoint(bundle)
    let planCalls = 0
    await planApiContext({ input, answers: [], bundle, state, progress() {}, save: async () => {}, complete: async (messages, tools) => {
      const turn = mockContextTurn(messages, tools)
      if (tools[0]!.function.name === 'write_plan') {
        planCalls++
        if (planCalls === 1) {
          if (invalidBody === 'coverage') {
            const body = JSON.parse(turn.toolCalls[0]!.arguments.body!)
            body.coverage = []
            turn.toolCalls[0]!.arguments.body = JSON.stringify(body)
          } else turn.toolCalls[0]!.arguments.body = invalidBody
        } else {
          const data = JSON.parse(messages.at(-1)!.content)
          assert.ok(data.validationError)
          assert.ok(data.rejectedBody)
          assert.equal(data.candidate, undefined)
        }
      }
      return turn
    } })
    assert.equal(planCalls, 2)
    assert.deepEqual(state.corrections, ['synthesis:0'])
    assert.equal(state.synthesisIndex, 1)
    assert.equal(state.reviewIndex, 1)
  }
})

it('never saves an invalid compiler correction and retains its allowance across serialized Retry', async () => {
  const input = contextFixture()
  const bundle = buildApiContextBundle(input)
  const state = emptyApiContextCheckpoint(bundle)
  let repairCalls = 0
  const options = { input, answers: [], bundle, state, progress() {}, save: async () => {} }
  await assert.rejects(planApiContext({ ...options, complete: async (messages, tools) => {
    const turn = mockContextTurn(messages, tools)
    if (tools[0]!.function.name === 'write_plan') {
      const data = JSON.parse(messages.at(-1)!.content)
      const body = JSON.parse(turn.toolCalls[0]!.arguments.body!)
      if (data.validationError) { repairCalls++; body.specification = 'Rejected replacement.' }
      body.operations[0].sourceId = 'part-001'
      turn.toolCalls[0]!.arguments.body = JSON.stringify(body)
    }
    return turn
  } }), /after one correction/)
  assert.equal(repairCalls, 1)
  assert.notEqual(state.candidate!.specification, 'Rejected replacement.')
  assert.equal(state.candidateHash, contextHash(JSON.stringify(state.candidate)))
  const resumed = JSON.parse(JSON.stringify(state))
  validateApiContextCheckpoint(bundle, resumed)
  let calls = 0
  await assert.rejects(planApiContext({ ...options, state: resumed, complete: async (messages, tools) => { calls++; return mockContextTurn(messages, tools) } }), /already attempted/)
  assert.equal(calls, 0)
})

it('retains the last accepted synthesis checkpoint when its correction is invalid', async () => {
  const input = contextFixture()
  const bundle = buildApiContextBundle(input)
  const state = emptyApiContextCheckpoint(bundle)
  const options = { input, answers: [], bundle, state, progress() {}, save: async () => {} }
  await assert.rejects(planApiContext({ ...options, complete: async (messages, tools) => {
    const turn = mockContextTurn(messages, tools)
    if (tools[0]!.function.name === 'write_plan') turn.toolCalls[0]!.arguments.body = '{}'
    return turn
  } }), /after one correction/)
  assert.equal(state.candidate, undefined)
  assert.equal(state.candidateHash, undefined)
  assert.equal(state.synthesisIndex, 0)
  const resumed = JSON.parse(JSON.stringify(state))
  let calls = 0
  await assert.rejects(planApiContext({ ...options, state: resumed, complete: async (messages, tools) => {
    calls++
    const turn = mockContextTurn(messages, tools)
    turn.toolCalls[0]!.arguments.body = '{}'
    return turn
  } }), /already attempted/)
  assert.equal(calls, 1)
})

it('does not turn a budget stop or blocking question into candidate validation repair', async () => {
  for (const reason of ['time_exhausted', 'question', 'provider_failure'] as const) {
    const input = contextFixture()
    const bundle = buildApiContextBundle(input)
    const state = emptyApiContextCheckpoint(bundle)
    await assert.rejects(planApiContext({ input, answers: [], bundle, state, progress() {}, save: async () => {}, complete: async (messages, tools) => {
      const data = JSON.parse(messages.at(-1)!.content)
      if (data.validationError) throw new ApiPlanningFailure(reason, 'Stopped before a correction result.')
      const turn = mockContextTurn(messages, tools)
      if (tools[0]!.function.name === 'write_plan') {
        const body = JSON.parse(turn.toolCalls[0]!.arguments.body!)
        body.operations[0].sourceId = 'part-001'
        turn.toolCalls[0]!.arguments.body = JSON.stringify(body)
      }
      return turn
    } }), (error: unknown) => error instanceof ApiPlanningFailure && error.reason === reason)
    assert.deepEqual(state.corrections, [])
    assert.equal(state.reviewIndex, 0)
  }
})

it('preserves a thrown transport error without burning the candidate correction allowance', async () => {
  const input = contextFixture()
  const bundle = buildApiContextBundle(input)
  const state = emptyApiContextCheckpoint(bundle)
  const failure = new Error('Connection interrupted.')
  await assert.rejects(planApiContext({ input, answers: [], bundle, state, progress() {}, save: async () => {}, complete: async (messages, tools) => {
    const data = JSON.parse(messages.at(-1)!.content)
    if (data.validationError) throw failure
    const turn = mockContextTurn(messages, tools)
    if (tools[0]!.function.name === 'write_plan') turn.toolCalls[0]!.arguments.body = '{}'
    return turn
  } }), (error: unknown) => error === failure)
  assert.deepEqual(state.corrections, [])
  assert.equal(state.candidate, undefined)
})

it('repairs a semantic review once, recompiles and restarts all final source reviews', async () => {
  const input = contextFixture('GET /items is public; no database; response array.\n'.repeat(400))
  const bundle = buildApiContextBundle(input)
  assert.ok(bundle.parts.length > 1)
  const state = emptyApiContextCheckpoint(bundle)
  let rejected = false
  let repairs = 0
  const reviewed: string[] = []
  await planApiContext({ input, answers: [], bundle, state, progress() {}, save: async () => {}, complete: async (messages, tools) => {
    const data = JSON.parse(messages.at(-1)!.content)
    if (tools[0]!.function.name === 'report_review' && data.candidate) {
      reviewed.push(data.part.id)
      if (!rejected && data.part.id === bundle.parts.at(-1)!.id) {
        rejected = true
        return { content: '', toolCalls: [{ id: 'reject', name: 'report_review', arguments: { outcome: 'fail', summary: 'Specify the response contract.' } }] }
      }
    }
    if (tools[0]!.function.name === 'write_plan' && data.validationError) {
      repairs++
      return { content: '', toolCalls: [{ id: 'fix-review', name: 'write_plan', arguments: { body: JSON.stringify({ ...data.candidate, specification: data.candidate.specification + ' Response contract checked.' }) } }] }
    }
    return mockContextTurn(messages, tools)
  } })
  assert.equal(repairs, 1)
  assert.deepEqual(reviewed, [...bundle.parts, ...bundle.parts].map((part) => part.id))
  assert.equal(state.reviewIndex, bundle.parts.length)
  assert.deepEqual(state.corrections, ['review'])
})

it('does not repeat a rejected semantic correction after serialized resume', async () => {
  const input = contextFixture()
  const bundle = buildApiContextBundle(input)
  const state = emptyApiContextCheckpoint(bundle)
  let repairs = 0
  const complete = async (messages: AgentMessage[], tools: ToolDefinition[]) => {
    const data = JSON.parse(messages.at(-1)!.content)
    if (tools[0]!.function.name === 'report_review' && data.candidate) return { content: '', toolCalls: [{ id: 'reject', name: 'report_review', arguments: { outcome: 'fail', summary: 'The source contract remains omitted.' } }] }
    if (tools[0]!.function.name === 'write_plan' && data.validationError) {
      repairs++
      return { content: '', toolCalls: [{ id: 'unchanged', name: 'write_plan', arguments: { body: JSON.stringify(data.candidate) } }] }
    }
    return mockContextTurn(messages, tools)
  }
  const options = { input, answers: [], bundle, state, progress() {}, save: async () => {}, complete }
  await assert.rejects(planApiContext(options), /did not change/)
  assert.equal(state.reviewIndex, 0)
  const resumed = JSON.parse(JSON.stringify(state))
  await assert.rejects(planApiContext({ ...options, state: resumed }), /already attempted/)
  assert.equal(repairs, 1)
  assert.equal(resumed.reviewIndex, 0)
})

it('resumes reviewed context parts and completes bounded synthesis without retaining source history', async () => {
  const input = contextFixture('GET /items is public; no database; response array.\n'.repeat(1400))
  const bundle = buildApiContextBundle(input)
  const state = emptyApiContextCheckpoint(bundle)
  let calls = 0; let saves = 0
  const options = { input, answers: [], bundle, state, progress() {}, save: async () => { saves++ }, complete: async (messages: AgentMessage[], tools: ToolDefinition[]) => {
    calls++
    assert.equal(messages.length, 2)
    assert.ok(JSON.stringify({ messages, tools }).length < 100_000)
    if (calls === 3) throw new ApiPlanningFailure('turns_exhausted', 'Stopped after one reviewed part.')
    return mockContextTurn(messages, tools)
  } }
  await assert.rejects(planApiContext(options), /Stopped/)
  assert.equal(state.research[0]?.reviewed, true)
  assert.equal(saves, 2)
  const resumed = JSON.parse(JSON.stringify(state))
  const previouslyReviewed = resumed.research[0].partId
  const result = await planApiContext({ ...options, state: resumed, complete: async (messages, tools) => {
    const data = JSON.parse(messages.at(-1)!.content)
    if (tools[0]!.function.name === 'record_research') assert.notEqual(data.part.id, previouslyReviewed)
    return mockContextTurn(messages, tools)
  } })
  assert.equal(resumed.reviewIndex, bundle.parts.length)
  const requirementParts = bundle.parts.filter((part) => part.units.some((unit) => unit.reference !== 'Document'))
  assert.ok(requirementParts.every((part) => result.coverage.some((item) => item.partId === part.id)))
  assert.ok(result.tasks.every((task) => task.evidence?.length))
  await assert.rejects(planApiContext({ ...options, state: { ...resumed, fingerprint: 'stale' } }), /stale/)
})

it('preserves workbook coordinates, headings, excluded sheets and mapped endpoint boundaries', () => {
  const input = contextFixture()
  input.sources[0]!.kind = 'excel'; input.sources[0]!.sections = []
  input.sources[0]!.sheets = [{ name: 'Endpoints', rows: [{ number: 4, cells: ['Method', 'Path'] }, { number: 7, cells: ['GET', '/items'] }] }, { name: 'Excluded', rows: [{ number: 1, cells: ['Ignore'] }] }]
  input.mappings = [{ sourceId: 'source', sheet: 'Endpoints', headerRow: 4, methodColumn: 0, pathColumn: 1, included: true }, { sourceId: 'source', sheet: 'Excluded', headerRow: 1, methodColumn: null, pathColumn: null, included: false }]
  const bundle = buildApiContextBundle(input)
  assert.equal(bundle.parts.map((part) => part.content).join(''), apiContextText(input))
  assert.ok(bundle.parts.flatMap((part) => part.units).some((unit) => unit.reference === 'Endpoints, row 7'))
  assert.doesNotMatch(bundle.parts.map((part) => part.content).join(''), /Ignore/)
  assert.throws(() => buildApiContextBundle(input, [], 100), /too small/)
})

it('requires explicit decisions for source-stack conflicts and rejects meaningless architecture answers', () => {
  assert.equal(apiArchitectureAnswerValid('database', 'true'), false)
  assert.equal(apiArchitectureAnswerValid('authentication', 'dfsaf'), false)
  assert.equal(apiArchitectureAnswerValid('database', 'Oracle with native SELECT queries'), true)
  assert.equal(apiArchitectureAnswerValid('authentication', 'ForgeRock RS256 JWT'), true)
  const input = contextFixture()
  input.sources[0]!.sheets = [{ name: 'technical_requirements', rows: [{ number: 1, cells: ['Field', 'Value'] }, { number: 2, cells: ['Programming language', 'Java'] }, { number: 3, cells: ['Data Source', 'Oracle Database'] }, { number: 4, cells: ['REST Wrapper Authentication', 'JWT bearer token'] }] }]
  input.mappings = [{ sourceId: 'source', sheet: 'technical_requirements', headerRow: 1, methodColumn: null, pathColumn: null, included: true }]
  const questions = apiSourceDecisionQuestions(input, [{ questionId: 'database', value: 'None' }, { questionId: 'authentication', value: 'Public' }])
  assert.deepEqual(questions.map((question) => question.id), ['source-stack', 'source-database', 'source-authentication'])
  assert.match(questions[0]!.prompt, /row 2/)
  input.mappings[0]!.included = false
  assert.deepEqual(apiSourceDecisionQuestions(input, []), [])
})

it('publishes owned Markdown parts safely without altering source or approving a plan', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'api-chunks-'))
  try {
    const target = path.join(root, 'app'); const blueprint = path.join(root, 'blueprint')
    await mkdir(path.join(target, 'context'), { recursive: true })
    await writeFile(path.join(target, 'context', 'api.md'), 'Original source')
    const bundle = buildApiContextBundle(contextFixture('GET /items\n'.repeat(4000)))
    await writeApiContextBundle(target, blueprint, bundle)
    await writeApiContextBundle(target, blueprint, bundle)
    assert.equal(await readFile(path.join(target, 'context', 'api.md'), 'utf8'), 'Original source')
    await assert.rejects(readFile(path.join(target, '.figma-plan.json')), /ENOENT/)
    const file = path.join(target, 'docs', bundle.parts[0]!.file)
    await writeFile(file, 'User edited this part')
    await assert.rejects(writeApiContextBundle(target, blueprint, bundle), /was edited/)
    assert.equal(await readFile(file, 'utf8'), 'User edited this part')
    await rm(path.join(target, 'docs', 'api-context'), { recursive: true })
    await symlink(path.join(target, 'context'), path.join(target, 'docs', 'api-context'))
    await assert.rejects(writeApiContextBundle(target, blueprint, bundle), /symbolic links/)
  } finally { await rm(root, { recursive: true, force: true }) }
})