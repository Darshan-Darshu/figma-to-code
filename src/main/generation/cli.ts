import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { fileURLToPath } from 'node:url'
import { lockWorkspace, resolveWorkspaceBlueprint, sourceBlueprint, workspaceOperation, workspaceSourceChanged } from './workspace-plan.js'
import { completeAgentTurn, completeBoundedGenerationAgent, GENERATION_MODEL, generationWaitSettings, completeGenerationTurn, completeJson, completePlanningAgentTurn, planningWaitSettings, describeFrameImage, judgeScreenshot } from '../agent/ollama.js'
import { readAIProviderConfig } from '../agent/provider-config.js'
import { agentStateText, readAgentState, runAgentHarness, type AgentIO } from '../../shared/generation/agent-harness.js'
import { parseInbound, type ToolResult } from '../../shared/generation/protocol.js'
import { compileDesignContract } from '../../shared/generation/design-contract.js'
import { frameSubtreeText } from '../../shared/generation/model.js'
import { pixelDifference } from '../../shared/generation/pixels.js'
import { readRunState, stateText, type GenerationRunState, type SessionIO } from '../../shared/generation/run.js'
import { runGenerationTask, type AgentWorkspace } from '../../shared/generation/agent-loop.js'
import { contextDocuments } from '../../shared/generation/plan-draft.js'
import { runScaffold } from '../../shared/generation/scaffold.js'
import { linkProjectFolder, planDocumentPath, publishPlanDocs, removeGeneratedPlanDocs } from '../../shared/generation/publish.js'
import { applyPlanUpdate, keepFramework, planFiles, readSnapshot, snapshotText, type PlanUpdate } from '../../shared/generation/snapshot.js'
import { acceptArchitectureDecision, applyPlanningAnswer, runPlanning, type CompleteJson, type PlanningResult } from '../../shared/generation/orchestrator.js'
import { emptyKnowledge, knowledgeText, readKnowledge } from '../../shared/generation/knowledge.js'
import { createSession, readSession, sessionText } from '../../shared/generation/session.js'
import { renderPlanDocuments } from '../../shared/generation/documents.js'
import { buildPlanStatus } from '../../shared/generation/panel.js'
import { allowFolderGeneration, applyPlanResult, approveFolderPlan, beginFolderPlan, bindApprovedFolder, shouldBeginFolderPlan, undoFolderPlan } from '../../shared/generation/folder-plan.js'
import { frameworkAdapter } from '../../shared/generation/adapter.js'
import { generationAllowed } from '../../shared/generation/config.js'
import { artifactFiles, createArtifact, readArtifact, sourceFingerprint, type PlanningArtifact } from '../../shared/generation/artifact.js'
import { effectiveDesign } from '../../shared/generation/effective-design.js'
import { taskContext } from '../../shared/generation/context.js'
import { scopedInput } from '../../shared/generation/scope.js'
import type { AgentMessage, AgentTurn, ToolDefinition } from '../../shared/generation/agent-tools.js'
import { LOCAL_FILE_TOOLS } from '../../shared/generation/agent-tools.js'
import type { CompletePlanningAgent } from '../../shared/generation/planning-harness.js'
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
  let release: (() => Promise<void>) | undefined
  try {
    if (flags.blueprint && flags.target && !['status', 'link', 'context'].includes(command!)) {
      release = await lockWorkspace(flags.blueprint, flags.target, command!)
    }
    return await runCliCommand(argv, deps)
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : 'The planning operation failed.'}\n`)
    return 1
  } finally {
    await release?.()
  }
}

async function runCliCommand(argv: string[], deps: CliDeps): Promise<number> {
  const [command, ...rest] = argv
  const flags = readFlags(rest)
  let blueprint = flags.blueprint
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
  if (target) blueprint = await resolveWorkspaceBlueprint(blueprint, target, command !== 'status')
  if (command === 'undo') return undoCommand(blueprint, target)
  if (command === 'plan') {
    const completeAgent: CompletePlanningAgent | undefined = deps.completePlan ? undefined : deps.completePlanAgent ?? ((messages, tools, context) => completePlanningAgentTurn(messages, tools, fetch, { deadlineMs: context?.remainingMs, signal: context?.signal }))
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
  if (command === 'run') return runSessionCommand(blueprint, target, stored, deps, flags.restart === 'true')
  if (command === 'scaffold') {
    const result = await runScaffold({ spec: stored.spec, config: stored.config, targetDir: target, run })
    process.stderr.write(`${result.message}\n`)
    if (!result.ok) return 1
    await linkProjectFolder(await sourceBlueprint(blueprint), target)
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
    if (flags.target) {
      const baseline = readSnapshot(await readFile(path.join(blueprint, 'source/planning-input.json'), 'utf8').then(JSON.parse).catch(() => null)) ?? snapshot
      const sourceUpdate = applyPlanUpdate(baseline.project, update)
      if ('project' in sourceUpdate) await writePlan(blueprint, { 'source/planning-input.json': snapshotText({ ...baseline, project: sourceUpdate.project }) })
      const updates = await readFile(path.join(blueprint, 'source/updates.json'), 'utf8').then(JSON.parse).catch(() => ({ items: [] }))
      await writePlan(blueprint, { 'source/updates.json': JSON.stringify({ items: [...updates.items, update] }) })
    }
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
      const decided = approveFolderPlan(session, flags.target, await planMarker(flags.target, artifact))
      if (!decided.ok) {
        process.stderr.write(`${decided.message}\n`)
        return 1
      }
      await writePlan(blueprint, compiled.files)
      if (!await writeDocs(flags.target, compiled.bundle.documents)) return 1
      await writePlan(blueprint, { 'planning/session.json': sessionText(decided.session) })
      await writePlanMarker(blueprint, flags.target, artifact?.id, compiled.bundle.documents)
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

async function runPlanCommand(blueprint: string, target: string, flags: Record<string, string>, complete: CompleteJson, completeAgent?: CompletePlanningAgent): Promise<number> {
  const action = flags.replan === 'true' ? 'replan' : flags.retry === 'true' ? 'retry' : flags.continue === 'true' ? 'continue' : 'start'
  const baseline = action === 'replan' ? readSnapshot(await readFile(path.join(blueprint, 'source/planning-input.json'), 'utf8').then(JSON.parse).catch(() => null)) : null
  const loaded = baseline ?? await readCompileInput(blueprint)
  if (!loaded) {
    process.stderr.write('The generation plan could not be read.\n')
    return 1
  }
  const input = await withSavedFramework(blueprint, loaded)
  let session = await readSessionFile(blueprint)
  if (action === 'replan') {
    session = beginFolderPlan(createSession(input.project.fileKey, input.project.revision), target)
    await writePlan(blueprint, {
      'planning/session.json': sessionText(session),
      'planning/knowledge.json': knowledgeText(emptyKnowledge()),
      'source/compile-input.json': snapshotText(input),
      'planning/reset.json': '{}'
    })
    await setConfigStatus(blueprint, 'draft')
  }
  if (existsSync(path.join(blueprint, 'planning/reset.json'))) await clearGeneratedPlan(blueprint, target)
  const revisionChanged = session !== null && action !== 'replan' && (session.specRevision !== input.project.revision || Boolean(session.sourceFingerprint && session.sourceFingerprint !== sourceFingerprint(input)))
  if (!revisionChanged && session && action === 'start' && !shouldBeginFolderPlan(session, target, action)) {
    process.stdout.write(`${JSON.stringify(await panelStatus(blueprint, input, true))}\n`)
    return 0
  }
  if (!revisionChanged && (!session || shouldBeginFolderPlan(session, target, action))) {
    session ??= createSession(input.project.fileKey, input.project.revision)
    session = beginFolderPlan(session, target)
    await writePlan(blueprint, { 'planning/session.json': sessionText(session) })
    await setConfigStatus(blueprint, 'draft')
  }
  let result: PlanningResult
  try {
    result = await runPlanning({
      input,
      session,
      knowledge: await readKnowledgeFile(blueprint),
      action,
      codebase: await readCodebase(target),
      readCode: (filePath) => readProjectFile(target, filePath),
      complete,
      completeAgent,
      runBudgetMs: planningWaitSettings().runMs,
      requestBudgetMs: planningWaitSettings().deadlineMs,
      async onCheckpoint(next) {
        session = next
        try {
          await writePlan(blueprint, { 'planning/session.json': sessionText(next) })
        } catch (error) {
          throw new Error(`Planning checkpoint could not be saved: ${error instanceof Error ? error.message : String(error)}`)
        }
      },
      onEvent(event) {
        if (event.event === 'done' && event.status === 'awaiting_approval') return
        process.stdout.write(`${JSON.stringify(event)}\n`)
      }
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Planning failed.'
    if (session) {
      const failed = { ...session, status: 'failed' as const, activeProgress: undefined, failedStage: { stage: session.activeProgress?.stage ?? 'research', message, attempts: 1 } }
      await writePlan(blueprint, { 'planning/session.json': sessionText(failed) }).catch(() => undefined)
    }
    process.stdout.write(`${JSON.stringify({ event: 'done', status: 'failed', message })}\n`)
    process.stderr.write(`${message}\n`)
    return 1
  }
  const published = Boolean(result.publish && result.documents && result.model)
  if (published && await workspaceSourceChanged(blueprint)) {
    await writePlan(blueprint, { 'planning/session.json': sessionText({ ...result.session, status: 'stale', stale: true, approval: 'pending' }) })
    process.stderr.write('The source changed during planning. Replan from the current sources.\n')
    return 1
  }
  const next = applyPlanResult(result.session, target, published, result.code)
  if (published && result.documents && result.model) {
    try {
      await linkProjectFolder(await sourceBlueprint(blueprint), target)
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : 'The plan could not be written.'}\n`)
      return 1
    }
    const artifact = createArtifact(result.input, result.model)
    const files = artifactFiles(artifact, result.input, 'draft').files
    files['planning/owned-docs.json'] = JSON.stringify({ documents: Object.keys(result.documents) })
    await writePlan(blueprint, files)
    if (!await writeDocs(target, result.documents)) return 1
  }
  if (!published && result.code !== 0 && next.approval === 'approved' && next.approvedFolder) await setConfigStatus(blueprint, 'approved')
  await writePlan(blueprint, {
    'planning/session.json': sessionText(next),
    'planning/knowledge.json': knowledgeText(result.knowledge)
  })
  if (published && result.documents && result.model) {
    await writePlanMarker(blueprint, target, createArtifact(result.input, result.model).id, result.documents)
  }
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
  if (session && (await workspaceSourceChanged(blueprint) || session.sourceFingerprint && session.sourceFingerprint !== sourceFingerprint(input))) session = { ...session, status: 'stale', stale: true, approval: 'pending' }
  const knowledge = await readKnowledgeFile(blueprint)
  const docFiles = Object.keys(compiled.files).filter((file) => file.endsWith('.md'))
  const statusResult = buildPlanStatus(input, compiled.bundle.model, compiled.bundle.validation, session, knowledge.entries, docFiles, approved && compiled.bundle.validation.ok && !session?.stale)
  const exhausted = (session?.planningElapsedMs ?? 0) >= planningWaitSettings().runMs
  if (exhausted && session?.status === 'failed') {
    const remedy = 'The saved planning time budget is exhausted. Retry cannot renew it. Replan starts fresh and clears generated plan documents; existing application source files are retained.'
    statusResult.message = `${statusResult.message}\n${remedy}`
    statusResult.stages = statusResult.stages.map((stage) => stage.state === 'failed' ? { ...stage, detail: `${stage.detail}\n${remedy}` } : stage)
    statusResult.canRetry = false
  }
  const origin = await readFile(path.join(blueprint, 'source/workspace.json'), 'utf8').then(JSON.parse).catch(() => null)
  const target: string | null = origin?.target ?? null
  if (!target) return statusResult
  const operation = await workspaceOperation(blueprint)
  const written = await planMarker(target, artifact)
  const hasMarker = existsSync(path.join(target, '.figma-plan.json'))
  const reviewed = artifact || !existsSync(path.join(blueprint, 'planning/artifact.json')) && !session?.enrichment && input.selectedRootIds === undefined
  const ready = reviewed && written && statusResult.ok && !statusResult.stale && Boolean(session) && (
    session!.status === 'awaiting_approval' && session!.planningFolder === target ||
    session!.status === 'approved' && session!.approvedFolder === target
  ) && !session!.pendingQuestions.some((question) => question.mandatory && !session!.answers.some((answer) => answer.questionId === question.id))
  const interrupted = !operation && Boolean(session?.activeFolder) && !['awaiting_clarification', 'failed', 'needs_revision', 'stale'].includes(session!.status)
  const running = operation?.command === 'plan' && operation.pid !== process.pid
  const generating = ['run', 'scaffold', 'task'].includes(operation?.command ?? '')
  const empty = !session || session.status === 'initializing' && !session.activeFolder && session.completedStages.length === 0
  const mode = running ? 'running' : statusResult.stale ? 'stale' :
    interrupted || session?.status === 'failed' ? 'failed' : hasMarker && !ready ? 'stale' :
    session?.status === 'awaiting_clarification' ? 'questions' :
    session?.status === 'needs_revision' ? 'review' :
    ready ? statusResult.approved ? 'approved' : 'review' : 'briefing'
  return {
    ...statusResult,
    target,
    workspaceBlueprint: blueprint,
    mode,
    message: interrupted ? 'Planning was interrupted. Retry or start a fresh Replan.' : !session ? 'Ready to plan.' : statusResult.message,
    approved: statusResult.approved && ready,
    canBuild: ready && !operation,
    canPlan: empty && !hasMarker && !operation,
    canReplan: Boolean(session || hasMarker) && !operation,
    canContinue: mode === 'questions' && !operation,
    canRetry: (mode === 'failed' || session?.status === 'needs_revision') && !operation && !exhausted,
    generating
  }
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
  for (const [name, contents] of Object.entries(documents)) {
    const file = await planDocumentPath(target, name)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, contents)
  }
  return true
}

async function writePlanMarker(blueprint: string, target: string, artifactId: string | undefined, documents: Record<string, string>): Promise<void> {
  const marker = { written: true, artifactId, documents: Object.keys(documents) }
  await writePlan(blueprint, { 'planning/owned-docs.json': JSON.stringify(marker) })
  const temporary = path.join(target, '.figma-plan.json.tmp')
  await writeFile(temporary, `${JSON.stringify(marker, null, 2)}\n`)
  await rename(temporary, path.join(target, '.figma-plan.json'))
}

async function clearGeneratedPlan(blueprint: string, target: string): Promise<void> {
  const manifestFile = path.join(blueprint, 'planning/owned-docs.json')
  let manifest = await readFile(manifestFile, 'utf8').then(JSON.parse).catch(() => null)
  if (!manifest) {
    const artifact = await readArtifactFile(blueprint)
    const marker = await readFile(path.join(target, '.figma-plan.json'), 'utf8').then(JSON.parse).catch(() => null)
    if (artifact && marker?.artifactId === artifact.id) {
      manifest = { documents: Object.keys(renderPlanDocuments(artifact.model)) }
      await writePlan(blueprint, { 'planning/owned-docs.json': JSON.stringify(manifest) })
    }
  }
  await rm(path.join(target, '.figma-plan.json'), { force: true })
  if (manifest && (!Array.isArray(manifest.documents) || !manifest.documents.every((name: unknown) => typeof name === 'string'))) throw new Error('The generated document ownership record is invalid.')
  const documents: string[] = manifest?.documents ?? []
  await removeGeneratedPlanDocs(target, documents)
  for (const name of documents) {
    const file = path.resolve(blueprint, name)
    if (!file.startsWith(path.resolve(blueprint) + path.sep)) throw new Error('Invalid generated document ownership.')
    await rm(file, { force: true })
  }
  await rm(path.join(blueprint, 'planning/artifact.json'), { force: true })
  await rm(manifestFile, { force: true })
  await rm(path.join(blueprint, 'planning/reset.json'), { force: true })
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
  await clearGeneratedPlan(blueprint, target)
  const session = await readSessionFile(blueprint)
  const cleared = session ? undoFolderPlan(session, target) : null
  if (cleared) {
    await writePlan(blueprint, {
      'planning/session.json': sessionText(createSession(cleared.fileKey, cleared.specRevision)),
      'planning/knowledge.json': knowledgeText(emptyKnowledge())
    })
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

async function planMarker(folder: string, artifact?: PlanningArtifact | null): Promise<boolean> {
  try {
    const marker = JSON.parse(await readFile(path.join(folder, '.figma-plan.json'), 'utf8')) as { written?: unknown; artifactId?: string }
    if (marker.written !== true) return false
    if (artifact && marker.artifactId !== artifact.id) return false
    for (const name of artifact ? Object.keys(renderPlanDocuments(artifact.model)) : ['PROJECT_SPEC.md']) {
      await readFile(await planDocumentPath(folder, name))
    }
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
    if (name === 'planning/session.json') {
      await writeFile(`${file}.tmp`, contents)
      await rename(`${file}.tmp`, file)
    } else await writeFile(file, contents)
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
  deps: CliDeps,
  restart = false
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
  const folderGate = allowFolderGeneration(await readSessionFile(blueprint), target, await planMarker(target, artifact))
  if (!folderGate.ok) {
    process.stderr.write(`${folderGate.message}\n`)
    return 1
  }
  const gate = generationAllowed(stored.spec, stored.config)
  if (!gate.ok) {
    process.stderr.write(`${gate.message}\n`)
    return 1
  }
  let state
  try { state = await readAgentFile(target) } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
  const io = deps.sessionIo ?? stdioSession(deps.complete ?? completeGenerationTurn, blueprint, target, stored.spec, await sourceBlueprint(blueprint))
  if (restart) {
    state.elapsedMs = 0; state.phaseElapsedMs = 0; state.phaseRetries = 0
    state.phaseUsage = { prompt: 0, completion: 0 }
    state.iteration = 0; state.implementationTurns = 0; state.implementationRequired = false
    state.phaseFiles = []; state.phaseReads = []
    state.pendingModelAt = undefined; state.pendingModelLimitMs = undefined
    state.taskProgress = undefined
    if (state.budgetArtifactId && state.budgetArtifactId !== (stored.config.artifactId ?? 'legacy')) {
      state.screenNotes = []; state.todos = {}; state.messages = []; state.leadMessages = []
      state.activeScreen = ''; state.phaseKind = ''; state.matched = false
      state.blocked = null; state.phaseFiles = []; state.implementationRequired = false
      state.iteration = 0; state.implementationTurns = 0; state.budgetTaskId = undefined
      state.scaffoldSteps = state.emptyBuild || state.scaffoldSteps.includes('create-project') ? ['create-project'] : []
      state.emptyBuild = false
      state.builtEdits = -1
    }
    state.budgetArtifactId = stored.config.artifactId ?? 'legacy'
    state.taskContextKey = undefined
    io.emit({ kind: 'feed', tone: 'note', line: 'Started a new generation attempt budget. Existing project files and completed work are preserved and checks will run again.' })
  }
  const result = await runAgentHarness({
    spec: stored.spec,
    config: stored.config,
    graph: stored.graph,
    contexts: artifact ? Object.fromEntries(stored.graph.tasks.map((task) => [task.id, taskContext(artifact.model, task.id) ?? undefined])) : Object.fromEntries(await Promise.all(stored.graph.tasks.map(async (task) => [task.id, await readContext(blueprint, task.id)]))),
    planning: artifact ? { framework: artifact.model.decisions.framework, artifactId: artifact.id, enrichment: artifact.model.enrichment, knowledge: artifact.model.knowledge, requirements: artifact.model.requirements } : undefined,
    cursorPlan: artifact?.model.cursorPlan || undefined,
    state,
    io,
    limits: generationWaitSettings(),
    persist: async (next) => {
      const file = path.join(target, 'generation-state.json')
      const temporary = `${file}.${process.pid}.tmp`
      try {
        await writeFile(temporary, agentStateText(next), { flag: 'wx' })
        await rename(temporary, file)
      } finally {
        await rm(temporary, { force: true })
      }
    }
  })
  process.stderr.write(`${result.message}\n`)
  return result.code
}

export function stdioSession(complete: CompleteTurn, blueprint: string, target: string, spec: ProjectSpec, imageBlueprint = blueprint, transport: { input?: NodeJS.ReadableStream; write?: (message: unknown) => void } = {}): SessionIO & AgentIO {
  const pending = new Map<string, (result: ToolResult) => void>()
  const controller = new AbortController()
  const write = transport.write ?? ((message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`))
  const trace = (id: string, stage: string) => write({ type: 'event', event: { kind: 'trace', tone: 'tool', id, target, blueprint, line: `${/^\d+$/.test(id) ? `Tool ${id}` : id === 'model' ? 'Model' : 'Transport'}: ${stage}` } })
  let seq = 0
  let cancelled = false
  let answer = ''
  let waiting: (() => void) | null = null
  let activeModel: AbortController | null = null
  const inbound: NodeJS.ReadableStream = transport.input ?? process.stdin
  const cancel = () => {
    cancelled = true
    controller.abort()
    activeModel?.abort()
    waiting?.()
    for (const settle of [...pending.values()]) settle({ ok: false, code: 'failed', text: 'Generation stopped before the tool result arrived.' })
    write({ type: 'cancel-tools' })
  }
  const decoder = new StringDecoder('utf8')
  let inboundLine = ''
  let inboundFinished = false
  const receiveLine = (line: string) => {
    const message = parseInbound(line)
    if (!message) {
      trace('transport', `inbound line rejected (${Buffer.byteLength(line)} bytes; pending IDs ${[...pending.keys()].join(',') || 'none'})`)
      return
    }
    if (message.type === 'result') {
      const settle = pending.get(message.id)
      trace(message.id, settle ? `result received (${Buffer.byteLength(line)} bytes; ${message.text.length} characters)` : `late or unmatched result ignored (pending IDs ${[...pending.keys()].join(',') || 'none'})`)
      settle?.({ ok: message.ok, text: message.text, ...(message.code ? { code: message.code } : {}), ...(typeof message.changed === 'boolean' ? { changed: message.changed } : {}) })
    } else if (message.type === 'cancel') {
      cancel()
    } else if (message.type === 'answer') {
      answer = message.text
      waiting?.()
    }
  }
  const receiveChunk = (chunk: Buffer | string) => {
    trace('transport', `stdin bytes received (${Buffer.byteLength(String(chunk))})`)
    inboundLine += typeof chunk === 'string' ? chunk : decoder.write(chunk)
    let newline = inboundLine.indexOf('\n')
    while (newline >= 0) {
      receiveLine(inboundLine.slice(0, newline))
      inboundLine = inboundLine.slice(newline + 1)
      newline = inboundLine.indexOf('\n')
    }
  }
  const finishInput = () => {
    if (inboundFinished) return
    inboundFinished = true
    inboundLine += decoder.end()
    if (inboundLine) receiveLine(inboundLine)
    inboundLine = ''
    cancel()
  }
  inbound.on('data', receiveChunk)
  inbound.on('end', finishInput)
  inbound.on('close', finishInput)
  inbound.on('error', (error: Error) => {
    trace('unknown', `stdin reader error (${error.name})`)
    finishInput()
  })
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
    const file = path.join(imageBlueprint, 'design', 'frames', `${screenId}.png`)
    return existsSync(file) ? file : null
  }
  return {
    signal: controller.signal,
    emit(event) {
      write({ type: 'event', event: { ...event, target, blueprint } })
    },
    call(name, input, wait?: { deadlineMs: number }) {
      const cleanup = name === 'browser' && input.action === 'stop'
      if (cancelled && !cleanup) return Promise.resolve({ ok: false, code: 'failed', text: 'Generation stopped.' })
      const id = String(++seq)
      const settings = generationWaitSettings()
      const cap = LOCAL_FILE_TOOLS.has(name) ? settings.localToolMs : name === 'browser' && input.action === 'stop' ? settings.cleanupMs : name === 'shell' || name === 'run_command' ? settings.shellMs : name === 'browser' ? settings.browserMs : settings.toolMs
      return new Promise((resolve) => {
        const started = Date.now()
        let settled = false
        const timer = setTimeout(() => {
          settle({ ok: false, code: 'timeout', text: `${name}${input.path ? ` ${input.path}` : ''}: tool result deadline expired (request ${id}, ${Date.now() - started}ms). No matching result arrived from the extension.` })
          if (!LOCAL_FILE_TOOLS.has(name)) cancel()
        }, Math.max(1, Math.min(wait?.deadlineMs ?? cap, cap)))
        const settle = (result: ToolResult) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          pending.delete(id)
          trace(id, `settled ${result.code ?? (result.ok ? 'ok' : 'failed')} after ${Date.now() - started}ms`)
          resolve(result)
        }
        pending.set(id, settle)
        try {
          trace(id, `sent ${name}`)
          write({ type: 'tool', id, name, input })
        } catch {
          settle({ ok: false, code: 'crash', text: `Could not send tool request ${id} to the extension.` })
        }
      })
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
    completeAgent(messages, tools, wait) {
      if (cancelled) return Promise.resolve({ content: '', toolCalls: [], message: 'Stopped.', failed: true })
      const controller = new AbortController()
      activeModel = controller
      const provider = readAIProviderConfig()
      trace('model', JSON.stringify({ stage: 'request', provider: provider.cloudProvider ? 'vertex' : 'ollama', configuredModel: (provider.cloudProvider ? provider.vertexTextModel : process.env.OLLAMA_GENERATION_MODEL?.trim() || GENERATION_MODEL).slice(0, 120), offered: tools.slice(0, 32).map((tool) => tool.function.name) }))
      return completeBoundedGenerationAgent(messages, tools, fetch, { deadlineMs: wait?.deadlineMs, signal: wait ? AbortSignal.any([controller.signal, wait.signal]) : controller.signal }).then((turn) => {
        trace('model', JSON.stringify({ stage: 'response', calls: turn.toolCalls.length, returned: turn.toolCalls.slice(0, 32).map((call) => /^[a-z_]{1,64}$/.test(call.name) ? call.name : 'invalid-tool-name'), failed: turn.failed === true, timedOut: turn.timedOut === true }))
        return turn
      }).finally(() => {
        if (activeModel === controller) activeModel = null
      })
    },
    async judge(screenshot, reference, regions, wait?: { signal: AbortSignal }) {
      try {
        return await judgeScreenshot({ screenshot: await readFile(path.resolve(target, screenshot)), reference: await readFile(reference), regions, signal: wait?.signal ?? controller.signal })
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
    const value = JSON.parse(await readFile(path.join(target, 'generation-state.json'), 'utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a saved generation state object.')
    return readAgentState(value)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return readAgentState(null)
    throw new Error(`Could not read generation-state.json. Existing files are preserved. Restore a valid checkpoint before retrying: ${error instanceof Error ? error.message : String(error)}`)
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
