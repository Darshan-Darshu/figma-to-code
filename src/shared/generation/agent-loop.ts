// The `task` command verifies one named task. The generation run is the session in run.ts.
import { evaluateChecks } from './checks.js'
import { stylesheetForCriteria } from './token-css.js'
import { generationAllowed } from './config.js'
import type { CheckResult, CompleteTurn, GenerationConfig, GenerationTask, ProjectSpec, RunCommand, TaskContext, TaskGraph, ToolCall } from './types.js'

const TURN_LIMIT = 8

export interface AgentWorkspace {
  read(file: string): Promise<string | null>
  write(file: string, contents: string): Promise<void>
  run: RunCommand
}

export interface AgentResult {
  status: 'verified' | 'blocked' | 'failed'
  message: string
  checks: CheckResult[]
  files: string[]
}

export async function runGenerationTask(input: {
  spec: ProjectSpec
  config: GenerationConfig
  graph: TaskGraph
  taskId: string
  complete: CompleteTurn
  workspace: AgentWorkspace
  emptyBuildPassed: boolean
  verified?: ReadonlySet<string>
  context?: TaskContext
}): Promise<AgentResult> {
  const gate = generationAllowed(input.spec, input.config)
  if (!gate.ok) return { status: 'blocked', message: gate.message, checks: [], files: [] }
  const task = input.graph.tasks.find((item) => item.id === input.taskId)
  if (!task) return { status: 'failed', message: 'That generation task does not exist.', checks: [], files: [] }
  if (task.kind === 'scaffold') return { status: 'blocked', message: 'Scaffold tasks run in the terminal before the agent starts.', checks: [], files: [] }
  if (!input.emptyBuildPassed) return { status: 'blocked', message: 'The empty project check has not passed.', checks: [], files: [] }
  const done = new Set(input.verified ?? [])
  for (const dependency of task.dependsOn) {
    if (dependency === 'empty-build' || done.has(dependency)) continue
    if (await writeTokenDependency(input.graph, dependency, input.spec, input.workspace)) {
      done.add(dependency)
      continue
    }
    return { status: 'blocked', message: `Waiting for ${dependency}.`, checks: [], files: [] }
  }
  if (task.checks.includes('design-tokens')) {
    const written = await writeTokenTask(task, input.spec, input.workspace)
    if (written) return written
  }
  const messages: { role: 'system' | 'user' | 'assistant'; content: string }[] = [
    { role: 'system', content: systemPrompt(task) },
    { role: 'user', content: input.context ? JSON.stringify(input.context) : taskPrompt(input.spec, task) }
  ]
  const written: string[] = []
  let verifyCode: number | null = null
  for (let turn = 0; turn < TURN_LIMIT; turn += 1) {
    const response = await input.complete(messages)
    if (response.tool) {
      const observation = await applyTool(response.tool, task, input, written, (code) => {
        verifyCode = code
      })
      messages.push({ role: 'assistant', content: JSON.stringify(response) })
      messages.push({ role: 'user', content: observation })
      const checks = evaluateChecks(task, input.spec, await readFiles(input.workspace, task.files), verifyCode)
      if (checks.length > 0 && checks.every((check) => check.passed)) {
        return { status: 'verified', message: 'The task checks passed.', checks, files: written }
      }
      continue
    }
    if (task.kind === 'verify' && verifyCode === null) {
      const result = await input.workspace.run(input.config.verify.command, input.config.verify.args, '.')
      verifyCode = result.code
    }
    const checks = evaluateChecks(task, input.spec, await readFiles(input.workspace, task.files), verifyCode)
    if (checks.length > 0 && checks.every((check) => check.passed)) {
      return { status: 'verified', message: 'The task checks passed.', checks, files: written }
    }
    return { status: 'failed', message: response.message || 'The task checks failed.', checks, files: written }
  }
  const checks = evaluateChecks(task, input.spec, await readFiles(input.workspace, task.files), verifyCode)
  return { status: 'failed', message: 'The agent stopped before the checks passed.', checks, files: written }
}

async function writeTokenDependency(graph: TaskGraph, id: string, spec: ProjectSpec, workspace: AgentWorkspace): Promise<boolean> {
  const task = graph.tasks.find((item) => item.id === id)
  if (!task?.checks.includes('design-tokens')) return false
  const written = await writeTokenTask(task, spec, workspace)
  return written?.status === 'verified'
}

async function writeTokenTask(task: GenerationTask, spec: ProjectSpec, workspace: AgentWorkspace): Promise<AgentResult | null> {
  const contents = stylesheetForCriteria(task.acceptanceCriteria)
  const file = task.files[0]
  if (!contents || !file) return null
  await workspace.write(file, contents)
  const checks = evaluateChecks(task, spec, await readFiles(workspace, task.files), 0)
  if (!checks.every((check) => check.passed)) return null
  return { status: 'verified', message: 'The task checks passed.', checks, files: [file] }
}

function systemPrompt(task: GenerationTask): string {
  return [
    'Return one JSON object and nothing else.',
    'Use {"tool":{"name":"search_spec","input":{"query":"Login"}}} to read the spec.',
    'Tools are search_spec, read_frame, read_operation, read_file, edit_file, and shell.',
    'edit_file input is path and contents. Write only the files named for this task.',
    'shell runs the project check and no other command.',
    'A message does not mark the task verified. The checks do.',
    `Task ${task.id}. Files: ${task.files.join(', ') || 'none'}. Checks: ${task.checks.join(', ') || 'none'}.`
  ].join(' ')
}

function taskPrompt(spec: ProjectSpec, task: GenerationTask): string {
  const screen = spec.screens.find((item) => item.id === task.screenId)
  return screen ? `Generate ${task.title} for ${screen.name} ${screen.route ?? ''}.` : `Generate ${task.title}.`
}

async function applyTool(
  tool: ToolCall,
  task: GenerationTask,
  input: { spec: ProjectSpec; config: GenerationConfig; workspace: AgentWorkspace },
  written: string[],
  setVerify: (code: number) => void
): Promise<string> {
  if (tool.name === 'search_spec') return JSON.stringify(searchSpec(input.spec, tool.input.query ?? ''))
  if (tool.name === 'read_frame') return JSON.stringify(readFrame(input.spec, tool.input.screenId ?? task.screenId ?? '', tool.input.role ?? 'default'))
  if (tool.name === 'read_operation') return JSON.stringify(input.spec.operations.find((operation) => operation.id === (tool.input.operationId ?? task.operationIds[0] ?? '')) ?? null)
  if (tool.name === 'read_file') {
    const file = tool.input.path ?? ''
    if (!task.files.includes(file)) return `Rejected ${file}.`
    return (await input.workspace.read(file)) ?? ''
  }
  if (tool.name === 'edit_file') {
    const file = tool.input.path ?? ''
    if (!task.files.includes(file)) return `Rejected ${file}.`
    await input.workspace.write(file, tool.input.contents ?? '')
    if (!written.includes(file)) written.push(file)
    return `Wrote ${file}.`
  }
  if (tool.name === 'shell') {
    const command = tool.input.command || input.config.verify.command
    const args = tool.input.args ?? input.config.verify.args.join(' ')
    if (command !== input.config.verify.command || args !== input.config.verify.args.join(' ')) {
      return 'Only the project check command can run.'
    }
    const result = await input.workspace.run(input.config.verify.command, input.config.verify.args, '.')
    setVerify(result.code)
    return result.code === 0 ? 'The project check passed.' : result.stderr || 'The project check failed.'
  }
  return 'Unknown tool.'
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

async function readFiles(workspace: AgentWorkspace, files: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  for (const file of files) map.set(file, (await workspace.read(file)) ?? '')
  return map
}

export function memoryWorkspace(run: RunCommand = async () => ({ code: 0, stdout: '', stderr: '' })): { workspace: AgentWorkspace; files: Map<string, string> } {
  const files = new Map<string, string>()
  return {
    files,
    workspace: {
      async read(file) {
        return files.get(file) ?? null
      },
      async write(file, contents) {
        files.set(file, contents)
      },
      run
    }
  }
}
