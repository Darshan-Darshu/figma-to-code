import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { browserScript, browserStepMatches, diagnosticGate, parseScreenshotJudge, screenshotGate } from './gates.ts'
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

  it('checks editable values and both toggle states after capturing the initial design', () => {
    const screen = compileProjectSpec(loginGenerationInput()).screens[0]!
    screen.localControls = [{ nodeId: 'input', kind: 'text-input', source: 'figma-component' }, { nodeId: 'toggle', kind: 'toggle', source: 'figma-component' }]
    const steps = browserScript(screen, 'default')
    assert.equal(steps.findIndex((step) => step.action === 'screenshot') < steps.findIndex((step) => step.action === 'check'), true)
    assert.deepEqual(steps.filter((step) => step.action === 'checked').map((step) => step.expect), ['true', 'false'])
    assert.deepEqual(steps.filter((step) => step.action === 'value').map((step) => step.expect), ['local@example.com', 'edited@example.com'])
  })

  it('does not borrow navigation from a different action or assume an error frame is the happy path', () => {
    const screen = compileProjectSpec(loginGenerationInput()).screens[0]!
    screen.actions[0]!.onSuccess = []
    screen.actions.push({ ...screen.actions[0]!, id: 'other', onSuccess: ['navigate /other'] })
    const steps = browserScript(screen)
    assert.equal(steps.some((step) => step.expect === '/other'), false)
    assert.equal(steps.some((step) => step.action === 'text' && step.expect?.includes('Invalid')), false)
  })

  it('rejects a judge response that is not a match object', () => {
    assert.equal(parseScreenshotJudge({ match: false, differences: ['Spacing'] })?.match, false)
    assert.equal(parseScreenshotJudge({ differences: [] }), null)
    assert.equal(parseScreenshotJudge('nope'), null)
  })

  it('captures the default frame before interacting and verifies browser expectations', () => {
    const screen = compileProjectSpec(loginGenerationInput()).screens[0]!
    const steps = browserScript(screen, 'default')
    assert.equal(steps.findIndex((step) => step.action === 'screenshot') < steps.findIndex((step) => step.action === 'fill'), true)
    assert.equal(browserStepMatches({ action: 'url', expect: '/dashboard' }, 'http://127.0.0.1:5173/dashboard'), true)
    assert.equal(browserStepMatches({ action: 'url', expect: '/dashboard' }, 'http://127.0.0.1:5173/login'), false)
    assert.equal(browserStepMatches({ action: 'visible', expect: 'true' }, 'false'), false)
  })

  it('fails closed when screenshot comparison throws or is unavailable', async () => {
    const screen = compileProjectSpec(loginGenerationInput()).screens[0]!
    assert.equal((await screenshotGate(screen, {})).passed, false)
    assert.equal((await screenshotGate(screen, { frameImage: () => 'reference.png', pixels: async () => null })).passed, false)
    assert.equal((await screenshotGate(screen, { frameImage: () => 'reference.png', pixels: async () => { throw new Error('decode failed') } })).passed, false)
    assert.equal((await screenshotGate(screen, { frameImage: () => 'reference.png', pixels: async () => 0 })).passed, true)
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
