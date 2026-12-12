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
  it('offers Skip for mandatory API questions without relaxing mandatory UI questions', () => {
    const questionStatus = { ...status(), approved: false, sourceKind: 'api', mode: 'questions', sessionStatus: 'waiting_for_answers', questions: [{ id: 'database', prompt: 'Which database?', mandatory: true, type: 'text', options: [] }] }
    const state = { hasFolder: true, folder: '/proj', status: questionStatus, planned: false, running: false }
    assert.match(renderPlan(state), /id="not-decided">Skip<\/button>/)
    assert.match(renderPlan(state), /Which database\?/)
    assert.match(renderPlan(state), /notDecided: true/)
    assert.doesNotMatch(renderPlan({ ...state, status: { ...questionStatus, sourceKind: 'ui' } }), /id="not-decided"/)
  })
  it('renders the real planner event sequence while the model response is deferred', async () => {
    const { runPlanning } = await import('../src/shared/generation/orchestrator.ts')
    const { loginGenerationInput } = await import('../src/shared/generation/login-fixture.ts')
    const { buildPlanStatus } = await import('../src/shared/generation/panel.ts')
    const { compilePlanModel } = await import('../src/shared/generation/model.ts')
    const { view, host, webview } = panel()
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    host.planWritten = () => false
    host.docFiles = () => []
    let returned
    host.runPlan = () => ({ code: 0, stderr: '', status: returned || { ...status(), approved: false, approvedFolder: null, sessionStatus: 'initializing' } })
    let release
    const deferred = new Promise((resolve) => { release = resolve })
    host.runPlanLive = async (_args, onLine) => {
      const result = await runPlanning({
        input, session: null, action: 'continue',
        onEvent: (event) => onLine(JSON.stringify(event)),
        completeAgent: async () => { await deferred; return { content: '', toolCalls: [], failed: true, message: 'Vertex AI request failed: fetch failed' } }
      })
      returned = buildPlanStatus(input, compilePlanModel(input), { ok: true, message: 'The plan is ready to approve.' }, result.session, [], [], false)
      return { code: result.code, stderr: result.message }
    }
    const running = view.runAgent({ command: 'plan' }, [], '/proj')
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(view.stages.find((stage) => stage.id === 'requirements').state, 'done')
    assert.equal(view.stages.find((stage) => stage.id === 'research').state, 'active')
    assert.match(webview.htmlText, /Research · Working/)
    assert.doesNotMatch(webview.htmlText, /Requirements · Working|ready to approve/)
    release()
    await running
    assert.match(webview.htmlText, /Vertex AI request failed: fetch failed/)
    assert.doesNotMatch(webview.htmlText, /ready to approve|data-action="build"/)
  })

  it('keeps Requirements complete during Research and never completes stages for an unknown event', async () => {
    const { view, host, webview } = panel()
    let finish
    host.runPlanLive = () => new Promise((resolve) => { finish = resolve })
    const running = view.runAgent({ command: 'plan' }, [], '/proj')
    view.onPlanLine(JSON.stringify({ event: 'stage', stage: 'requirements', status: 'analyzing_sources', state: 'done', detail: '2 documents' }))
    view.onPlanLine(JSON.stringify({ event: 'stage', stage: 'research', status: 'planning_architecture', state: 'active', detail: 'Reading requirements.md · offset 12000' }))
    assert.equal(view.stages.find((stage) => stage.id === 'requirements').state, 'done')
    assert.match(webview.htmlText, /Research · Working|Reading requirements.md/)
    const before = JSON.stringify(view.stages)
    view.onPlanLine(JSON.stringify({ event: 'stage', stage: 'unknown', detail: 'Unknown stage' }))
    assert.equal(JSON.stringify(view.stages), before)
    view.onPlanLine(JSON.stringify({ event: 'done', status: 'failed', message: 'Vertex AI request failed: fetch failed' }))
    assert.equal(view.stages.find((stage) => stage.id === 'research').state, 'failed')
    assert.match(webview.htmlText, /Vertex AI request failed: fetch failed/)
    assert.doesNotMatch(webview.htmlText, /ready to approve/)
    finish({ code: 1, stderr: 'Vertex AI request failed: fetch failed' })
    await running
  })

  it('does not show old activity in an unplanned folder or Build for stale files', () => {
    const base = { hasFolder: true, folder: '/proj', running: false, planned: false, activity: [{ id: 'old', label: 'Previous project work', state: 'done' }] }
    const unplanned = renderPlan({ ...base, status: { ...status(), target: '/proj', mode: 'briefing', canPlan: true } })
    assert.match(unplanned, /data-action="plan"/)
    assert.doesNotMatch(unplanned, /Previous project work|Created Plan|data-action="build"/)
    const stale = renderPlan({ ...base, planned: true, status: { ...status(), target: '/proj', mode: 'stale', stale: true, canBuild: false } })
    assert.match(stale, /data-action="replan"/)
    assert.doesNotMatch(stale, /data-action="build"/)
  })

  it('renders API language and dependent backend choices without frontend inventory', () => {
    const apiStatus = { ...status(), sourceKind: 'api', language: 'nodejs', framework: 'express', target: '/proj', mode: 'briefing', canPlan: true, backendFrameworks: [
      { language: 'nodejs', value: 'express', label: 'Express' },
      { language: 'nodejs', value: 'nestjs', label: 'NestJS' },
      { language: 'python', value: 'fastapi', label: 'FastAPI' }
    ] }
    const state = { hasFolder: true, folder: '/proj', running: false, planned: false, activity: [], status: apiStatus }
    const html = renderPlan(state)
    assert.match(html, /API Plan/)
    assert.match(html, /id="backend-language"/)
    assert.match(html, /value="express"/)
    assert.match(html, /value="nestjs"/)
    assert.doesNotMatch(html, /value="fastapi"|value="react"|2 screens/)
    assert.match(html, /data-action="plan"/)
    const unselected = renderPlan({ ...state, status: { ...apiStatus, language: '', framework: '', canPlan: false } })
    assert.match(unselected, /id="framework" disabled/)
    assert.match(unselected, /data-action="plan" disabled/)
  })

  it('offers explicit bounded-pass Continue and source-part progress only for exhausted API planning', async () => {
    const failed = { ...status(), sourceKind: 'api', mode: 'failed', approved: false, canRetry: false, canContinuePass: true, message: 'Turn allowance exhausted.', contextProgress: { total: 8, completed: 2, synthesis: 0, review: 0 }, planningBudget: { pass: 1, turns: 25, elapsedMs: 1000, lifetimeTurns: 25 }, contextDocuments: [{ file: 'docs/api-context/INDEX.md', label: 'API context parts' }] }
    const html = renderPlan({ hasFolder: true, folder: '/proj', running: false, planned: false, activity: [], status: failed, error: failed.message })
    assert.match(html, /data-action="continue-pass"/)
    assert.match(html, /Research 2\/8/)
    assert.match(html, /data-file="docs\/api-context\/INDEX.md"/)
    assert.equal(html.match(/Turn allowance exhausted\./g)?.length, 1)
    const { view, host } = panel()
    let calls = 0
    host.runPlanLive = async (args) => { calls++; assert.ok(args.includes('--new-pass')); return { code: 0, status: failed, stderr: '' } }
    view.status = { ...failed, canContinuePass: false }
    await view.runAgent({ command: 'continue-pass' }, [], '/proj')
    assert.equal(calls, 0)
    view.status = failed
    await view.runAgent({ command: 'continue-pass' }, [], '/proj')
    assert.equal(calls, 1)
  })

  it('ignores late planning events and old webview commands after switching folders', async () => {
    const { view, host, webview } = panel()
    let onLine
    let finish
    let signal
    host.runPlanLive = (args, callback, options) => {
      onLine = callback
      signal = options.signal
      return new Promise((resolve) => { finish = resolve })
    }
    const running = view.runAgent({ command: 'plan' }, ['--blueprint', '/blue', '--target', '/proj'], '/proj')
    host.workspaceFolder = () => '/other'
    host.planWritten = () => false
    host.runPlan = () => ({ code: 0, stderr: '', status: { ...status(), approved: false, target: '/other', mode: 'briefing', stages: [] } })
    view.render()
    assert.equal(signal.aborted, true)
    onLine(JSON.stringify({ event: 'stage', stage: 'architecture', detail: 'Old model response' }))
    finish({ code: 1, stderr: 'Old failure' })
    await running
    webview.handler({ command: 'open-doc', identity: JSON.stringify(['/proj', '/blue']), file: 'docs/PROJECT_SPEC.md' })
    assert.equal(host.opened.length, 0)
    assert.match(webview.htmlText, /data-action="plan"/)
    assert.doesNotMatch(webview.htmlText, /Old model response|Old failure|data-action="build"/)
    assert.equal(view.running, false)
  })

  it('waits for the cancelled planning process before starting a fresh Replan', async () => {
    const { view, host } = panel()
    const runs = []
    host.runPlanLive = (args, onLine, options) => new Promise((resolve) => {
      runs.push({ args, signal: options.signal, resolve })
    })
    const first = view.runAgent({ command: 'plan' }, [], '/proj')
    const replacement = view.runAgent({ command: 'replan' }, [], '/proj')
    assert.equal(runs.length, 1)
    assert.equal(runs[0].signal.aborted, true)
    runs[0].resolve({ code: 1, stderr: 'Cancelled' })
    await first
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(runs.length, 2)
    assert.equal(runs[1].args.includes('--replan'), true)
    runs[1].resolve({ code: 0, stderr: '' })
    await replacement
    assert.equal(view.activity, null)
    assert.equal(view.running, false)
  })

  it('does not dispatch Build when backend readiness is false', () => {
    const { view, host, webview } = panel()
    let generated = false
    host.runGenerate = () => { generated = true }
    host.runPlan = () => ({ code: 0, stderr: '', status: { ...status(), canBuild: false } })
    view.render()
    webview.handler({ command: 'build' })
    assert.equal(generated, false)
  })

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
        sessionStatus: 'awaiting_approval',
        planningFolder: '/projects/test-02',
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

  it('skips API questions, advances focus and continues only after all decisions are recorded', async () => {
    const { view, webview, host } = panel()
    const questions = ['database', 'authentication'].map((id) => ({ id, prompt: `Which ${id}?`, mandatory: true, type: 'text', options: [] }))
    const answers = []
    let calls = 0
    let plans = 0
    host.runPlan = (args) => {
      if (args[0] === 'answer') {
        assert.ok(args.includes('--not-decided'))
        assert.ok(!args.includes('--value'))
        answers.push({ questionId: args[args.indexOf('--question') + 1], value: 'Deferred by user.', deferred: true })
        calls++
      }
      return { code: 0, stderr: '', status: { ...status(), sourceKind: 'api', approved: false, sessionStatus: 'awaiting_clarification', mode: 'questions', questions, answers } }
    }
    host.runPlanLive = (args) => { assert.ok(args.includes('--continue')); plans++; return Promise.resolve({ code: 0, stderr: '' }) }
    view.openQuestion = 'database'
    view.render()
    await webview.handler({ command: 'answer', question: 'database', notDecided: true })
    assert.match(webview.htmlText, /Which authentication\?/)
    assert.equal(plans, 0)
    await webview.handler({ command: 'answer', question: 'authentication', notDecided: true })
    assert.equal(calls, 2)
    assert.equal(plans, 1)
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
