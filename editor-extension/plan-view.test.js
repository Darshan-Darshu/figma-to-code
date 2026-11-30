const assert = require('node:assert/strict')
const path = require('node:path')
const { describe, it } = require('node:test')
const { createPlanPanel } = require('./plan-host')
const { renderPlan } = require('./plan-view')

function status() {
  return {
    approved: true,
    approvedFolder: '/proj',
    framework: 'react',
    sessionStatus: 'approved',
    ok: true,
    stale: false,
    summary: 'screen-02 route is /route-02.',
    validationMessage: '',
    taskCount: 7,
    inventory: { screens: 2, apis: 15, rules: 0, documents: 1 },
    warnings: [],
    assumptions: [],
    reviewNotes: [],
    decisions: [],
    questions: [],
    answers: [],
    screens: [],
    operations: [],
    rules: [],
    requirementDocuments: []
  }
}

function panel() {
  const webview = {
    htmlText: '',
    writes: 0,
    set html(value) {
      this.htmlText = value
      this.writes += 1
    },
    get html() {
      return this.htmlText
    },
    onDidReceiveMessage(handler) {
      webview.handler = handler
    }
  }
  const host = {
    opened: [],
    workspaceFolder: () => '/proj',
    blueprintDir: () => '/blue',
    openDoc: (file, line) => host.opened.push([file, line]),
    planWritten: () => true,
    docFiles: () => ['PROJECT_SPEC.md', 'planning/task-breakdown.md'],
    runPlan: () => ({ code: 0, status: status(), stderr: '' }),
    vscode: { window: { showErrorMessage() {} } },
    fs: {
      existsSync: () => true,
      readFileSync: () => '# Task breakdown\n## create-project\n'
    },
    path
  }
  const view = createPlanPanel(host)
  view.resolveWebviewView({ webview })
  return { view, webview, host }
}

describe('plan view', () => {
  it('keeps the approved plan still when a document is opened', () => {
    const { webview, host } = panel()
    const settled = webview.writes
    webview.handler({ command: 'restore-view', selected: 'planning/task-breakdown.md', openQuestion: 'q1' })
    webview.handler({ command: 'open-doc', file: 'docs/PROJECT_SPEC.md', line: 0 })
    webview.handler({ command: 'open-doc', file: 'docs/planning/task-breakdown.md', line: 4 })
    assert.equal(webview.writes, settled + 1)
    assert.equal(host.opened.length, 2)
    assert.match(webview.htmlText, /planning\/task-breakdown\.md/)
    assert.doesNotMatch(webview.htmlText, /restore-view/)
  })

  it('does not ask the panel to restore a previous selection', () => {
    const html = renderPlan({
      hasFolder: true,
      folder: '/proj',
      running: false,
      planned: true,
      selected: 'planning/task-breakdown.md',
      openQuestion: '',
      docFiles: ['PROJECT_SPEC.md', 'planning/task-breakdown.md'],
      outline: [{ level: 2, text: 'create-project', line: 4 }],
      status: status()
    })
    assert.doesNotMatch(html, /restore-view/)
    assert.match(html, /class="row doc selected"/)
  })

  it('shows Plan when this folder is not the approved folder', () => {
    const html = renderPlan({
      hasFolder: true,
      folder: '/projects/test-02',
      running: false,
      planned: false,
      error: '',
      selected: 'PROJECT_SPEC.md',
      openQuestion: '',
      docFiles: [],
      outline: [],
      status: { ...status(), approvedFolder: '/projects/test' }
    })
    assert.match(html, /data-action="plan"/)
    assert.doesNotMatch(html, /data-action="generate"/)
  })
})
