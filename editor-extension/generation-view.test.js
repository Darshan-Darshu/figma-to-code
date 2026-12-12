const assert = require('node:assert/strict')
const { describe, it } = require('node:test')
const { applyGenerationEvent, emptyView, renderGeneration } = require('./generation-view')

describe('generation view', () => {
  it('offers the API specification after backend verification without opening a browser app', () => {
    let state = { ...emptyView(), sourceKind: 'api' }
    state = applyGenerationEvent(state, { kind: 'status', mode: 'verified', label: 'Verified' })
    const html = renderGeneration(state)
    assert.match(html, /Generate API/)
    assert.match(html, /data-action="open-spec"/)
    assert.doesNotMatch(html, /data-action="open-app"/)
    assert.match(renderGeneration(applyGenerationEvent(state, { kind: 'status', mode: 'stopped' })), /Resume/)
  })

  it('distinguishes generated v2 files from pending final validation', () => {
    let state = applyGenerationEvent(emptyView(), { kind: 'tasks', generationPolicy: 'sequential-final', tasks: [
      { id: 'component', title: 'Generate component', behaviorId: 'screen', role: 'file' },
      { id: 'goal:screen', title: 'The completed application renders the screen', behaviorId: 'screen', role: 'goal' }
    ] })
    state = applyGenerationEvent(state, { kind: 'task', id: 'component', stage: 'completed' })
    assert.match(renderGeneration(state), /1 \/ 1 generated/)
    assert.match(renderGeneration(state), />Generated</)
    assert.match(renderGeneration(state), /Final Validation/)
    const premature = applyGenerationEvent(state, { kind: 'status', mode: 'verified' })
    assert.equal(premature.mode, 'blocked')
    assert.doesNotMatch(renderGeneration(premature), /data-action="open-app"/)
  })

  it('offers explicit Restart for nonprogress and returns to Retry for recoverable blockers', () => {
    let state = applyGenerationEvent(emptyView(), { kind: 'status', mode: 'blocked', label: 'Blocked', restartRequired: true, budgetExhausted: false })
    assert.match(renderGeneration(state), /data-action="restart"/)
    assert.doesNotMatch(renderGeneration(state), /data-action="retry"/)
    assert.equal(state.budgetExhausted, false)
    state = applyGenerationEvent(state, { kind: 'status', mode: 'blocked', label: 'Missing evidence', restartRequired: false })
    assert.match(renderGeneration(state), /data-action="retry"/)
    assert.doesNotMatch(renderGeneration(state), /data-action="restart"/)
  })

  it('renders ordered task stages and scoped evidence and refuses premature completion', () => {
    let state = applyGenerationEvent(emptyView(), { kind: 'tasks', artifactId: 'approved', tasks: [{ id: 'api', title: 'Implement API' }, { id: 'screen', title: 'Implement screen' }] })
    state = applyGenerationEvent(state, { kind: 'task', id: 'api', stage: 'completed' })
    state = applyGenerationEvent(state, { kind: 'task', id: 'screen', stage: 'validating' })
    state = applyGenerationEvent(state, { kind: 'feed', taskId: 'screen', tone: 'check', line: 'npm test: Failed session assertion' })
    const html = renderGeneration(state)
    assert.ok(html.indexOf('Implement API') < html.indexOf('Implement screen'))
    assert.match(html, /1 \/ 2 completed/)
    assert.match(html, /Validating/)
    assert.match(html, /npm test: Failed session assertion/)
    const stale = applyGenerationEvent(state, { kind: 'task', artifactId: 'other', id: 'screen', stage: 'completed' })
    assert.equal(stale.tasks[1].stage, 'validating')
    const premature = applyGenerationEvent(state, { kind: 'status', mode: 'verified', label: 'Matched' })
    assert.equal(premature.mode, 'blocked')
    assert.doesNotMatch(renderGeneration(premature), /data-action="open-app"/)
    assert.match(renderGeneration(premature), /Review Plan/)
    assert.match(renderGeneration({ ...state, mode: 'stopped' }), /Resume/)
    state = applyGenerationEvent(state, { kind: 'task', id: 'screen', stage: 'blocked', line: 'Old validation failure' })
    state = applyGenerationEvent(state, { kind: 'task', id: 'screen', stage: 'completed' })
    assert.doesNotMatch(renderGeneration(state), /Old validation failure/)
  })

  it('shows when generation is waiting on the model', () => {
    const state = applyGenerationEvent(emptyView(), { kind: 'status', mode: 'running', label: 'Waiting for model (30s)' })
    assert.match(renderGeneration(state), /Waiting for model \(30s\)/)
    assert.match(renderGeneration(state), /data-action="stop"/)
  })

  it('renders a tool row, a diff row, a measurement row, and Stop', () => {
    let state = emptyView()
    const fixture = [
      { kind: 'status', mode: 'running', label: 'Implementing' },
      { kind: 'feed', tone: 'thinking', line: 'Reading the login screen.' },
      { kind: 'feed', tone: 'thinking', line: 'Editing the form.' },
      { kind: 'feed', tone: 'tool', line: 'read_file src/App.tsx' },
      { kind: 'feed', tone: 'edit', line: 'src/components/screens/LoginForm.tsx', path: 'src/components/screens/LoginForm.tsx', added: 4, removed: 1 },
      { kind: 'feed', tone: 'measure', line: 'header color expected #091c61 actual #000000' },
      { kind: 'feed', tone: 'screenshot', line: 'Screenshot', path: '.generation/screenshots/screen-login.png' }
    ]
    for (const event of fixture) state = applyGenerationEvent(state, event)
    const running = renderGeneration(state)
    assert.match(running, /Implementing/)
    assert.match(running, /data-action="stop"/)
    assert.match(running, /read_file src\/App\.tsx/)
    assert.match(running, /src\/components\/screens\/LoginForm\.tsx/)
    assert.match(running, /\+4 −1/)
    assert.match(running, /expected #091c61 actual #000000/)
    assert.match(running, /data-file="\.generation\/screenshots\/screen-login\.png"/)
    assert.equal(running.includes('Reading the login screen.'), false)
    assert.match(running, /Editing the form/)
    assert.equal(running.includes('<textarea'), false)
    assert.doesNotMatch(running, /\d+ of \d+/)

    const blocked = renderGeneration(applyGenerationEvent(state, { kind: 'status', mode: 'blocked', label: 'Blocked' }))
    assert.match(blocked, /data-action="retry"/)
    const matched = renderGeneration(applyGenerationEvent(state, { kind: 'status', mode: 'verified', label: 'Matched' }))
    assert.match(matched, /data-action="open-app"/)
    assert.match(matched, /Matched/)
  })

  it('keeps low-level activity inside a collapsed technical details disclosure', () => {
    let state = emptyView()
    state = applyGenerationEvent(state, { kind: 'status', mode: 'running', label: 'Implementing' })
    state = applyGenerationEvent(state, { kind: 'feed', tone: 'note', line: 'Generating the requested component.' })
    state = applyGenerationEvent(state, { kind: 'trace', tone: 'tool', id: 'tool-1', line: 'Tool 1: sent read_file' })
    state = applyGenerationEvent(state, { kind: 'trace', tone: 'tool', id: 'model', line: 'Model: response received' })

    const html = renderGeneration(state)
    const details = html.match(/<details class="technical-details"[^>]*>([\s\S]*?)<\/details>/)

    assert.ok(details)
    assert.doesNotMatch(html.match(/<details class="technical-details"[^>]*>/)[0], /\bopen\b/)
    assert.match(details[1], /Tool 1: sent read_file/)
    assert.match(details[1], /Model: response received/)
    assert.doesNotMatch(html.slice(0, html.indexOf('<details class="technical-details"')), /Tool 1: sent read_file|Model: response received/)
    assert.match(html, /Generating the requested component/)
    assert.match(html, /aria-label="View tool call details"/)
    assert.ok(html.indexOf('<footer class="footer">') < html.indexOf('<details class="technical-details"'))
    assert.match(html, /<span>View tool call details<\/span>/)
    assert.match(html, /current\.technicalDetailsOpen/)
    assert.match(html, /technicalDetailsOpen: element\.open/)
    assert.match(renderGeneration({ ...state, technicalDetailsOpen: true }), /<details class="technical-details" data-technical-details open>/)
  })

  it('shows live final validation details only after the generated TODOs enter validation', () => {
    let state = applyGenerationEvent(emptyView(), { kind: 'tasks', generationPolicy: 'sequential-final', tasks: [{ id: 'component', title: 'Generate component', role: 'file' }] })
    state = applyGenerationEvent(state, { kind: 'task', id: 'component', stage: 'completed' })
    assert.doesNotMatch(renderGeneration(state), /Final application validation/)

    state = applyGenerationEvent(state, { kind: 'validation', validation: {
      attempt: 1,
      status: 'running',
      checks: [{ name: 'Production build', status: 'passed', detail: 'npm run build completed.' }, { name: 'Automated tests', status: 'running', detail: '' }],
      review: { status: 'running', detail: 'Reviewing the complete application.' }
    } })
    state = applyGenerationEvent(state, { kind: 'feed', tone: 'command', line: 'duplicate global build output' })
    const running = renderGeneration(state)
    assert.match(running, /aria-label="Final application validation"/)
    assert.match(running, /Production build/)
    assert.match(running, /Passed/)
    assert.match(running, /Automated tests/)
    assert.match(running, /Running/)
    assert.match(running, /Reviewing the complete application/)
  assert.doesNotMatch(running, /duplicate global build output/)

    state = applyGenerationEvent(state, { kind: 'validation', validation: {
      attempt: 1,
      status: 'blocked',
      checks: [{ name: 'Production build', status: 'passed', detail: 'npm run build completed.' }, { name: 'Automated tests', status: 'failed', detail: 'Assertion failed.' }],
      review: { status: 'pending', detail: '' }
    } })
    assert.match(renderGeneration(state), /Assertion failed/)

    state = applyGenerationEvent(state, { kind: 'validation', validation: {
      attempt: 1,
      status: 'stopped',
      checks: [],
      review: { status: 'pending', detail: 'The application review was interrupted.' }
    } })
    assert.match(renderGeneration(state), /Attempt 1: Stopped/)
  })

  it('groups file todos under a behavior and keeps the goal out of the file count', () => {
    let state = applyGenerationEvent(emptyView(), { kind: 'tasks', artifactId: 'approved', tasks: [
      { id: 'login-form', title: 'Render the form', behaviorId: 'login-submit', role: 'file' },
      { id: 'goal:login-submit', title: 'Show the API error', behaviorId: 'login-submit', role: 'goal' }
    ] })
    state = applyGenerationEvent(state, { kind: 'task', id: 'login-form', stage: 'completed' })
    state = applyGenerationEvent(state, { kind: 'task', id: 'goal:login-submit', stage: 'validating' })
    const html = renderGeneration(state)
    assert.match(html, /1 \/ 1 completed/)
    assert.match(html, /data-behavior="login-submit"/)
    assert.match(html, /Show the API error/)
    assert.match(html, /Validating/)
  })
})
