import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { browserScript, diagnosticGate, parseScreenshotJudge } from './gates.ts'
import { loginGenerationInput } from './login-fixture.ts'
import { compileProjectSpec } from './spec.ts'

describe('generation gates', () => {
  it('accepts a diagnostic that was already in the brief and rejects a new one', () => {
    const baseline = 'src/components/screens/LoginForm.tsx:1:1: old'
    assert.equal(diagnosticGate(baseline, baseline).passed, true)
    const added = diagnosticGate(baseline, `${baseline}\nsrc/components/screens/LoginForm.tsx:2:1: new\n    setError(err)\nsrc/components/screens/LoginForm.tsx:4:1: TS2345 later`)
    assert.equal(added.passed, false)
    assert.match(added.detail, /new/)
    assert.match(added.detail, /setError\(err\)/)
    assert.match(added.detail, /TS2345 later/)
  })

  it('builds the login browser script from the spec', () => {
    const spec = compileProjectSpec(loginGenerationInput())
    const screen = spec.screens.find((item) => item.id === 'screen-login')
    assert.ok(screen)
    const steps = browserScript(screen)
    assert.equal(steps[0]?.url, 'http://127.0.0.1:5173/login')
    assert.ok(steps.some((step) => step.selector?.includes('data-field=')))
    assert.ok(steps.some((step) => step.selector?.includes('data-action=')))
    assert.ok(steps.some((step) => step.expect === '/dashboard'))
    assert.equal(steps.at(-1)?.path, '.generation/screenshots/screen-login.png')
  })

  it('rejects a judge response that is not a match object', () => {
    assert.equal(parseScreenshotJudge({ match: false, differences: ['Spacing'] })?.match, false)
    assert.equal(parseScreenshotJudge({ differences: [] }), null)
    assert.equal(parseScreenshotJudge('nope'), null)
  })

  it('keeps eight short differences', () => {
    const long = 'x'.repeat(250)
    const parsed = parseScreenshotJudge({ match: false, differences: [long, ' two ', '3', '4', '5', '6', '7', '8', '9'] })
    assert.equal(parsed?.differences.length, 8)
    assert.equal(parsed?.differences[0]?.length, 200)
    assert.equal(parsed?.differences[1], 'two')
    assert.equal(parsed?.differences.includes('9'), false)
  })
})
