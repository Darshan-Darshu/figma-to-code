const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { describe, it } = require('node:test')
const { createGenerationPanel } = require('./generation-host')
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

function bugsPanel(context) {
  const page = webview()
  const panel = createBugsPanel({
    vscode: { window: { showOpenDialog: async () => undefined } },
    fs: { readFileSync: () => '' },
    workspaceFolder: () => '/proj',
    context
  })
  panel.resolveWebviewView({ webview: page })
  return { panel, page }
}

describe('bugs panel', () => {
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

  it('restores exhausted and stale-artifact runs with Restart rather than Retry', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'generation-budget-restore-'))
    try {
      fs.writeFileSync(path.join(folder, '.figma-plan.json'), JSON.stringify({ artifactId: 'approved' }))
      for (const saved of [
        { agentBudgetArtifactId: 'approved', agentBudgetExhausted: true, blocked: { taskId: 'api', reason: 'Time budget exhausted.' } },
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

  it('rejects stale generation actions and blocks replacement until an aborted edit settles', async () => {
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
      panel.stop()
      panel.onClose(0, '')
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
    assert.match(page.htmlText, /Analysis and fixes are not part of this view yet/)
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
    assert.match(page.htmlText, /Jira epic/)
    assert.match(generationPage.htmlText, /Implementing/)
  })

  it('keeps pasted bug documents for the open folder', () => {
    const { context, memory } = memoryState()
    const { page } = bugsPanel(context)
    page.handler({ command: 'add-paste', text: '# Login bug' })
    assert.match(page.htmlText, /Pasted note/)
    assert.match(page.htmlText, /Login bug/)
    const saved = memory.value[path.resolve('/proj')]
    assert.equal(saved.documents[0].text, '# Login bug')
    const next = bugsPanel(context)
    assert.match(next.page.htmlText, /Login bug/)
  })
})
