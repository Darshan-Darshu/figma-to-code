import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { loadProject } from '../../shared/annotation/index.js'
import { keepFramework, planFiles, readSnapshot } from '../../shared/generation/snapshot.js'
import type { CompileInput, GenerationConfig, GenerationRequest, GenerationResponse, ProjectSpec } from '../../shared/generation/types.js'
import type { DesignFile } from '../../shared/design.js'
import type { EditDocument } from '../../shared/edit.js'
import { copyScreenFrames } from './frames.js'
import { compileProjectSpec } from '../../shared/generation/spec.js'
import { readSession } from '../../shared/generation/session.js'
import { editorMissingMessage, launchEditor, resolveEditor } from './launch.js'
import { readProjectFolder } from './project-folder.js'
import { scopeError } from '../../shared/generation/scope.js'
import { artifactFiles, readArtifact, sourceFingerprint } from '../../shared/generation/artifact.js'

const FILE_KEY = /^[A-Za-z0-9]+$/

export function generationDirs(root: string, fileKey: string): { blueprintDir: string; targetDir: string } | null {
  if (!FILE_KEY.test(fileKey)) return null
  const base = path.resolve(root, fileKey)
  return { blueprintDir: path.join(base, 'blueprint'), targetDir: path.join(base, 'app') }
}

export async function prepareGeneration(input: {
  root: string
  projectRoot: string
  extensionPath: string
  cacheDir?: string
  request: GenerationRequest
  env?: NodeJS.ProcessEnv
  exists?: (file: string) => boolean
  spawnProcess?: Parameters<typeof launchEditor>[0]['spawnProcess']
}): Promise<GenerationResponse> {
  const loaded = loadProject(input.request.project, fileKeyOf(input.request.project) ?? 'file')
  if (loaded.corrupt || !FILE_KEY.test(loaded.project.fileKey)) return { ok: false, message: 'Annotations could not be prepared for generation.' }
  const dirs = generationDirs(input.root, loaded.project.fileKey)
  if (!dirs) return { ok: false, message: 'Annotations could not be prepared for generation.' }
  const previous = input.request.action === 'approve' && input.request.selectedRootIds === undefined
    ? await readCompileSnapshot(dirs.blueprintDir)
    : null
  const compileInput: CompileInput = {
    project: loaded.project,
    design: asDesign(input.request.design),
    edits: asEdits(input.request.edits),
    knownIds: new Set(input.request.knownIds),
    selectedRootIds: input.request.selectedRootIds ?? previous?.selectedRootIds
  }
  const error = scopeError(compileInput)
  if (error) return { ok: false, message: error }
  if (input.request.action === 'approve' && input.request.selectedRootIds !== undefined) return { ok: false, message: 'Review and approve the selected Figma plan in the code editor.' }
  if (input.request.action === 'open') {
    return openEditor(input, dirs, compileInput)
  }
  const status = input.request.action === 'approve' ? 'approved' : 'draft'
  const written = planFiles(compileInput, status)
  const bundle = written.bundle
  if (input.request.action === 'approve' && !bundle.validation.ok) return { ok: false, message: bundle.validation.message }
  await writeBlueprint(dirs.blueprintDir, written.files)
  await copyFrames(dirs.blueprintDir, input.cacheDir, bundle.spec, asDesign(input.request.design))
  const verb = status === 'approved' ? 'Approved' : 'Wrote'
  return { ok: true, message: `${verb} the generation plan for ${bundle.spec.screens.length} screen${bundle.spec.screens.length === 1 ? '' : 's'}.`, blueprintDir: dirs.blueprintDir, targetDir: dirs.targetDir }
}

async function openEditor(
  input: { projectRoot: string; extensionPath: string; cacheDir?: string; env?: NodeJS.ProcessEnv; exists?: (file: string) => boolean; spawnProcess?: Parameters<typeof launchEditor>[0]['spawnProcess'] },
  dirs: { blueprintDir: string; targetDir: string },
  compileInput: CompileInput
): Promise<GenerationResponse> {
  const stored = await readBlueprint(dirs.blueprintDir)
  const previous = await readCompileSnapshot(dirs.blueprintDir)
  const project = keepFramework(compileInput.project, previous?.project.plan.framework)
  const keptInput = project === compileInput.project ? compileInput : { ...compileInput, project }
  const session = await readPlanningSession(dirs.blueprintDir)
  const unchanged = previous && sourceFingerprint(previous) === sourceFingerprint(keptInput)
  const keepApproved = unchanged && stored?.config.status === 'approved' && stored.spec.revision === keptInput.project.revision && session?.approval !== 'pending'
  const artifact = await readFile(path.join(dirs.blueprintDir, 'planning/artifact.json'), 'utf8').then((text) => readArtifact(JSON.parse(text))).catch(() => null)
  const written = unchanged && artifact ? artifactFiles(artifact, keptInput, keepApproved ? 'approved' : 'draft') : planFiles(keptInput, keepApproved ? 'approved' : 'draft')
  await writeBlueprint(dirs.blueprintDir, written.files)
  if (session && !unchanged) await writeBlueprint(dirs.blueprintDir, { 'planning/session.json': `${JSON.stringify({ ...session, status: 'stale', stale: true, approval: 'pending' })}\n` })
  await copyFrames(dirs.blueprintDir, input.cacheDir, compileProjectSpec(compileInput), compileInput.design ?? null)
  const projectDir = await readProjectFolder(path.dirname(path.dirname(dirs.blueprintDir)), compileInput.project.fileKey)
  if (!projectDir) return { ok: false, message: 'Select a project folder before opening the editor.' }
  const exists = input.exists ?? existsSync
  const editor = resolveEditor(input.projectRoot, input.env, exists)
  if (!editor) return { ok: false, message: editorMissingMessage(input.projectRoot) }
  if (!exists(input.extensionPath)) return { ok: false, message: 'The generation extension is missing from editor-extension.' }
  await mkdir(dirs.targetDir, { recursive: true })
  launchEditor({
    editor,
    extensionPath: input.extensionPath,
    targetDir: dirs.targetDir,
    blueprintDir: dirs.blueprintDir,
    projectDir,
    env: input.env,
    spawnProcess: input.spawnProcess
  })
  return { ok: true, message: 'Opened the project in the code editor.', blueprintDir: dirs.blueprintDir, targetDir: dirs.targetDir }
}

export async function readGenerationState(root: string, fileKey: string): Promise<{ emptyBuild: boolean; verified: string[] }> {
  const dirs = generationDirs(root, fileKey)
  if (!dirs) return { emptyBuild: false, verified: [] }
  try {
    const value = JSON.parse(await readFile(path.join(dirs.targetDir, 'generation-state.json'), 'utf8')) as { emptyBuild?: boolean; verified?: unknown }
    const verified = Array.isArray(value.verified) ? value.verified.filter((item): item is string => typeof item === 'string') : []
    return { emptyBuild: value.emptyBuild === true, verified }
  } catch {
    return { emptyBuild: false, verified: [] }
  }
}

async function copyFrames(blueprintDir: string, cacheDir: string | undefined, spec: ProjectSpec, design: DesignFile | null): Promise<void> {
  if (!cacheDir) return
  await copyScreenFrames({ blueprintDir, cacheDir, spec, design })
}

async function writeBlueprint(dir: string, files: Record<string, string>): Promise<void> {
  await mkdir(dir, { recursive: true })
  for (const [name, contents] of Object.entries(files)) {
    const file = path.resolve(dir, name)
    if (!file.startsWith(path.resolve(dir) + path.sep)) throw new Error('The generation plan could not be written.')
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, contents)
  }
}

async function readPlanningSession(dir: string) {
  try {
    return readSession(JSON.parse(await readFile(path.join(dir, 'planning', 'session.json'), 'utf8')))
  } catch {
    return null
  }
}

async function readCompileSnapshot(dir: string): Promise<CompileInput | null> {
  try {
    return readSnapshot(JSON.parse(await readFile(path.join(dir, 'source', 'compile-input.json'), 'utf8')))
  } catch {
    return null
  }
}

async function readBlueprint(dir: string): Promise<{ spec: ProjectSpec; config: GenerationConfig } | null> {
  try {
    const spec = JSON.parse(await readFile(path.join(dir, 'contracts', 'project-spec.json'), 'utf8')) as ProjectSpec
    const config = JSON.parse(await readFile(path.join(dir, 'generation', 'generation-config.json'), 'utf8')) as GenerationConfig
    if (spec.schemaVersion !== 1 || config.schemaVersion !== 1) return null
    return { spec, config }
  } catch {
    return null
  }
}

function fileKeyOf(value: unknown): string | null {
  if (!isRecord(value) || typeof value.fileKey !== 'string') return null
  return value.fileKey
}

function asDesign(value: unknown): DesignFile | null {
  if (!isRecord(value) || typeof value.fileKey !== 'string' || !isRecord(value.nodes)) return null
  return value as unknown as DesignFile
}

function asEdits(value: unknown): EditDocument | null {
  if (!isRecord(value) || typeof value.fileKey !== 'string') return null
  return value as unknown as EditDocument
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
