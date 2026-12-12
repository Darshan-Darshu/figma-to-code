import { missingPackages, reviewBrowser, reviewEdit, reviewEnsureDir, reviewGit, reviewRead, reviewShell, safeRelative, splitArgs } from './allow.js'
import { summarizeCodebase } from './codebase.js'
import { dependencyInstallCommands, generationAllowed } from './config.js'
import { evaluateChecks } from './checks.js'
import { browserScript, firstProblemText, lineChange, screenshotGate, screenshotPath, visualVerdict } from './gates.js'
import { contractPrompt, sectionClassOf, type DesignContract } from './design-contract.js'
import { compareMeasurement, formatIssue, parseMeasurement } from './measure.js'
import { patchContents } from './patch.js'
import { renderPrompt } from './prompt-budget.js'
import { missingMemberImport, repairAppRoutes, repairKnownIssues, repairMissingControl } from './repair.js'
import { knownUiSources } from './known-ui.js'
import { knownRequestSource } from './request-client.js'
import { stylesheetForCriteria } from './token-css.js'
import { regionBrief } from './regions.js'
import { classifyToolResult, rememberRejection } from './tool-result.js'
import { projectFrameworkError, projectReady } from './adapter.js'
import { pascalName, screenComponentFile, screenStyleFile } from './task-graph.js'
import type { GenerationEvent, ToolCode, ToolResult } from './protocol.js'
import type { CheckResult, CompleteTurn, GenerationConfig, GenerationTask, ModelTurn, ProjectSpec, SpecScreen, TaskContext, TaskGraph } from './types.js'

export const WRITE_TURN_LIMIT = 8
export const FIX_CYCLE_LIMIT = 24
export const STALL_EDITS = 3
export const ATTEMPT_LIMIT = 4

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface StallState {
  fingerprint: string
  edits: number
  idle: number
  attempts: number
}

export type UnitState = 'pending' | 'implementing' | 'gate_failed' | 'measuring' | 'correcting' | 'passed' | 'stuck' | 'blocked'

export interface UnitRecord {
  state: UnitState
  rejections: string[]
}

const UNIT_STATES = new Set<UnitState>(['pending', 'implementing', 'gate_failed', 'measuring', 'correcting', 'passed', 'stuck', 'blocked'])

export interface GenerationRunState {
  emptyBuild: boolean
  verified: string[]
  written: string[]
  missed: string[]
  phase: 'write' | 'fix'
  scaffoldSteps: string[]
  blocked: { taskId: string; reason: string } | null
  transcript: { taskId: string; messages: ChatMessage[] } | null
  units: Record<string, UnitRecord>
}

export interface SessionIO {
  emit(event: GenerationEvent): void
  call(name: string, input: Record<string, string>): Promise<ToolResult>
  complete: CompleteTurn
  judge(screenshotPath: string, referencePath: string, regions?: string): Promise<{ ok: true; match: boolean; differences: string[] } | { ok: false; message: string }>
  frameImage(screenId: string): string | null
  frameTree(screenId: string): string
  describeFrame(screenId: string): Promise<string>
  designContract?(screenId: string): DesignContract | null
  pixels?(screenshotPath: string, referencePath: string): Promise<number | null>
  cancelled(): boolean
  takeAnswer(): string
  waitForAnswer(): Promise<void>
}

const IGNORED_ROOT = new Set(['generation-state.json', '.figma-blueprint.json', '.generation'])

function rootEntries(text: string): Set<string> {
  return new Set(text.split('\n').map((item) => item.trim()).filter((item) => item && !IGNORED_ROOT.has(item)))
}

function reactProjectReady(entries: Set<string>, framework = 'react'): boolean {
  return projectReady(framework, entries)
}

export function emptyRunState(): GenerationRunState {
  return { emptyBuild: false, verified: [], written: [], missed: [], phase: 'write', scaffoldSteps: [], blocked: null, transcript: null, units: {} }
}

export function nextStall(state: StallState, failure: string, edited: boolean): { state: StallState; stuck: boolean } {
  if (!failure) return { state: { fingerprint: '', edits: 0, idle: 0, attempts: 0 }, stuck: false }
  const attempts = (state.attempts ?? 0) + 1
  const next = failure === state.fingerprint
    ? edited
      ? { fingerprint: failure, edits: state.edits + 1, idle: 0, attempts }
      : { fingerprint: failure, edits: state.edits, idle: state.idle + 1, attempts }
    : { fingerprint: failure, edits: edited ? 1 : 0, idle: edited ? 0 : 1, attempts }
  return { state: next, stuck: next.edits >= STALL_EDITS || next.idle >= STALL_EDITS || attempts >= ATTEMPT_LIMIT }
}

export function readRunState(value: unknown): GenerationRunState {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const blocked = record.blocked
  const parsed = blocked && typeof blocked === 'object' ? (blocked as Record<string, unknown>) : null
  const verified = strings(record.verified)
  return {
    emptyBuild: record.emptyBuild === true,
    verified,
    written: record.written === undefined ? [...verified] : strings(record.written),
    missed: strings(record.missed),
    phase: record.phase === 'fix' ? 'fix' : 'write',
    scaffoldSteps: strings(record.scaffoldSteps),
    blocked: parsed && typeof parsed.taskId === 'string' && typeof parsed.reason === 'string' ? { taskId: parsed.taskId, reason: parsed.reason } : null,
    transcript: readTranscript(record.transcript),
    units: readUnits(record.units)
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
      const ready = listed.ok && reactProjectReady(rootEntries(listed.text), input.config.framework)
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

  const stopped = await writeAllTasks(input, state, io, save, finish)
  if (stopped) return stopped
  return fixProject(input, state, io, finish)
}

async function runScaffoldStep(task: GenerationTask, config: GenerationConfig, io: SessionIO): Promise<{ ok: boolean; detail: string }> {
  if (task.id === 'create-project') {
    const listed = await sessionCall(io, 'list_tree', { path: '.' }, config)
    if (!listed.ok) return { ok: false, detail: listed.text || 'The project folder could not be read.' }
    const entries = rootEntries(listed.text)
    if (config.frontendProfileVersion && entries.has('package.json')) {
      const read = await sessionCall(io, 'read_file', { path: 'package.json' }, config)
      try {
        const issue = !read.ok ? 'package.json could not be read.' : projectFrameworkError(config.framework, JSON.parse(read.text))
        if (issue) return { ok: false, detail: issue }
      } catch { return { ok: false, detail: 'package.json is invalid.' } }
      if (!projectReady(config.framework, entries)) return { ok: false, detail: 'The existing framework configuration is incomplete.' }
    }
    if (reactProjectReady(entries, config.framework)) {
      return { ok: true, detail: 'The project is already in this folder.' }
    }
    return shellStep(io, config, config.create)
  }
  if (task.id === 'install-packages') {
    for (const command of dependencyInstallCommands(config)) {
      const installed = await shellStep(io, config, command)
      if (!installed.ok) return installed
    }
    return { ok: true, detail: 'Approved packages installed.' }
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
      if (config.frontendProfileVersion && file.path === 'vitest.generation.mts') {
        const existing = await sessionCall(io, 'read_file', { path: file.path }, config)
        if (existing.ok) {
          if (existing.text !== file.contents) return { ok: false, detail: `${file.path} already exists with different contents; it was not overwritten.` }
          continue
        }
        if (!/not found|ENOENT|does not exist/i.test(existing.text)) return { ok: false, detail: existing.text }
      }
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

async function shellStep(io: SessionIO, config: GenerationConfig, command: { command: string; args: string[] }): Promise<{ ok: boolean; detail: string }> {
  const result = await sessionCall(io, 'shell', { command: command.command, args: command.args.join('\n'), role: 'session' }, config)
  if (!result.ok) return { ok: false, detail: result.text || 'The command failed.' }
  return { ok: true, detail: result.text || 'The command passed.' }
}

type SessionResult = { code: number; message: string; state: GenerationRunState }
type Finish = (code: number, message: string) => Promise<SessionResult>
type Save = () => Promise<void>

interface SelectedFailure {
  taskId: string
  message: string
  files: string[]
  visual?: boolean
}

type WriteOutcome = { status: 'written' | 'missed' | 'blocked' | 'cancelled'; message: string }

async function writeAllTasks(
  input: { spec: ProjectSpec; config: GenerationConfig; graph: TaskGraph; contexts?: Record<string, TaskContext | undefined> },
  state: GenerationRunState,
  io: SessionIO,
  save: Save,
  finish: Finish
): Promise<SessionResult | null> {
  const tasks = input.graph.tasks.filter((task) => task.kind === 'ui' || task.kind === 'integration')
  if (state.phase === 'fix') {
    for (const task of tasks) {
      const missed = state.missed.includes(task.id) && !state.written.includes(task.id) && !state.verified.includes(task.id)
      io.emit({ kind: 'task', id: task.id, state: missed ? 'blocked' : 'written' })
    }
    return null
  }
  const planned = plannedFiles(input.graph)
  for (const task of tasks) {
    if (state.verified.includes(task.id) || state.written.includes(task.id)) {
      if (!state.written.includes(task.id)) state.written.push(task.id)
      io.emit({ kind: 'task', id: task.id, state: 'written' })
      continue
    }
    if (state.missed.includes(task.id)) {
      io.emit({ kind: 'task', id: task.id, state: 'blocked' })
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
    const outcome = await runWriteTask(task, input, io, planned)
    if (outcome.status === 'cancelled') {
      io.emit({ kind: 'status', mode: 'stopped', label: 'Stopped' })
      return finish(0, 'Stopped.')
    }
    if (outcome.status === 'blocked') {
      io.emit({ kind: 'trace', taskId: task.id, tone: 'note', line: outcome.message })
      state.blocked = { taskId: task.id, reason: outcome.message }
      state.transcript = null
      io.emit({ kind: 'task', id: task.id, state: 'blocked' })
      io.emit({ kind: 'status', mode: 'blocked', label: 'Blocked' })
      return finish(1, outcome.message)
    }
    if (outcome.status === 'missed') {
      if (!state.missed.includes(task.id)) state.missed.push(task.id)
      state.blocked = { taskId: task.id, reason: outcome.message }
      setUnit(state, task.id, 'blocked')
      io.emit({ kind: 'trace', taskId: task.id, tone: 'note', line: outcome.message })
      io.emit({ kind: 'task', id: task.id, state: 'blocked' })
      io.emit({ kind: 'status', mode: 'blocked', label: 'Blocked' })
      await save()
      if (state.written.length === 0) return finish(1, outcome.message)
      state.phase = 'fix'
      return null
    }
    if (!state.written.includes(task.id)) state.written.push(task.id)
    state.blocked = null
    setUnit(state, task.id, 'implementing')
    io.emit({ kind: 'task', id: task.id, state: 'written' })
    await save()
    const owned = await failureOnTask(task, input, io)
    if (owned) {
      state.phase = 'fix'
      setUnit(state, task.id, 'gate_failed')
      await save()
      return null
    }
  }
  state.phase = 'fix'
  state.blocked = null
  await save()
  return null
}

async function runWriteTask(
  task: GenerationTask,
  input: { spec: ProjectSpec; config: GenerationConfig; contexts?: Record<string, TaskContext | undefined> },
  io: SessionIO,
  planned: ReadonlySet<string>
): Promise<WriteOutcome> {
  io.emit({ kind: 'task', id: task.id, state: 'active' })
  io.emit({ kind: 'status', mode: 'running', label: `Writing ${task.title}` })
  if (await writeKnownFile(task, input.spec, input.config, io)) return { status: 'written', message: '' }
  if (await taskFilesReady(task, input.spec, input.config, io)) return { status: 'written', message: '' }
  const summary = await writeSummary(task, input.config, io)
  const screen = input.spec.screens.find((item) => item.id === task.screenId) ?? null
  let messages: ChatMessage[] = [
    { role: 'system', content: writeSystemPrompt(task, input.spec) },
    { role: 'user', content: userPrompt(task, input.spec, screen, input.contexts?.[task.id], summary, '', contractText(screen, task, io)) }
  ]
  for (let turn = 0; turn < WRITE_TURN_LIMIT; turn += 1) {
    if (io.cancelled()) return { status: 'cancelled', message: 'Stopped.' }
    let response = await io.complete(messages)
    if (io.cancelled()) return { status: 'cancelled', message: 'Stopped.' }
    if (response.failed && !response.timedOut) response = await io.complete(messages)
    if (io.cancelled()) return { status: 'cancelled', message: 'Stopped.' }
    if (response.failed) {
      if (response.timedOut && (await writeKnownFile(task, input.spec, input.config, io))) return { status: 'written', message: '' }
      return { status: 'blocked', message: response.message || 'The model did not answer.' }
    }
    if (response.tool?.name === 'ask_user') {
      const question = (response.tool.input.question || '').trim()
      if (!question) {
        messages = promptWindow(messages, response, 'Write the files named for this task.')
        continue
      }
      io.emit({ kind: 'question', taskId: task.id, text: question })
      io.emit({ kind: 'status', mode: 'needs_you', label: 'Needs you' })
      await io.waitForAnswer()
      if (io.cancelled()) return { status: 'cancelled', message: 'Stopped.' }
      messages = promptWindow(messages, response, io.takeAnswer())
      io.emit({ kind: 'status', mode: 'running', label: `Writing ${task.title}` })
      continue
    }
    if (response.tool && (response.tool.name === 'diagnostics' || response.tool.name === 'shell' || response.tool.name === 'browser_check')) {
      messages = promptWindow(messages, response, 'Write the files. Checks run after every screen is written.')
      continue
    }
    if (response.tool) {
      const applied = await applyWriteTool(response.tool, task, input, io, planned)
      if (applied.edited && (await taskFilesReady(task, input.spec, input.config, io))) return { status: 'written', message: '' }
      messages = promptWindow(messages, response, applied.text)
      continue
    }
    if (await taskFilesReady(task, input.spec, input.config, io)) return { status: 'written', message: '' }
    const missing = await missingTaskFiles(task, input.config, io)
    messages = promptWindow(messages, response, `Write the missing files: ${missing.join(', ') || task.files.join(', ')}.`)
  }
  return { status: 'missed', message: 'The file was not written.' }
}

async function fixProject(
  input: { spec: ProjectSpec; config: GenerationConfig; graph: TaskGraph },
  state: GenerationRunState,
  io: SessionIO,
  finish: Finish
): Promise<SessionResult> {
  const planned = plannedFiles(input.graph)
  let stall: StallState = { fingerprint: '', edits: 0, idle: 0, attempts: 0 }
  let acted = false
  let started = false
  let resumeTask = state.transcript?.taskId ?? ''
  let lastMessages: ChatMessage[] = []
  let rejections: string[] = []
  for (let cycle = 0; cycle < FIX_CYCLE_LIMIT; cycle += 1) {
    if (io.cancelled()) {
      io.emit({ kind: 'status', mode: 'stopped', label: 'Stopped' })
      return finish(0, 'Stopped.')
    }
    const failure = await selectFailure(input, io, state)
    if (!failure) return verifyProject(input, state, io, finish)
    if (started) {
      const decision = nextStall(stall, failure.message, acted)
      stall = decision.state
      if (stall.edits >= STALL_EDITS || stall.idle >= STALL_EDITS) return stuckFix(state, io, failure, lastMessages, finish)
    }
    started = true
    acted = false
    io.emit({ kind: 'status', mode: 'running', label: 'Fixing' })
    setUnit(state, failure.taskId, 'correcting', rejections)
    io.emit({ kind: 'task', id: failure.taskId, state: 'repairing' })
    io.emit({ kind: 'trace', taskId: failure.taskId, tone: 'check', line: failure.message })
    const owner = input.graph.tasks.find((item) => item.id === failure.taskId)
    if (owner && await writeKnownFile(owner, input.spec, input.config, io, failure.message)) {
      acted = true
      continue
    }
    const packageName = missingPackages(failure.message)[0]
    if (packageName) {
      const owner = input.graph.tasks.find((task) => task.id === failure.taskId) ?? input.graph.tasks.find((task) => task.kind !== 'scaffold')
      if (!owner) return finish(1, failure.message)
      io.emit({ kind: 'trace', taskId: failure.taskId, tone: 'note', line: `Installing ${packageName}.` })
      const installed = await addPackages(owner, input.spec, input.config, io, [packageName])
      if (!installed.ok) {
        state.blocked = { taskId: failure.taskId, reason: installed.detail }
        io.emit({ kind: 'task', id: failure.taskId, state: 'blocked' })
        io.emit({ kind: 'status', mode: 'blocked', label: 'Blocked' })
        return finish(1, installed.detail)
      }
      acted = true
      continue
    }
    const target = failure.files[0] ?? ''
    if (target && (await repairOneFile(target, failure, input, io))) {
      acted = true
      continue
    }
    if (await repairMountedScreens(failure, input, io)) {
      acted = true
      continue
    }
    const bodies: string[] = []
    for (const file of failure.files) {
      const read = await sessionCall(io, 'read_file', { path: file }, input.config)
      bodies.push(read.ok ? read.text : '')
    }
    const resume = resumeTask === failure.taskId
    resumeTask = ''
    const screen = screenForFailure(input, failure)
    const messages: ChatMessage[] = [
      { role: 'system', content: fixSystemPrompt(failure.files, failure.visual === true) },
      { role: 'user', content: fixPrompt(failure, bodies, resume, failure.visual && screen ? regionBrief(screen) : '', rejections) }
    ]
    lastMessages = messages
    let response = await io.complete(messages)
    if (io.cancelled()) {
      io.emit({ kind: 'status', mode: 'stopped', label: 'Stopped' })
      return finish(0, 'Stopped.')
    }
    if (response.failed && !response.timedOut) response = await io.complete(messages)
    if (io.cancelled()) {
      io.emit({ kind: 'status', mode: 'stopped', label: 'Stopped' })
      return finish(0, 'Stopped.')
    }
    if (response.failed) {
      const message = response.message || 'The model did not answer.'
      if (message === 'Ollama did not return a generation tool call.') {
        acted = false
        continue
      }
      state.blocked = { taskId: failure.taskId, reason: message }
      state.transcript = null
      io.emit({ kind: 'trace', taskId: failure.taskId, tone: 'note', line: message })
      io.emit({ kind: 'task', id: failure.taskId, state: 'blocked' })
      io.emit({ kind: 'status', mode: 'blocked', label: 'Blocked' })
      return finish(1, message)
    }
    const tool = response.tool
    if (!tool || (tool.name !== 'edit_file' && tool.name !== 'apply_patch')) {
      acted = false
      continue
    }
    const applied = await writeEditedFile(tool, failure.files, failure.taskId, input.config, io, planned)
    acted = applied.edited
    if (!applied.edited) {
      rejections = rememberRejection(rejections, `${applied.code}: ${applied.text}`)
      setUnit(state, failure.taskId, 'correcting', rejections)
      io.emit({ kind: 'trace', taskId: failure.taskId, tone: 'note', line: applied.text })
    }
  }
  const failure = await selectFailure(input, io, state)
  if (!failure) return verifyProject(input, state, io, finish)
  return stuckFix(state, io, failure, lastMessages, finish)
}

async function stuckFix(
  state: GenerationRunState,
  io: SessionIO,
  failure: SelectedFailure,
  messages: ChatMessage[],
  finish: Finish
): Promise<SessionResult> {
  state.phase = 'fix'
  setUnit(state, failure.taskId, 'stuck')
  state.blocked = { taskId: failure.taskId, reason: failure.message }
  state.transcript = { taskId: failure.taskId, messages: messages.length > 0 ? messages.map((message) => ({ ...message })) : [{ role: 'user', content: failure.message }] }
  io.emit({ kind: 'trace', taskId: failure.taskId, tone: 'check', line: failure.message })
  io.emit({ kind: 'task', id: failure.taskId, state: 'repairing' })
  io.emit({ kind: 'status', mode: 'stuck', label: 'Stuck' })
  return finish(2, failure.message)
}

async function verifyProject(
  input: { spec: ProjectSpec; config: GenerationConfig; graph: TaskGraph },
  state: GenerationRunState,
  io: SessionIO,
  finish: Finish
): Promise<SessionResult> {
  for (const task of input.graph.tasks) {
    if (task.kind === 'scaffold') continue
    const note = await commitTask(task.files, task.title, input.config, io)
    if (note) io.emit({ kind: 'trace', taskId: task.id, tone: 'note', line: note })
    setUnit(state, task.id, 'passed')
    if (!state.verified.includes(task.id)) state.verified.push(task.id)
    io.emit({ kind: 'task', id: task.id, state: 'verified' })
  }
  state.blocked = null
  state.transcript = null
  state.phase = 'fix'
  io.emit({ kind: 'status', mode: 'verified', label: 'Verified' })
  return finish(0, 'Every generation task is verified.')
}

async function selectFailure(
  input: { spec: ProjectSpec; config: GenerationConfig; graph: TaskGraph },
  io: SessionIO,
  state?: GenerationRunState
): Promise<SelectedFailure | null> {
  const build = await sessionCall(io, 'shell', { command: input.config.verify.command, args: input.config.verify.args.join('\n'), role: 'session' }, input.config)
  if (!build.ok) {
    const message = firstProblemText(build.text) ?? (firstPlainLine(build.text) || 'The project check failed.')
    const files = filesInFailure(message)
    return { taskId: taskForFile(input.graph, files[0]), message, files }
  }
  for (const task of input.graph.tasks) {
    if (task.kind === 'scaffold' || task.kind === 'verify' || task.checks.length === 0) continue
    const files = await readTaskFiles(task, input.config, io)
    const failed = evaluateChecks(task, input.spec, files, 0).find((check) => !check.passed)
    if (failed) return { taskId: task.id, message: failed.detail, files: [...task.files] }
  }
  const passed: { task: GenerationTask; screen: SpecScreen; measured: string }[] = []
  for (const task of input.graph.tasks) {
    if (task.kind !== 'verify') continue
    const browser = await runBrowser(task, input.spec, io, input.config)
    if (!browser.check.passed || !browser.screen) {
      return { taskId: task.id, message: browser.check.detail, files: browserFiles(task, input.spec, input.config.framework) }
    }
    passed.push({ task, screen: browser.screen, measured: browser.measured })
  }
  for (const browser of passed) {
    if (state) setUnit(state, browser.task.id, 'measuring')
    const visual = await runVisual(browser.screen, io, browser.measured)
    if (!visual.passed) {
      return { taskId: browser.task.id, message: visual.detail, files: visualFiles(browser.task, input.spec, input.config.framework), visual: true }
    }
  }
  return null
}

async function failureOnTask(
  task: GenerationTask,
  input: { spec: ProjectSpec; config: GenerationConfig },
  io: SessionIO
): Promise<SelectedFailure | null> {
  if (task.files.length === 0 || task.checks.length === 0) return null
  const diagnostics = await sessionCall(io, 'diagnostics', { paths: task.files.join('\n') }, input.config)
  if (diagnostics.ok && diagnostics.text.trim()) {
    const message = firstProblemText(diagnostics.text) ?? firstPlainLine(diagnostics.text)
    if (message && ownsFailure(task, message)) return { taskId: task.id, message, files: [...task.files] }
  }
  const build = await sessionCall(io, 'shell', { command: input.config.verify.command, args: input.config.verify.args.join('\n'), role: 'session' }, input.config)
  if (!build.ok) {
    const message = firstProblemText(build.text) ?? (firstPlainLine(build.text) || 'The project check failed.')
    if (ownsFailure(task, message)) return { taskId: task.id, message, files: [...task.files] }
  }
  const files = await readTaskFiles(task, input.config, io)
  const failed = evaluateChecks(task, input.spec, files, 0).find((check) => !check.passed)
  if (!failed) return null
  return { taskId: task.id, message: failed.detail, files: [...task.files] }
}

function ownsFailure(task: GenerationTask, message: string): boolean {
  const files = filesInFailure(message)
  if (files.length === 0) return true
  return files.some((file) => task.files.includes(file))
}

async function repairOneFile(
  file: string,
  failure: SelectedFailure,
  input: { spec: ProjectSpec; config: GenerationConfig; graph: TaskGraph },
  io: SessionIO
): Promise<boolean> {
  const config = input.config
  const read = await sessionCall(io, 'read_file', { path: file }, config)
  if (!read.ok || !read.text) return false
  const screen = screenForFailure(input, failure)
  const control = screen ? repairMissingControl(read.text, failure.message, screen) : null
  const imported = control ? null : await readMissingModule(file, read.text, failure.message, config, io)
  const modules = new Map<string, string>()
  if (imported) modules.set(imported.specifier, imported.text)
  const next = control ?? repairKnownIssues(read.text, failure.message, modules)
  if (!next) {
    if (imported && !failure.files.includes(imported.path)) failure.files.push(imported.path)
    return false
  }
  const wrote = await sessionCall(io, 'edit_file', { path: file, contents: next, allow: file }, config, [file])
  if (!wrote.ok) return false
  const diff = lineChange(read.text, next)
  io.emit({ kind: 'trace', taskId: failure.taskId, tone: 'edit', line: file, path: file, added: diff.added, removed: diff.removed })
  return true
}

async function repairMountedScreens(
  failure: SelectedFailure,
  input: { spec: ProjectSpec; config: GenerationConfig },
  io: SessionIO
): Promise<boolean> {
  if (!/page\.(click|fill):|was not visible|The browser action failed/.test(failure.message)) return false
  const mounts = []
  for (const screen of input.spec.screens) {
    if (!screen.route?.startsWith('/')) continue
    const component = `${pascalName(screen.name)}Screen`
    const file = `src/components/screens/${component}.tsx`
    const read = await sessionCall(io, 'read_file', { path: file }, input.config)
    if (!read.ok || !read.text.trim()) continue
    mounts.push({ route: screen.route, component, file, source: read.text })
  }
  if (mounts.length === 0) return false
  const current = await sessionCall(io, 'read_file', { path: 'src/App.tsx' }, input.config)
  const appSource = current.ok ? current.text : ''
  const next = repairAppRoutes(appSource, mounts)
  if (!next || next === appSource) return false
  const wrote = await sessionCall(io, 'edit_file', { path: 'src/App.tsx', contents: next, allow: 'src/App.tsx' }, input.config, ['src/App.tsx'])
  if (!wrote.ok) return false
  const diff = lineChange(appSource, next)
  io.emit({ kind: 'trace', taskId: failure.taskId, tone: 'edit', line: 'src/App.tsx', path: 'src/App.tsx', added: diff.added, removed: diff.removed })
  return true
}

async function readMissingModule(
  fromFile: string,
  source: string,
  diagnostic: string,
  config: GenerationConfig,
  io: SessionIO
): Promise<{ specifier: string; path: string; text: string } | null> {
  const specifier = missingMemberImport(source, diagnostic)
  const base = specifier ? resolveRelative(fromFile, specifier) : null
  if (!specifier || !base) return null
  const candidates = /\.[cm]?[jt]sx?$/.test(base) ? [base] : [`${base}.ts`, `${base}.tsx`, `${base}.js`]
  for (const candidate of candidates) {
    if (!safeRelative(candidate)) continue
    const read = await sessionCall(io, 'read_file', { path: candidate }, config)
    if (read.ok && read.text.trim()) return { specifier, path: candidate, text: read.text }
  }
  const fallback = candidates.find((candidate) => safeRelative(candidate))
  if (!fallback) return null
  return { specifier, path: fallback, text: '' }
}

function resolveRelative(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null
  const stack = fromFile.split('/').slice(0, -1)
  for (const part of specifier.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (stack.length === 0) return null
      stack.pop()
      continue
    }
    stack.push(part)
  }
  const resolved = stack.join('/')
  return resolved && safeRelative(resolved) ? resolved : null
}

async function writeKnownFile(task: GenerationTask, spec: ProjectSpec, config: GenerationConfig, io: SessionIO, failureMessage = ''): Promise<boolean> {
  const sources = knownSources(task, spec)
  const ui = sources.length === 0 && specMiss(failureMessage) && config.framework === 'react' ? knownUiSources(task, spec) : []
  if (ui.length > 0 && !(await filesAreBlank(ui, config, io))) return false
  const chosen = sources.length > 0 ? sources : ui
  if (chosen.length === 0) return false
  for (const known of chosen) {
    const before = await sessionCall(io, 'read_file', { path: known.path }, config)
    const current = before.ok ? before.text : ''
    const wrote = await sessionCall(io, 'edit_file', { path: known.path, contents: known.contents, allow: known.path }, config, [known.path])
    if (!wrote.ok) return false
    const diff = lineChange(current, known.contents)
    io.emit({ kind: 'trace', taskId: task.id, tone: 'edit', line: known.path, path: known.path, added: diff.added, removed: diff.removed })
    io.emit({ kind: 'trace', taskId: task.id, tone: 'note', line: `Wrote ${known.path} with ${known.label}.` })
  }
  return true
}

function knownSources(task: GenerationTask, spec: ProjectSpec): { path: string; contents: string; label: string }[] {
  const request = knownRequestSource(task, spec)
  if (request) return [request]
  const token = knownTokenFile(task)
  if (token) return [token]
  const section = knownSectionFile(task)
  if (section) return [section]
  return []
}

function specMiss(message: string): boolean {
  return message.includes(' is missing') || message.includes('The component file is empty.') || message.includes('The screen has no fields.') || message.includes('The screen CSS file is not imported.') || message.includes('The screen has empty styles.')
}

async function filesAreBlank(sources: { path: string }[], config: GenerationConfig, io: SessionIO): Promise<boolean> {
  for (const source of sources) {
    const read = await sessionCall(io, 'read_file', { path: source.path }, config)
    if (read.ok && read.text.trim()) return false
  }
  return true
}

async function applyWriteTool(
  tool: NonNullable<ModelTurn['tool']>,
  task: GenerationTask,
  input: { spec: ProjectSpec; config: GenerationConfig },
  io: SessionIO,
  planned: ReadonlySet<string>
): Promise<{ text: string; edited: boolean }> {
  if (tool.name === 'search_spec') return { text: JSON.stringify(searchSpec(input.spec, tool.input.query ?? '')), edited: false }
  if (tool.name === 'read_frame') return { text: JSON.stringify(readFrame(input.spec, tool.input.screenId ?? task.screenId ?? '', tool.input.role ?? 'default')), edited: false }
  if (tool.name === 'read_screen') return { text: await readScreenEvidence(input.spec, tool.input.screenId || task.screenId || '', io), edited: false }
  if (tool.name === 'read_operation') {
    return { text: JSON.stringify(input.spec.operations.find((operation) => operation.id === (tool.input.operationId ?? task.operationIds[0] ?? '')) ?? null), edited: false }
  }
  if (tool.name === 'read_contract') return { text: contractText(input.spec.screens.find((item) => item.id === (tool.input.screenId || task.screenId)) ?? null, task, io) || 'This screen has no design contract.', edited: false }
  if (tool.name === 'read_file') {
    const file = tool.input.path ?? ''
    const rejection = reviewEdit(file, task.files)
    if (rejection) return { text: rejection, edited: false }
    const result = await sessionCall(io, 'read_file', { path: file }, input.config)
    return { text: result.ok ? result.text : result.text || `Rejected ${file}.`, edited: false }
  }
  if (tool.name === 'edit_file' || tool.name === 'apply_patch') return writeEditedFile(tool, task.files, task.id, input.config, io, planned)
  return { text: 'Write the files named for this task.', edited: false }
}

async function writeEditedFile(
  tool: NonNullable<ModelTurn['tool']>,
  allowed: string[],
  taskId: string,
  config: GenerationConfig,
  io: SessionIO,
  planned: ReadonlySet<string>
): Promise<{ text: string; edited: boolean; code: ToolCode }> {
  const file = tool.input.path ?? ''
  const rejection = reviewEdit(file, allowed)
  if (rejection) return { text: rejection, edited: false, code: 'rejected' }
  const before = await sessionCall(io, 'read_file', { path: file }, config)
  const current = before.ok ? before.text : ''
  if (tool.name === 'edit_file' && current.trim()) {
    return { text: 'This file already exists. Patch it with apply_patch.', edited: false, code: 'rejected' }
  }
  let contents = tool.input.contents ?? ''
  if (tool.name === 'apply_patch') {
    const patched = patchContents(current, tool.input.search ?? '', tool.input.replace ?? '')
    if (!patched.ok) return { text: patched.text, edited: false, code: classifyToolResult({ ok: false, text: patched.text }).code ?? 'failed' }
    contents = patched.contents
  }
  const importProblem = await missingImport(file, contents, io, config, planned)
  if (importProblem) return { text: importProblem, edited: false, code: 'rejected' }
  const wrote = await sessionCall(io, tool.name, { path: file, contents, search: tool.input.search ?? '', replace: tool.input.replace ?? '', allow: allowed.join('\n') }, config, allowed)
  if (!wrote.ok) return { text: wrote.text || rejectionMessage(file), edited: false, code: wrote.code ?? 'failed' }
  const diff = lineChange(current, contents)
  io.emit({ kind: 'trace', taskId, tone: 'edit', line: file, path: file, added: diff.added, removed: diff.removed })
  return { text: `Wrote ${file}.`, edited: true, code: 'ok' }
}

async function writeSummary(task: GenerationTask, config: GenerationConfig, io: SessionIO): Promise<string> {
  const tree = await sessionCall(io, 'list_tree', { path: 'src' }, config)
  const pkg = await sessionCall(io, 'read_file', { path: 'package.json' }, config)
  const summary = summarizeCodebase({
    packageJson: pkg.ok ? pkg.text : '',
    entries: tree.ok ? tree.text.split('\n').filter(Boolean) : []
  })
  const names = task.files.length > 0 ? `Files: ${task.files.join(', ')}` : 'Files: none'
  return [summary, names].filter(Boolean).join('\n') || 'Read the workspace.'
}

function knownTokenFile(task: GenerationTask): { path: string; contents: string; label: string } | null {
  if (!task.checks.includes('design-tokens')) return null
  const contents = stylesheetForCriteria(task.acceptanceCriteria)
  const path = task.files[0]
  if (!contents || !path) return null
  return { path, contents, label: 'design tokens' }
}

function knownSectionFile(task: GenerationTask): { path: string; contents: string; label: string } | null {
  const className = sectionClassOf(task.id)
  const path = task.files.length === 1 ? task.files[0] : ''
  if (!className || !path.endsWith('.tsx')) return null
  if (!task.checks.some((id) => id.includes('-section-region-'))) return null
  return {
    path,
    contents: `export function Section() {\n  return <section className="${className}" />\n}\n`,
    label: className
  }
}

async function taskFilesReady(task: GenerationTask, spec: ProjectSpec, config: GenerationConfig, io: SessionIO): Promise<boolean> {
  if (task.files.length === 0) return false
  if ((await missingTaskFiles(task, config, io)).length > 0) return false
  if (!task.checks.includes('design-tokens')) return true
  const files = await readTaskFiles(task, config, io)
  return evaluateChecks(task, spec, files, 0).every((check) => check.passed)
}

async function missingTaskFiles(task: GenerationTask, config: GenerationConfig, io: SessionIO): Promise<string[]> {
  const missing: string[] = []
  for (const file of task.files) {
    const read = await sessionCall(io, 'read_file', { path: file }, config)
    if (!read.ok || !read.text.trim()) missing.push(file)
  }
  return missing
}

async function readTaskFiles(task: GenerationTask, config: GenerationConfig, io: SessionIO): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  for (const file of task.files) {
    const read = await sessionCall(io, 'read_file', { path: file }, config)
    files.set(file, read.ok ? read.text : '')
  }
  return files
}

function plannedFiles(graph: TaskGraph): Set<string> {
  return new Set(graph.tasks.flatMap((task) => task.files))
}

function taskForFile(graph: TaskGraph, file: string | undefined): string {
  if (file) {
    const owner = graph.tasks.find((task) => task.files.includes(file))
    if (owner) return owner.id
  }
  return graph.tasks.find((task) => task.kind === 'verify')?.id ?? graph.tasks.find((task) => task.kind !== 'scaffold')?.id ?? 'fix'
}

function screenForFailure(input: { spec: ProjectSpec; graph: TaskGraph }, failure: SelectedFailure): SpecScreen | null {
  const task = input.graph.tasks.find((item) => item.id === failure.taskId)
  if (!task?.screenId) return null
  return input.spec.screens.find((screen) => screen.id === task.screenId) ?? null
}

function browserFiles(task: GenerationTask, spec: ProjectSpec, framework = 'react'): string[] {
  if (framework !== 'react') return task.files
  const screen = spec.screens.find((item) => item.id === task.screenId)
  if (!screen) return []
  return [screenComponentFile(screen.name), 'src/App.tsx']
}

function visualFiles(task: GenerationTask, spec: ProjectSpec, framework = 'react'): string[] {
  if (framework !== 'react') return task.files
  const screen = spec.screens.find((item) => item.id === task.screenId)
  if (!screen) return []
  return [screenComponentFile(screen.name), screenStyleFile(screen.name)]
}

function firstPlainLine(text: string): string {
  return text.split('\n').map((line) => line.trim()).find(Boolean) ?? ''
}

function fixSystemPrompt(files: string[], visual: boolean): string {
  const shared = [
    'Return one JSON object and nothing else.',
    `Return one edit_file or apply_patch for one of these files: ${files.join(', ') || 'the named file'}.`,
    'Use apply_patch when the file already has text. Use edit_file only to create a file.',
    'Do not edit any other file.'
  ]
  if (visual) {
    return [
      ...shared,
      'Add the missing regions in the screen component and its CSS file.',
      'Keep data-screen, data-field, data-action, and the existing fetch calls.'
    ].join(' ')
  }
  return ['Fix only the reported error.', ...shared].join(' ')
}

function fixPrompt(failure: SelectedFailure, bodies: string[], resume: boolean, regions = '', rejections: string[] = []): string {
  const files = failure.files.map((file, index) => `File ${file}:\n${bodies[index] ?? ''}`).join('\n\n')
  const shown = failure.visual ? firstPlainLine(failure.message) : failure.message
  const brief = regions ? `\n\nRegions:\n${regions}` : ''
  const report = failure.visual
    ? `The measured screen does not match the Figma frame:\n${shown}${brief}\n\nCorrect this issue in the screen CSS and markup. Keep the data attributes and the API calls.`
    : `The checks failed:\n${shown}\n\nPatch this error. Do not change anything else.`
  return renderPrompt([
    { id: 'error', priority: 100, text: report, truncate: 'tail' },
    { id: 'resume', priority: 95, text: resume ? 'Continue.' : '', truncate: 'drop' },
    { id: 'rejections', priority: 80, text: rejections.length > 0 ? `Rejected attempts:\n${rejections.join('\n')}` : '', truncate: 'drop' },
    { id: 'files', priority: 70, text: files, truncate: 'tail' }
  ], OBSERVATION_LIMIT).text
}

function writeSystemPrompt(task: GenerationTask, spec: ProjectSpec): string {
  const screen = spec.screens.find((item) => item.id === task.screenId) ?? null
  return [
    'Return one JSON object and nothing else.',
    'Tools are search_spec, read_frame, read_screen, read_operation, read_contract, read_file, edit_file, apply_patch, and ask_user.',
    'Use apply_patch when the file already has text. Use edit_file only to create a file.',
    'Call read_screen before the first write.',
    'To create a file, return {"path":"the file","contents":"the full file"}.',
    'To change a file, return {"name":"apply_patch","input":{"path":"the file","search":"the exact text","replace":"the new text"}}.',
    codingGuidance(screen),
    'The file must contain the HTTP method and path from the spec.',
    'ask_user input is question. Use it only for a product decision.',
    'Put data-screen on the screen root, data-field on each field, and data-action on each action, using the ids from the spec.',
    'Write every file named for this task. Do not run checks.',
    `Task ${task.id}. Files: ${task.files.join(', ') || 'none'}.`
  ].join(' ')
}

const OBSERVATION_LIMIT = 4_000

function promptWindow(messages: ChatMessage[], action: ModelTurn, observation: string): ChatMessage[] {
  const system = messages.find((message) => message.role === 'system')
  const task = messages.find((message) => message.role === 'user')
  const next: ChatMessage[] = []
  if (system) next.push(system)
  if (task) next.push(task)
  next.push({ role: 'assistant', content: shortAction(action) })
  next.push({ role: 'user', content: tail(observation, OBSERVATION_LIMIT) })
  return next
}

function shortAction(action: ModelTurn): string {
  if (action.tool) {
    const path = action.tool.input.path ?? ''
    return path ? `${action.tool.name} ${path}` : action.tool.name
  }
  return (action.message ?? '').slice(0, 200)
}

function tail(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(text.length - limit)
}

async function readScreenEvidence(spec: ProjectSpec, screenId: string, io: SessionIO): Promise<string> {
  const screen = spec.screens.find((item) => item.id === screenId) ?? null
  if (!screen) return 'The task has no screen.'
  const described = await io.describeFrame(screen.id)
  const labels = screen.visibleText.map((label) => label.path ? `${label.text} (${label.path})` : label.text)
  return [
    'Annotation',
    JSON.stringify({ id: screen.id, name: screen.name, route: screen.route, fields: screen.fields, actions: screen.actions, queries: screen.queries, frames: screen.frames, visibleText: screen.visibleText }),
    'Labels',
    labels.join('\n') || 'No visible labels.',
    'Regions',
    regionBrief(screen),
    'Screenshot',
    described || 'Import the frame image again.'
  ].join('\n\n')
}

async function runBrowser(
  task: GenerationTask,
  spec: ProjectSpec,
  io: SessionIO,
  config: GenerationConfig
): Promise<{ check: CheckResult; screen: SpecScreen | null; measured: string }> {
  const screen = spec.screens.find((item) => item.id === task.screenId) ?? null
  if (!screen) return { check: { id: 'browser', passed: false, detail: 'The task has no screen.' }, screen: null, measured: '' }
  const started = await sessionCall(io, 'browser', { action: 'start' }, config)
  if (!started.ok) return { check: { id: 'browser', passed: false, detail: started.text || 'The dev server did not start.' }, screen, measured: '' }
  let measured = ''
  for (const step of browserScript(screen)) {
    if (step.action === 'screenshot') {
      const frame = screen.frames.find((item) => item.role === 'default') ?? screen.frames[0]
      const boxes = await sessionCall(io, 'browser', {
        action: 'measure',
        width: String(frame?.bounds?.width ?? 0),
        height: String(frame?.bounds?.height ?? 0)
      }, config)
      if (boxes.ok) measured = boxes.text
      const shot = await sessionCall(io, 'browser', { action: 'screenshot', path: step.path ?? screenshotPath(screen.id) }, config)
      if (!shot.ok) return { check: { id: 'browser', passed: false, detail: shot.text || 'The screenshot could not be saved.' }, screen, measured }
      continue
    }
    const result = await sessionCall(io, 'browser', browserInput(step), config)
    if (!result.ok) {
      const detail = result.text || 'The browser action failed.'
      const selector = step.selector ? ` Selector ${step.selector}.` : ''
      return { check: { id: 'browser', passed: false, detail: `${detail}${selector}` }, screen, measured }
    }
    if (step.expect && !result.text.includes(step.expect)) {
      const detail = step.action === 'visible'
        ? `The screen marker ${step.selector} was not visible.`
        : `Expected ${step.expect}.`
      return { check: { id: 'browser', passed: false, detail }, screen, measured }
    }
  }
  return { check: { id: 'browser', passed: true, detail: 'The browser action matched the spec.' }, screen, measured }
}

async function runVisual(screen: SpecScreen, io: SessionIO, measuredText = ''): Promise<CheckResult> {
  const contract = io.designContract?.(screen.id) ?? null
  const measured = parseMeasurement(measuredText)
  const layoutIssues = contract && measured && measured.length > 0
    ? compareMeasurement(contract.nodes, measured).map((issue) => formatIssue(issue))
    : []
  if (layoutIssues.length > 0) return visualVerdict({ screenName: screen.name, layoutIssues, difference: null }).check
  return screenshotGate(screen, io)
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
  if (rejection) return classifyToolResult({ ok: false, text: rejection })
  return classifyToolResult(await io.call(name, values))
}

function reviewSession(name: string, values: Record<string, string>, config: GenerationConfig, allow: readonly string[]): string | null {
  if (name === 'read_file' || name === 'list_tree') return name === 'list_tree' ? (safeList(values.path ?? '.') ? null : `Rejected ${values.path}.`) : reviewRead(values.path ?? '')
  if (name === 'edit_file' || name === 'apply_patch') return reviewEdit(values.path ?? '', allow.length > 0 ? allow : splitArgs(values.allow))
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

export function codingGuidance(screen: SpecScreen | null): string {
  if (screen && screen.queries.length > 0) {
    return 'For a query, call useQuery({ queryKey, queryFn }) and use fetch inside queryFn. Do not pass a string to useQuery. Do not import a project file that does not exist.'
  }
  return 'Use fetch in the named file. Do not import a project file that does not exist.'
}

function userPrompt(task: GenerationTask, spec: ProjectSpec, screen: SpecScreen | null, context: TaskContext | undefined, summary: string, failure: string, contract = ''): string {
  const parts = [screen ? `Generate ${task.title} for ${screen.name} ${screen.route ?? ''}.` : `Generate ${task.title}.`, summary]
  const focus = sectionClassOf(task.id)
  const region = focus ? screen?.regions?.find((item) => item.className === focus) : undefined
  if (region) parts.push(`Implement only the ${region.name} section. Put class ${region.className} on its root.`)
  if (screen) parts.push(JSON.stringify({ id: screen.id, route: screen.route, fields: screen.fields, actions: screen.actions, frames: screen.frames, visibleText: screen.visibleText }))
  const layout = layoutBrief(task, spec, screen)
  if (layout) parts.push(layout)
  const calls = requiredCalls(task, screen)
  if (calls.length > 0) parts.push(`The file must contain ${calls.join(' and ')}. ${codingGuidance(screen)}`)
  if (context) parts.push(JSON.stringify(context))
  if (!screen && !context) parts.push(task.files.join(', '))
  if (task.checks.includes('design-tokens') && task.acceptanceCriteria.length > 0) {
    parts.push('Write these custom properties in the token file.')
    parts.push(task.acceptanceCriteria.join('\n'))
  }
  if (failure) parts.push(`The previous attempt failed:\n${failure}`)
  if (failure.includes('Cannot find module')) parts.push('Remove the missing import. Keep the fetch call in this file.')
  if (/no exported member|TS2614|TS2305/.test(failure)) parts.push('The import does not match the export. Change the import to the export that exists, or add the missing export in the file named by the error. The checks run again after the edit.')
  if (task.kind === 'verify' && failure) parts.push(screenRepairOrder(task, spec))
  if (spec.screens.length === 0) parts.push('No screen is ready.')
  if (contract) parts.push(contract)
  return parts.filter(Boolean).join('\n\n')
}

function contractText(screen: SpecScreen | null, task: GenerationTask, io: SessionIO): string {
  if (!screen) return ''
  const contract = io.designContract?.(screen.id)
  return contract ? contractPrompt(contract, sectionClassOf(task.id)) : ''
}

function layoutBrief(task: GenerationTask, spec: ProjectSpec, screen: SpecScreen | null): string {
  if (!screen || !task.checks.some((id) => id.endsWith('-layout'))) return ''
  const frame = screen.frames.find((item) => item.role === 'default') ?? screen.frames[0]
  const size = frame?.bounds ? ` ${frame.bounds.width}x${frame.bounds.height}` : ''
  const fill = frame?.fill ? ` fill ${frame.fill}` : ''
  const labels = screen.visibleText.map((label) => label.path ? `${label.text} (${label.path})` : label.text)
  const fields = responseFieldsFor(spec, screen)
  return [
    `Render the Figma frame${size}${fill}.`,
    labels.length > 0 ? `Visible labels: ${labels.join(', ')}.` : 'The screen has no visible labels.',
    fields.length > 0 ? `Response fields: ${fields.join(', ')}.` : '',
    'A mapped label shows that response field. A label with no path stays the Figma words.',
    'Do not replace the screen with a loading message or JSON.stringify of the response.',
    regionBrief(screen)
  ].filter(Boolean).join('\n')
}

function responseFieldsFor(spec: ProjectSpec, screen: SpecScreen): string[] {
  const ids = new Set([
    ...screen.queries.map((query) => query.operationId),
    ...screen.actions.flatMap((action) => action.call ? [action.call.operationId] : [])
  ])
  const names: string[] = []
  for (const operation of spec.operations) {
    if (!ids.has(operation.id)) continue
    for (const name of operation.responseFields) {
      if (!names.includes(name)) names.push(name)
    }
  }
  return names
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

async function missingImport(file: string, contents: string, io: SessionIO, config: GenerationConfig, planned: ReadonlySet<string>): Promise<string | null> {
  for (const specifier of relativeImports(contents)) {
    const candidates = importCandidates(file, specifier)
    let found = false
    for (const candidate of candidates) {
      if (planned.has(candidate)) {
        found = true
        break
      }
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
  if (state.verified.includes(id) || state.written.includes(id) || state.scaffoldSteps.includes(id)) return true
  const task = graph.tasks.find((item) => item.id === id)
  if (!task) return false
  if (task.kind === 'scaffold') return state.emptyBuild
  if (task.kind === 'verify') return task.dependsOn.every((dependency) => dependencyDone(state, graph, dependency))
  return false
}

function copyState(state: GenerationRunState): GenerationRunState {
  return {
    emptyBuild: state.emptyBuild,
    verified: [...state.verified],
    written: [...(state.written ?? [])],
    missed: [...(state.missed ?? [])],
    phase: state.phase === 'fix' ? 'fix' : 'write',
    scaffoldSteps: [...state.scaffoldSteps],
    blocked: state.blocked ? { ...state.blocked } : null,
    transcript: state.transcript ? { taskId: state.transcript.taskId, messages: state.transcript.messages.map((message) => ({ ...message })) } : null,
    units: Object.fromEntries(Object.entries(state.units ?? {}).map(([id, unit]) => [id, { state: unit.state, rejections: [...unit.rejections] }]))
  }
}

function setUnit(state: GenerationRunState, taskId: string, unitState: UnitState, rejections = state.units[taskId]?.rejections ?? []): void {
  state.units[taskId] = { state: unitState, rejections: [...rejections] }
}

function readUnits(value: unknown): Record<string, UnitRecord> {
  if (!value || typeof value !== 'object') return {}
  const units: Record<string, UnitRecord> = {}
  for (const [id, item] of Object.entries(value as Record<string, unknown>)) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (typeof record.state !== 'string' || !UNIT_STATES.has(record.state as UnitState)) continue
    units[id] = { state: record.state as UnitState, rejections: strings(record.rejections) }
  }
  return units
}

function readTranscript(value: unknown): GenerationRunState['transcript'] {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (typeof record.taskId !== 'string' || !Array.isArray(record.messages)) return null
  const messages: ChatMessage[] = []
  for (const item of record.messages) {
    if (!item || typeof item !== 'object') continue
    const message = item as Record<string, unknown>
    if ((message.role !== 'system' && message.role !== 'user' && message.role !== 'assistant') || typeof message.content !== 'string') continue
    messages.push({ role: message.role, content: message.content })
  }
  return messages.length > 0 ? { taskId: record.taskId, messages } : null
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function rejectionMessage(file: string): string {
  return `Rejected ${file}.`
}
