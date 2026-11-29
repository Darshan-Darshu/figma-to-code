import { missingPackages, reviewBrowser, reviewEdit, reviewEnsureDir, reviewGit, reviewRead, reviewShell, safeRelative, splitArgs } from './allow.js'
import { buildTaskBrief } from './brief.js'
import { generationAllowed } from './config.js'
import { evaluateChecks } from './checks.js'
import { browserScript, diagnosticGate, lineChange, screenshotPath } from './gates.js'
import { repairKnownIssues } from './repair.js'
import { pascalName } from './task-graph.js'
import type { GenerationEvent, ToolResult } from './protocol.js'
import type { CheckResult, CompleteTurn, GenerationConfig, GenerationTask, ModelTurn, ProjectSpec, SpecScreen, TaskContext, TaskGraph } from './types.js'

export const ATTEMPT_LIMIT = 5
export const TURN_LIMIT = 8

export interface GenerationRunState {
  emptyBuild: boolean
  verified: string[]
  scaffoldSteps: string[]
  blocked: { taskId: string; reason: string } | null
}

export interface SessionIO {
  emit(event: GenerationEvent): void
  call(name: string, input: Record<string, string>): Promise<ToolResult>
  complete: CompleteTurn
  judge(screenshotPath: string, referencePath: string): Promise<{ ok: true; match: boolean; differences: string[] } | { ok: false; message: string }>
  frameImage(screenId: string): string | null
  cancelled(): boolean
  takeAnswer(): string
  waitForAnswer(): Promise<void>
}

const IGNORED_ROOT = new Set(['generation-state.json', '.figma-blueprint.json', '.generation'])

function rootEntries(text: string): Set<string> {
  return new Set(text.split('\n').map((item) => item.trim()).filter((item) => item && !IGNORED_ROOT.has(item)))
}

function reactProjectReady(entries: Set<string>): boolean {
  return entries.has('package.json') && (entries.has('vite.config.ts') || entries.has('vite.config.js'))
}

export function emptyRunState(): GenerationRunState {
  return { emptyBuild: false, verified: [], scaffoldSteps: [], blocked: null }
}

export function readRunState(value: unknown): GenerationRunState {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const blocked = record.blocked
  const parsed = blocked && typeof blocked === 'object' ? (blocked as Record<string, unknown>) : null
  return {
    emptyBuild: record.emptyBuild === true,
    verified: strings(record.verified),
    scaffoldSteps: strings(record.scaffoldSteps),
    blocked: parsed && typeof parsed.taskId === 'string' && typeof parsed.reason === 'string' ? { taskId: parsed.taskId, reason: parsed.reason } : null
  }
}

export function stateText(state: GenerationRunState): string {
  return `${JSON.stringify(state, null, 2)}\n`
}

export async function runGenerationSession(input: {
  spec: ProjectSpec
  config: GenerationConfig
  graph: TaskGraph
  state: GenerationRunState
  contexts?: Record<string, TaskContext | undefined>
  io: SessionIO
  persist?: (state: GenerationRunState) => Promise<void>
}): Promise<{ code: number; message: string; state: GenerationRunState }> {
  const io = input.io
  const state = copyState(input.state)
  const save = async () => {
    if (input.persist) await input.persist(state)
  }
  const finish = async (code: number, message: string) => {
    await io.call('browser', { action: 'stop' }).catch(() => undefined)
    await save()
    return { code, message, state }
  }
  io.emit({ kind: 'tasks', tasks: input.graph.tasks.map((task) => ({ id: task.id, title: task.title })) })
  const allowed = generationAllowed(input.spec, input.config)
  if (!allowed.ok) {
    io.emit({ kind: 'status', mode: 'blocked', label: 'Blocked' })
    return finish(1, allowed.message)
  }

  if (state.emptyBuild) {
    for (const task of input.graph.tasks) {
      if (task.kind === 'scaffold' && !state.scaffoldSteps.includes(task.id)) state.scaffoldSteps.push(task.id)
    }
  }
  for (const task of input.graph.tasks.filter((item) => item.kind === 'scaffold')) {
    if (task.id === 'create-project' && !state.emptyBuild && scaffoldDone(state, task.id)) {
      const listed = await sessionCall(io, 'list_tree', { path: '.' }, input.config)
      const ready = listed.ok && reactProjectReady(rootEntries(listed.text))
      if (!ready) state.scaffoldSteps = state.scaffoldSteps.filter((id) => id !== task.id)
    }
    if (scaffoldDone(state, task.id)) {
      io.emit({ kind: 'task', id: task.id, state: 'verified' })
      continue
    }
    io.emit({ kind: 'status', mode: 'running', label: 'Creating project' })
    io.emit({ kind: 'task', id: task.id, state: 'active' })
    const step = await runScaffoldStep(task, input.config, io)
    io.emit({ kind: 'trace', taskId: task.id, tone: 'check', line: step.detail })
    if (!step.ok) {
      io.emit({ kind: 'task', id: task.id, state: 'blocked' })
      io.emit({ kind: 'status', mode: 'blocked', label: 'Blocked' })
      state.blocked = { taskId: task.id, reason: step.detail }
      return finish(1, step.detail)
    }
    if (!state.scaffoldSteps.includes(task.id)) state.scaffoldSteps.push(task.id)
    state.blocked = null
    io.emit({ kind: 'task', id: task.id, state: 'verified' })
    await save()
  }
  state.emptyBuild = true
  await save()

  for (const task of input.graph.tasks) {
    if (task.kind === 'scaffold') continue
    if (state.verified.includes(task.id)) {
      io.emit({ kind: 'task', id: task.id, state: 'verified' })
      continue
    }
    const waiting = task.dependsOn.find((id) => !dependencyDone(state, input.graph, id))
    if (waiting) {
      const message = `Waiting for ${waiting}.`
      state.blocked = { taskId: task.id, reason: message }
      io.emit({ kind: 'task', id: task.id, state: 'blocked' })
      io.emit({ kind: 'status', mode: 'blocked', label: 'Blocked' })
      return finish(1, message)
    }
    const outcome = await runCodeTask(task, input, io)
    if (outcome.status === 'cancelled') {
      io.emit({ kind: 'status', mode: 'stopped', label: 'Stopped' })
      return finish(0, 'Stopped.')
    }
    if (outcome.status === 'blocked') {
      io.emit({ kind: 'trace', taskId: task.id, tone: 'check', line: outcome.message })
      state.blocked = { taskId: task.id, reason: outcome.message }
      io.emit({ kind: 'task', id: task.id, state: 'blocked' })
      io.emit({ kind: 'status', mode: 'blocked', label: 'Blocked' })
      return finish(1, outcome.message)
    }
    state.verified.push(task.id)
    state.blocked = null
    io.emit({ kind: 'task', id: task.id, state: 'verified' })
    await save()
  }
  io.emit({ kind: 'status', mode: 'verified', label: 'Verified' })
  return finish(0, 'Every generation task is verified.')
}

async function runScaffoldStep(task: GenerationTask, config: GenerationConfig, io: SessionIO): Promise<{ ok: boolean; detail: string }> {
  if (task.id === 'create-project') {
    const listed = await sessionCall(io, 'list_tree', { path: '.' }, config)
    if (!listed.ok) return { ok: false, detail: listed.text || 'The project folder could not be read.' }
    const entries = rootEntries(listed.text)
    if (reactProjectReady(entries)) {
      return { ok: true, detail: 'The React project is already in this folder.' }
    }
    return shellStep(io, config, config.create)
  }
  if (task.id === 'install-packages') {
    const installed = await shellStep(io, config, config.install)
    if (!installed.ok) return installed
    if (config.packages.length === 0) return { ok: true, detail: 'Packages installed.' }
    return shellStep(io, config, { command: 'npm', args: ['install', ...config.packages] })
  }
  if (task.id === 'write-structure') {
    for (const directory of config.directories) {
      const made = await sessionCall(io, 'ensure_dir', { path: directory }, config)
      if (!made.ok) return { ok: false, detail: made.text || `Rejected folder ${directory}.` }
    }
    return { ok: true, detail: 'Wrote the project folders.' }
  }
  if (task.id === 'write-config') {
    for (const file of config.configFiles) {
      const wrote = await sessionCall(io, 'edit_file', { path: file.path, contents: file.contents, allow: file.path }, config, [file.path])
      if (!wrote.ok) return { ok: false, detail: wrote.text || `Rejected config file ${file.path}.` }
    }
    return { ok: true, detail: 'Wrote the config files.' }
  }
  if (task.id === 'empty-build') return emptyBuild(io, config)
  return shellStep(io, config, config.verify)
}

async function emptyBuild(io: SessionIO, config: GenerationConfig): Promise<{ ok: boolean; detail: string }> {
  const built = await shellStep(io, config, config.verify)
  if (built.ok || !bindingMissing(built.detail)) return built
  const installed = await shellStep(io, config, config.install)
  if (!installed.ok) return installed
  return shellStep(io, config, config.verify)
}

function bindingMissing(detail: string): boolean {
  return /native binding|optional dependencies/i.test(detail)
}

function withoutInstalled(text: string, installed: Set<string>): string {
  if (installed.size === 0) return text
  return text.split('\n').filter((line) => !missingPackages(line).some((name) => installed.has(name))).join('\n')
}

async function addPackages(
  task: GenerationTask,
  spec: ProjectSpec,
  config: GenerationConfig,
  io: SessionIO,
  packages: string[]
): Promise<{ ok: boolean; detail: string }> {
  const read = await sessionCall(io, 'read_file', { path: 'package.json' }, config)
  let pkg: Record<string, unknown> = { private: true, dependencies: {} }
  if (read.ok && read.text.trim()) {
    try {
      pkg = JSON.parse(read.text) as Record<string, unknown>
    } catch {
      return { ok: false, detail: 'package.json could not be read.' }
    }
  }
  const dependencies = pkg.dependencies && typeof pkg.dependencies === 'object' ? { ...(pkg.dependencies as Record<string, string>) } : {}
  for (const name of packages) {
    if (!dependencies[name]) dependencies[name] = '*'
  }
  pkg.dependencies = dependencies
  const allow = [...writableFiles(task, spec), 'package.json']
  const wrote = await sessionCall(io, 'edit_file', { path: 'package.json', contents: `${JSON.stringify(pkg, null, 2)}\n`, allow: allow.join('\n') }, config, allow)
  if (!wrote.ok) return { ok: false, detail: wrote.text || 'Could not add the package.' }
  return shellStep(io, config, config.install)
}

async function repairReportedFiles(
  task: GenerationTask,
  spec: ProjectSpec,
  config: GenerationConfig,
  failure: string,
  io: SessionIO
): Promise<boolean> {
  const allow = writableFiles(task, spec, failure)
  let changed = false
  for (const file of allow) {
    const read = await sessionCall(io, 'read_file', { path: file }, config)
    if (!read.ok || !read.text) continue
    const next = repairKnownIssues(read.text, failure)
    if (!next) continue
    const wrote = await sessionCall(io, 'edit_file', { path: file, contents: next, allow: allow.join('\n') }, config, allow)
    if (!wrote.ok) continue
    const diff = lineChange(read.text, next)
    io.emit({ kind: 'trace', taskId: task.id, tone: 'edit', line: file, path: file, added: diff.added, removed: diff.removed })
    changed = true
  }
  return changed
}

async function shellStep(io: SessionIO, config: GenerationConfig, command: { command: string; args: string[] }): Promise<{ ok: boolean; detail: string }> {
  const result = await sessionCall(io, 'shell', { command: command.command, args: command.args.join('\n'), role: 'session' }, config)
  if (!result.ok) return { ok: false, detail: result.text || 'The command failed.' }
  return { ok: true, detail: result.text || 'The command passed.' }
}

async function runCodeTask(
  task: GenerationTask,
  input: { spec: ProjectSpec; config: GenerationConfig; contexts?: Record<string, TaskContext | undefined> },
  io: SessionIO
): Promise<{ status: 'verified' | 'blocked' | 'cancelled'; message: string }> {
  io.emit({ kind: 'task', id: task.id, state: 'active' })
  io.emit({ kind: 'status', mode: 'running', label: `Writing ${task.title}` })
  const brief = await buildTaskBrief((name, values) => sessionCall(io, name, values, input.config), task)
  io.emit({ kind: 'trace', taskId: task.id, tone: 'note', line: brief.summary })
  let failure = ''
  for (let attempt = 1; attempt <= ATTEMPT_LIMIT; attempt += 1) {
    if (io.cancelled()) return { status: 'cancelled', message: 'Stopped.' }
    if (attempt > 1) {
      io.emit({ kind: 'task', id: task.id, state: 'repairing' })
      io.emit({ kind: 'status', mode: 'running', label: `Repair ${attempt} of ${ATTEMPT_LIMIT}` })
      io.emit({ kind: 'trace', taskId: task.id, tone: 'note', line: `Repair ${attempt} of ${ATTEMPT_LIMIT}. ${failure}` })
    }
    const loop = await modelLoop(task, input, brief.summary, failure, io)
    if (loop.status === 'cancelled') return { status: 'cancelled', message: loop.message }
    if (loop.status === 'blocked') return { status: 'blocked', message: loop.message }
    const gates = await runGates(task, input.spec, input.config, brief.diagnostics, io)
    for (const gate of gates) io.emit({ kind: 'trace', taskId: task.id, tone: gate.id === 'screenshot' ? 'screenshot' : 'check', line: gate.detail, path: gate.id === 'screenshot' ? screenshotPath(task.screenId ?? '') : undefined })
    if (gates.every((gate) => gate.passed)) {
      const note = await commitTask(writableFiles(task, input.spec), task.title, input.config, io)
      if (note) io.emit({ kind: 'trace', taskId: task.id, tone: 'note', line: note })
      return { status: 'verified', message: 'The task checks passed.' }
    }
    failure = gates.filter((gate) => !gate.passed).map((gate) => gate.detail).join('\n')
    const repaired = await repairReportedFiles(task, input.spec, input.config, failure, io)
    if (repaired) {
      const again = await runGates(task, input.spec, input.config, brief.diagnostics, io)
      for (const gate of again) io.emit({ kind: 'trace', taskId: task.id, tone: gate.id === 'screenshot' ? 'screenshot' : 'check', line: gate.detail, path: gate.id === 'screenshot' ? screenshotPath(task.screenId ?? '') : undefined })
      if (again.every((gate) => gate.passed)) {
        const note = await commitTask(writableFiles(task, input.spec, failure), task.title, input.config, io)
        if (note) io.emit({ kind: 'trace', taskId: task.id, tone: 'note', line: note })
        return { status: 'verified', message: 'The task checks passed.' }
      }
      failure = again.filter((gate) => !gate.passed).map((gate) => gate.detail).join('\n')
    }
  }
  return { status: 'blocked', message: failure || 'The task checks failed.' }
}

async function modelLoop(
  task: GenerationTask,
  input: { spec: ProjectSpec; config: GenerationConfig; contexts?: Record<string, TaskContext | undefined> },
  summary: string,
  failure: string,
  io: SessionIO
): Promise<{ status: 'ready' | 'blocked' | 'cancelled'; message: string }> {
  const screen = input.spec.screens.find((item) => item.id === task.screenId) ?? null
  const messages: { role: 'system' | 'user' | 'assistant'; content: string }[] = [
    { role: 'system', content: systemPrompt(task, input.spec, failure) },
    { role: 'user', content: userPrompt(task, input.spec, screen, input.contexts?.[task.id], summary, failure) }
  ]
  for (let turn = 0; turn < TURN_LIMIT; turn += 1) {
    if (io.cancelled()) return { status: 'cancelled', message: 'Stopped.' }
    let response = await io.complete(messages)
    if (response.failed) response = await io.complete(messages)
    if (response.failed) return { status: 'blocked', message: response.message || 'The model did not answer.' }
    if (response.tool?.name === 'ask_user') {
      const question = (response.tool.input.question || '').trim()
      if (!question || task.kind === 'verify') {
        messages.push({ role: 'assistant', content: JSON.stringify(response) })
        messages.push({ role: 'user', content: screenRepairOrder(task, input.spec) })
        continue
      }
      io.emit({ kind: 'question', taskId: task.id, text: question })
      io.emit({ kind: 'status', mode: 'needs_you', label: 'Needs you' })
      await io.waitForAnswer()
      if (io.cancelled()) return { status: 'cancelled', message: 'Stopped.' }
      messages.push({ role: 'assistant', content: JSON.stringify(response) })
      messages.push({ role: 'user', content: io.takeAnswer() })
      io.emit({ kind: 'status', mode: 'running', label: `Writing ${task.title}` })
      continue
    }
    if (response.tool) {
      const observation = await applyModelTool(response.tool, task, input, failure, io)
      messages.push({ role: 'assistant', content: JSON.stringify(response) })
      messages.push({ role: 'user', content: observation })
      continue
    }
    return { status: 'ready', message: response.message || '' }
  }
  return { status: 'ready', message: '' }
}

async function applyModelTool(
  tool: NonNullable<ModelTurn['tool']>,
  task: GenerationTask,
  input: { spec: ProjectSpec; config: GenerationConfig },
  failure: string,
  io: SessionIO
): Promise<string> {
  if (tool.name === 'search_spec') return JSON.stringify(searchSpec(input.spec, tool.input.query ?? ''))
  if (tool.name === 'read_frame') return JSON.stringify(readFrame(input.spec, tool.input.screenId ?? task.screenId ?? '', tool.input.role ?? 'default'))
  if (tool.name === 'read_operation') {
    return JSON.stringify(input.spec.operations.find((operation) => operation.id === (tool.input.operationId ?? task.operationIds[0] ?? '')) ?? null)
  }
  if (tool.name === 'ask_user') return 'Waiting for an answer.'
  const allowed = writableFiles(task, input.spec, failure)
  if (tool.name === 'read_file') {
    const rejection = reviewEdit(tool.input.path ?? '', allowed)
    if (rejection) return rejection
    const result = await sessionCall(io, 'read_file', { path: tool.input.path ?? '' }, input.config)
    return result.ok ? result.text : result.text || `Rejected ${tool.input.path}.`
  }
  if (tool.name === 'edit_file') {
    const file = tool.input.path ?? ''
    const rejection = reviewEdit(file, allowed)
    if (rejection) return rejection
    const importProblem = await missingImport(file, tool.input.contents ?? '', io, input.config)
    if (importProblem) return importProblem
    const before = await sessionCall(io, 'read_file', { path: file }, input.config)
    const wrote = await sessionCall(io, 'edit_file', { path: file, contents: tool.input.contents ?? '', allow: allowed.join('\n') }, input.config, allowed)
    if (!wrote.ok) return wrote.text || rejectionMessage(file)
    const diff = lineChange(before.ok ? before.text : '', tool.input.contents ?? '')
    io.emit({ kind: 'trace', taskId: task.id, tone: 'edit', line: file, path: file, added: diff.added, removed: diff.removed })
    return `Wrote ${file}.`
  }
  if (tool.name === 'diagnostics') {
    const result = await sessionCall(io, 'diagnostics', { paths: task.files.join('\n') }, input.config)
    return result.text
  }
  if (tool.name === 'shell') {
    const command = tool.input.command || input.config.verify.command
    const args = tool.input.args ? splitArgs(tool.input.args) : input.config.verify.args
    const rejection = reviewShell('model', command, args, input.config)
    if (rejection) return rejection
    const result = await sessionCall(io, 'shell', { command, args: args.join('\n'), role: 'model' }, input.config)
    return result.ok ? 'The project check passed.' : result.text || 'The project check failed.'
  }
  return 'Unknown tool.'
}

async function runGates(task: GenerationTask, spec: ProjectSpec, config: GenerationConfig, baseline: string, io: SessionIO): Promise<CheckResult[]> {
  const installed = new Set<string>()
  let checked: CheckResult[] = []
  for (let round = 0; round < 3; round += 1) {
    const diagnostics = await sessionCall(io, 'diagnostics', { paths: writableFiles(task, spec).join('\n') }, config)
    const build = await sessionCall(io, 'shell', { command: config.verify.command, args: config.verify.args.join('\n'), role: 'session' }, config)
    const packages = missingPackages(`${diagnostics.text}\n${build.text}`).filter((name) => !installed.has(name))
    checked = await collectGates(task, spec, config, baseline, withoutInstalled(diagnostics.text, installed), build, io)
    if (packages.length === 0 || checked.every((gate) => gate.passed)) return checked
    for (const name of packages) installed.add(name)
    io.emit({ kind: 'trace', taskId: task.id, tone: 'note', line: `Installing ${packages.join(' ')}.` })
    const result = await addPackages(task, spec, config, io, packages)
    if (!result.ok) return [...checked, { id: 'install', passed: false, detail: result.detail }]
  }
  return checked
}

async function collectGates(
  task: GenerationTask,
  spec: ProjectSpec,
  config: GenerationConfig,
  baseline: string,
  diagnostics: string,
  build: ToolResult,
  io: SessionIO
): Promise<CheckResult[]> {
  const gates: CheckResult[] = [diagnosticGate(baseline, diagnostics)]
  gates.push({ id: 'build', passed: build.ok, detail: build.ok ? 'The project check passed.' : build.text || 'The project check failed.' })
  const files = new Map<string, string>()
  for (const file of task.files) {
    const read = await sessionCall(io, 'read_file', { path: file }, config)
    files.set(file, read.ok ? read.text : '')
  }
  gates.push(...evaluateChecks(task, spec, files, build.ok ? 0 : 1))
  if (task.kind === 'verify' && gates.every((gate) => gate.passed)) {
    const browser = await runBrowser(task, spec, io, config)
    gates.push(browser.check)
    if (browser.check.passed && browser.screen) gates.push(await runVisual(browser.screen, io))
  }
  return gates
}

async function runBrowser(
  task: GenerationTask,
  spec: ProjectSpec,
  io: SessionIO,
  config: GenerationConfig
): Promise<{ check: CheckResult; screen: SpecScreen | null }> {
  const screen = spec.screens.find((item) => item.id === task.screenId) ?? null
  if (!screen) return { check: { id: 'browser', passed: false, detail: 'The task has no screen.' }, screen: null }
  const started = await sessionCall(io, 'browser', { action: 'start' }, config)
  if (!started.ok) return { check: { id: 'browser', passed: false, detail: started.text || 'The dev server did not start.' }, screen }
  for (const step of browserScript(screen)) {
    if (step.action === 'screenshot') {
      const shot = await sessionCall(io, 'browser', { action: 'screenshot', path: step.path ?? screenshotPath(screen.id) }, config)
      if (!shot.ok) return { check: { id: 'browser', passed: false, detail: shot.text || 'The screenshot could not be saved.' }, screen }
      continue
    }
    const result = await sessionCall(io, 'browser', browserInput(step), config)
    if (!result.ok) return { check: { id: 'browser', passed: false, detail: result.text || 'The browser action failed.' }, screen }
    if (step.expect && !result.text.includes(step.expect)) {
      const detail = step.action === 'visible'
        ? `The screen marker ${step.selector} was not visible.`
        : `Expected ${step.expect}.`
      return { check: { id: 'browser', passed: false, detail }, screen }
    }
  }
  return { check: { id: 'browser', passed: true, detail: 'The browser action matched the spec.' }, screen }
}

async function runVisual(screen: SpecScreen, io: SessionIO): Promise<CheckResult> {
  const reference = io.frameImage(screen.id)
  const shot = screenshotPath(screen.id)
  if (!reference) return { id: 'screenshot', passed: false, detail: 'Import the frame image again.' }
  const judged = await io.judge(shot, reference)
  if (!judged.ok) return { id: 'screenshot', passed: false, detail: judged.message || 'The screenshot could not be judged.' }
  if (!judged.match) return { id: 'screenshot', passed: false, detail: judged.differences[0] || 'The screenshot does not match the Figma frame.' }
  return { id: 'screenshot', passed: true, detail: 'The screenshot matches the Figma frame.' }
}

async function commitTask(files: string[], title: string, config: GenerationConfig, io: SessionIO): Promise<string> {
  if (files.length === 0) return 'Nothing to commit.'
  const result = await sessionCall(io, 'git_commit', { paths: files.join('\n'), message: title }, config)
  if (!result.ok) return result.text || 'The commit failed.'
  return ''
}

async function sessionCall(
  io: SessionIO,
  name: string,
  values: Record<string, string>,
  config: GenerationConfig,
  allow: readonly string[] = []
): Promise<ToolResult> {
  const rejection = reviewSession(name, values, config, allow)
  if (rejection) return { ok: false, text: rejection }
  return io.call(name, values)
}

function reviewSession(name: string, values: Record<string, string>, config: GenerationConfig, allow: readonly string[]): string | null {
  if (name === 'read_file' || name === 'list_tree') return name === 'list_tree' ? (safeList(values.path ?? '.') ? null : `Rejected ${values.path}.`) : reviewRead(values.path ?? '')
  if (name === 'edit_file') return reviewEdit(values.path ?? '', allow.length > 0 ? allow : splitArgs(values.allow))
  if (name === 'diagnostics') return splitArgs(values.paths).every((file) => reviewRead(file) === null) ? null : 'Rejected diagnostics path.'
  if (name === 'shell') return reviewShell(values.role === 'model' ? 'model' : 'session', values.command ?? '', splitArgs(values.args), config)
  if (name === 'ensure_dir') return reviewEnsureDir(values.path ?? '', config.directories)
  if (name === 'browser') return reviewBrowser(values)
  if (name === 'git_commit') return reviewGit(splitArgs(values.paths))
  return 'Unknown tool.'
}

function safeList(relative: string): boolean {
  return relative === '.' || relative === 'src' || reviewRead(relative) === null
}

function browserInput(step: { action: string; url?: string; selector?: string; value?: string; path?: string }): Record<string, string> {
  return {
    action: step.action,
    url: step.url ?? '',
    selector: step.selector ?? '',
    value: step.value ?? '',
    path: step.path ?? ''
  }
}

function systemPrompt(task: GenerationTask, spec: ProjectSpec, failure = ''): string {
  const files = writableFiles(task, spec, failure)
  return [
    'Return one JSON object and nothing else.',
    'Tools are search_spec, read_frame, read_operation, read_file, edit_file, diagnostics, shell, and ask_user.',
    'When writing a file, return {"path":"the file","contents":"the full file"}.',
    'Use fetch in the named file. Do not import a project file that does not exist.',
    'The file must contain the HTTP method and path from the spec, such as GET and /page.',
    'shell runs npm run build and no other command.',
    'ask_user input is question. Use it only when you need a decision from the user.',
    'Put data-screen on the screen root, data-field on each field, and data-action on each action, using the ids from the spec.',
    'A message does not mark the task verified. The checks do.',
    `Task ${task.id}. Files: ${files.join(', ') || 'none'}. Checks: ${task.checks.join(', ') || 'none'}.`,
    'When a check fails, edit the files named in the error and the checks run again.',
    task.kind === 'verify' ? 'When a check fails, write the missing screen. Do not ask the user.' : ''
  ].filter(Boolean).join(' ')
}

function userPrompt(task: GenerationTask, spec: ProjectSpec, screen: SpecScreen | null, context: TaskContext | undefined, summary: string, failure: string): string {
  const parts = [screen ? `Generate ${task.title} for ${screen.name} ${screen.route ?? ''}.` : `Generate ${task.title}.`, summary]
  if (screen) parts.push(JSON.stringify({ id: screen.id, route: screen.route, fields: screen.fields, actions: screen.actions, frames: screen.frames }))
  const calls = requiredCalls(task, screen)
  if (calls.length > 0) parts.push(`The file must contain ${calls.join(' and ')}. Use fetch in this file. Do not import a local file unless it already exists.`)
  if (context) parts.push(JSON.stringify(context))
  if (!screen && !context) parts.push(task.files.join(', '))
  if (failure) parts.push(`The previous attempt failed:\n${failure}`)
  if (failure.includes('Cannot find module')) parts.push('Remove the missing import. Keep the fetch call in this file.')
  if (/no exported member|TS2614|TS2305/.test(failure)) parts.push('The import does not match the export. Change the import to the export that exists, or add the missing export in the file named by the error. The checks run again after the edit.')
  if (task.kind === 'verify' && failure) parts.push(screenRepairOrder(task, spec))
  if (spec.screens.length === 0) parts.push('No screen is ready.')
  return parts.filter(Boolean).join('\n\n')
}

function writableFiles(task: GenerationTask, spec: ProjectSpec, failure = ''): string[] {
  const files = [...task.files]
  if (task.kind === 'verify') {
    const screen = spec.screens.find((item) => item.id === task.screenId)
    if (screen) {
      for (const file of [`src/components/screens/${pascalName(screen.name)}Screen.tsx`, 'src/App.tsx']) {
        if (!files.includes(file)) files.push(file)
      }
    }
  }
  for (const file of filesInFailure(failure)) {
    if (!files.includes(file)) files.push(file)
  }
  return files
}

function filesInFailure(failure: string): string[] {
  const found: string[] = []
  for (const match of failure.matchAll(/src\/[A-Za-z0-9_./-]+\.tsx?/g)) {
    const file = match[0]
    if (safeRelative(file) && !found.includes(file)) found.push(file)
  }
  return found
}

function screenRepairOrder(task: GenerationTask, spec: ProjectSpec): string {
  const screen = spec.screens.find((item) => item.id === task.screenId)
  const files = writableFiles(task, spec)
  const marker = screen ? `data-screen="${screen.id}"` : 'data-screen'
  const route = screen?.route || '/'
  return `Do not ask the user. Write the missing screen in ${files.join(' and ')}. Put ${marker} on the screen root and render that screen at ${route}.`
}

function requiredCalls(task: GenerationTask, screen: SpecScreen | null): string[] {
  if (!screen) return []
  const ids = new Set(task.operationIds)
  const calls = [
    ...screen.queries.filter((query) => ids.size === 0 || ids.has(query.operationId)).map((query) => `${query.method} ${query.path}`),
    ...screen.actions.flatMap((action) => action.call && (ids.size === 0 || ids.has(action.call.operationId)) ? [`${action.call.method} ${action.call.path}`] : [])
  ]
  return calls.filter((call) => call.trim().length > 1)
}

async function missingImport(file: string, contents: string, io: SessionIO, config: GenerationConfig): Promise<string | null> {
  for (const specifier of relativeImports(contents)) {
    const candidates = importCandidates(file, specifier)
    let found = false
    for (const candidate of candidates) {
      const read = await sessionCall(io, 'read_file', { path: candidate }, config)
      if (read.ok && read.text.trim().length > 0) {
        found = true
        break
      }
    }
    if (!found) return `Do not import ${specifier}. That file does not exist. Use fetch in ${file} and include the method and path from the spec.`
  }
  return null
}

function relativeImports(contents: string): string[] {
  return [...contents.matchAll(/(?:from|import)\s+['"](\.[^'"]+)['"]/g)].map((match) => match[1] ?? '').filter(Boolean)
}

function importCandidates(file: string, specifier: string): string[] {
  const dir = file.split('/').slice(0, -1).join('/')
  const base = normalizeRelative(dir, specifier)
  if (!base) return []
  return ['', '.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx'].map((suffix) => `${base}${suffix}`)
}

function normalizeRelative(dir: string, specifier: string): string {
  const parts = [...(dir ? dir.split('/') : []), ...specifier.split('/')]
  const stack: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (stack.length === 0) return ''
      stack.pop()
      continue
    }
    stack.push(part)
  }
  return stack.join('/')
}

function searchSpec(spec: ProjectSpec, query: string): ProjectSpec['screens'] {
  const needle = query.trim().toLowerCase()
  if (!needle) return spec.screens
  return spec.screens.filter((screen) => screen.name.toLowerCase().includes(needle) || screen.id.toLowerCase() === needle)
}

function readFrame(spec: ProjectSpec, screenId: string, role: string): unknown {
  const screen = spec.screens.find((item) => item.id === screenId)
  return screen?.frames.find((frame) => frame.role === role) ?? null
}

function scaffoldDone(state: GenerationRunState, taskId: string): boolean {
  return state.scaffoldSteps.includes(taskId)
}

function dependencyDone(state: GenerationRunState, graph: TaskGraph, id: string): boolean {
  if (id === 'empty-build') return state.emptyBuild || state.scaffoldSteps.includes('empty-build')
  if (state.verified.includes(id) || state.scaffoldSteps.includes(id)) return true
  const task = graph.tasks.find((item) => item.id === id)
  return task?.kind === 'scaffold' && state.emptyBuild
}

function copyState(state: GenerationRunState): GenerationRunState {
  return {
    emptyBuild: state.emptyBuild,
    verified: [...state.verified],
    scaffoldSteps: [...state.scaffoldSteps],
    blocked: state.blocked ? { ...state.blocked } : null
  }
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function rejectionMessage(file: string): string {
  return `Rejected ${file}.`
}
