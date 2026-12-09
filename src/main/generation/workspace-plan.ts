import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { artifactFiles, readArtifact, sourceFingerprint } from '../../shared/generation/artifact.js'
import { sameFolder } from '../../shared/generation/folder-plan.js'
import { readSession, sessionText } from '../../shared/generation/session.js'
import { applyPlanUpdate, planFiles, readSnapshot, snapshotText, type PlanUpdate } from '../../shared/generation/snapshot.js'

export function workspaceBlueprint(blueprint: string, target: string): string {
  const key = createHash('sha256').update(path.resolve(target)).digest('hex')
  return path.join(path.resolve(blueprint), 'planning', 'workspaces', key)
}

export async function sourceBlueprint(blueprint: string): Promise<string> {
  const origin = await jsonFile(path.join(blueprint, 'source', 'workspace.json'))
  return typeof origin?.blueprintDir === 'string' ? origin.blueprintDir : blueprint
}

export async function resolveWorkspaceBlueprint(blueprint: string, target: string, refresh = true): Promise<string> {
  blueprint = path.resolve(await sourceBlueprint(blueprint))
  let input = readSnapshot(await jsonFile(path.join(blueprint, 'source', 'compile-input.json')))
  if (!input) return blueprint
  const scoped = workspaceBlueprint(blueprint, target)
  const originFile = path.join(scoped, 'source', 'workspace.json')
  const origin = await jsonFile(originFile)
  if (!refresh && await workspaceOperation(scoped)) return scoped
  const fingerprint = sourceFingerprint(input)
  if (origin?.sourceFingerprint === fingerprint) return scoped
  const updates = await jsonFile(path.join(scoped, 'source', 'updates.json'))
  if (Array.isArray(updates?.items)) {
    for (const update of updates.items) {
      if (!update || typeof update !== 'object' || typeof update.kind !== 'string') continue
      const applied = applyPlanUpdate(input.project, update as PlanUpdate)
      if ('project' in applied) input = { ...input, project: applied.project }
    }
  }
  const previous = readSnapshot(await jsonFile(path.join(scoped, 'source', 'planning-input.json')))
  if (previous?.project.plan.framework) input.project.plan.framework = previous.project.plan.framework
  const session = readSession(await jsonFile(path.join(blueprint, 'planning', 'session.json')))
  const marker = await jsonFile(path.join(target, '.figma-plan.json'))
  const artifact = readArtifact(await jsonFile(path.join(blueprint, 'planning', 'artifact.json')))
  const ownsLegacy = !origin && session && (
    sameFolder(session.approvedFolder, target) || sameFolder(session.planningFolder, target) || sameFolder(session.activeFolder, target) ||
    (!session.approvedFolder && !session.planningFolder && !session.activeFolder && session.approval === 'approved' && marker?.written === true)
  ) && (!artifact || (marker?.artifactId === artifact.id && artifact.sourceFingerprint === fingerprint))
  const status = ownsLegacy && session.approval === 'approved' ? 'approved' : 'draft'
  const files = ownsLegacy && artifact ? artifactFiles(artifact, input, status).files : planFiles(input, status).files
  await writeWorkspaceFiles(scoped, files)
  if (ownsLegacy) {
    const migrated = { ...session }
    if (!migrated.approvedFolder && !migrated.planningFolder && !migrated.activeFolder) migrated.approvedFolder = path.resolve(target)
    await writeWorkspaceFiles(scoped, { 'planning/session.json': sessionText(migrated) })
    const knowledge = await jsonFile(path.join(blueprint, 'planning', 'knowledge.json'))
    if (knowledge) await writeWorkspaceFiles(scoped, { 'planning/knowledge.json': JSON.stringify(knowledge) })
  }
  await writeWorkspaceFiles(scoped, { 'source/planning-input.json': snapshotText(input) })
  await writeFile(originFile, JSON.stringify({ blueprintDir: blueprint, target: path.resolve(target), sourceFingerprint: fingerprint }))
  return scoped
}

export async function workspaceSourceChanged(blueprint: string): Promise<boolean> {
  const origin = await jsonFile(path.join(blueprint, 'source/workspace.json'))
  if (typeof origin?.blueprintDir !== 'string') return false
  const input = readSnapshot(await jsonFile(path.join(origin.blueprintDir, 'source/compile-input.json')))
  return !input || sourceFingerprint(input) !== origin.sourceFingerprint
}

export async function workspaceOperation(blueprint: string): Promise<{ command: string; pid: number } | null> {
  const lock = await jsonFile(path.join(blueprint, 'operation.lock'))
  if (typeof lock?.pid !== 'number' || typeof lock.command !== 'string') return null
  try { process.kill(lock.pid, 0) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return null
  }
  return { command: lock.command, pid: lock.pid }
}

export async function lockWorkspace(blueprint: string, target: string, command: string): Promise<() => Promise<void>> {
  blueprint = path.resolve(await sourceBlueprint(blueprint))
  const scoped = existsSync(path.join(blueprint, 'source/compile-input.json')) ? workspaceBlueprint(blueprint, target) : blueprint
  await mkdir(scoped, { recursive: true })
  const file = path.join(scoped, 'operation.lock')
  const token = randomUUID()
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await writeFile(file, JSON.stringify({ pid: process.pid, command, token }), { flag: 'wx' })
      return async () => {
        if ((await jsonFile(file))?.token === token) await rm(file, { force: true })
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const owner = await jsonFile(file)
      if (!owner || await workspaceOperation(scoped)) throw new Error('This folder already has an active planning or generation operation.')
      if ((await jsonFile(file))?.token === owner.token) await rm(file, { force: true })
    }
  }
  throw new Error('This folder is busy. Retry after the active operation finishes.')
}

export async function writeWorkspaceFiles(blueprint: string, files: Record<string, string>): Promise<void> {
  for (const [name, contents] of Object.entries(files)) {
    const file = path.resolve(blueprint, name)
    if (!file.startsWith(path.resolve(blueprint) + path.sep)) throw new Error('The generation plan could not be written.')
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, contents)
  }
}

async function jsonFile(file: string): Promise<Record<string, unknown> | null> {
  try {
    const value = JSON.parse(await readFile(file, 'utf8'))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch { return null }
}