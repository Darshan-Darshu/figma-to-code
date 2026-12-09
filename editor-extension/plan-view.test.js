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
    assert.doesNotMatch(html, /data-action="build"/)
    assert.doesNotMatch(html, /data-action="generate"/)
  })

  it('shows Build and Replan when the folder still has plan files after reopen', () => {
    const html = renderPlan({
      hasFolder: true,
      folder: '/projects/test-02',
      planTitle: 'test-02',
      running: false,
      planned: true,
      selected: 'PROJECT_SPEC.md',
      openQuestion: '',
      docFiles: ['PROJECT_SPEC.md'],
      outline: [],
      status: {
        ...status(),
        approved: false,
        ok: true,
        stale: false,
        sessionStatus: 'initializing',
        planningFolder: null,
        approvedFolder: null,
        summary: 'Login uses /login.'
      }
    })
    assert.match(html, /Created Plan/)
    assert.match(html, /data-action="build"/)
    assert.match(html, /data-action="replan"/)
    assert.doesNotMatch(html, /data-action="plan"/)
  })

  it('shows the focused question inline with started activity and keeps the footer compact', () => {
    const html = renderPlan({
      hasFolder: true,
      folder: '/proj',
      running: false,
      planned: false,
      selected: 'PROJECT_SPEC.md',
      openQuestion: '',
      docFiles: [],
      outline: [],
      status: {
        ...status(),
        approved: false,
        sessionStatus: 'awaiting_clarification',
        activeFolder: '/proj',
        questions: [
          { id: 'q1', title: 'Which route?', why: 'The screen needs a path.', description: '', type: 'single', options: [{ id: 'login', label: '/login' }], mandatory: true, severity: 'critical' },
          { id: 'q2', title: 'Later one', why: 'Optional.', description: '', type: 'single', options: [], mandatory: false, severity: 'high' }
        ],
        answers: [],
        stages: [
          { id: 'figma', label: 'Figma', state: 'done', detail: '12 layers' },
          { id: 'gaps', label: 'Gaps', state: 'waiting', detail: '' }
        ]
      }
    })
    const body = html.split('<footer')[0]
    const footer = html.split('<footer')[1]
    assert.match(body, /Figma/)
    assert.match(body, /12 layers/)
    assert.match(body, /Which route\?/)
    assert.doesNotMatch(body, /Later one/)
    assert.doesNotMatch(footer, /Which route\?/)
    assert.match(footer, /Planning is paused/)
    assert.doesNotMatch(footer, /Later one/)
    assert.doesNotMatch(html, /Gaps/)
  })

  it('groups the existing source inventory in one compact disclosure', () => {
    const html = renderPlan({
      hasFolder: true, folder: '/proj', running: false, planned: false,
      context: [{ label: 'API context', file: 'context/api.md' }],
      status: { ...status(), approved: false, approvedFolder: null, sessionStatus: 'initializing', screens: [{ name: 'Portfolio', route: '/' }], operations: [{ method: 'GET', path: '/api/portfolio' }], requirementDocuments: [{ name: 'Portfolio brief' }] }
    })
    assert.match(html, /<details class="sources"/)
    assert.match(html, /Sources/)
    assert.match(html, /Portfolio brief/)
    assert.match(html, /data-file="context\/api.md"/)
    assert.equal((html.match(/<h2>Screens<\/h2>/g) || []).length, 1)
    assert.doesNotMatch(html, /run-history|run_phase|select-run/)
  })

  it('renders only actual activity as expandable stage rows and escapes its details', () => {
    const html = renderPlan({
      hasFolder: true, folder: '/proj', running: true, planned: false, status: status(),
      stages: [{ id: 'figma', label: 'Read project sources', state: 'done', detail: '12 layers' }, { id: 'architecture', label: 'Architecture', state: 'active', detail: '<untrusted detail>' }]
    })
    assert.match(html, /data-persist="stage:figma"/)
    assert.match(html, /data-persist="stage:architecture" open/)
    assert.match(html, /&lt;untrusted detail&gt;/)
    assert.doesNotMatch(html, /\d+ tools|Waiting for the model response/)
  })

  it('labels a ready plan from its current folder state rather than as a draft', () => {
    const html = renderPlan({
      hasFolder: true, folder: '/proj', running: false, planned: true,
      status: { ...status(), approved: false, approvedFolder: null, planningFolder: '/proj', sessionStatus: 'awaiting_approval' }
    })
    assert.match(html, /class="status-label">Ready</)
    assert.doesNotMatch(html, /class="status-label">Draft</)
  })

  it('shows the active stage while planning is running', () => {
    const html = renderPlan({
      hasFolder: true,
      folder: '/proj',
      running: true,
      planned: false,
      selected: 'PROJECT_SPEC.md',
      openQuestion: '',
      docFiles: [],
      outline: [],
      stages: [{ id: 'annotations', label: 'Annotations', state: 'active', detail: '4 screens' }],
      status: status()
    })
    assert.match(html, /Annotations/)
    assert.match(html, /4 screens/)
  })

  it('shows a Created Plan card with View Plan and Build when the plan is ready', () => {
    const html = renderPlan({
      hasFolder: true,
      folder: '/projects/test-02',
      planTitle: 'test-02',
      running: false,
      planned: true,
      selected: 'PROJECT_SPEC.md',
      openQuestion: '',
      docFiles: [],
      outline: [],
      status: {
        ...status(),
        approved: false,
        ok: true,
        sessionStatus: 'awaiting_approval',
        planningFolder: '/projects/test-02',
        approvedFolder: null,
        summary: 'Login uses /login.'
      }
    })
    assert.match(html, /Created Plan/)
    assert.match(html, /test-02/)
    assert.match(html, /Login uses \/login\./)
    assert.match(html, /data-action="view-plan"/)
    assert.match(html, /data-action="build"/)
    assert.doesNotMatch(html, /Approve plan/)
    assert.doesNotMatch(html, /data-action="generate"/)
  })

  it('keeps Retry when the plan needs revision', () => {
    const html = renderPlan({
      hasFolder: true,
      folder: '/proj',
      running: false,
      planned: true,
      selected: 'PROJECT_SPEC.md',
      openQuestion: '',
      docFiles: [],
      outline: [],
      status: {
        ...status(),
        approved: false,
        ok: false,
        sessionStatus: 'needs_revision',
        planningFolder: '/proj',
        validationMessage: 'Missing route'
      }
    })
    assert.match(html, /data-action="retry"/)
    assert.match(html, /data-action="replan"/)
    assert.match(html, /Missing route/)
    assert.doesNotMatch(html, /Created Plan/)
    assert.doesNotMatch(html, /data-action="build"/)
  })

  it('checks the answer and continues only when no question remains', async () => {
    const { view, webview, host } = panel()
    const question = { id: 'q1', title: 'Which route?', why: 'Needed', description: '', type: 'single', options: [], mandatory: true, severity: 'critical' }
    const follow = { id: 'q2', title: 'Which store?', why: 'Needed', description: '', type: 'single', options: [], mandatory: true, severity: 'critical' }
    let phase = 'open'
    const plans = []
    host.runPlan = (args) => {
      if (args[0] === 'answer') {
        phase = args.includes('q2') ? 'clear' : 'follow'
        return { code: 0, stderr: '' }
      }
      if (phase === 'clear') {
        return { code: 0, stderr: '', status: { ...status(), approved: false, sessionStatus: 'awaiting_clarification', activeFolder: '/proj', questions: [], answers: [{ questionId: 'q2', value: 'local' }] } }
      }
      return { code: 0, stderr: '', status: { ...status(), approved: false, sessionStatus: 'awaiting_clarification', activeFolder: '/proj', questions: phase === 'open' ? [question] : [follow], answers: phase === 'open' ? [] : [{ questionId: 'q1', value: '/login' }] } }
    }
    host.runPlanLive = (args) => {
      plans.push(args)
      return Promise.resolve({ code: 0, stderr: '' })
    }
    view.render()
    webview.handler({ command: 'answer', question: 'q1', value: '/login' })
    assert.equal(plans.length, 0)
    assert.match(webview.htmlText, /Which store\?/)
    webview.handler({ command: 'answer', question: 'q2', value: 'local' })
    assert.match(webview.htmlText, /Checking the answer/)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(plans.length, 1)
    assert.ok(plans[0].includes('--continue'))
  })

  it('opens the spec from View Plan and builds by approving first', () => {
    const { view, webview, host } = panel()
    const commands = []
    host.runPlan = (args) => {
      commands.push(args[0])
      const approved = commands.includes('approve')
      return {
        code: 0,
        stderr: '',
        status: {
          ...status(),
          approved,
          ok: true,
          sessionStatus: approved ? 'approved' : 'awaiting_approval',
          planningFolder: '/proj',
          approvedFolder: approved ? '/proj' : null
        }
      }
    }
    host.runGenerate = () => commands.push('generate')
    view.render()
    webview.handler({ command: 'view-plan' })
    webview.handler({ command: 'build' })
    assert.deepEqual(host.opened.at(-1), ['docs/PROJECT_SPEC.md', 1])
    assert.deepEqual(commands, ['status', 'status', 'approve', 'status', 'generate'])
  })
})
