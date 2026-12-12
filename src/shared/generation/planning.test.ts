import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createSession, moveSession, readSession, sessionText } from './session.ts'
import { answerSource, compatibleKnowledge, emptyKnowledge, remember } from './knowledge.ts'
import { analyzeGaps } from './gaps.ts'
import { questionsFor } from './questions.ts'
import { parseArchitecture, parseEnrichment } from './enrichment.ts'
import { architectureMessages } from './prompts/architecture.ts'
import { compilePlanModel } from './model.ts'
import { loginGenerationInput } from './login-fixture.ts'
import { planFacts, sourceIds } from './plan-draft.ts'
import { applyPlanningAnswer, runPlanning } from './orchestrator.ts'
import { PLANNING_FACT_LIMIT } from './planning-batches.ts'
import { panelMode } from './panel.ts'
import { summarizeCodebase } from './codebase.ts'

describe('planning session', () => {
  it('allows the documented transitions and rejects a skip to approved', () => {
    let session = createSession('file', 1)
    const started = moveSession(session, 'analyzing_sources')
    assert.ok(!('error' in started))
    session = started.session
    assert.ok('error' in moveSession(session, 'approved'))
    const text = readSession(JSON.parse(sessionText(session)))
    assert.equal(text?.status, 'analyzing_sources')
    assert.equal(text?.specRevision, 1)
  })
})

describe('planning gaps', () => {
  it('asks about the missing login response and does not treat it as critical', () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const model = compilePlanModel(input)
    const gaps = analyzeGaps(input, model, emptyKnowledge())
    assert.equal(gaps.some((gap) => gap.severity === 'critical'), false)
    assert.equal(gaps.some((gap) => gap.id === 'response-op-login' && gap.severity === 'high'), true)
    const questions = questionsFor(gaps, input, model)
    assert.equal(questions.some((question) => question.title.includes('POST /api/auth/login')), true)
    assert.equal(questions.every((question) => question.mandatory === false), true)
    const layout = model.requirements.find((item) => item.id === 'REQ-screen-login-layout')
    assert.match(layout?.description ?? '', /CSS styles the regions/)
  })

  it('asks for a route and keeps that question mandatory', () => {
    const input = loginGenerationInput()
    const screen = input.project.screens.find((item) => item.id === 'screen-login')
    assert.ok(screen)
    screen.route = null
    const model = compilePlanModel(input)
    const questions = questionsFor(analyzeGaps(input, model, emptyKnowledge()), input, model)
    const route = questions.find((question) => question.mandatory)
    assert.equal(route?.type, 'text')
    assert.match(route?.title ?? '', /Login/)
  })
})

describe('plan enrichment', () => {
  it('pins every fallback prompt to its selected framework and permits React within Next.js', () => {
    for (const framework of ['react', 'vue', 'next', 'angular']) {
      const messages = architectureMessages('facts', ['screen:screen-login'], 1, framework)
      assert.match(messages[0].content, new RegExp(`selected framework is ${framework}`))
      assert.doesNotMatch(messages[0].content, /Do not name Vue/)
    }
    const input = loginGenerationInput()
    input.project.plan.framework = 'next'
    const parsed = parseEnrichment({ summary: [{ text: 'Use React components in the Next.js App Router.', kind: 'fact', sources: ['screen:screen-login'] }] }, sourceIds(input), compilePlanModel(input))
    assert.equal(parsed.ok, true)
  })
  it('rejects a summary that names an unrecorded framework', () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const model = compilePlanModel(input)
    const parsed = parseEnrichment({
      summary: [{ text: 'Use Vue and src/pages.', kind: 'fact', sources: ['screen:screen-login'] }]
    }, sourceIds(input), model)
    assert.equal(parsed.ok, false)
  })

  it('accepts a grounded architecture decision', () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const model = compilePlanModel(input)
    const parsed = parseArchitecture({
      decisions: [{
        topic: 'routing',
        choice: 'One route per screen.',
        reasoning: 'Login uses /login.',
        alternatives: [],
        sources: ['screen:screen-login']
      }]
    }, sourceIds(input), model)
    assert.equal(parsed.ok, true)
  })

  it('names the invented source instead of accepting the prompt placeholder', () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const model = compilePlanModel(input)
    const parsed = parseArchitecture({
      decisions: [{
        topic: 'routing',
        choice: 'One route per screen.',
        reasoning: 'Login uses /login.',
        alternatives: [],
        sources: ['screen:id']
      }]
    }, sourceIds(input), model)
    assert.equal(parsed.ok, false)
    if (!parsed.ok) assert.match(parsed.message, /screen:id/)
    const messages = architectureMessages('facts', ['screen:screen-01', 'answer:framework'])
    assert.equal(messages[0].content.includes('annotation screen'), true)
    assert.equal(messages[0].content.includes('"sources":["screen:screen-01"]'), true)
    assert.equal(messages[0].content.includes('screen:id'), false)
  })

  it('accepts the annotation screen name as the screen to generate', () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    input.project.screens[0].name = 'screen-01'
    const model = compilePlanModel(input)
    const allowed = sourceIds(input)
    assert.equal(allowed.has('screen:screen-01'), true)
    assert.equal(allowed.has('screen:screen-login'), true)
    assert.match(planFacts(input, model), /"source":"screen:screen-01"/)
    const parsed = parseArchitecture({
      decisions: [{
        topic: 'routing',
        choice: 'One route for screen-01.',
        reasoning: 'screen-01 uses /login.',
        alternatives: [],
        sources: ['screen:screen-01']
      }]
    }, allowed, model)
    assert.equal(parsed.ok, true)
  })

  it('accepts a saved clarification as a source', () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const entry = {
      category: 'decision' as const,
      topic: 'path-bind-x2j33n00',
      value: 'it is static no appi call',
      source: 'user_clarification',
      approved: true,
      evidence: [] as string[],
      gapId: 'path-bind-x2j33n00'
    }
    const model = compilePlanModel(input)
    const allowed = new Set([...sourceIds(input), answerSource(entry)])
    const parsed = parseEnrichment({
      summary: [{ text: 'The bound text is static and makes no API call.', kind: 'decision', sources: ['answer:path-bind-x2j33n00'] }]
    }, allowed, model)
    assert.equal(parsed.ok, true)
  })
})

describe('planning run', () => {
  it('plans an oversized requirements document in parts and merges every part', async () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const text = 'R'.repeat(121_000)
    input.project.documents.push({ id: 'large-requirements', name: 'requirements.md', text })
    const original = JSON.parse(planFacts(input, compilePlanModel(input))) as { design?: { frames?: { contract?: { nodes?: unknown[][] } }[] }[] }
    const originalIds = (original.design ?? []).flatMap((screen) => (screen.frames ?? []).flatMap((frame) => (frame.contract?.nodes ?? []).map((row) => String(row[0]))))
    const gapTexts: string[] = []
    const gapNodeIds: string[] = []
    let calls = 0
    let partCount = 0
    const result = await runPlanning({
      input,
      session: null,
      action: 'continue',
      complete: async (messages) => {
        calls += 1
        const system = messages[0]?.content ?? ''
        const user = messages[1]?.content ?? ''
        assert.match(system, /Other parts are sent separately and merged/)
        const part = user.match(/Part (\d+) of (\d+)/)
        assert.ok(part)
        partCount = Number(part[2])
        if (!system.includes('review a plan')) assert.ok(user.length <= PLANNING_FACT_LIMIT, `Part prompt used ${user.length} characters.`)
        if (system.includes('missing project information')) {
          const parsed = JSON.parse(user.slice(user.indexOf('\n\n') + 2)) as { documents?: { name?: string; text?: string }[]; design?: { frames?: { contract?: { nodes?: unknown[][] } }[] }[] }
          gapTexts.push(parsed.documents?.find((document) => document.name === 'requirements.md')?.text ?? '')
          gapNodeIds.push(...(parsed.design ?? []).flatMap((screen) => (screen.frames ?? []).flatMap((frame) => (frame.contract?.nodes ?? []).map((row) => String(row[0])))))
          return { ok: true, body: { gaps: [] } }
        }
        if (system.includes('grounded project understanding')) {
          return { ok: true, body: { summary: [{ text: `Understood part ${part[1]}`, kind: 'fact', sources: ['screen:screen-login'] }] } }
        }
        if (system.includes('architecture details')) {
          return { ok: true, body: { decisions: [{ topic: 'routing', choice: `Choice ${part[1]}`, reasoning: 'Login uses /login.', alternatives: [`Alt ${part[1]}`], sources: ['screen:screen-login'] }] } }
        }
        assert.match(user, /Proposed draft/)
        return { ok: true, body: { notes: [] } }
      }
    })
    assert.equal(result.code, 0, result.message)
    assert.equal(result.publish, true)
    assert.ok(partCount >= 2)
    assert.equal(calls, partCount * 4)
    assert.equal(gapTexts.join(''), text)
    assert.deepEqual(gapNodeIds, originalIds)
    const summaries = result.model?.enrichment?.summary.map((statement) => statement.text) ?? []
    for (let index = 1; index <= partCount; index += 1) assert.ok(summaries.includes(`Understood part ${index}`))
    const decision = result.model?.enrichment?.decisions.find((item) => item.topic === 'routing')
    assert.match(decision?.choice ?? '', /Choice 1/)
    assert.match(decision?.choice ?? '', new RegExp(`Choice ${partCount}`))
    const details = result.events.filter((event) => event.stage === 'architecture').map((event) => event.detail)
    assert.ok(details.includes(`part 1 of ${partCount}`))
    assert.ok(details.includes(`part ${partCount} of ${partCount}`))
  })

  it('does not call the model when one design row cannot fit', async () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const node = input.design?.nodes['2:2']
    assert.ok(node)
    node.text = 'N'.repeat(130_000)
    let calls = 0
    const result = await runPlanning({
      input,
      session: null,
      action: 'continue',
      complete: async () => {
        calls += 1
        return { ok: false, message: 'The model should not be called.' }
      }
    })
    assert.equal(calls, 0)
    assert.match(result.message, /Planning context is too large/)
    assert.match(result.message, /No evidence was removed/)
    assert.equal(result.session.failedStage?.stage, 'architecture')
  })

  it('turns proposed critical gaps into answerable questions without treating them as routes', async () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const result = await runPlanning({ input, session: null, action: 'continue', complete: async () => ({ ok: true, body: { gaps: [{ id: 'confirm-purpose', description: 'Confirm purpose', severity: 'critical', evidence: ['screen:screen-login'] }] } }) })
    assert.equal(result.session.status, 'awaiting_clarification')
    assert.equal(result.publish, false)
    const answered = applyPlanningAnswer(input, result.session, result.knowledge, { questionId: 'q-confirm-purpose', value: 'Use the supplied purpose.' })
    assert.ok(!('error' in answered))
    if ('error' in answered) return
    assert.equal(answered.input.project.screens[0]?.route, '/login')
    assert.equal(answered.session.pendingQuestions.some((question) => question.id === 'q-confirm-purpose'), false)
  })

  it('does not publish when actual-draft review fails', async () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    let call = 0
    const result = await runPlanning({ input, session: null, action: 'continue', complete: async (messages) => {
      call += 1
      if (call === 1) return { ok: true, body: { gaps: [] } }
      if (call === 2) return { ok: true, body: { summary: [{ text: 'Login collects email.', sources: ['screen:screen-login'] }] } }
      if (call === 3) return { ok: true, body: { decisions: [{ topic: 'routing', choice: 'One route per screen.', reasoning: 'Login uses /login.', sources: ['screen:screen-login'] }] } }
      assert.match(messages[1]!.content, /Proposed draft/)
      assert.match(messages[1]!.content, /Login collects email/)
      return { ok: false, message: 'Review unavailable.' }
    } })
    assert.equal(call, 4)
    assert.equal(result.publish, false)
    assert.equal(result.session.failedStage?.stage, 'review')
  })

  it('pauses before the model call and then writes one document set', async () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    let calls = 0
    const paused = await runPlanning({ input, session: null, action: 'start', complete: async () => {
      calls += 1
      return { ok: false, message: 'not yet' }
    } })
    assert.equal(calls, 0)
    assert.equal(paused.session.status, 'awaiting_clarification')
    assert.equal(paused.publish, false)
    let plannedCalls = 0
    const planned = await runPlanning({
      input,
      session: paused.session,
      knowledge: paused.knowledge,
      action: 'continue',
      complete: async () => {
        plannedCalls += 1
        return {
          ok: true,
          body: {
            summary: [{ text: 'Login collects an email and a password.', kind: 'fact', sources: ['screen:screen-login'] }],
            decisions: [{
              topic: 'routing',
              choice: 'One route per screen.',
              reasoning: 'Login uses /login.',
              alternatives: [],
              sources: ['screen:screen-login']
            }]
          }
        }
      }
    })
    assert.equal(plannedCalls, 4)
    assert.equal(planned.code, 0, planned.message)
    assert.equal(planned.session.status, 'awaiting_approval')
    assert.match(planned.documents?.['PROJECT_SPEC.md'] ?? '', /Framework: React/)
    assert.match(planned.documents?.['PROJECT_SPEC.md'] ?? '', /2:2/)
    assert.equal(planned.events.some((event) => event.stage === 'validation'), true)
  })

  it('returns the open question instead of calling the model again', async () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const paused = await runPlanning({ input, session: null, action: 'start' })
    let calls = 0
    const again = await runPlanning({
      input,
      session: paused.session,
      knowledge: paused.knowledge,
      action: 'start',
      complete: async () => {
        calls += 1
        return { ok: false, message: 'The model should stay idle.' }
      }
    })
    assert.equal(calls, 0)
    assert.equal(again.session.status, 'awaiting_clarification')
    assert.equal(again.session.pendingQuestions.length > 0, true)
  })

  it('keeps planning when the clarification batch is already answered', async () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const model = compilePlanModel(input, 'draft')
    let knowledge = emptyKnowledge()
    for (const gap of analyzeGaps(input, model, knowledge)) {
      knowledge = remember(knowledge, {
        category: 'assumption',
        topic: gap.id,
        value: 'Recorded by the user.',
        source: 'user_clarification',
        approved: true,
        evidence: [],
        gapId: gap.id
      })
    }
    let calls = 0
    const planned = await runPlanning({
      input,
      session: { ...createSession(input.project.fileKey, input.project.revision), status: 'awaiting_clarification', pendingQuestions: [] },
      knowledge,
      action: 'start',
      complete: async () => {
        calls += 1
        return {
          ok: true,
          body: {
            summary: [{ text: 'Login collects an email and a password.', kind: 'fact', sources: ['screen:screen-login'] }],
            decisions: [{
              topic: 'routing',
              choice: 'One route per screen.',
              reasoning: 'Login uses /login.',
              alternatives: [],
              sources: ['screen:screen-login']
            }]
          }
        }
      }
    })
    assert.equal(calls > 0, true)
    assert.equal(planned.code, 0, planned.message)
    assert.equal(planned.session.status, 'awaiting_approval')
  })

  it('starts replan without previous decisions, answers, or approval', async () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const knowledge = remember(emptyKnowledge(), {
      category: 'decision',
      topic: 'routing',
      value: 'One route per screen.',
      source: 'user_clarification',
      approved: true,
      evidence: ['screen:screen-login']
    })
    const dropped = remember(knowledge, {
      category: 'decision',
      topic: 'removed',
      value: 'Gone',
      source: 'user_clarification',
      approved: true,
      evidence: ['screen:missing']
    })
    input.project.revision = 4
    const stale = await runPlanning({
      input,
      session: { ...createSession('file', 1), status: 'awaiting_approval' },
      knowledge: dropped,
      action: 'start'
    })
    assert.equal(stale.session.stale, true)
    const replanned = await runPlanning({
      input,
      session: { ...stale.session, answers: [{ questionId: 'old', value: 'Old answer', notDecided: false }], reviewNotes: ['Old review'], approvedFolder: '/old', approval: 'approved', activeFolder: '/current' },
      knowledge: dropped,
      action: 'replan',
      complete: async () => ({
        ok: true,
        body: {
          summary: [{ text: 'Login collects an email and a password.', kind: 'fact', sources: ['screen:screen-login'] }],
          decisions: [{ topic: 'routing', choice: 'One route per screen.', reasoning: 'Login uses /login.', alternatives: [], sources: ['screen:screen-login'] }]
        }
      })
    })
    assert.equal(replanned.knowledge.entries.some((entry) => entry.topic === 'routing'), false)
    assert.equal(replanned.knowledge.entries.some((entry) => entry.topic === 'removed'), false)
    assert.deepEqual(replanned.session.answers, [])
    assert.deepEqual(replanned.session.reviewNotes, [])
    assert.equal(replanned.session.approval, 'pending')
    assert.equal(replanned.session.approvedFolder, null)
    assert.equal(replanned.session.activeFolder, '/current')
    assert.equal(replanned.session.specRevision, 4)
  })
})

describe('plan panel', () => {
  it('shows questions while clarification is open and review after validation', () => {
    assert.equal(panelMode({ hasFolder: false, hasBlueprint: true, running: false, planned: false, status: null }), 'empty')
    assert.equal(panelMode({
      hasFolder: true,
      hasBlueprint: true,
      running: false,
      planned: false,
      folder: '/app',
      status: { sessionStatus: 'awaiting_clarification', questions: [{}], stale: false, approved: false, activeFolder: '/app' } as never
    }), 'questions')
    assert.equal(panelMode({
      hasFolder: true,
      hasBlueprint: true,
      running: true,
      planned: false,
      status: { sessionStatus: 'analyzing_sources', questions: [], stale: false, approved: false } as never
    }), 'running')
  })
})

describe('codebase summary', () => {
  it('reads the package name and detected framework without inventing folders', () => {
    const summary = summarizeCodebase({
      packageJson: JSON.stringify({ name: 'shop', dependencies: { react: '19.0.0' } }),
      entries: ['src', 'src/components']
    })
    assert.match(summary, /shop/)
    assert.match(summary, /React/)
    assert.match(summary, /src\/components/)
  })
})
