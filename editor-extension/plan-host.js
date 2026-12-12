const { renderPlan } = require('./plan-view')

const STAGES = [
  ['figma', 'Figma'],
  ['annotations', 'Annotations'],
  ['api', 'APIs'],
  ['requirements', 'Requirements'],
  ['gaps', 'Gaps'],
  ['research', 'Research'],
  ['architecture', 'Architecture'],
  ['documents', 'Documents'],
  ['tasks', 'Tasks'],
  ['validation', 'Validation']
]

function createPlanPanel(host) {
  return new PlanPanel(host)
}

class PlanPanel {
  constructor(host) {
    this.host = host
    this.selected = 'PROJECT_SPEC.md'
    this.openQuestion = ''
    this.inventoryOpen = false
    this.constraintOpen = false
    this.assumptionsOpen = false
    this.running = false
    this.checking = false
    this.stages = null
    this.activity = null
    this.status = null
    this.error = ''
    this.runId = 0
  }

  resolveWebviewView(webviewView) {
    this.view = webviewView
    webviewView.webview.options = { enableScripts: true }
    webviewView.webview.onDidReceiveMessage((message) => this.onMessage(message))
    this.render()
  }

  onMessage(message) {
    if (!message?.command) return
    if (message.identity && message.identity !== this.identity()) return
    if (message.command === 'select-folder') {
      void this.host.chooseProjectFolder()
      return
    }
    if (message.command === 'toggle-inventory') {
      this.inventoryOpen = !this.inventoryOpen
      this.render()
      return
    }
    if (message.command === 'toggle-constraint') {
      this.constraintOpen = !this.constraintOpen
      this.render()
      return
    }
    if (message.command === 'restore-view') return
    if (message.command === 'open-question') {
      this.openQuestion = typeof message.question === 'string' ? message.question : ''
      this.render()
      return
    }
    if (message.command === 'view-plan') {
      this.selected = 'PROJECT_SPEC.md'
      this.host.openDoc('docs/PROJECT_SPEC.md', 1)
      this.render()
      return
    }
    if (message.command === 'open-doc') {
      const next = typeof message.file === 'string' && message.file.startsWith('docs/') ? message.file.slice('docs/'.length) : this.selected
      const changed = next !== this.selected
      this.selected = next
      this.host.openDoc(message.file, Number(message.line) || 0)
      if (changed) this.render()
      return
    }
    const folder = this.host.workspaceFolder()
    if (!folder) return
    if (message.command === 'scaffold') return this.host.runScaffold()
    if (message.command === 'generate') return this.host.runGenerate()
    if (message.command === 'undo-plan') {
      const blueprint = this.host.blueprintDir()
      if (!blueprint) {
        this.host.undoPlan(folder)
        this.render()
        return
      }
      return this.finish(this.host.runPlan(['undo', '--blueprint', blueprint, '--target', folder]), 'The plan could not be removed.')
    }
    const blueprint = this.host.blueprintDir()
    if (!blueprint) return
    const args = ['--blueprint', blueprint, '--target', folder]
    if (message.command === 'update') return this.finish(this.host.runPlan(['update', ...args, ...this.host.updateArgs(message)]), 'The plan could not be updated.')
    if (message.command === 'constraint') {
      const value = String(message.value || '').trim()
      if (!value) return
      const result = this.host.runPlan(['update', ...args, '--kind', 'assumption', '--value', value])
      if (result.code === 0) this.constraintOpen = false
      return this.finish(result, 'The plan could not be updated.')
    }
    if (message.command === 'answer') {
      const before = this.status
      const answerArgs = ['answer', ...args, '--question', String(message.question || '')]
      if (message.notDecided) answerArgs.push('--not-decided')
      else answerArgs.push('--value', String(message.value || ''))
      const saved = this.host.runPlan(answerArgs)
      if (saved.code !== 0) return this.finish(saved, 'The answer could not be saved.')
      if (message.notDecided) this.openQuestion = ''
      this.render()
      if (this.shouldContinue(before)) return this.runAgent({ command: 'continue' }, args, folder)
      return
    }
    if (message.command === 'build') return this.build(args, folder)
    if (message.command === 'accept-decision') {
      return this.finish(this.host.runPlan([
        'accept-decision',
        ...args,
        '--topic',
        String(message.topic || ''),
        '--value',
        String(message.value || ''),
        '--sources',
        String(message.sources || '')
      ]), 'The decision could not be saved.')
    }
    if (message.command === 'approve') {
      if (!this.host.planWritten(folder)) {
        this.host.vscode.window.showErrorMessage('Plan with the agent before approving the plan.')
        this.render()
        return
      }
      return this.finish(this.host.runPlan(['approve', ...args]), 'The plan could not be approved.')
    }
    if (message.command === 'plan' || message.command === 'continue' || message.command === 'continue-pass' || message.command === 'retry' || message.command === 'replan') {
      void this.runAgent(message, args, folder)
    }
  }

  finish(result, fallback) {
    if (result.code !== 0) this.host.vscode.window.showErrorMessage(result.stderr.trim() || fallback)
    this.render()
  }

  sameFolder(left, right) {
    if (!left || !right) return false
    return this.host.path.resolve(left) === this.host.path.resolve(right)
  }

  shouldContinue(before) {
    if (before?.sessionStatus !== 'awaiting_clarification') return false
    if (this.hasOpenQuestion()) return false
    const after = this.status?.sessionStatus
    return after !== 'approved' && after !== 'awaiting_approval' && after !== 'failed'
  }

  hasOpenQuestion() {
    const status = this.status
    if (!status || status.sessionStatus !== 'awaiting_clarification') return false
    const answered = new Set((status.answers || []).map((answer) => answer.questionId))
    return (status.questions || []).some((question) => !answered.has(question.id))
  }

  build(args, folder) {
    if (this.running || this.status?.canBuild === false) {
      this.host.vscode.window.showErrorMessage('Finish a valid plan for this folder before building.')
      return
    }
    const approvedHere = this.status?.approved && this.sameFolder(folder, this.status.approvedFolder)
    if (!approvedHere) {
      if (!this.host.planWritten(folder)) {
        this.host.vscode.window.showErrorMessage('Plan with the agent before approving the plan.')
        this.render()
        return
      }
      const result = this.host.runPlan(['approve', ...args])
      if (result.code !== 0) return this.finish(result, 'The plan could not be approved.')
      this.render()
    }
    this.host.runGenerate()
  }

  async runAgent(message, args, folder) {
    const identity = this.identity()
    if (message.command === 'continue-pass' && (this.status?.sourceKind !== 'api' || !this.status?.canContinuePass)) return
    if (this.status?.generating || this.host.isGenerating?.()) return
    if (this.running) {
      if (message.command !== 'replan' || this.restarting) return
      this.restarting = true
      this.abort?.abort()
      await this.pendingRun
      this.restarting = false
      if (identity !== this.identity()) return
    }
    if (message.command === 'continue' && message.question) {
      const before = this.status
      const saved = this.host.runPlan(['answer', ...args, '--question', String(message.question), '--value', String(message.value || '')])
      if (saved.code !== 0) return this.finish(saved, 'The answer could not be saved.')
      this.render()
      if (this.hasOpenQuestion() || !this.shouldContinue(before)) return
    }
    const flag = message.command === 'continue-pass' ? '--new-pass' : message.command === 'continue' ? '--continue' : message.command === 'retry' ? '--retry' : message.command === 'replan' ? '--replan' : ''
    const planArgs = ['plan', ...args]
    if (flag) planArgs.push(flag)
    this.running = true
    this.checking = message.command === 'continue'
    if (message.command !== 'continue' || !Array.isArray(this.stages)) {
      this.stages = STAGES.filter(([id]) => this.status?.sourceKind !== 'api' || !['figma', 'annotations'].includes(id)).map(([id, label]) => ({ id, label, state: 'waiting', detail: '' }))
    }
    this.activity = this.stages
    this.error = ''
    const runId = ++this.runId
    const abort = new AbortController()
    this.abort = abort
    this.render()
    try {
      this.pendingRun = this.host.runPlanLive(planArgs, (line) => {
        if (this.runId === runId && identity === this.identity() && !abort.signal.aborted) this.onPlanLine(line)
      }, { signal: abort.signal })
      const result = await this.pendingRun
      if (this.runId !== runId || identity !== this.identity() || abort.signal.aborted) return
      if (result.code !== 0) {
        this.error = String(result.stderr || '').trim()
        this.host.vscode.window.showErrorMessage(this.error || 'The plan could not be written.')
      }
    } catch (error) {
      if (this.runId === runId && identity === this.identity() && !abort.signal.aborted) {
        this.error = error.message || 'The plan could not be written.'
        this.host.vscode.window.showErrorMessage(this.error)
      }
    } finally {
      if (this.runId === runId && identity === this.identity()) {
        this.running = false
        this.checking = false
        this.activity = null
        this.stages = null
        this.abort = null
        this.render()
      }
    }
  }

  identity() {
    return JSON.stringify([this.host.workspaceFolder(), this.host.blueprintDir()])
  }

  dispose() {
    this.runId += 1
    this.abort?.abort()
  }

  onPlanLine(line) {
    let event
    try {
      event = JSON.parse(line)
    } catch {
      return
    }
    if (event.event !== 'stage' || !Array.isArray(this.stages)) {
      if (event && event.sessionStatus) this.status = event
      if (event.event === 'done' && (event.status === 'failed' || event.status === 'needs_revision')) {
        this.error = event.message || 'The plan failed.'
        this.stages = (this.stages || []).map((stage) => stage.state === 'active' ? { ...stage, state: 'failed', detail: this.error } : stage)
        this.activity = this.stages
      }
      if (event.event === 'questions') this.checking = false
      if (event.event === 'questions' || event.event === 'done' || event.sessionStatus) this.render()
      return
    }
    const failed = event.status === 'failed' || event.status === 'needs_revision'
    if (!this.stages.some((stage) => stage.id === event.stage)) return
    if (event.state) {
      this.stages = this.stages.map((stage) => stage.id === event.stage ? { ...stage, state: event.state, detail: event.detail || '' } : stage)
      this.activity = this.stages
      this.render()
      return
    }
    this.stages = this.stages.map((stage) => {
      if (stage.id === event.stage) {
        return { ...stage, state: failed ? 'failed' : 'active', detail: event.detail || '' }
      }
      return stage
    })
    this.activity = this.stages
    this.render()
  }

  render() {
    if (!this.view) return
    const identity = this.identity()
    if (identity !== this.identityKey) {
      this.dispose()
      this.identityKey = identity
      this.running = false
      this.checking = false
      this.status = null
      this.stages = null
      this.activity = null
      this.error = ''
      this.openQuestion = ''
      this.constraintOpen = false
      this.inventoryOpen = false
      this.selected = 'PROJECT_SPEC.md'
    }
    const folder = this.host.workspaceFolder()
    const blueprint = folder ? this.host.blueprintDir() : null
    if (folder && blueprint && !this.host.fs.existsSync(this.host.path.join(folder, 'context', this.host.fs.existsSync(this.host.path.join(blueprint, 'source', 'api-input.json')) ? 'api.md' : 'figma.md'))) {
      this.host.runPlan(['context', '--blueprint', blueprint, '--target', folder])
    }
    let error = this.error
    if (!folder || !blueprint) this.status = null
    else if (!this.running) {
      const result = this.host.runPlan(['status', '--blueprint', blueprint, '--target', folder])
      if (result.status) {
        this.status = result.status
        const failedDetail = this.status.stages?.find((stage) => stage.state === 'failed')?.detail || ''
        if (error === failedDetail) error = ''
      } else {
        this.status = null
        error = result.stderr.trim() || error || 'Open this project from the Figma app.'
      }
    }
    const docs = folder ? this.host.docFiles(folder) : []
    const selected = docs.includes(this.selected) ? this.selected : (docs[0] || 'PROJECT_SPEC.md')
    this.selected = selected
    const html = renderPlan({
      hasFolder: Boolean(folder),
      identity,
      folder,
      status: this.status,
      running: this.running,
      planned: folder ? this.host.planWritten(folder) : false,
      stages: this.running ? this.stages : null,
      activity: this.activity,
      checking: this.checking,
      planTitle: folder ? this.host.path.basename(folder) : '',
      error,
      selected,
      openQuestion: this.openQuestion,
      inventoryOpen: this.inventoryOpen,
      constraintOpen: this.constraintOpen,
      assumptionsOpen: this.assumptionsOpen,
      context: folder ? contextFiles(folder, this.host) : [],
      docFiles: docs,
      outline: folder ? outlineOf(folder, selected, this.host) : [],
      emptyBuild: folder ? emptyBuild(folder, this.host) : false,
      codebaseSummary: this.status?.codebaseSummary || ''
    })
    if (html === this.lastHtml) return
    this.lastHtml = html
    this.view.webview.html = html
  }
}

function contextFiles(folder, host) {
  const names = [
    ['figma.md', 'Figma'],
    ['annotations.md', 'Annotations'],
    ['api.md', 'API'],
    ['business-rules.md', 'Rules'],
    ['documents.md', 'Documents']
  ]
  return names
    .filter(([name]) => host.fs.existsSync(host.path.join(folder, 'context', name)))
    .map(([name, label]) => ({ file: `context/${name}`, label }))
}

function outlineOf(folder, relative, host) {
  const file = host.path.join(folder, 'docs', relative)
  if (!relative || relative.split(/[\\/]/).includes('..') || !host.fs.existsSync(file)) return []
  return host.fs.readFileSync(file, 'utf8').split('\n').flatMap((line, index) => {
    const match = /^(#{1,3})\s+(.+)$/.exec(line)
    return match ? [{ level: match[1].length, text: match[2].trim(), line: index + 1 }] : []
  })
}

function emptyBuild(folder, host) {
  try {
    return JSON.parse(host.fs.readFileSync(host.path.join(folder, 'generation-state.json'), 'utf8')).emptyBuild === true
  } catch {
    return false
  }
}

module.exports = { createPlanPanel }
