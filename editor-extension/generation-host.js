const { spawn } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')
const { applyGenerationEvent, emptyView, renderGeneration } = require('./generation-view')
const { executeTool, resetTools } = require('./tools')

const VIEW_ID = 'figmaGeneration.generate'
const TRACE_STATE_KEY = 'figmaGeneration.toolTrace'
const MAX_SAVED_TRACES = 300
const MAX_TRACE_IDENTITIES = 8

function createGenerationPanel(host) {
  return new GenerationPanel(host)
}

class GenerationPanel {
  constructor(host) {
    this.host = host
    this.context = host.context
    this.state = emptyView()
    this.child = null
    this.pendingTools = new Map()
    this.stopping = false
    this.runId = 0
  }

  resolveWebviewView(webviewView) {
    this.view = webviewView
    webviewView.webview.options = { enableScripts: true }
    webviewView.webview.onDidReceiveMessage((message) => this.onMessage(message))
    webviewView.onDidDispose?.(() => this.dispose())
    this.workspaceListener = this.host.vscode.workspace?.onDidChangeWorkspaceFolders?.(() => {
      if (this.child && !sameFolder(this.folder, this.host.workspaceFolder())) this.stop()
      if (!this.child) { this.restore(); this.render() }
    })
    this.restore()
    this.render()
  }

  restore() {
    const folder = this.host.workspaceFolder()
    this.state = emptyView()
    if (!folder) return
    try {
      const marker = JSON.parse(fs.readFileSync(path.join(folder, '.figma-plan.json'), 'utf8'))
      this.state.sourceKind = marker.sourceKind === 'api' ? 'api' : undefined
      this.state.identity = this.identityFor(folder, marker.artifactId || 'legacy')
      this.state.artifactId = marker.artifactId || ''
      this.restoreTraces(this.state.identity)
      const saved = JSON.parse(fs.readFileSync(path.join(folder, 'generation-state.json'), 'utf8'))
      if (!saved.agentTodos || typeof saved.agentTodos !== 'object' || Array.isArray(saved.agentTodos)) return
      if (saved.agentBudgetArtifactId && saved.agentBudgetArtifactId !== (marker.artifactId || 'legacy')) {
        this.state.mode = 'blocked'
        this.state.label = 'Approved plan changed'
        this.state.restartRequired = true
        this.state = applyGenerationEvent(this.state, { kind: 'feed', tone: 'note', line: 'Saved generation belongs to another approved artifact. Restart generation to use this plan; existing files are preserved.' })
        return
      }
      const tasks = Object.entries(saved.agentTodos).filter(([id, todo]) => saved.agentGenerationPolicy !== 'sequential-final' || !id.startsWith('goal:') && todo?.role !== 'goal')
      this.state = applyGenerationEvent(this.state, { kind: 'tasks', artifactId: marker.artifactId, generationPolicy: saved.agentGenerationPolicy, tasks: tasks.map(([id, todo]) => ({ id, title: typeof todo?.title === 'string' ? todo.title : id, ...(typeof todo?.behaviorId === 'string' ? { behaviorId: todo.behaviorId } : {}), ...(todo?.role === 'goal' || todo?.role === 'file' ? { role: todo.role } : {}) })) })
      for (const [id, todo] of tasks) {
        if (!todo || typeof todo !== 'object') continue
        this.state = applyGenerationEvent(this.state, { kind: 'task', id, stage: todo.stage, line: saved.blocked?.taskId === id ? saved.blocked.reason : '' })
        for (const check of Array.isArray(todo.checks) ? todo.checks : []) this.state = applyGenerationEvent(this.state, { kind: 'feed', taskId: id, tone: 'check', line: `${check.check}: ${check.detail}` })
      }
      if (saved.agentValidation && typeof saved.agentValidation === 'object') this.state = applyGenerationEvent(this.state, { kind: 'validation', validation: saved.agentValidation })
      this.state.mode = saved.blocked ? 'blocked' : 'stopped'
      this.state.label = saved.blocked ? 'Blocked' : 'Saved progress'
      if (this.state.sourceKind === 'api' && saved.agentMatched === true && !saved.blocked) this.state = applyGenerationEvent(this.state, { kind: 'status', mode: 'verified', label: 'Verified' })
      this.state.budgetExhausted = saved.agentBudgetExhausted === true || /time budget exhausted|(?:run|phase) deadline expired/i.test(saved.blocked?.reason || '')
      this.state.restartRequired = !!saved.blocked && saved.agentTaskProgress?.taskId === saved.blocked.taskId && saved.agentTaskProgress?.stopReason === 'nonprogress'
      if (saved.blocked?.reason) this.state = applyGenerationEvent(this.state, { kind: 'feed', tone: 'note', line: saved.blocked.reason })
    } catch (error) {
      if (error.code !== 'ENOENT') {
        this.state.mode = 'blocked'
        this.state.label = 'Saved progress could not be read'
      }
    }
  }

  onMessage(message) {
    if (!message || !message.command) return
    if (message.runId !== undefined && message.runId !== this.runId) return
    if (message.command === 'restart' && !this.state.budgetExhausted && !this.state.restartRequired) return
    if (message.command === 'generate' || message.command === 'retry' || message.command === 'continue' || message.command === 'restart') return this.start(message.command === 'restart')
    if (message.command === 'stop') return this.stop()
    if (message.command === 'answer') return this.answer(String(message.text || ''))
    if (message.command === 'select-task') {
      this.state.selected = String(message.task || '')
      this.render()
      return
    }
    if (message.command === 'open-file') return this.host.openFile(message.file)
    if (message.command === 'open-app') return this.host.openApp()
    if (message.command === 'open-spec' && this.state.sourceKind === 'api') return this.host.openFile('docs/PROJECT_SPEC.md')
    if (message.command === 'review-plan') return this.host.openFile('docs/planning/implementation-plan.md')
  }

  start(restart = false) {
    if (this.child) return
    if (!restart && (this.state.budgetExhausted || this.state.restartRequired)) return
    if (this.pendingTools.size) {
      this.state = applyGenerationEvent(this.state, { kind: 'status', mode: 'blocked', label: 'Waiting for cancelled tools to finish' })
      this.render()
      return
    }
    const folder = this.host.workspaceFolder()
    const blueprint = this.host.blueprintDir()
    if (!folder || !blueprint) {
      this.host.vscode.window.showErrorMessage('Open this project from the Figma app first.')
      return
    }
    const current = this.host.runPlan(['status', '--blueprint', blueprint, '--target', folder])
    const approvedHere = current?.status?.canBuild !== false && current?.status?.approved && sameFolder(folder, current.status.approvedFolder) && this.host.planWritten(folder)
    if (!approvedHere) {
      const waiting = sameFolder(folder, current?.status?.planningFolder) && this.host.planWritten(folder)
      this.host.vscode.window.showErrorMessage(waiting ? 'Approve the plan before generating.' : 'Plan this folder before generating.')
      return
    }
    const runId = (this.runId ?? 0) + 1
    this.folder = folder
    this.blueprint = current.status.workspaceBlueprint || blueprint
    this.runId = runId
    this.stopping = false
    if (this.child) this.child.stop()
    resetTools()
    const identity = this.identityFor(folder, current.status.artifactId || 'legacy')
    const retained = this.state.identity === identity ? { trace: this.state.trace, validation: this.state.validation } : {}
    this.state = { ...emptyView(), ...retained, identity, artifactId: current.status.artifactId || this.state.artifactId || '', sourceKind: current.status.sourceKind === 'api' ? 'api' : undefined }
    this.state.mode = 'running'
    this.state.label = 'Creating project'
    this.render()
    void this.host.vscode.commands.executeCommand(`${VIEW_ID}.focus`)
    this.child = (this.host.spawnRun || spawnRun)(this.blueprint, folder, (line) => {
      if (this.runId !== runId) return
      this.onLine(line)
    }, (code, stderr) => {
      if (this.runId !== runId) return
      this.onClose(code, stderr)
    }, restart)
  }

  onLine(line) {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (message.type === 'event') {
      if (message.event?.target && !sameFolder(message.event.target, this.folder)) return
      if (message.event?.blueprint && !sameFolder(message.event.blueprint, this.blueprint)) return
      if (message.event?.kind === 'trace') this.recordTrace(message.event)
      else this.state = applyGenerationEvent(this.state, message.event)
      this.render()
      return
    }
    if (message.type === 'cancel-tools') { this.stop(); return }
    if (message.type === 'tool' && this.child) {
      const child = this.child
      const runId = this.runId
      const cleanup = message.name === 'browser' && message.input?.action === 'stop'
      const trace = (stage) => {
        if (this.runId !== runId) return
        this.recordTrace({ kind: 'trace', tone: 'tool', id: message.id, line: `Tool ${/^\d+$/.test(String(message.id)) ? message.id : 'unknown'}: ${stage}` })
      }
      trace('extension received request')
      if (!cleanup && (this.stopping || !sameFolder(this.folder, this.host.workspaceFolder()))) {
        trace('request rejected: stopped or workspace changed')
        void child.result(message.id, false, 'Tool request rejected because generation stopped or the workspace changed.', 'rejected')
        this.render()
        return
      }
      const controller = new AbortController()
      const key = `${this.runId}:${message.id}`
      if (this.pendingTools.has(key)) { trace('duplicate request ignored'); this.render(); return }
      this.pendingTools.set(key, controller)
      const started = Date.now()
      trace('execution started')
      const forward = async (ok, text, code, changed) => {
        if (this.child !== child || this.stopping && !cleanup || this.runId !== runId) { trace('late result ignored: child replaced or stopped'); return }
        trace(`result write started (${text.length} characters)`)
        const sent = await child.result(message.id, ok, text, code, changed)
        trace(sent === false ? 'result write failed: child input closed' : 'result write completed')
      }
      void executeTool(this.host.vscode, this.folder, this.blueprint, message, controller.signal).then(async (result) => {
        trace(`execution completed: ${result.code || (result.ok ? 'ok' : 'failed')} after ${Date.now() - started}ms`)
        await forward(result.ok === true, result.text || '', result.code || '', result.changed)
      }).catch((error) => {
        trace('execution or result write failed')
        return forward(false, error.message, 'crash').catch(() => trace('error result write failed'))
      }).finally(() => { this.pendingTools.delete(key); this.render() })
      this.render()
    }
  }

  stop() {
    this.stopping = true
    if (this.child && this.state.mode === 'running') {
      this.state = applyGenerationEvent(this.state, { kind: 'status', mode: 'running', label: 'Stopping generation' })
      this.render()
    }
    for (const controller of this.pendingTools.values()) controller.abort()
    resetTools()
    this.child?.cancel()
  }

  dispose() {
    this.stop()
    this.workspaceListener?.dispose()
    this.child?.stop()
    this.runId = (this.runId ?? 0) + 1
  }

  answer(text) {
    this.child?.answer(text)
  }

  onClose(code, stderr) {
    for (const controller of this.pendingTools.values()) controller.abort()
    resetTools()
    this.child = null
    const detail = String(stderr || '').trim()
    if (code !== 0 && detail && !this.state.feed.some((entry) => entry.line.includes(detail))) this.state = applyGenerationEvent(this.state, { kind: 'feed', tone: 'note', line: detail })
    if (this.stopping && (this.state.mode === 'running' || this.state.mode === 'needs_you')) this.state = applyGenerationEvent(this.state, { kind: 'status', mode: 'stopped', label: 'Stopped' })
    if (code === 2) {
      this.state = applyGenerationEvent(this.state, { kind: 'status', mode: 'stuck', label: 'Stuck' })
      this.render()
      return
    }
    if (this.state.mode === 'running' || this.state.mode === 'needs_you') {
      this.state = applyGenerationEvent(this.state, { kind: 'status', mode: 'blocked', label: code === 0 ? 'Verification evidence missing' : 'Blocked' })
      const detail = String(stderr || '').trim()
      if (detail) {
        this.state = applyGenerationEvent(this.state, { kind: 'feed', tone: 'note', line: detail })
        this.host.vscode.window.showErrorMessage(detail)
      }
    }
    this.render()
  }

  render() {
    if (!this.view) return
    this.view.webview.html = renderGeneration({ ...this.state, runId: this.runId })
  }

  identityFor(folder, fallback = 'legacy') {
    let artifactId = fallback
    try { artifactId = JSON.parse(fs.readFileSync(path.join(folder, '.figma-plan.json'), 'utf8')).artifactId || fallback } catch {}
    return `${path.resolve(folder)}:${artifactId}`
  }

  restoreTraces(identity) {
    const all = this.context?.workspaceState?.get(TRACE_STATE_KEY) || {}
    const saved = Array.isArray(all[identity]) ? all[identity].slice(-MAX_SAVED_TRACES) : []
    for (const entry of saved) {
      if (!entry || typeof entry !== 'object' || typeof entry.line !== 'string') continue
      this.state = applyGenerationEvent(this.state, { kind: 'trace', tone: 'tool', id: String(entry.id || '').slice(0, 120), line: entry.line.slice(0, 1600) })
    }
  }

  recordTrace(event) {
    const id = String(event.id || '').slice(0, 120)
    const line = String(event.line || '').slice(0, 1600)
    this.state = applyGenerationEvent(this.state, { kind: 'trace', tone: 'tool', id, line })
    if (!this.context?.workspaceState) return
    const identity = this.state.identity || this.identityFor(this.folder || this.host.workspaceFolder() || '.', this.state.artifactId || 'legacy')
    const all = { ...(this.context.workspaceState.get(TRACE_STATE_KEY) || {}) }
    all[identity] = this.state.trace.slice(-MAX_SAVED_TRACES).map((entry) => ({ id: entry.id, line: entry.line }))
    const identities = Object.keys(all)
    for (const stale of identities.slice(0, Math.max(0, identities.length - MAX_TRACE_IDENTITIES))) delete all[stale]
    void this.context.workspaceState.update(TRACE_STATE_KEY, all)
  }
}

function sameFolder(left, right) {
  if (!left || !right) return false
  return path.resolve(left) === path.resolve(right)
}

function spawnRun(blueprint, folder, onLine, onClose, restart = false) {
  const repo = path.resolve(__dirname, '..')
  const child = spawn('node', [
    '--experimental-strip-types',
    '--import',
    path.join(repo, 'test-register.mjs'),
    path.join(repo, 'src', 'main', 'generation', 'cli.ts'),
    'run',
    '--blueprint',
    blueprint,
    '--target',
    folder,
    ...(restart ? ['--restart', 'true'] : [])
  ], { cwd: repo, env: { ...process.env, NODE_NO_WARNINGS: '1' } })
  let buffer = ''
  let stderr = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdin.on('error', () => {})
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString()
    let breakAt = buffer.indexOf('\n')
    while (breakAt >= 0) {
      const line = buffer.slice(0, breakAt).trim()
      buffer = buffer.slice(breakAt + 1)
      if (line) onLine(line)
      breakAt = buffer.indexOf('\n')
    }
  })
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString()
  })
  child.on('error', (error) => onClose(1, error.message))
  child.on('close', (code) => onClose(code ?? 1, stderr))
  return {
    result(id, ok, text, code, changed) {
      if (child.exitCode !== null || child.stdin.destroyed || child.stdin.writableEnded) return Promise.resolve(false)
      return new Promise((resolve) => child.stdin.write(`${JSON.stringify({ type: 'result', id, ok, text, ...(code ? { code } : {}), ...(typeof changed === 'boolean' ? { changed } : {}) })}\n`, (error) => resolve(!error)))
    },
    cancel() {
      if (child.exitCode !== null || child.stdin.destroyed) return
      child.stdin.write(`${JSON.stringify({ type: 'cancel' })}\n`)
    },
    answer(text) {
      if (child.exitCode !== null || child.stdin.destroyed) return
      child.stdin.write(`${JSON.stringify({ type: 'answer', text })}\n`)
    },
    stop() {
      child.kill()
    }
  }
}

module.exports = { createGenerationPanel }
