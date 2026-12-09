import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import readline from 'node:readline'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { completeAgentTurn, completeGenerationTurn, completeJson, describeFrameImage, judgeScreenshot } from '../agent/ollama.js'
import { agentStateText, readAgentState, runAgentHarness, type AgentIO } from '../../shared/generation/agent-harness.js'
import { parseInbound, type ToolResult } from '../../shared/generation/protocol.js'
import { compileDesignContract } from '../../shared/generation/design-contract.js'
import { frameSubtreeText } from '../../shared/generation/model.js'
import { pixelDifference } from '../../shared/generation/pixels.js'
import { readRunState, stateText, type GenerationRunState, type SessionIO } from '../../shared/generation/run.js'
import { runGenerationTask, type AgentWorkspace } from '../../shared/generation/agent-loop.js'
import { contextDocuments } from '../../shared/generation/plan-draft.js'
import { runScaffold } from '../../shared/generation/scaffold.js'
import { linkProjectFolder, publishPlanDocs } from '../../shared/generation/publish.js'
import { applyPlanUpdate, keepFramework, planFiles, readSnapshot, snapshotText, type PlanUpdate } from '../../shared/generation/snapshot.js'
import { acceptArchitectureDecision, applyPlanningAnswer, runPlanning, type CompleteJson } from '../../shared/generation/orchestrator.js'
import { emptyKnowledge, knowledgeText, readKnowledge } from '../../shared/generation/knowledge.js'
import { readSession, sessionText } from '../../shared/generation/session.js'
import { buildPlanStatus } from '../../shared/generation/panel.js'
import { allowFolderGeneration, applyPlanResult, approveFolderPlan, beginFolderPlan, bindApprovedFolder, shouldBeginFolderPlan, undoFolderPlan } from '../../shared/generation/folder-plan.js'
import { frameworkAdapter } from '../../shared/generation/adapter.js'
import { generationAllowed } from '../../shared/generation/config.js'
import { artifactFiles, createArtifact, readArtifact, sourceFingerprint, type PlanningArtifact } from '../../shared/generation/artifact.js'
import { effectiveDesign } from '../../shared/generation/effective-design.js'
import { taskContext } from '../../shared/generation/context.js'
import { scopedInput } from '../../shared/generation/scope.js'
import type { AgentMessage, AgentTurn, ToolDefinition } from '../../shared/generation/agent-tools.js'
import type { CodebaseSnapshot } from '../../shared/generation/codebase.js'
import type { DesignFile } from '../../shared/design.js'
import type { CompileInput, CompleteTurn, GenerationConfig, KnowledgeFile, PlanningSession, ProjectSpec, RunCommand, TaskContext, TaskGraph } from '../../shared/generation/types.js'

interface CliDeps {
  run?: RunCommand
  complete?: CompleteTurn
  completePlan?: CompleteJson
  completePlanAgent?: (messages: AgentMessage[], tools: ToolDefinition[]) => Promise<AgentTurn>
  sessionIo?: SessionIO & AgentIO
}

export async function runCli(argv: string[], deps: CliDeps = {}): Promise<number> {
  const [command, ...rest] = argv
  const flags = readFlags(rest)
  const blueprint = flags.blueprint
  const target = flags.target
  if (!blueprint || ((command === 'scaffold' || command === 'task' || command === 'publish' || command === 'link' || command === 'context' || command === 'plan' || command === 'run' || command === 'undo') && !target)) {
    process.stderr.write('Pass --blueprint and --target.\n')
    return 1
  }
  if (command === 'link' || command === 'publish') {
    try {
      if (command === 'link') await linkProjectFolder(blueprint, target)
      else await publishPlanDocs(blueprint, target)
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : 'The plan could not be copied.'}\n`)
      return 1
    }
    return 0
  }
  if (command === 'context') return writeContext(blueprint, target)
  if (command === 'undo') return undoCommand(blueprint, target)
  if (command === 'plan') {
    const completeAgent = deps.completePlan ? undefined : deps.completePlanAgent ?? completeAgentTurn
    return runPlanCommand(blueprint, target, flags, deps.completePlan ?? completeJson, completeAgent)
  }
  if (command === 'answer') return answerCommand(blueprint, flags)
  if (command === 'accept-decision') return decisionCommand(blueprint, flags)
  if (command === 'status' || command === 'update' || command === 'approve') return planCommand(command, blueprint, flags)
  const stored = await readStored(blueprint)
  if (!stored) {
    process.stderr.write('The generation plan could not be read.\n')
    return 1
  }
  const run = deps.run ?? spawnCommand
  if (command === 'run') return runSessionCommand(blueprint, target, stored, deps)
  if (command === 'scaffold') {
    const result = await runScaffold({ spec: stored.spec, config: stored.config, targetDir: target, run })
    process.stderr.write(`${result.message}\n`)
    if (!result.ok) return 1
    await writeFile(path.join(target, '.figma-blueprint.json'), `${JSON.stringify({ blueprintDir: path.resolve(blueprint) }, null, 2)}\n`)
    return 0
  }
  if (command === 'task') {
    const state = await readRunFile(target)
    if (!state.emptyBuild) {
      process.stderr.write('Create the project and pass the empty check before generation.\n')
      return 1
    }
    const taskId = flags.id || nextTask(stored.graph, new Set(state.verified))
    if (!taskId) {
      process.stdout.write('Every generation task is verified.\n')
      return 0
    }
    const result = await runGenerationTask({
      spec: stored.spec,
      config: stored.config,
      graph: stored.graph,
      taskId,
      complete: deps.complete ?? completeGenerationTurn,
      workspace: diskWorkspace(target, run),
      emptyBuildPassed: true,
      verified: new Set(state.verified),
      context: await readContext(blueprint, taskId)
    })
    process.stderr.write(`${result.message}\n`)
    if (result.status !== 'verified') return 1
    state.verified = [...new Set([...state.verified, taskId])]
    await writeFile(path.join(target, 'generation-state.json'), stateText(state))
    process.stdout.write(`${taskId}\n`)
    return 0
  }
  process.stderr.write('Use status, update, approve, answer, link, context, plan, undo, publish, scaffold, task, or run.\n')
  return 1
}

async function planCommand(command: string, blueprint: string, flags: Record<string, string>): Promise<number> {
  const snapshot = await readCompileInput(blueprint)
  if (!snapshot) {
    process.stderr.write('The generation plan could not be read.\n')
    return 1
  }
  let input = snapshot
  if (command === 'update') {
    const update = readUpdate(flags)
    if (!update) {
      process.stderr.write('Pass the plan answer to update.\n')
      return 1
    }
    const applied = applyPlanUpdate(input.project, update)
    if ('error' in applied) {
      process.stderr.write(`${applied.error}\n`)
      return 1
    }
    input = { ...input, project: applied.project }
    await writePlan(blueprint, planFiles(input, 'draft').files)
    const session = await readSessionFile(blueprint)
    if (session?.enrichment) await writePlan(blueprint, { 'planning/session.json': sessionText({ ...session, status: 'stale', stale: true, approval: 'pending' }) })
  }
  if (command === 'approve') {
    const artifact = await readArtifactFile(blueprint)
    if (existsSync(path.join(blueprint, 'planning/artifact.json')) && !artifact) { process.stderr.write('The reviewed artifact is invalid. Replan before approving.\n'); return 1 }
    const compiled = artifact ? artifactFiles(artifact, input, 'approved') : planFiles(input, 'approved')
    if (!compiled.bundle.validation.ok) {
      process.stderr.write(`${compiled.bundle.validation.message}\n`)
      return 1
    }
    const session = await readSessionFile(blueprint)
    if ((input.selectedRootIds !== undefined || session?.enrichment) && !artifact) { process.stderr.write('Review a generated plan before approving.\n'); return 1 }
    if (artifact && session?.status !== 'awaiting_approval' && session?.status !== 'approved') { process.stderr.write('Finish reviewing the current plan before approving.\n'); return 1 }
    if (session?.pendingQuestions.some((question) => question.mandatory && !session.answers.some((answer) => answer.questionId === question.id))) {
      process.stderr.write('Answer the open questions before approving the plan.\n')
      return 1
    }
    if (flags.target) {
      if (!session) {
        process.stderr.write('Plan this folder before approving.\n')
        return 1
      }
      const decided = approveFolderPlan(session, flags.target, await planMarker(flags.target))
      if (!decided.ok) {
        process.stderr.write(`${decided.message}\n`)
        return 1
      }
      await writePlan(blueprint, compiled.files)
      if (!await writeDocs(flags.target, compiled.bundle.documents)) return 1
      await writeFile(path.join(flags.target, '.figma-plan.json'), `${JSON.stringify({ written: true, artifactId: artifact?.id })}\n`)
      await writePlan(blueprint, { 'planning/session.json': sessionText(decided.session) })
      process.stdout.write(`${JSON.stringify(await panelStatus(blueprint, input, true))}\n`)
      return 0
    }
    await writePlan(blueprint, compiled.files)
    if (session && session.status === 'awaiting_approval') {
      await writePlan(blueprint, { 'planning/session.json': sessionText({ ...session, status: 'approved', approval: 'approved' }) })
    }
    process.stdout.write(`${JSON.stringify(await panelStatus(blueprint, input, true))}\n`)
    return 0
  }
  if (command === 'status' && flags.target) await bindFolder(blueprint, flags.target)
  const compiled = planFiles(input, await storedStatus(blueprint, input.project.revision))
  process.stdout.write(`${JSON.stringify(await panelStatus(blueprint, input, compiled.bundle.config?.status === 'approved'))}\n`)
  return 0
}

async function writeContext(blueprint: string, target: string): Promise<number> {
  const input = await readCompileInput(blueprint)
  if (!input) {
    process.stderr.write('The generation plan could not be read.\n')
    return 1
  }
  try {
    await linkProjectFolder(blueprint, target)
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : 'The context could not be written.'}\n`)
    return 1
  }
  const root = path.resolve(target, 'context') + path.sep
  for (const [name, contents] of Object.entries(contextDocuments(input))) {
    const file = path.resolve(target, 'context', name)
    if (name.split(/[\\/]/).includes('..') || !file.startsWith(root)) {
      process.stderr.write('The context could not be written.\n')
      return 1
    }
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, contents)
  }
  return 0
}

async function runPlanCommand(blueprint: string, target: string, flags: Record<string, string>, complete: CompleteJson, completeAgent?: (messages: AgentMessage[], tools: ToolDefinition[]) => Promise<AgentTurn>): Promise<number> {
  const loaded = await readCompileInput(blueprint)
  if (!loaded) {
    process.stderr.write('The generation plan could not be read.\n')
    return 1
  }
  const input = await withSavedFramework(blueprint, loaded)
  const action = flags.replan === 'true' ? 'replan' : flags.retry === 'true' ? 'retry' : flags.continue === 'true' ? 'continue' : 'start'
  let session = await readSessionFile(blueprint)
  const revisionChanged = session !== null && action !== 'replan' && (session.specRevision !== input.project.revision || Boolean(session.sourceFingerprint && session.sourceFingerprint !== sourceFingerprint(input)))
  if (!revisionChanged && session && action === 'start' && !shouldBeginFolderPlan(session, target, action)) {
    process.stdout.write(`${JSON.stringify(await panelStatus(blueprint, input, true))}\n`)
    return 0
  }
  if (!revisionChanged && session && shouldBeginFolderPlan(session, target, action)) {
    session = beginFolderPlan(session, target)
    await writePlan(blueprint, { 'planning/session.json': sessionText(session) })
    await setConfigStatus(blueprint, 'draft')
  }
  const result = await runPlanning({
    input,
    session,
    knowledge: await readKnowledgeFile(blueprint),
    action,
    codebase: await readCodebase(target),
    readCode: (filePath) => readProjectFile(target, filePath),
    complete,
    completeAgent,
    onEvent(event) {
      if (event.event === 'done') return
      process.stdout.write(`${JSON.stringify(event)}\n`)
    }
  })
  const published = Boolean(result.publish && result.documents && result.model)
  const next = applyPlanResult(result.session, target, published, result.code)
  if (published && result.documents && result.model) {
    try {
      await linkProjectFolder(blueprint, target)
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : 'The plan could not be written.'}\n`)
      return 1
    }
    const artifact = createArtifact(result.input, result.model)
    const files = artifactFiles(artifact, result.input, 'draft').files
    await writePlan(blueprint, files)
    if (!await writeDocs(target, result.documents)) return 1
    await writeFile(path.join(target, '.figma-plan.json'), `${JSON.stringify({ written: true, artifactId: artifact.id }, null, 2)}\n`)
  }
  if (!published && result.code !== 0 && next.approval === 'approved' && next.approvedFolder) await setConfigStatus(blueprint, 'approved')
  await writePlan(blueprint, {
    'planning/session.json': sessionText(next),
    'planning/knowledge.json': knowledgeText(result.knowledge)
  })
  if (result.code !== 0) {
    process.stderr.write(`${result.message}\n`)
    return 1
  }
  process.stdout.write(`${JSON.stringify(await panelStatus(blueprint, result.input, next.approval === 'approved'))}\n`)
  return 0
}

async function answerCommand(blueprint: string, flags: Record<string, string>): Promise<number> {
  const input = await readCompileInput(blueprint)
  const session = await readSessionFile(blueprint)
  if (!input || !session) {
    process.stderr.write('The generation plan could not be read.\n')
    return 1
  }
  const applied = applyPlanningAnswer(input, session, await readKnowledgeFile(blueprint), {
    questionId: flags.question ?? '',
    value: flags.value ?? '',
    notDecided: flags['not-decided'] === 'true'
  })
  if ('error' in applied) {
    process.stderr.write(`${applied.error}\n`)
    return 1
  }
  await writePlan(blueprint, planFiles(applied.input, 'draft').files)
  await writePlan(blueprint, {
    'planning/session.json': sessionText(applied.session),
    'planning/knowledge.json': knowledgeText(applied.knowledge)
  })
  process.stdout.write(`${JSON.stringify(await panelStatus(blueprint, applied.input, false))}\n`)
  return 0
}

async function decisionCommand(blueprint: string, flags: Record<string, string>): Promise<number> {
  const input = await readCompileInput(blueprint)
  if (!input || !flags.topic || !flags.value) {
    process.stderr.write('Pass the decision topic and value.\n')
    return 1
  }
  const knowledge = acceptArchitectureDecision(await readKnowledgeFile(blueprint), {
    topic: flags.topic,
    choice: flags.value,
    sources: (flags.sources ?? '').split(',').map((item) => item.trim()).filter(Boolean)
  })
  await writePlan(blueprint, { 'planning/knowledge.json': knowledgeText(knowledge) })
  const session = await readSessionFile(blueprint)
  if (session?.enrichment) {
    await writePlan(blueprint, { 'planning/session.json': sessionText({ ...session, status: 'stale', stale: true, approval: 'pending' }) })
    await setConfigStatus(blueprint, 'draft')
  }
  process.stdout.write(`${JSON.stringify(await panelStatus(blueprint, input, await storedStatus(blueprint, input.project.revision) === 'approved'))}\n`)
  return 0
}

async function panelStatus(blueprint: string, input: CompileInput, approved: boolean) {
  input = scopedInput(input)
  const artifact = await readArtifactFile(blueprint)
  const status = await storedStatus(blueprint, input.project.revision)
  const compiled = artifact ? artifactFiles(artifact, input, status) : planFiles(input, status)
  let session = await readSessionFile(blueprint)
  if (session?.sourceFingerprint && session.sourceFingerprint !== sourceFingerprint(input)) session = { ...session, status: 'stale', stale: true, approval: 'pending' }
  const knowledge = await readKnowledgeFile(blueprint)
  const docFiles = Object.keys(compiled.files).filter((file) => file.endsWith('.md'))
  return buildPlanStatus(input, compiled.bundle.model, compiled.bundle.validation, session, knowledge.entries, docFiles, approved && compiled.bundle.validation.ok && !session?.stale)
}

async function readSessionFile(blueprint: string): Promise<PlanningSession | null> {
  try {
    return readSession(JSON.parse(await readFile(path.join(blueprint, 'planning', 'session.json'), 'utf8')))
  } catch {
    return null
  }
}

async function readKnowledgeFile(blueprint: string): Promise<KnowledgeFile> {
  try {
    return readKnowledge(JSON.parse(await readFile(path.join(blueprint, 'planning', 'knowledge.json'), 'utf8'))) ?? emptyKnowledge()
  } catch {
    return emptyKnowledge()
  }
}

async function readCodebase(target: string): Promise<CodebaseSnapshot> {
  let packageJson: string | undefined
  try {
    packageJson = await readFile(path.join(target, 'package.json'), 'utf8')
  } catch {
    packageJson = undefined
  }
  const entries: string[] = []
  await collectEntries(target, '', 0, entries)
  const filePaths: string[] = []
  await collectFiles(target, '', 0, filePaths)
  return { packageJson, entries, filePaths }
}

function readProjectFile(root: string, filePath: string): string | null {
  const relative = filePath.trim().replace(/\\/g, '/').replace(/^\.\//, '')
  if (!relative || relative.split('/').includes('..')) return null
  const file = path.resolve(root, relative)
  const base = path.resolve(root) + path.sep
  if (file !== path.resolve(root) && !file.startsWith(base)) return null
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

async function collectFiles(root: string, relative: string, depth: number, files: string[]): Promise<void> {
  if (depth > 4 || files.length >= 80) return
  let names: { name: string; isDirectory: () => boolean }[] = []
  try {
    names = await readdir(path.join(root, relative), { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of names) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name.startsWith('.')) continue
    const next = relative ? `${relative}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      await collectFiles(root, next, depth + 1, files)
      continue
    }
    files.push(next)
    if (files.length >= 80) return
  }
}

async function collectEntries(root: string, relative: string, depth: number, entries: string[]): Promise<void> {
  if (depth > 2 || entries.length >= 40) return
  let names: { name: string; isDirectory: () => boolean }[] = []
  try {
    names = await readdir(path.join(root, relative), { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of names) {
    if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name === '.git' || entry.name.startsWith('.')) continue
    const next = relative ? `${relative}/${entry.name}` : entry.name
    entries.push(next)
    if (entries.length >= 40) return
    await collectEntries(root, next, depth + 1, entries)
  }
}

async function writeDocs(target: string, documents: Record<string, string>): Promise<boolean> {
  const root = path.resolve(target, 'docs') + path.sep
  for (const [name, contents] of Object.entries(documents)) {
    if (name.split(/[\\/]/).includes('..')) {
      process.stderr.write('The plan could not be written.\n')
      return false
    }
    const file = path.resolve(target, 'docs', name)
    if (!file.startsWith(root)) {
      process.stderr.write('The plan could not be written.\n')
      return false
    }
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, contents)
  }
  return true
}

function readUpdate(flags: Record<string, string>): PlanUpdate | null {
  if (flags.kind === 'framework') return { kind: 'framework', value: flags.value ?? '' }
  if (flags.kind === 'route') return { kind: 'route', screenId: flags.screen ?? '', value: flags.value ?? '' }
  if (flags.kind === 'assumption') return { kind: 'assumption', value: flags.value ?? '' }
  if (flags.kind === 'remove-assumption') return { kind: 'remove-assumption', value: flags.value ?? '' }
  if (flags.kind === 'criterion') return { kind: 'criterion', requirementId: flags.requirement ?? '', value: flags.value ?? '' }
  if (flags.kind === 'link') return { kind: 'link', requirementId: flags.requirement ?? '', screenRequirementId: flags.screen ?? '' }
  return null
}

async function undoCommand(blueprint: string, target: string): Promise<number> {
  await removePlanDocs(target)
  const session = await readSessionFile(blueprint)
  const cleared = session ? undoFolderPlan(session, target) : null
  if (cleared) {
    await writePlan(blueprint, { 'planning/session.json': sessionText(cleared) })
    if (cleared.approval === 'pending') await setConfigStatus(blueprint, 'draft')
  }
  return 0
}

async function bindFolder(blueprint: string, target: string): Promise<void> {
  const session = await readSessionFile(blueprint)
  if (!session) return
  const bound = bindApprovedFolder(session, target, await planMarker(target))
  if (!bound) return
  await writePlan(blueprint, { 'planning/session.json': sessionText(bound) })
}

async function planMarker(folder: string): Promise<boolean> {
  try {
    const marker = JSON.parse(await readFile(path.join(folder, '.figma-plan.json'), 'utf8')) as { written?: unknown }
    if (marker.written !== true) return false
    await readFile(path.join(folder, 'docs', 'PROJECT_SPEC.md'))
    return true
  } catch {
    return false
  }
}

async function setConfigStatus(blueprint: string, status: GenerationConfig['status']): Promise<void> {
  const file = path.join(blueprint, 'generation', 'generation-config.json')
  try {
    const config = JSON.parse(await readFile(file, 'utf8')) as GenerationConfig
    config.status = status
    await writeFile(file, `${JSON.stringify(config, null, 2)}\n`)
  } catch {
    return
  }
}

async function removePlanDocs(target: string): Promise<void> {
  await removeMarkdown(path.resolve(target, 'docs'))
  await rm(path.join(target, '.figma-plan.json'), { force: true })
}

async function removeMarkdown(dir: string): Promise<void> {
  let entries: { name: string; isDirectory: () => boolean }[]
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) await removeMarkdown(file)
    else if (entry.name.endsWith('.md')) await rm(file, { force: true })
  }
}

async function storedStatus(blueprint: string, revision: number): Promise<GenerationConfig['status']> {
  const stored = await readStored(blueprint)
  return stored?.config.status === 'approved' && stored.spec.revision === revision ? 'approved' : 'draft'
}

async function withSavedFramework(blueprint: string, input: CompileInput): Promise<CompileInput> {
  if (input.project.plan.framework) return input
  let framework: string | null = null
  try {
    const config = JSON.parse(await readFile(path.join(blueprint, 'generation', 'generation-config.json'), 'utf8')) as { framework?: unknown; specRevision?: unknown }
    if (typeof config.framework === 'string' && frameworkAdapter(config.framework) && config.specRevision === input.project.revision) framework = config.framework
  } catch {
    framework = null
  }
  const project = keepFramework(input.project, framework)
  if (project === input.project) return input
  const next = { ...input, project }
  await writeFile(path.join(blueprint, 'source', 'compile-input.json'), snapshotText(next))
  return next
}

async function readCompileInput(blueprint: string): Promise<CompileInput | null> {
  try {
    return readSnapshot(JSON.parse(await readFile(path.join(blueprint, 'source', 'compile-input.json'), 'utf8')))
  } catch {
    return null
  }
}

async function writePlan(blueprint: string, files: Record<string, string>): Promise<void> {
  for (const [name, contents] of Object.entries(files)) {
    const file = path.resolve(blueprint, name)
    if (!file.startsWith(path.resolve(blueprint) + path.sep)) throw new Error('The generation plan could not be written.')
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, contents)
  }
}

function nextTask(graph: TaskGraph, verified: ReadonlySet<string>): string | null {
  for (const task of graph.tasks) {
    if (task.kind === 'scaffold' || verified.has(task.id)) continue
    const ready = task.dependsOn.every((id) => id === 'empty-build' || verified.has(id))
    if (ready) return task.id
  }
  return null
}

function diskWorkspace(target: string, run: RunCommand): AgentWorkspace {
  return {
    async read(file) {
      const safe = safePath(target, file)
      if (!safe) return null
      try {
        return await readFile(safe, 'utf8')
      } catch {
        return null
      }
    },
    async write(file, contents) {
      const safe = safePath(target, file)
      if (!safe) throw new Error(`Rejected ${file}.`)
      await mkdir(path.dirname(safe), { recursive: true })
      await writeFile(safe, contents)
    },
    run: (command, args) => run(command, args, target)
  }
}

async function readArtifactFile(blueprint: string): Promise<PlanningArtifact | null> {
  try { return readArtifact(JSON.parse(await readFile(path.join(blueprint, 'planning/artifact.json'), 'utf8'))) } catch { return null }
}

async function runSessionCommand(
  blueprint: string,
  target: string,
  stored: { spec: ProjectSpec; config: GenerationConfig; graph: TaskGraph },
  deps: CliDeps
): Promise<number> {
  const artifact = await readArtifactFile(blueprint)
  const snapshot = await readCompileInput(blueprint)
  if (stored.config.artifactId || snapshot?.selectedRootIds !== undefined) {
    if (!artifact || !snapshot || artifact.id !== stored.config.artifactId || artifact.sourceFingerprint !== sourceFingerprint(snapshot)) {
      process.stderr.write('The approved artifact is missing, invalid or stale. Replan before generating.\n')
      return 1
    }
    const marker = await readFile(path.join(target, '.figma-plan.json'), 'utf8').then((text) => JSON.parse(text)).catch(() => null)
    if (marker?.artifactId !== artifact.id) { process.stderr.write('Approve this artifact in the selected folder before generating.\n'); return 1 }
    const approved = artifactFiles(artifact, snapshot, 'approved').bundle
    if (!approved.validation.ok || !approved.config) { process.stderr.write(`${approved.validation.message}\n`); return 1 }
    stored = { spec: approved.spec, graph: approved.graph, config: approved.config }
  }
  await bindFolder(blueprint, target)
  const folderGate = allowFolderGeneration(await readSessionFile(blueprint), target, await planMarker(target))
  if (!folderGate.ok) {
    process.stderr.write(`${folderGate.message}\n`)
    return 1
  }
  const gate = generationAllowed(stored.spec, stored.config)
  if (!gate.ok) {
    process.stderr.write(`${gate.message}\n`)
    return 1
  }
  const io = deps.sessionIo ?? stdioSession(deps.complete ?? completeGenerationTurn, blueprint, target, stored.spec)
  const result = await runAgentHarness({
    spec: stored.spec,
    config: stored.config,
    graph: stored.graph,
    contexts: artifact ? Object.fromEntries(stored.graph.tasks.map((task) => [task.id, taskContext(artifact.model, task.id) ?? undefined])) : Object.fromEntries(await Promise.all(stored.graph.tasks.map(async (task) => [task.id, await readContext(blueprint, task.id)]))),
    planning: artifact ? { artifactId: artifact.id, enrichment: artifact.model.enrichment, knowledge: artifact.model.knowledge, requirements: artifact.model.requirements } : undefined,
    cursorPlan: artifact?.model.cursorPlan || undefined,
    state: await readAgentFile(target),
    io,
    persist: async (next) => {
      await writeFile(path.join(target, 'generation-state.json'), agentStateText(next))
    }
  })
  process.stderr.write(`${result.message}\n`)
  return result.code
}

function stdioSession(complete: CompleteTurn, blueprint: string, target: string, spec: ProjectSpec): SessionIO & AgentIO {
  const pending = new Map<string, (result: ToolResult) => void>()
  let seq = 0
  let cancelled = false
  let answer = ''
  let waiting: (() => void) | null = null
  let activeModel: AbortController | null = null
  const lines = readline.createInterface({ input: process.stdin })
  let designNodes: DesignFile['nodes'] | null | undefined
  let designStyles: DesignFile['styles'] = []
  const nodes = () => {
    if (designNodes !== undefined) return designNodes
    try {
      const snapshot = readSnapshot(JSON.parse(readFileSync(path.join(blueprint, 'source', 'compile-input.json'), 'utf8')))
      const design = effectiveDesign(snapshot?.design, snapshot?.edits)
      designNodes = design?.nodes ?? null
      designStyles = design?.styles ?? []
    } catch {
      designNodes = null
    }
    return designNodes
  }
  const imageFor = (screenId: string) => {
    if (!/^[A-Za-z0-9_-]+$/.test(screenId)) return null
    const file = path.join(blueprint, 'design', 'frames', `${screenId}.png`)
    return existsSync(file) ? file : null
  }
  lines.on('line', (line) => {
    const message = parseInbound(line)
    if (!message) return
    if (message.type === 'result') {
      pending.get(message.id)?.({ ok: message.ok, text: message.text, ...(message.code ? { code: message.code } : {}) })
      pending.delete(message.id)
    } else if (message.type === 'cancel') {
      cancelled = true
      activeModel?.abort()
      waiting?.()
    } else if (message.type === 'answer') {
      answer = message.text
      waiting?.()
    }
  })
  return {
    emit(event) {
      process.stdout.write(`${JSON.stringify({ type: 'event', event })}\n`)
    },
    call(name, input) {
      const id = String(++seq)
      process.stdout.write(`${JSON.stringify({ type: 'tool', id, name, input })}\n`)
      return new Promise((resolve) => pending.set(id, resolve))
    },
    complete(messages) {
      if (cancelled) return Promise.resolve({ message: 'Stopped.', failed: true })
      if (complete !== completeGenerationTurn) return complete(messages)
      const controller = new AbortController()
      activeModel = controller
      return completeGenerationTurn(messages, fetch, { signal: controller.signal }).finally(() => {
        if (activeModel === controller) activeModel = null
      })
    },
    completeAgent(messages, tools) {
      if (cancelled) return Promise.resolve({ content: '', toolCalls: [], message: 'Stopped.', failed: true })
      const controller = new AbortController()
      activeModel = controller
      return completeAgentTurn(messages, tools, fetch, { signal: controller.signal }).finally(() => {
        if (activeModel === controller) activeModel = null
      })
    },
    async judge(screenshot, reference, regions) {
      try {
        return await judgeScreenshot({ screenshot: await readFile(path.resolve(target, screenshot)), reference: await readFile(reference), regions })
      } catch {
        return { ok: false, message: 'The screenshot could not be judged.' }
      }
    },
    frameImage: imageFor,
    frameTree(screenId) {
      const screen = spec.screens.find((item) => item.id === screenId)
      const root = screen?.frames.find((frame) => frame.role === 'default')?.nodeId ?? screen?.frames[0]?.nodeId ?? ''
      return frameSubtreeText(nodes() ?? undefined, root)
    },
    async describeFrame(screenId) {
      const file = imageFor(screenId)
      if (!file) return 'Import the frame image again.'
      try {
        const described = await describeFrameImage(await readFile(file))
        return described.ok ? described.text : described.message
      } catch {
        return 'The frame image could not be described.'
      }
    },
    designContract(screenId) {
      const screen = spec.screens.find((item) => item.id === screenId)
      const root = screen?.frames.find((frame) => frame.role === 'default') ?? screen?.frames[0]
      if (!screen || !root) return null
      return compileDesignContract(nodes() ?? undefined, root.nodeId, screenId, designStyles)
    },
    async pixels(screenshot, reference) {
      try {
        return pixelDifference(await readFile(path.resolve(target, screenshot)), await readFile(reference))
      } catch {
        return null
      }
    },
    cancelled: () => cancelled,
    takeAnswer() {
      const value = answer
      answer = ''
      return value
    },
    waitForAnswer() {
      if (answer) return Promise.resolve()
      return new Promise((resolve) => {
        waiting = resolve
      })
    }
  }
}

async function readAgentFile(target: string) {
  try {
    return readAgentState(JSON.parse(await readFile(path.join(target, 'generation-state.json'), 'utf8')))
  } catch {
    return readAgentState(null)
  }
}

async function readRunFile(target: string): Promise<GenerationRunState> {
  try {
    return readRunState(JSON.parse(await readFile(path.join(target, 'generation-state.json'), 'utf8')))
  } catch {
    return readRunState(null)
  }
}

async function readStored(dir: string): Promise<{ spec: ProjectSpec; config: GenerationConfig; graph: TaskGraph } | null> {
  try {
    const spec = JSON.parse(await readFile(path.join(dir, 'contracts', 'project-spec.json'), 'utf8')) as ProjectSpec
    const config = JSON.parse(await readFile(path.join(dir, 'generation', 'generation-config.json'), 'utf8')) as GenerationConfig
    const graph = JSON.parse(await readFile(path.join(dir, 'planning', 'task-graph.json'), 'utf8')) as TaskGraph
    if (spec.schemaVersion !== 1 || config.schemaVersion !== 1 || graph.schemaVersion !== 1) return null
    return { spec, config, graph }
  } catch {
    return null
  }
}

async function readContext(dir: string, taskId: string): Promise<TaskContext | undefined> {
  try {
    return JSON.parse(await readFile(path.join(dir, 'planning', 'contexts', `${taskId}.json`), 'utf8')) as TaskContext
  } catch {
    return undefined
  }
}

function readFlags(argv: string[]): Record<string, string> {
  const flags: Record<string, string> = {}
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (!token?.startsWith('--')) continue
    const next = argv[index + 1]
    if (!next || next.startsWith('--')) flags[token.slice(2)] = 'true'
    else {
      flags[token.slice(2)] = next
      index += 1
    }
  }
  return flags
}

function safePath(root: string, relative: string): string | null {
  if (!relative || path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) return null
  const full = path.resolve(root, relative)
  const base = path.resolve(root) + path.sep
  return full.startsWith(base) ? full : null
}

function spawnCommand(command: string, args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.on('error', (error) => resolve({ code: 1, stdout, stderr: error.message }))
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }))
  })
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : ''
if (entry === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exit(code)
  }).catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : 'The generation run failed.'}\n`)
    process.exit(1)
  })
}
