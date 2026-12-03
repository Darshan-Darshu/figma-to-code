const assert = require('node:assert/strict')
const path = require('node:path')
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
