const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { describe, it } = require('node:test')
const { createGenerationPanel, TRACE_STATE_KEY } = require('./generation-host')
const { createBugsPanel } = require('./sidebar-host')

function webview() {
  const view = {
    htmlText: '',
    writes: 0,
    options: {},
    set html(value) {
      this.htmlText = value
      this.writes += 1
    },
    get html() {
      return this.htmlText
    },
    onDidReceiveMessage(handler) {
      view.handler = handler
    }
  }
  return view
}

function memoryState(initial = {}) {
  const memory = { value: initial }
  return {
    memory,
    context: {
      workspaceState: {
        get() { return memory.value },
        update(_key, value) { memory.value = value }
      }
    }
  }
}

function bugsPanel(context, options = {}) {
  const page = webview()
  const panel = createBugsPanel({
    vscode: { window: { showOpenDialog: async () => undefined }, commands: { executeCommand() {} } },
    fs: options.fs || { readFileSync: () => '' },
    workspaceFolder: options.workspaceFolder || (() => '/proj'),
    blueprintDir: options.blueprintDir || (() => null),
    context,
    isPlanning: options.isPlanning || (() => false),
    startPlan: options.startPlan || (() => {}),
    focusPlan: options.focusPlan || (() => {})
  })
  panel.resolveWebviewView({ webview: page })
  return { panel, page }
}

describe('bugs panel', () => {
  it('restores sequential generation without retired per-behavior validation rows', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'generation-application-restore-'))
    try {
      fs.writeFileSync(path.join(folder, '.figma-plan.json'), JSON.stringify({ artifactId: 'approved' }))
      fs.writeFileSync(path.join(folder, 'generation-state.json'), JSON.stringify({ agentBudgetArtifactId: 'approved', agentGenerationPolicy: 'sequential-final', agentTodos: { api: { title: 'Implement API and tests', stage: 'completed', role: 'file' }, 'goal:api': { title: 'Retired behavior review', stage: 'validating', role: 'goal' } } }))
      const panel = createGenerationPanel({ vscode: { window: { showErrorMessage() {} } }, workspaceFolder: () => folder })
      const page = webview()
      panel.resolveWebviewView({ webview: page })
      assert.match(page.htmlText, /Implement API and tests/)
      assert.doesNotMatch(page.htmlText, /Retired behavior review/)
      assert.equal(panel.state.generationPolicy, 'sequential-final')
      assert.deepEqual(panel.state.tasks.map((task) => task.id), ['api'])
      assert.doesNotMatch(page.htmlText, /data-action="open-app"/)
    } finally { fs.rmSync(folder, { recursive: true, force: true }) }
  })

  it('restores folder-owned task progress without claiming it is freshly verified', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'generation-restore-'))
    try {
      fs.writeFileSync(path.join(folder, '.figma-plan.json'), JSON.stringify({ artifactId: 'approved' }))
      fs.writeFileSync(path.join(folder, 'generation-state.json'), JSON.stringify({ agentBudgetArtifactId: 'approved', agentTodos: { api: { title: 'Implement API', stage: 'completed', edits: 1, checks: [{ check: 'npm test', detail: 'Passed', ok: true }] } } }))
      const panel = createGenerationPanel({ vscode: { window: { showErrorMessage() {} } }, workspaceFolder: () => folder })
      const page = webview()
      panel.resolveWebviewView({ webview: page })
      assert.match(page.htmlText, /Implement API/)
      assert.match(page.htmlText, /npm test: Passed/)
      assert.match(page.htmlText, /Resume/)
      assert.doesNotMatch(page.htmlText, /data-action="open-app"/)
    } finally { fs.rmSync(folder, { recursive: true, force: true }) }
  })

  it('restores final validation details with completed generated TODOs', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'generation-validation-restore-'))
    try {
      fs.writeFileSync(path.join(folder, '.figma-plan.json'), JSON.stringify({ artifactId: 'approved' }))
      fs.writeFileSync(path.join(folder, 'generation-state.json'), JSON.stringify({
        agentBudgetArtifactId: 'approved',
        agentGenerationPolicy: 'sequential-final',
        agentValidation: {
          attempt: 2,
          status: 'blocked',
          checks: [{ name: 'Production build', status: 'passed', detail: 'npm run build completed.' }, { name: 'Automated tests', status: 'failed', detail: 'Assertion failed.' }],
          review: { status: 'skipped', detail: 'The application review did not run.' }
        },
        blocked: { taskId: 'agent', reason: 'Automated tests failed.' },
        agentTodos: { api: { title: 'Implement API and tests', stage: 'completed', role: 'file' } }
      }))
      const panel = createGenerationPanel({ vscode: { window: { showErrorMessage() {} } }, workspaceFolder: () => folder })
      const page = webview()
      panel.resolveWebviewView({ webview: page })
      assert.match(page.htmlText, /Final application validation/)
      assert.match(page.htmlText, /Attempt 2: Blocked/)
      assert.match(page.htmlText, /Production build/)
      assert.match(page.htmlText, /npm run build completed/)
      assert.match(page.htmlText, /Automated tests/)
      assert.match(page.htmlText, /Assertion failed/)
      assert.match(page.htmlText, /The application review did not run/)
      assert.equal(panel.state.validation.status, 'blocked')
    } finally { fs.rmSync(folder, { recursive: true, force: true }) }
  })

  it('keeps one footer tool-details button and restores the bounded trace history', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'generation-trace-restore-'))
    const savedState = memoryState()
    try {
      fs.writeFileSync(path.join(folder, '.figma-plan.json'), JSON.stringify({ artifactId: 'approved' }))
      fs.writeFileSync(path.join(folder, 'generation-state.json'), JSON.stringify({
        agentBudgetArtifactId: 'approved',
        agentGenerationPolicy: 'sequential-final',
        agentTodos: { api: { title: 'Implement API and tests', stage: 'completed', role: 'file' } }
      }))
      const createPanel = () => createGenerationPanel({ vscode: { window: { showErrorMessage() {} } }, workspaceFolder: () => folder, context: savedState.context })
      const panel = createPanel()
      const page = webview()
      panel.resolveWebviewView({ webview: page })
      panel.onLine(JSON.stringify({ type: 'event', event: { kind: 'trace', tone: 'tool', id: '1', line: 'Tool 1: sent read_file' } }))

      assert.match(page.htmlText, /aria-label="View tool call details"/)
      assert.match(page.htmlText, /Tool 1: sent read_file/)
      assert.doesNotMatch(page.htmlText.slice(0, page.htmlText.indexOf('<details class="technical-details"')), /Tool 1: sent read_file/)
      assert.equal(savedState.memory.value[`${folder}:approved`][0].line, 'Tool 1: sent read_file')

      const reopened = createPanel()
      const reopenedPage = webview()
      reopened.resolveWebviewView({ webview: reopenedPage })
      assert.match(reopenedPage.htmlText, /aria-label="View tool call details"/)
      assert.match(reopenedPage.htmlText, /Tool 1: sent read_file/)
      assert.match(reopenedPage.htmlText, /<details class="technical-details" data-technical-details>/)
    } finally { fs.rmSync(folder, { recursive: true, force: true }) }
  })

  it('restores exhausted and stale-artifact runs with Restart rather than Retry', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'generation-budget-restore-'))
    try {
      fs.writeFileSync(path.join(folder, '.figma-plan.json'), JSON.stringify({ artifactId: 'approved' }))
      for (const saved of [
        { agentBudgetArtifactId: 'approved', agentBudgetExhausted: true, blocked: { taskId: 'api', reason: 'Time budget exhausted.' } },
        { agentBudgetArtifactId: 'approved', agentTaskProgress: { taskId: 'api', stopReason: 'nonprogress', turns: 8, reads: 8 }, blocked: { taskId: 'api', reason: 'No implementation allowance remains.' } },
        { agentBudgetArtifactId: 'old', blocked: { taskId: 'api', reason: 'Old artifact.' } }
      ]) {
        fs.writeFileSync(path.join(folder, 'generation-state.json'), JSON.stringify({ ...saved, agentTodos: { api: { title: 'Implement API', stage: 'blocked' } } }))
        const panel = createGenerationPanel({ vscode: { window: { showErrorMessage() {} } }, workspaceFolder: () => folder })
        const page = webview()
        panel.resolveWebviewView({ webview: page })
        assert.match(page.htmlText, /data-action="restart"/)
        assert.doesNotMatch(page.htmlText, /data-action="retry"/)
        assert.match(page.htmlText, /Review Plan/)
        panel.start()
        assert.equal(panel.child, null)
      }
    } finally { fs.rmSync(folder, { recursive: true, force: true }) }
  })

  for (const stopReason of ['preparation', 'information_missing', 'verification_unavailable']) it(`keeps ${stopReason} recovery retryable after reopen`, () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'generation-retry-restore-'))
    try {
      fs.writeFileSync(path.join(folder, '.figma-plan.json'), JSON.stringify({ artifactId: 'approved' }))
      fs.writeFileSync(path.join(folder, 'generation-state.json'), JSON.stringify({ agentBudgetArtifactId: 'approved', blocked: { taskId: 'api', reason: 'Missing required evidence.' }, agentTaskProgress: { taskId: 'api', stopReason, turns: 2, reads: 1 }, agentTodos: { api: { title: 'Implement API', stage: 'blocked' } } }))
      const panel = createGenerationPanel({ vscode: { window: { showErrorMessage() {} } }, workspaceFolder: () => folder })
      const page = webview()
      panel.resolveWebviewView({ webview: page })
      assert.match(page.htmlText, /data-action="retry"/)
      assert.doesNotMatch(page.htmlText, /data-action="restart"/)
    } finally { fs.rmSync(folder, { recursive: true, force: true }) }
  })

  it('keeps live nonprogress Restart after CLI close and accepts only the current run action', () => {
    const starts = []
    const panel = createGenerationPanel({
      vscode: { window: { showErrorMessage() {} }, commands: { executeCommand() {} } },
      workspaceFolder: () => '/proj', blueprintDir: () => '/blue', planWritten: () => true,
      runPlan: () => ({ status: { canBuild: true, approved: true, approvedFolder: '/proj' } }),
      spawnRun: (...args) => { starts.push(args.at(-1)); return { cancel() {}, result() {}, stop() {} } }
    })
    const page = webview()
    panel.resolveWebviewView({ webview: page })
    panel.folder = '/proj'
    panel.runId = 7
    panel.child = { cancel() {} }
    panel.onLine(JSON.stringify({ type: 'event', event: { kind: 'status', mode: 'blocked', label: 'Blocked', restartRequired: true, budgetExhausted: false } }))
    panel.onClose(1, 'No implementation allowance remains.')
    assert.match(page.htmlText, /data-action="restart"/)
    assert.doesNotMatch(page.htmlText, /data-action="retry"/)
    panel.onMessage({ command: 'restart', runId: 6 })
    panel.onMessage({ command: 'retry', runId: 7 })
    assert.deepEqual(starts, [])
    panel.onMessage({ command: 'restart', runId: 7 })
    assert.deepEqual(starts, [true])
  })

  it('forwards authoritative no-change editor evidence to the CLI child', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'generation-mutation-evidence-'))
    const results = []
    const panel = createGenerationPanel({
      vscode: {
        Uri: { file: (file) => file }, WorkspaceEdit: class {},
        workspace: { openTextDocument: async () => ({ getText: () => 'existing content', isDirty: false }) },
        window: { showErrorMessage() {} }
      }, workspaceFolder: () => folder
    })
    panel.folder = folder
    panel.blueprint = '/blue'
    panel.child = { result: (...args) => { results.push(args); return true } }
    try {
      fs.mkdirSync(path.join(folder, 'src'))
      fs.writeFileSync(path.join(folder, 'src/App.tsx'), 'existing content')
      panel.onLine(JSON.stringify({ type: 'tool', id: 'unchanged', name: 'edit_file', input: { path: 'src/App.tsx', allow: 'src/App.tsx', contents: 'existing content' } }))
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal(results.length, 1)
      assert.equal(results[0][0], 'unchanged')
      assert.equal(results[0][1], true)
      assert.equal(results[0][4], false)
    } finally { fs.rmSync(folder, { recursive: true, force: true }) }
  })

  it('traces local read execution and forwarding without logging document bodies or forwarding stale results', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'generation-read-lifecycle-'))
    const results = []
    const panel = createGenerationPanel({ vscode: { window: { showErrorMessage() {} } }, workspaceFolder: () => folder })
    panel.folder = folder
    panel.blueprint = '/blue'
    panel.child = { result: (...args) => { results.push(args); return true } }
    try {
      fs.writeFileSync(path.join(folder, 'README.md'), 'PRIVATE_DOCUMENT_BODY')
      const request = JSON.stringify({ type: 'tool', id: '1', name: 'read_file', input: { path: 'README.md', format: 'page', offset: '0' } })
      panel.onLine(request)
      panel.onLine(request)
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal(results.length, 1)
      assert.match(JSON.stringify(results), /PRIVATE_DOCUMENT_BODY/)
      assert.doesNotMatch(JSON.stringify(panel.state), /PRIVATE_DOCUMENT_BODY/)
      assert.match(JSON.stringify(panel.state), /extension received request|execution started|result write completed|duplicate request ignored/)
      panel.onLine(JSON.stringify({ type: 'tool', id: '2', name: 'read_file', input: { path: 'README.md', format: 'page', offset: '0' } }))
      panel.child = { result: () => { throw new Error('Must not forward an old result to a replacement child') } }
      panel.runId += 1
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal(results.length, 1)
      assert.equal(panel.pendingTools.size, 0)
      panel.stopping = true
      panel.child = { result: (...args) => { results.push(args); return true } }
      panel.onLine(JSON.stringify({ type: 'tool', id: '3', name: 'read_file', input: { path: 'README.md', format: 'page', offset: '0' } }))
      assert.equal(results.at(-1)[3], 'rejected')
      assert.equal(panel.pendingTools.size, 0)
    } finally { fs.rmSync(folder, { recursive: true, force: true }) }
  })

  for (const stopFirst of [true, false]) it(`rejects stale generation actions and aborts edits after ${stopFirst ? 'Stop' : 'an unexpected CLI exit'}`, async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'generation-stop-'))
    fs.mkdirSync(path.join(folder, 'src'))
    fs.writeFileSync(path.join(folder, 'src/App.tsx'), 'initial')
    let release
    const opened = new Promise((resolve) => { release = resolve })
    let writes = 0
    let starts = 0
    const panel = createGenerationPanel({
      vscode: {
        window: { showErrorMessage() {} }, commands: { executeCommand() {} },
        Uri: { file: (file) => file }, WorkspaceEdit: class { replace() {} },
        workspace: { openTextDocument: () => opened, applyEdit: async () => { writes += 1; return true } }
      },
      workspaceFolder: () => folder, blueprintDir: () => '/blue', planWritten: () => true,
      runPlan: () => ({ status: { canBuild: true, approved: true, approvedFolder: folder } }),
      spawnRun: () => { starts += 1; return { cancel() {}, result() {}, stop() {} } }
    })
    try {
      panel.start()
      assert.equal(starts, 1)
      panel.onLine(JSON.stringify({ type: 'tool', id: 'write', name: 'edit_file', input: { path: 'src/App.tsx', scope: 'agent', old_string: 'initial', new_string: 'changed' } }))
      assert.equal(panel.pendingTools.size, 1)
      if (stopFirst) panel.stop()
      panel.onClose(stopFirst ? 0 : 1, '')
      panel.start()
      assert.equal(starts, 1)
      assert.equal(panel.state.label, 'Waiting for cancelled tools to finish')
      release({ getText: () => 'initial', positionAt: () => 0 })
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal(writes, 0)
      assert.equal(panel.pendingTools.size, 0)
      panel.onMessage({ command: 'retry', runId: 0 })
      assert.equal(starts, 1)
      panel.onMessage({ command: 'retry', runId: panel.runId })
      assert.equal(starts, 2)
      panel.onLine(JSON.stringify({ type: 'event', event: { kind: 'status', mode: 'verified', label: 'Wrong folder', target: '/other' } }))
      assert.notEqual(panel.state.label, 'Wrong folder')
    } finally { panel.dispose(); fs.rmSync(folder, { recursive: true, force: true }) }
  })
  it('keeps its page when generation renders in its own view', () => {
    const { context } = memoryState()
    const { page } = bugsPanel(context)
    assert.match(page.htmlText, /Enter a Jira link/)
    const writes = page.writes
    const generationPage = webview()
    const generation = createGenerationPanel({
      vscode: { window: { showErrorMessage() {} }, commands: { executeCommand() {} } },
      workspaceFolder: () => '/proj',
      blueprintDir: () => '/blue',
      runPlan: () => ({ status: null }),
      planWritten: () => false,
      openFile() {},
      openApp() {}
    })
    generation.resolveWebviewView({ webview: generationPage })
    generation.state = { ...generation.state, label: 'Implementing', mode: 'running' }
    generation.render()
    assert.equal(page.writes, writes)
    assert.match(page.htmlText, /Jira link/)
    assert.match(generationPage.htmlText, /Implementing/)
  })

  it('remembers the Jira link, filter, and selected story for the open folder', () => {
    const { context, memory } = memoryState()
    const { page } = bugsPanel(context)
    page.handler({ command: 'load', value: 'https://example.atlassian.net/browse/EPIC-1' })
    page.handler({ command: 'select-story', key: 'SHOP-2' })
    page.handler({ command: 'select-story', key: 'SHOP-1' })
    page.handler({ command: 'set-filter', value: 'In Development' })
    assert.match(page.htmlText, /Pay with card/)
    assert.match(page.htmlText, /Plan 2 stories/)
    const saved = memory.value[path.resolve('/proj')]
    assert.equal(saved.link, 'https://example.atlassian.net/browse/EPIC-1')
    assert.equal(saved.resolved, 'EPIC-1')
    assert.equal(saved.filter, 'In Development')
    assert.deepEqual(saved.selectedKeys, ['SHOP-2', 'SHOP-1'])
    const next = bugsPanel(context)
    assert.match(next.page.htmlText, /Pay with card/)
    assert.match(next.page.htmlText, /Plan 2 stories/)
  })

  it('writes the selected story and starts the existing plan', () => {
    const { context } = memoryState()
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'jira-bugs-'))
    const blueprint = path.join(folder, 'blueprint')
    const file = path.join(blueprint, 'source', 'compile-input.json')
    const started = []
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, `${JSON.stringify({ project: { documents: [{ id: 'notes', name: 'notes.md', text: 'Keep me' }] } }, null, 2)}\n`)
      const { page } = bugsPanel(context, {
        fs,
        workspaceFolder: () => folder,
        blueprintDir: () => blueprint,
        startPlan: () => started.push('plan'),
        focusPlan: () => started.push('focus')
      })
      page.handler({ command: 'load', value: 'NOPE-1' })
      page.handler({ command: 'plan-story' })
      assert.deepEqual(started, [])
      assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).project.documents.length, 1)
      page.handler({ command: 'load', value: 'https://example.atlassian.net/browse/SHOP-2' })
      page.handler({ command: 'plan-story' })
      const documents = JSON.parse(fs.readFileSync(file, 'utf8')).project.documents
      assert.deepEqual(documents.map((item) => item.id), ['notes', 'jira-story'])
      assert.equal(documents[1].name, 'SHOP-2.md')
      assert.match(documents[1].text, /# SHOP-2 Pay with card/)
      assert.equal(documents[0].text, 'Keep me')
      assert.deepEqual(started, ['plan', 'focus'])
      page.handler({ command: 'load', value: 'EPIC-1' })
      page.handler({ command: 'select-story', key: 'SHOP-2' })
      page.handler({ command: 'select-story', key: 'SHOP-1' })
      page.handler({ command: 'select-story', key: 'SHOP-3' })
      page.handler({ command: 'plan-story' })
      const several = JSON.parse(fs.readFileSync(file, 'utf8')).project.documents
      assert.deepEqual(several.map((item) => item.id), ['notes', 'jira-story'])
      assert.equal(several[1].name, 'SHOP-1-SHOP-3.md')
      assert.match(several[1].text, /# SHOP-1 Add address/)
      assert.match(several[1].text, /# SHOP-3 Confirm order/)
      assert.doesNotMatch(several[1].text, /# SHOP-2 Pay with card/)
    } finally { fs.rmSync(folder, { recursive: true, force: true }) }
  })

  it('does not write a story while a plan is running or the project cannot be read', () => {
    const { context } = memoryState()
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'jira-bugs-'))
    const blueprint = path.join(folder, 'blueprint')
    const file = path.join(blueprint, 'source', 'compile-input.json')
    const started = []
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const original = `${JSON.stringify({ project: { documents: [{ id: 'notes', name: 'notes.md', text: 'Keep me' }] } }, null, 2)}\n`
      fs.writeFileSync(file, original)
      const running = bugsPanel(context, {
        fs,
        workspaceFolder: () => folder,
        blueprintDir: () => blueprint,
        isPlanning: () => true,
        startPlan: () => started.push('plan')
      })
      running.page.handler({ command: 'load', value: 'SHOP-2' })
      running.page.handler({ command: 'plan-story' })
      assert.equal(fs.readFileSync(file, 'utf8'), original)
      assert.deepEqual(started, [])
      assert.match(running.page.htmlText, /A plan is already running/)
      fs.writeFileSync(file, '{')
      const broken = bugsPanel(context, {
        fs,
        workspaceFolder: () => folder,
        blueprintDir: () => blueprint,
        startPlan: () => started.push('plan')
      })
      broken.page.handler({ command: 'load', value: 'SHOP-2' })
      broken.page.handler({ command: 'plan-story' })
      assert.equal(fs.readFileSync(file, 'utf8'), '{')
      assert.deepEqual(started, [])
      assert.match(broken.page.htmlText, /The project context could not be read/)
      const missing = bugsPanel(context, {
        fs,
        workspaceFolder: () => null,
        blueprintDir: () => blueprint,
        startPlan: () => started.push('plan')
      })
      missing.panel.bugs = { link: 'SHOP-2', resolved: 'SHOP-2', filter: 'All', selectedKeys: ['SHOP-2'], focusedKey: 'SHOP-2', error: '' }
      missing.panel.onMessage({ command: 'plan-story' })
      assert.deepEqual(started, [])
      assert.match(missing.page.htmlText, /Open this project from the Figma app first/)
    } finally { fs.rmSync(folder, { recursive: true, force: true }) }
  })
})
