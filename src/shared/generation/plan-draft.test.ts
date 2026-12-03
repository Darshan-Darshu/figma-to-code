import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { compilePlanModel } from './model.ts'
import { loginGenerationInput } from './login-fixture.ts'
import { composePlanDocuments, contextDocuments, contextSentences, keepGroundedSentences, planFacts, planQuestion, planSentences, sourceIds, type PlanSentence } from './plan-draft.ts'

describe('plan drafts', () => {
  it('sends effective design hierarchy and full API and behavior contracts to planning', () => {
    const input = loginGenerationInput()
    input.edits = { fileKey: 'file', names: {}, content: { '2:2': 'Work email' }, fontSizes: { '2:2': 19 }, fills: {}, overrides: {}, nodes: {}, roots: {} }
    input.project.operations.push({ ...input.project.operations[0]!, id: 'candidate-api' })
    const facts = JSON.parse(planFacts(input, compilePlanModel(input)))
    const nodes = facts.design[0].frames[0].contract.nodes
    const email = nodes.find(([nodeId]: [string]) => nodeId === '2:2')
    assert.equal(email[6], 'Work email')
    assert.equal(email[8].fontSize, 19)
    assert.deepEqual(nodes[0][2], ['2:2', '2:3', '2:4'])
    assert.equal('actions' in facts.screens[0], false)
    assert.deepEqual(facts.behavior[0].contract.actions[0].steps, input.project.screens[0]!.actions[0]!.steps)
    assert.deepEqual(facts.apiCatalog[0].contract.requestBody, input.project.operations[0]!.requestBody)
    assert.equal('operations' in facts, false)
    assert.match(facts.policy.figmaNodeRowFormat, /childIds.*typeStyle.*layout/)
    assert.equal(facts.apiCatalog[1].status, 'unlinked')
    assert.match(facts.policy.unlinkedApis, /individual approval/)
    assert.equal(input.design?.nodes['2:2']?.text, 'Email')
  })

  it('includes discovered Figma-only screen sources and capability policy', () => {
    const input = loginGenerationInput()
    input.project.screens = []; input.project.bindings = []; input.project.operations = []
    input.selectedRootIds = ['2:1']
    const facts = JSON.parse(planFacts(input, compilePlanModel(input)))
    assert.equal(facts.screens.length, 1)
    assert.equal(sourceIds(input).has(`screen:${facts.behavior[0].contract.id}`), true)
    assert.equal(facts.sourceStatus.api, false)
    assert.equal(facts.sourceStatus.annotations, false)
    assert.match(facts.policy.missingBehavior, /basic local interactions/)
  })

  it('keeps a large selected Figma hierarchy within the planning fact budget', () => {
    const input = loginGenerationInput()
    const design = input.design
    assert.ok(design)
    const root = design.nodes['2:1']
    const template = design.nodes['2:2']
    assert.ok(root)
    assert.ok(template)
    for (let index = 0; index < 500; index += 1) {
      const id = `large:${index}`
      root.childIds.push(id)
      design.nodes[id] = { ...template, id, name: `Layer ${index}`, parentId: root.id, childIds: [] }
    }
    const facts = planFacts(input, compilePlanModel(input))
    assert.ok(facts.length < 120_000, `Planning facts used ${facts.length} characters.`)
    const parsed = JSON.parse(facts)
    assert.equal(parsed.design[0].frames[0].contract.nodes.length, 504)
  })

  it('asks for the missing route with the screen, node, and annotation', () => {
    const input = loginGenerationInput()
    const screen = input.project.screens.find((item) => item.id === 'screen-login')
    assert.ok(screen)
    screen.route = null
    const question = planQuestion(input, compilePlanModel(input))
    assert.equal(question?.kind, 'route')
    assert.equal(question?.screenName, 'Login')
    assert.equal(question?.nodeText, 'Login')
    assert.ok(question?.annotation)
  })

  it('keeps a cited node sentence and drops an unknown source or an invented folder', () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const model = compilePlanModel(input)
    const sentences: PlanSentence[] = [
      { text: 'Email is required.', sources: ['node:2:2'], section: 'requirements' },
      { text: 'This node is not in the file.', sources: ['node:missing'], section: 'requirements' },
      { text: 'Put the screen in src/pages.', sources: ['node:2:2'], section: 'requirements' }
    ]
    const kept = keepGroundedSentences(sentences, input, model)
    assert.deepEqual(kept.map((sentence) => sentence.text), ['Email is required.'])
    const docs = composePlanDocuments(model, kept)
    assert.match(docs['PROJECT_SPEC.md'], /Email is required/)
    assert.match(docs['PROJECT_SPEC.md'], /Framework: React/)
    assert.match(docs['PROJECT_SPEC.md'], /npm create vite@latest/)
    assert.doesNotMatch(docs['PROJECT_SPEC.md'], /src\/pages/)
    assert.doesNotMatch(docs['PROJECT_SPEC.md'], /Vue/)
    assert.match(docs['specs/product-requirements.md'], /Email is required/)
    assert.doesNotMatch(docs['planning/implementation-plan.md'], /src\/pages/)
  })

  it('uses the React adapter for the stack when the model names another framework', () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const model = compilePlanModel(input)
    const sentences: PlanSentence[] = [
      { text: 'Use Vue for the app.', sources: ['node:2:2'], section: 'decisions' }
    ]
    const docs = composePlanDocuments(model, keepGroundedSentences(sentences, input, model))
    assert.match(docs['PROJECT_SPEC.md'], /Framework: React/)
    assert.match(docs['architecture/architecture-decisions.md'], /Framework: React/)
    assert.doesNotMatch(docs['PROJECT_SPEC.md'], /Vue/)
    assert.doesNotMatch(docs['architecture/architecture-decisions.md'], /Vue/)
  })

  it('writes the API and node context when the model does not cite them', () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const model = compilePlanModel(input)
    const context = contextSentences(input, model)
    const merged = planSentences([
      { text: 'Use Vue and src/pages.', sources: ['node:2:2'], section: 'decisions' }
    ], context, input, model)
    assert.equal(merged.some((sentence) => /vue/i.test(sentence.text)), false)
    assert.equal(merged.some((sentence) => sentence.text.includes('POST /api/auth/login')), true)
    const docs = composePlanDocuments(model, merged)
    assert.match(docs['specs/api-specification.md'], /POST \/api\/auth\/login/)
    assert.match(docs['specs/design-specification.md'], /Login/)
    assert.match(docs['PROJECT_SPEC.md'], /Open questions/)
  })

  it('keeps the selected stack and drops a different one', () => {
    const input = loginGenerationInput()
    input.project.plan.framework = 'next'
    const model = compilePlanModel(input)
    const kept = keepGroundedSentences([
      { text: 'Use Next.js and app/login/page.tsx.', sources: ['node:2:2'], section: 'decisions' },
      { text: 'Use Vue for the app.', sources: ['node:2:2'], section: 'decisions' }
    ], input, model)
    assert.deepEqual(kept.map((sentence) => sentence.text), ['Use Next.js and app/login/page.tsx.'])
  })

  it('writes the Figma nodes, annotations, and API into the context files', () => {
    const input = loginGenerationInput()
    const files = contextDocuments(input)
    assert.match(files['figma.md'], /Login/)
    assert.match(files['annotations.md'], /screen-login/)
    assert.match(files['api.md'], /POST \/api\/auth\/login/)
    assert.match(files['business-rules.md'], /Business rules/)
  })
})
