const assert = require('node:assert/strict')
const { describe, it } = require('node:test')
const { applyGenerationEvent, emptyView, renderGeneration } = require('./generation-view')

describe('generation view', () => {
  it('renders Stop while running, Retry when blocked, and a screenshot button', () => {
    let state = emptyView()
    const fixture = [
      { kind: 'tasks', tasks: [{ id: 'login-form', title: 'Login form' }, { id: 'login-checks', title: 'Login checks' }] },
      { kind: 'status', mode: 'running', label: 'Writing Login form' },
      { kind: 'task', id: 'login-form', state: 'active' },
      { kind: 'trace', taskId: 'login-form', tone: 'edit', line: 'src/components/screens/LoginForm.tsx', path: 'src/components/screens/LoginForm.tsx', added: 4, removed: 0 },
      { kind: 'task', id: 'login-checks', state: 'active' },
      { kind: 'trace', taskId: 'login-checks', tone: 'screenshot', line: 'Screenshot', path: '.generation/screenshots/screen-login.png' }
    ]
    for (const event of fixture) state = applyGenerationEvent(state, event)
    state.selected = 'login-form'
    const editing = renderGeneration(state)
    assert.match(editing, /Writing Login form/)
    assert.match(editing, /data-action="stop"/)
    assert.match(editing, /\+4 −0/)
    state.selected = 'login-checks'
    const running = renderGeneration(state)
    assert.match(running, /Screenshot/)
    assert.match(running, /data-file="\.generation\/screenshots\/screen-login\.png"/)

    const fixing = applyGenerationEvent(state, { kind: 'status', mode: 'stuck', label: 'Stuck' })
    const stuck = renderGeneration(fixing)
    assert.match(stuck, /data-action="continue"/)
    assert.match(stuck, /Stuck/)

    state = applyGenerationEvent(state, { kind: 'status', mode: 'blocked', label: 'Blocked' })
    state = applyGenerationEvent(state, { kind: 'task', id: 'login-checks', state: 'blocked' })
    const blocked = renderGeneration(state)
    assert.match(blocked, /data-action="retry"/)
    assert.match(blocked, /Login checks/)
    assert.match(blocked, /0 of 2 tasks/)

    const written = applyGenerationEvent(state, { kind: 'status', mode: 'running', label: 'Fixing' })
    const marked = applyGenerationEvent(written, { kind: 'task', id: 'login-form', state: 'written' })
    const duringFix = renderGeneration(marked)
    assert.match(duringFix, /Fixing/)
    assert.match(duringFix, /mark written/)
    assert.match(duringFix, /0 of 2 tasks/)
  })
})
