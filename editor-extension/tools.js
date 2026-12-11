const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { inside, reviewAgentList, reviewAgentPath, reviewEdit, reviewGit, reviewShell } = require('./allow')
const browser = require('./browser')
const { createCommandArgs, placeScaffold, scaffoldSource } = require('./scaffold-copy')

const revealed = new Set()

function resetTools() {
  revealed.clear()
  browser.reset()
}

async function executeTool(vscode, folder, blueprint, request, signal) {
  const input = request.input || {}
  try {
    if (signal?.aborted) return { ok: false, code: 'failed', text: 'Generation stopped.' }
    if (request.name === 'read_file') return tag(input.format === 'page' ? readFilePage(folder, input.path, input.offset) : readFile(folder, input.path, input.start, input.end))
    if (request.name === 'list_tree') return tag(listTree(folder, input.path || '.'))
    if (request.name === 'list_dir') return tag(listDir(folder, input.path || '.'))
    if (request.name === 'grep_repo') return tag(grepRepo(folder, input.pattern, input.path || '.', input.glob || ''))
    if (request.name === 'glob_files') return tag(globFiles(folder, input.pattern, input.offset, input.format))
    if (request.name === 'write_file') return tag(await writeNewFile(vscode, folder, input, signal))
    if (request.name === 'edit_file' && input.scope === 'agent') return tag(await agentEdit(vscode, folder, input, signal))
    if (request.name === 'edit_file') return tag(await editFile(vscode, folder, input, signal))
    if (request.name === 'apply_patch') return tag(await applyPatch(vscode, folder, input, signal))
    if (request.name === 'run_command') return tag(await runShell(vscode, folder, blueprint, { ...input, role: 'model', ...splitCommand(input.command) }, signal))
    if (request.name === 'diagnostics') return tag(await diagnostics(vscode, folder, input.paths))
    if (request.name === 'shell') return tag(await runShell(vscode, folder, blueprint, input, signal))
    if (request.name === 'ensure_dir') return tag(ensureDir(folder, input.path))
    if (request.name === 'browser') {
      if (input.action === 'start') {
        const config = JSON.parse(fs.readFileSync(path.join(blueprint, 'generation', 'generation-config.json'), 'utf8'))
        return tag(await browser.act(vscode, folder, { ...input, framework: config.framework }, signal))
      }
      return tag(await browser.act(vscode, folder, input, signal))
    }
    if (request.name === 'git_commit') return tag(await commit(folder, input))
    return tag({ ok: false, text: 'Unknown tool.' })
  } catch (error) {
    return { ok: false, text: error instanceof Error ? error.message : 'The tool failed.', code: 'crash' }
  }
}

function tag(result) {
  if (!result) return { ok: false, text: 'The tool failed.', code: 'crash' }
  if (result.code) return result
  if (result.ok) return { ...result, code: 'ok' }
  const text = String(result.text || '')
  if (/timed out|timeout/i.test(text)) return { ...result, code: 'timeout' }
  if (/more than once/i.test(text)) return { ...result, code: 'ambiguous' }
  if (/not found/i.test(text)) return { ...result, code: 'not_found' }
  if (/Rejected/.test(text)) return { ...result, code: 'rejected' }
  return { ...result, code: 'failed' }
}

function readFile(folder, relative, startLine, endLine) {
  if (reviewAgentPath(folder, relative)) return { ok: false, text: `Rejected ${relative}.` }
  const file = path.resolve(folder, relative)
  if (!fs.existsSync(file)) return { ok: false, code: 'not_found', text: `File not found: ${relative}.` }
  const text = fs.readFileSync(file, 'utf8')
  const start = Number(startLine)
  const end = Number(endLine)
  const hasStart = Number.isInteger(start) && start >= 1
  const hasEnd = Number.isInteger(end) && end >= 1
  if (!hasStart && !hasEnd) return { ok: true, text }
  const from = hasStart ? start : 1
  const last = hasEnd ? end : from + 199
  const count = Math.min(Math.max(last - from + 1, 0), 200)
  return { ok: true, text: text.split('\n').slice(from - 1, from - 1 + count).join('\n') }
}

function readFilePage(folder, relative, offsetValue) {
  const rejection = reviewAgentPath(folder, relative)
  if (rejection) return { ok: false, text: rejection }
  const file = path.resolve(folder, relative)
  if (!fs.existsSync(file)) return { ok: false, code: 'not_found', text: `File not found: ${relative}.` }
  const text = fs.readFileSync(file, 'utf8')
  const offset = Number(offsetValue || 0)
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length) return { ok: false, text: 'Rejected read offset.' }
  const content = text.slice(offset, offset + 6000)
  const next = offset + content.length < text.length ? offset + content.length : null
  return { ok: true, text: JSON.stringify({ path: relative, offset, content, next, total: text.length, version: createHash('sha256').update(text).digest('hex') }) }
}

function listTree(folder, relative) {
  if (reviewAgentList(folder, relative)) return { ok: false, text: `Rejected ${relative}.` }
  const dir = relative === '.' ? folder : path.resolve(folder, relative)
  if (!fs.existsSync(dir)) return { ok: true, text: '' }
  if (relative === '.') return { ok: true, text: fs.readdirSync(dir).filter((name) => !reviewAgentPath(folder, name)).join('\n') }
  const lines = []
  const walk = (current, prefix) => {
    if (lines.length >= 200) return
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (reviewAgentPath(folder, `${relative}/${rel}`)) continue
      if (entry.isDirectory()) walk(path.join(current, entry.name), rel)
      else lines.push(`${relative}/${rel}`.replace(/^\.\//, ''))
    }
  }
  walk(dir, '')
  return { ok: true, text: lines.join('\n') }
}

async function editFile(vscode, folder, input, signal) {
  const allow = String(input.allow || '').split('\n').filter(Boolean)
  const rejection = reviewEdit(folder, input.path, allow)
  if (rejection) return { ok: false, text: rejection }
  const file = vscode.Uri.file(path.join(folder, input.path))
  const edit = new vscode.WorkspaceEdit()
  let before
  try {
    const document = await vscode.workspace.openTextDocument(file)
    before = document.getText()
    if (before === (input.contents || '') && !document.isDirty) return { ok: true, changed: false, text: `No content change in ${input.path}.` }
    const full = new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length))
    edit.replace(file, full, input.contents || '')
  } catch {
    edit.createFile(file, { overwrite: true, contents: Buffer.from(input.contents || '', 'utf8') })
  }
  if (signal?.aborted) return { ok: false, code: 'failed', text: 'Generation stopped before applying the edit.' }
  const applied = await vscode.workspace.applyEdit(edit)
  if (!applied) return { ok: false, text: `Could not write ${input.path}.` }
  const written = await vscode.workspace.openTextDocument(file)
  if (written.isDirty) {
    const saved = await written.save()
    if (!saved) return { ok: false, text: `Could not save ${input.path}.` }
  }
  if (!revealed.has(input.path)) {
    revealed.add(input.path)
    const document = await vscode.workspace.openTextDocument(file)
    await vscode.window.showTextDocument(document, { preview: false, viewColumn: vscode.ViewColumn.One })
  }
  if (written.getText() !== (input.contents || '')) return { ok: false, changed: false, text: `The saved content did not match the requested edit in ${input.path}.` }
  return { ok: true, changed: before === undefined || before !== written.getText(), text: `Wrote ${input.path}.` }
}

async function applyPatch(vscode, folder, input, signal) {
  const current = readFile(folder, input.path)
  if (!current.ok) return current
  const search = String(input.search || '')
  if (!search) return { ok: false, text: 'The patch needs the text to replace.' }
  const hits = occurrences(current.text, search)
  if (hits === 0) return { ok: false, text: 'The snippet was not found. Read the file and patch the exact lines.' }
  if (hits > 1) return { ok: false, text: 'The snippet appears more than once. Include more surrounding lines.' }
  return editFile(vscode, folder, { path: input.path, contents: current.text.replace(search, input.replace ?? ''), allow: input.allow }, signal)
}

function occurrences(source, search) {
  let count = 0
  let index = 0
  while (index <= source.length) {
    const found = source.indexOf(search, index)
    if (found < 0) return count
    count += 1
    index = found + search.length
  }
  return count
}

async function diagnostics(vscode, folder, pathsValue) {
  const files = String(pathsValue || '').split('\n').filter(Boolean).filter((file) => inside(folder, file))
  const uris = files.map((file) => vscode.Uri.file(path.resolve(folder, file)))
  await warmLanguageServer(vscode, uris)
  const wanted = new Set(uris.map((uri) => uri.fsPath))
  const documents = new Map()
  const lines = []
  for (const [uri, items] of vscode.languages.getDiagnostics()) {
    if (!wanted.has(uri.fsPath)) continue
    const relative = path.relative(folder, uri.fsPath)
    for (const item of items) {
      if (item.severity !== vscode.DiagnosticSeverity.Error) continue
      const code = diagnosticCode(item)
      const message = String(item.message || '').replace(/\s+/g, ' ').trim()
      lines.push(`${relative}:${item.range.start.line + 1}:${item.range.start.character + 1}: ${code ? `${code} ` : ''}${message}`)
      const source = await sourceLine(vscode, uri, item.range.start.line, documents)
      if (source) lines.push(`    ${source}`)
    }
  }
  return { ok: true, text: lines.join('\n') }
}

function diagnosticCode(item) {
  const code = item.code && typeof item.code === 'object' ? item.code.value : item.code
  if (typeof code === 'number') return `TS${code}`
  if (typeof code === 'string' && code.trim()) return code.trim()
  return ''
}

async function sourceLine(vscode, uri, line, documents) {
  let document = documents.get(uri.fsPath)
  if (document === undefined) {
    try {
      document = await vscode.workspace.openTextDocument(uri)
    } catch {
      document = null
    }
    documents.set(uri.fsPath, document)
  }
  if (!document || line < 0 || line >= document.lineCount) return ''
  return document.lineAt(line).text.trim()
}

function warmLanguageServer(vscode, uris) {
  const work = Promise.all(uris.map(async (uri) => {
    try {
      await vscode.workspace.openTextDocument(uri)
      if (vscode.commands?.executeCommand) await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', uri)
    } catch {
      // A task file can be missing until the model writes it.
    }
  }))
  return Promise.race([work, delay(5000)])
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function runShell(vscode, folder, blueprint, input, signal) {
  const args = String(input.args || '').split('\n').filter(Boolean)
  let config
  try {
    config = JSON.parse(fs.readFileSync(path.join(blueprint, 'generation', 'generation-config.json'), 'utf8'))
  } catch {
    return { ok: false, text: 'Rejected command.' }
  }
  const rejection = reviewShell(input.role === 'model' ? 'model' : 'session', input.command, args, config)
  if (rejection) return { ok: false, text: rejection }
  const line = [input.command, ...args].join(' ')
  const createLine = [config.create?.command, ...(config.create?.args || [])].join(' ')
  if (line === createLine) return createProject(vscode, folder, input.command, args, signal)
  const script = input.command === 'npm' ? args[0] === 'test' ? 'test' : args[0] === 'run' ? args[1] : undefined : undefined
  if (script) {
    const packageRead = readFile(folder, 'package.json')
    if (!packageRead.ok) return { ok: false, code: 'failed', text: `Cannot validate ${line}: package.json is not readable. ${packageRead.text}` }
    let manifest
    try { manifest = JSON.parse(packageRead.text) } catch { return { ok: false, code: 'failed', text: `Cannot validate ${line}: package.json is missing or invalid.` } }
    if (typeof manifest?.scripts?.[script] !== 'string' || !manifest.scripts[script].trim()) return { ok: false, code: 'failed', text: `Cannot validate ${line}: package.json has no "${script}" script. Add the approved script and runner, or revise the plan. This check has not passed.` }
  }
  const result = await browser.runTerminal(vscode, folder, 'Generation', input.command, args, undefined, signal)
  return { ok: result.code === 0, text: result.text }
}

async function createProject(vscode, folder, command, args, signal) {
  const scaffold = fs.mkdtempSync(path.join(os.tmpdir(), `${path.basename(folder)}-`))
  const argv = createCommandArgs(command, args)
  try {
    const result = await browser.runTerminal(vscode, scaffold, 'Generation', command, argv, path.join(folder, '.generation'), signal)
    if (result.code !== 0) return { ok: false, text: result.text }
    if (signal?.aborted) return { ok: false, text: 'Generation stopped before placing scaffold files.' }
    const source = scaffoldSource(scaffold)
    if (!fs.existsSync(path.join(source, 'package.json'))) return { ok: false, text: 'The project was not created.' }
    placeScaffold(source, folder, packageName(folder))
    return { ok: true, text: 'Created the project.' }
  } finally {
    fs.rmSync(scaffold, { recursive: true, force: true })
  }
}

function packageName(folder) {
  const name = path.basename(folder).trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')
  return name || 'app'
}

function ensureDir(folder, relative) {
  if (!inside(folder, relative)) return { ok: false, text: `Rejected ${relative}.` }
  fs.mkdirSync(path.resolve(folder, relative), { recursive: true })
  return { ok: true, text: 'ok' }
}

function commit(folder, input) {
  const paths = String(input.paths || '').split('\n').filter(Boolean)
  const rejection = reviewGit(folder, paths)
  if (rejection) return { ok: false, text: rejection }
  return browser.gitCommit(folder, input)
}

function listDir(folder, relative) {
  const rejection = reviewAgentList(folder, relative)
  if (rejection) return { ok: false, text: rejection }
  const dir = relative === '.' ? folder : path.resolve(folder, relative)
  if (!fs.existsSync(dir)) return { ok: true, text: '' }
  const names = fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => !reviewAgentPath(folder, path.relative(folder, path.join(dir, entry.name))))
    .map((entry) => entry.isDirectory() ? `${entry.name}/` : entry.name)
  return { ok: true, text: names.join('\n') }
}

function grepRepo(folder, pattern, relative, globPattern = '') {
  const rejection = reviewAgentList(folder, relative || '.')
  if (rejection) return { ok: false, text: rejection }
  if (!pattern) return { ok: false, text: 'The search needs a pattern.' }
  let expression
  try {
    expression = new RegExp(pattern)
  } catch {
    expression = new RegExp(escapeRegExp(pattern))
  }
  const root = relative === '.' || !relative ? folder : path.resolve(folder, relative)
  const lines = []
  const collect = (full) => {
    if (lines.length >= 30) return
    const rel = path.relative(folder, full)
    if (reviewAgentPath(folder, rel)) return
    if (globPattern && !globMatch(globPattern, rel)) return
    let text = ''
    try {
      text = fs.readFileSync(full, 'utf8')
    } catch {
      return
    }
    text.split('\n').forEach((line, index) => {
      if (lines.length >= 30) return
      if (expression.test(line)) lines.push(`${rel}:${index + 1}:${line}`)
      expression.lastIndex = 0
    })
  }
  if (fs.existsSync(root) && fs.statSync(root).isFile()) {
    collect(root)
    return { ok: true, text: lines.join('\n') }
  }
  const walk = (current) => {
    if (lines.length >= 30 || !fs.existsSync(current)) return
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'design') continue
      const full = path.join(current, entry.name)
      if (reviewAgentPath(folder, path.relative(folder, full))) continue
      if (entry.isDirectory()) walk(full)
      else collect(full)
    }
  }
  walk(root)
  return { ok: true, text: lines.join('\n') }
}

function globFiles(folder, pattern, offsetValue, format) {
  if (!pattern || pattern.split(/[\\/]/).includes('..')) return { ok: false, text: `Rejected ${pattern || ''}.` }
  const files = []
  const walk = (current) => {
    if (!fs.existsSync(current)) return
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue
      const full = path.join(current, entry.name)
      const rel = path.relative(folder, full)
      if (reviewAgentPath(folder, rel)) continue
      if (entry.isDirectory()) walk(full)
      else files.push(rel)
    }
  }
  walk(folder)
  const all = files.filter((file) => pattern === '**/*.md' ? /\.md$/i.test(file) : globMatch(pattern, file)).sort()
  const offset = Number(offsetValue || 0)
  if (!Number.isSafeInteger(offset) || offset < 0) return { ok: false, text: 'Rejected discovery offset.' }
  const matched = all.slice(offset, offset + 100)
  if (format === 'page') return { ok: true, text: JSON.stringify({ files: matched, next: offset + matched.length < all.length ? offset + matched.length : null }) }
  if (offsetValue === undefined) return { ok: true, text: all.slice(0, 200).join('\n') }
  return { ok: true, text: matched.join('\n') }
}

function globMatch(pattern, file) {
  const source = String(pattern).replace(/\\/g, '/')
  const target = String(file).replace(/\\/g, '/')
  const body = source
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '::D::')
    .replace(/\*/g, '[^/]*')
    .replace(/::D::\//g, '(?:.*/)?')
    .replace(/::D::/g, '.*')
  return new RegExp(`^${body}$`).test(target)
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function splitCommand(line) {
  const parts = String(line || '').trim().split(/\s+/).filter(Boolean)
  return { command: parts[0] || '', args: parts.slice(1).join('\n') }
}

async function writeNewFile(vscode, folder, input, signal) {
  const rejection = reviewAgentPath(folder, input.path)
  if (rejection) return { ok: false, text: rejection }
  const file = path.resolve(folder, input.path)
  if (fs.existsSync(file) && input.overwrite !== '1') return { ok: false, text: 'The file already exists. Use edit_file.', code: 'rejected' }
  return editFile(vscode, folder, { path: input.path, contents: input.contents || '', allow: input.path }, signal)
}

async function agentEdit(vscode, folder, input, signal) {
  const rejection = reviewAgentPath(folder, input.path)
  if (rejection) return { ok: false, text: rejection }
  return applyPatch(vscode, folder, {
    path: input.path,
    search: input.old_string || input.search || '',
    replace: input.new_string ?? input.replace ?? '',
    allow: input.path
  }, signal)
}

module.exports = { executeTool, globFiles, grepRepo, readFile, resetTools, writeNewFile }
