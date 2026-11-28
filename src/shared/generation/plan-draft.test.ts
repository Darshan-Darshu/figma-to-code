import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { compilePlanModel } from './model.ts'
import { loginGenerationInput } from './login-fixture.ts'
import { composePlanDocuments, contextDocuments, contextSentences, keepGroundedSentences, planQuestion, planSentences, type PlanSentence } from './plan-draft.ts'

describe('plan drafts', () => {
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

  it('writes the Figma nodes, annotations, and API into the context files', () => {
    const input = loginGenerationInput()
    const files = contextDocuments(input)
    assert.match(files['figma.md'], /Login/)
    assert.match(files['annotations.md'], /screen-login/)
    assert.match(files['api.md'], /POST \/api\/auth\/login/)
    assert.match(files['business-rules.md'], /Business rules/)
  })
})
