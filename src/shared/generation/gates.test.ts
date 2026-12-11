import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { browserExpectMiss, browserScript, browserStepIssue, browserStepMatches, diagnosticGate, parseScreenshotJudge, screenshotGate, visualVerdict } from './gates.ts'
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

  it('checks every action in an isolated visit without borrowing another action navigation', () => {
    const spec = compileProjectSpec(loginGenerationInput())
    const screen = spec.screens[0]!
    screen.actions[0]!.onSuccess = []
    screen.actions.push({ ...screen.actions[0]!, id: 'other', onSuccess: ['navigate /other'] })
    const steps = browserScript(screen, 'after-actions', spec.operations)
    assert.equal(steps.some((step) => step.expect === '/other'), true)
    const clicks = steps.filter((step) => step.action === 'click')
    assert.equal(clicks.length, 4)
    assert.equal(steps.filter((step) => step.action === 'reset').length, 3)
    assert.equal(clicks[0]?.requestMethod, 'POST')
    assert.equal(clicks[0]?.requestPath, '/api/auth/login')
    assert.match(clicks[0]?.requestFields ?? '', /ada@example.com/)
    const secondClick = steps.findIndex((step) => step.selector?.includes('data-action="other"'))
    assert.equal(steps.slice(0, secondClick).filter((step) => step.action === 'open').length, 3)
    assert.equal(steps.slice(0, secondClick).some((step) => step.expect === '/other'), false)
    assert.equal(steps.some((step) => step.action === 'text' && step.expect?.includes('Invalid')), false)
    const legacy = browserScript(screen)
    assert.equal(legacy.filter((step) => step.action === 'click').length, 1)
    assert.equal(legacy.some((step) => step.action === 'reset' || step.responses !== undefined), false)
  })

  it('names the screen, url, and selector when a browser step fails', () => {
    const issue = browserStepIssue('screen-01', 'http://127.0.0.1:5173/route-01', {
      action: 'click',
      selector: '[data-action="agent-54-3148-get-template"]'
    }, 'page.click: Timeout 15000ms exceeded.')
    assert.equal(issue, 'screen-01 click [data-action="agent-54-3148-get-template"] on http://127.0.0.1:5173/route-01 failed. page.click: Timeout 15000ms exceeded.')
  })

  it('rejects a missing screen marker, a wrong url, and missing text', () => {
    const visible = { action: 'visible' as const, selector: '[data-screen="screen-4kmo9bul"]', expect: 'true' }
    const url = { action: 'url' as const, expect: '/dashboard' }
    const text = { action: 'text' as const, expect: 'Login error' }
    assert.equal(browserExpectMiss(visible, 'false'), 'The element is not in the page.')
    assert.equal(browserExpectMiss(visible, 'true'), null)
    assert.equal(browserExpectMiss(url, 'http://127.0.0.1:5173/login'), 'The page URL does not match.')
    assert.equal(browserExpectMiss(url, 'http://127.0.0.1:5173/dashboard'), null)
    assert.equal(browserExpectMiss(text, 'Welcome'), 'The page does not contain the expected text.')
    assert.match(browserStepIssue('screen-01', 'http://127.0.0.1:5173/route-01', visible, 'The element is not in the page.'), /data-screen="screen-4kmo9bul"/)
    assert.match(browserStepIssue('Login', 'http://127.0.0.1:5173/login', url, 'The page URL does not match.'), /\/dashboard/)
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

  it('passes a small pixel difference, lets the judge decide inside the band, and fails above it', () => {
    const layout = visualVerdict({ screenName: 'Login', layoutIssues: ['Email x: expected 1, actual 20, delta 19px.', 'Email y: expected 1, actual 30, delta 29px.'], difference: 0 })
    assert.equal(layout.check.passed, false)
    assert.match(layout.check.detail, /Email x/)
    assert.match(layout.check.detail, /Email y/)
    assert.equal(visualVerdict({ screenName: 'Login', layoutIssues: [], difference: 0.004 }).check.passed, true)
    assert.equal(visualVerdict({ screenName: 'Login', layoutIssues: [], difference: 0.02, judged: { ok: true, match: true, differences: [] } }).check.passed, true)
    const judged = visualVerdict({ screenName: 'Login', layoutIssues: [], difference: 0.02, judged: { ok: true, match: false, differences: ['Header is missing.'] } })
    assert.equal(judged.check.passed, false)
    assert.match(judged.check.detail, /Header is missing/)
    const silent = visualVerdict({ screenName: 'Login', layoutIssues: [], difference: 0.02, judged: { ok: false, message: 'The screenshot could not be judged.' } })
    assert.equal(silent.check.passed, false)
    assert.match(silent.check.detail, /could not be judged/)
    const wide = visualVerdict({ screenName: 'Login', layoutIssues: [], difference: 0.1, judged: { ok: true, match: true, differences: [] } })
    assert.equal(wide.check.passed, false)
    assert.match(wide.check.detail, /10\.00% of pixels/)
    assert.equal(visualVerdict({ screenName: 'Login', layoutIssues: [], difference: null }).check.passed, false)
    const many = Array.from({ length: 10 }, (_, index) => `Issue ${index}`)
    assert.equal(visualVerdict({ screenName: 'Login', layoutIssues: many, difference: null }).issues.length, 8)
  })

  it('asks the vision judge only inside the pixel band', async () => {
    const screen = compileProjectSpec(loginGenerationInput()).screens[0]!
    let judged = 0
    const close = await screenshotGate(screen, {
      frameImage: () => 'reference.png',
      pixels: async () => 0.004,
      judge: async () => { judged += 1; return { ok: true, match: false, differences: ['nope'] } }
    })
    assert.equal(close.passed, true)
    assert.equal(judged, 0)
    const band = await screenshotGate(screen, {
      frameImage: () => 'reference.png',
      pixels: async () => 0.02,
      judge: async () => { judged += 1; return { ok: true, match: true, differences: [] } }
    })
    assert.equal(band.passed, true)
    assert.equal(judged, 1)
    const above = await screenshotGate(screen, {
      frameImage: () => 'reference.png',
      pixels: async () => 0.1,
      judge: async () => { judged += 1; return { ok: true, match: true, differences: [] } }
    })
    assert.equal(above.passed, false)
    assert.equal(judged, 1)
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
