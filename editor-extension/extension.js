const { spawn, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const vscode = require('vscode')
const net = require('node:net')
const { createPlanPanel } = require('./plan-host')
const { createGenerationPanel } = require('./generation-host')
const { createBugsPanel } = require('./sidebar-host')
const { inside } = require('./allow')
const { startApp } = require('./browser')

const VIEW_ID = 'figmaGeneration.plan'

function activate(context) {
  const generation = createGenerationPanel({
    vscode,
    context,
    workspaceFolder,
    blueprintDir,
    runPlan,
    planWritten,
    openFile: openProjectFile,
    openApp
  })
  const panel = createPlanPanel({
    chooseProjectFolder,
    workspaceFolder,
    blueprintDir,
    openDoc,
    undoPlan,
    runScaffold,
    runGenerate: () => generation.start(),
    runPlan,
    runPlanLive,
    isGenerating: () => Boolean(generation.child),
    planWritten,
    docFiles,
    updateArgs,
    vscode,
    fs,
    path
  })
  const bugs = createBugsPanel({
    vscode,
    fs,
    workspaceFolder,
    blueprintDir,
    context,
    isPlanning: () => Boolean(panel.running),
    startPlan: () => panel.onMessage({ command: 'plan' }),
    focusPlan: () => { void vscode.commands.executeCommand(`${VIEW_ID}.focus`) }
  })
  applyTheme()
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW_ID, panel, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerWebviewViewProvider('figmaGeneration.generate', generation, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerWebviewViewProvider('figmaGeneration.bugs', bugs, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand('figmaGeneration.showPlan', () => {
      void vscode.commands.executeCommand(`${VIEW_ID}.focus`)
      showPlan()
    }),
    vscode.commands.registerCommand('figmaGeneration.scaffold', () => runScaffold()),
    vscode.commands.registerCommand('figmaGeneration.generate', () => generation.start()),
    vscode.commands.registerCommand('figmaGeneration.selectFolder', () => chooseProjectFolder()),
    vscode.workspace.onDidChangeWorkspaceFolders(() => panel.render()),
    panel
  )
  const project = process.env.FIGMA_PROJECT
  const folder = workspaceFolder()
  if (!folder && project && fs.existsSync(project)) {
    void vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(project), false)
    return
  }
  if (!folder) {
    void vscode.commands.executeCommand('workbench.action.focusAuxiliaryBar')
    void vscode.commands.executeCommand(`${VIEW_ID}.focus`)
    return
  }
  const blueprint = blueprintDir()
  if (blueprint) {
    runPlan(['link', '--blueprint', blueprint, '--target', folder])
    runPlan(['context', '--blueprint', blueprint, '--target', folder])
  }
  void vscode.commands.executeCommand('workbench.action.focusAuxiliaryBar')
  void vscode.commands.executeCommand(`${VIEW_ID}.focus`)
}

function applyTheme() {
  const config = vscode.workspace.getConfiguration()
  if (config.get('workbench.colorTheme') === 'Generation Dark') return
  void config.update('workbench.colorTheme', 'Generation Dark', vscode.ConfigurationTarget.Global)
}

async function chooseProjectFolder() {
  const blueprint = blueprintDir()
  if (!blueprint || !fs.existsSync(path.join(blueprint, 'source', 'compile-input.json'))) {
    vscode.window.showErrorMessage('Open this project from the Figma app first.')
    return
  }
  const picked = await vscode.window.showOpenDialog({
    canSelectFolders: true,
    canSelectFiles: false,
    canSelectMany: false,
    openLabel: 'Select project folder',
    title: 'Select the project folder'
  })
  const folder = picked?.[0]
  if (!folder) return
  const result = runPlan(['link', '--blueprint', blueprint, '--target', folder.fsPath])
  if (result.code !== 0) {
    vscode.window.showErrorMessage(result.stderr.trim() || 'Choose a project folder that is separate from the plan.')
    return
  }
  await vscode.commands.executeCommand('vscode.openFolder', folder, false)
}

function blueprintDir() {
  const folder = workspaceFolder()
  const pointer = folder && path.join(folder, '.figma-blueprint.json')
  if (!pointer || !fs.existsSync(pointer)) {
    const fromEnv = process.env.FIGMA_BLUEPRINT
    return fromEnv && fs.existsSync(path.join(fromEnv, 'source', 'compile-input.json')) ? fromEnv : null
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(pointer, 'utf8'))
    return typeof parsed.blueprintDir === 'string' && fs.existsSync(path.join(parsed.blueprintDir, 'source/compile-input.json')) ? parsed.blueprintDir : null
  } catch {
    return null
  }
}

function workspaceFolder() {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null
}

function openDoc(relative, line) {
  const folder = workspaceFolder()
  if (!folder || typeof relative !== 'string' || relative.split(/[\\/]/).includes('..')) return
  if (!relative.startsWith('context/') && !relative.startsWith('docs/')) return
  const file = path.resolve(folder, relative)
  const root = path.resolve(folder) + path.sep
  if (!file.startsWith(root) || !fs.existsSync(file)) return
  vscode.workspace.openTextDocument(file).then((document) => {
    const options = { viewColumn: vscode.ViewColumn.One, preview: false }
    if (Number.isInteger(line) && line > 0) {
      const position = new vscode.Position(line - 1, 0)
      options.selection = new vscode.Range(position, position)
    }
    return vscode.window.showTextDocument(document, options)
  })
}

function undoPlan(folder) {
  if (!folder) return
  const blueprint = blueprintDir()
  if (blueprint) {
    runPlan(['undo', '--blueprint', blueprint, '--target', folder])
    return
  }
  fs.rmSync(path.join(folder, '.figma-plan.json'), { force: true })
}

function showPlan() {
  const folder = workspaceFolder()
  const local = folder ? path.join(folder, 'docs', 'PROJECT_SPEC.md') : ''
  const blueprint = blueprintDir()
  if (!planWritten(folder)) {
    vscode.window.showErrorMessage(blueprint ? 'Plan with the agent before opening the plan.' : 'Select a project folder first.')
    return
  }
  const spec = local && fs.existsSync(local) ? local : ''
  if (!spec) {
    vscode.window.showErrorMessage('Plan with the agent before opening the plan.')
    return
  }
  vscode.workspace.openTextDocument(spec).then((document) => vscode.window.showTextDocument(document, vscode.ViewColumn.One))
}

function runScaffold() {
  const blueprint = blueprintDir()
  const target = workspaceFolder()
  const current = blueprint && target ? runPlan(['status', '--blueprint', blueprint, '--target', target]) : null
  const approvedHere = current?.status?.approved && sameFolder(target, current.status.approvedFolder) && planWritten(target)
  if (!blueprint || !target || !approvedHere) {
    vscode.window.showErrorMessage(sameFolder(target, current?.status?.planningFolder) ? 'Approve the plan before generating.' : 'Plan this folder before generating.')
    return
  }
  terminal(`node ${cliArgs(['scaffold', '--blueprint', blueprint, '--target', target])}`)
}

function openProjectFile(relative) {
  const folder = workspaceFolder()
  if (!folder || typeof relative !== 'string' || !inside(folder, relative)) return
  const file = path.resolve(folder, relative)
  if (!fs.existsSync(file)) return
  vscode.workspace.openTextDocument(file).then((document) => vscode.window.showTextDocument(document, { preview: false, viewColumn: vscode.ViewColumn.One }))
}

function openApp() {
  const folder = workspaceFolder()
  portOpen(5173).then((open) => {
    if (!open && folder) return startApp(vscode, folder)
    return true
  }).then(() => vscode.env.openExternal(vscode.Uri.parse('http://127.0.0.1:5173/')))
}

function portOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' })
    const finish = (open) => {
      socket.removeAllListeners()
      socket.destroy()
      resolve(open)
    }
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

function terminal(line) {
  const target = workspaceFolder()
  const term = vscode.window.createTerminal({ name: 'Generation', cwd: target ?? undefined })
  term.show()
  term.sendText(line)
}

function cliArgs(args) {
  const repo = path.resolve(__dirname, '..')
  return [
    '--experimental-strip-types',
    '--import',
    path.join(repo, 'test-register.mjs'),
    path.join(repo, 'src', 'main', 'generation', 'cli.ts'),
    ...args
  ].map(quote).join(' ')
}

function runPlan(args, timeout) {
  const repo = path.resolve(__dirname, '..')
  const result = spawnSync('node', [
    '--experimental-strip-types',
    '--import',
    path.join(repo, 'test-register.mjs'),
    path.join(repo, 'src', 'main', 'generation', 'cli.ts'),
    ...args
  ], { encoding: 'utf8', timeout, env: planEnv() })
  return { code: result.status ?? 1, status: parseStatus(result.stdout), stderr: planError(result.stderr) }
}

function parseStatus(stdout) {
  const lines = String(stdout || '').split('\n').map((line) => line.trim()).filter(Boolean)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const parsed = JSON.parse(lines[index])
      if (parsed && typeof parsed === 'object' && ('sessionStatus' in parsed || 'approved' in parsed)) return parsed
    } catch {
      continue
    }
  }
  return null
}

function runPlanLive(args, onLine, options = {}) {
  const repo = path.resolve(__dirname, '..')
  return new Promise((resolve) => {
    if (options.signal?.aborted) return resolve({ code: 1, stderr: 'Planning cancelled.' })
    const child = spawn('node', [
      '--experimental-strip-types',
      '--import',
      path.join(repo, 'test-register.mjs'),
      path.join(repo, 'src', 'main', 'generation', 'cli.ts'),
      ...args
    ], { cwd: repo, env: planEnv() })
    let stderr = ''
    let killTimer
    const cancel = () => {
      child.kill('SIGTERM')
      killTimer = setTimeout(() => child.kill('SIGKILL'), 1500)
      killTimer.unref()
    }
    options.signal?.addEventListener('abort', cancel, { once: true })
    let buffer = ''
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
    let settled = false
    const finish = (code, error) => {
      if (settled) return
      settled = true
      clearTimeout(killTimer)
      options.signal?.removeEventListener('abort', cancel)
      const line = buffer.trim()
      if (line) onLine(line)
      resolve({ code: code ?? 1, stderr: planError(error || stderr) })
    }
    child.on('error', (error) => finish(1, error.message))
    child.on('close', (code) => finish(code))
  })
}

function planEnv() {
  return { ...process.env, NODE_NO_WARNINGS: '1' }
}

function planError(stderr) {
  return String(stderr || '').split('\n').map((line) => line.trim()).filter((line) => line && !line.includes('ExperimentalWarning') && !line.includes('trace-warnings')).join('\n')
}

function quote(value) {
  return `'${String(value).replaceAll("'", `'\\''`)}'`
}

function docFiles(folder) {
  const root = path.join(folder, 'docs')
  if (!fs.existsSync(root)) return []
  const found = []
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(path.join(dir, entry.name), relative)
      else if (entry.name.endsWith('.md')) found.push(relative)
    }
  }
  walk(root, '')
  return found
}

function updateArgs(message) {
  const args = ['--kind', message.kind || '']
  if (message.value != null) args.push('--value', String(message.value))
  if (message.screen) args.push('--screen', String(message.screen))
  if (message.requirement) args.push('--requirement', String(message.requirement))
  return args
}

function sameFolder(left, right) {
  if (!left || !right) return false
  return path.resolve(left) === path.resolve(right)
}

function planWritten(folder) {
  if (!folder || !fs.existsSync(path.join(folder, "docs", "PROJECT_SPEC.md"))) return false
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(folder, ".figma-plan.json"), "utf8"))
    return parsed.written === true
  } catch {
    return false
  }
}

module.exports = { activate }
