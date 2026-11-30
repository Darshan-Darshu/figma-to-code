const { spawn } = require('node:child_process')
const path = require('node:path')
const { applyGenerationEvent, emptyView, renderGeneration } = require('./generation-view')
const { executeTool, resetTools } = require('./tools')

const VIEW_ID = 'figmaGeneration.generate'

function createGenerationPanel(host) {
  return new GenerationPanel(host)
}

class GenerationPanel {
  constructor(host) {
    this.host = host
    this.state = emptyView()
    this.child = null
  }

  resolveWebviewView(webviewView) {
    this.view = webviewView
    webviewView.webview.options = { enableScripts: true }
    webviewView.webview.onDidReceiveMessage((message) => this.onMessage(message))
    this.render()
  }

  onMessage(message) {
    if (!message || !message.command) return
    if (message.command === 'generate' || message.command === 'retry' || message.command === 'continue') return this.start()
    if (message.command === 'stop') return this.stop()
    if (message.command === 'answer') return this.answer(String(message.text || ''))
    if (message.command === 'select-task') {
      this.state.selected = String(message.task || '')
      this.render()
      return
    }
    if (message.command === 'open-file') return this.host.openFile(message.file)
    if (message.command === 'open-app') return this.host.openApp()
  }

  start() {
    const folder = this.host.workspaceFolder()
    const blueprint = this.host.blueprintDir()
    if (!folder || !blueprint) {
      this.host.vscode.window.showErrorMessage('Open this project from the Figma app first.')
      return
    }
    const current = this.host.runPlan(['status', '--blueprint', blueprint, '--target', folder])
    const approvedHere = current?.status?.approved && sameFolder(folder, current.status.approvedFolder) && this.host.planWritten(folder)
    if (!approvedHere) {
      const waiting = sameFolder(folder, current?.status?.planningFolder) && this.host.planWritten(folder)
      this.host.vscode.window.showErrorMessage(waiting ? 'Approve the plan before generating.' : 'Plan this folder before generating.')
      return
    }
    const runId = (this.runId ?? 0) + 1
    this.runId = runId
    if (this.child) this.child.stop()
    resetTools()
    this.state = emptyView()
    this.state.mode = 'running'
    this.state.label = 'Creating project'
    this.render()
    void this.host.vscode.commands.executeCommand(`${VIEW_ID}.focus`)
    this.child = spawnRun(blueprint, folder, (line) => {
      if (this.runId !== runId) return
      this.onLine(line)
    }, (code, stderr) => {
      if (this.runId !== runId) return
      this.onClose(code, stderr)
    })
  }

  onLine(line) {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (message.type === 'event') {
      this.state = applyGenerationEvent(this.state, message.event)
      this.render()
      return
    }
    if (message.type === 'tool' && this.child) {
      const child = this.child
      void executeTool(this.host.vscode, this.host.workspaceFolder(), this.host.blueprintDir(), message).then((result) => {
        child.result(message.id, result.ok === true, result.text || '', result.code || '')
      })
    }
  }

  stop() {
    this.child?.cancel()
  }

  answer(text) {
    this.child?.answer(text)
  }

  onClose(code, stderr) {
    this.child = null
    if (code === 2) {
      this.state = applyGenerationEvent(this.state, { kind: 'status', mode: 'stuck', label: 'Stuck' })
      this.render()
      return
    }
    if (this.state.mode === 'running' || this.state.mode === 'needs_you') {
      this.state = applyGenerationEvent(this.state, { kind: 'status', mode: code === 0 ? 'verified' : 'blocked', label: code === 0 ? 'Matched' : 'Blocked' })
      const detail = String(stderr || '').trim()
      if (detail) this.host.vscode.window.showErrorMessage(detail)
    }
    this.render()
  }

  render() {
    if (!this.view) return
    this.view.webview.html = renderGeneration(this.state)
  }
}

function sameFolder(left, right) {
  if (!left || !right) return false
  return path.resolve(left) === path.resolve(right)
}

function spawnRun(blueprint, folder, onLine, onClose) {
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
    folder
  ], { cwd: repo, env: { ...process.env, NODE_NO_WARNINGS: '1' } })
  let buffer = ''
  let stderr = ''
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
    result(id, ok, text, code) {
      if (child.exitCode !== null || child.stdin.destroyed) return
      child.stdin.write(`${JSON.stringify({ type: 'result', id, ok, text, ...(code ? { code } : {}) })}\n`)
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
