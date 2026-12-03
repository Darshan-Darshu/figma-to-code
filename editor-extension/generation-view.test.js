const assert = require('node:assert/strict')
const { describe, it } = require('node:test')
const { applyGenerationEvent, emptyView, renderGeneration } = require('./generation-view')

describe('generation view', () => {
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
    assert.equal(running.includes('of '), false)

    const blocked = renderGeneration(applyGenerationEvent(state, { kind: 'status', mode: 'blocked', label: 'Blocked' }))
    assert.match(blocked, /data-action="retry"/)
    const matched = renderGeneration(applyGenerationEvent(state, { kind: 'status', mode: 'verified', label: 'Matched' }))
    assert.match(matched, /data-action="open-app"/)
    assert.match(matched, /Matched/)
  })
})
