import { mkdir, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { generationAllowed } from './config.js'
import type { CommandResult, GenerationConfig, ProjectSpec, RunCommand } from './types.js'

export interface ScaffoldResult {
  ok: boolean
  message: string
  steps: string[]
}

export async function runScaffold(input: {
  spec: ProjectSpec
  config: GenerationConfig
  targetDir: string
  run: RunCommand
}): Promise<ScaffoldResult> {
  const gate = generationAllowed(input.spec, input.config)
  if (!gate.ok) return { ok: false, message: gate.message, steps: [] }
  const steps: string[] = []
  await mkdir(input.targetDir, { recursive: true })
  const existing = await readdir(input.targetDir)
  if (existing.length > 0) return { ok: false, message: 'The target folder is not empty.', steps }
  const created = await runStep(steps, 'create-project', input.config.create, input.targetDir, input.run)
  if (!created.ok) return created
  const installed = await runStep(steps, 'install-packages', input.config.install, input.targetDir, input.run)
  if (!installed.ok) return installed
  if (input.config.packages.length > 0) {
    const extra = await runStep(steps, 'install-packages', { command: 'npm', args: ['install', ...(input.config.frontendProfileVersion ? ['--save-dev'] : []), ...input.config.packages] }, input.targetDir, input.run)
    if (!extra.ok) return extra
  }
  for (const directory of input.config.directories) {
    const safe = safePath(input.targetDir, directory)
    if (!safe) return { ok: false, message: `Rejected folder ${directory}.`, steps }
    await mkdir(safe, { recursive: true })
    steps.push('write-structure')
  }
  for (const file of input.config.configFiles) {
    const safe = safePath(input.targetDir, file.path)
    if (!safe) return { ok: false, message: `Rejected config file ${file.path}.`, steps }
    await mkdir(path.dirname(safe), { recursive: true })
    await writeFile(safe, file.contents)
    steps.push('write-config')
  }
  const verified = await runStep(steps, 'empty-build', input.config.verify, input.targetDir, input.run)
  if (!verified.ok) return verified
  await writeFile(path.join(input.targetDir, 'generation-state.json'), `${JSON.stringify({ emptyBuild: true, verified: [] }, null, 2)}\n`)
  return { ok: true, message: 'The empty project check passed.', steps }
}

async function runStep(
  steps: string[],
  id: string,
  command: { command: string; args: string[] },
  cwd: string,
  run: RunCommand
): Promise<ScaffoldResult> {
  let result: CommandResult
  try {
    result = await run(command.command, command.args, cwd)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The command failed.'
    return { ok: false, message, steps }
  }
  steps.push(id)
  if (result.code !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || `exit ${result.code}`
    return { ok: false, message: detail, steps }
  }
  return { ok: true, message: '', steps }
}

function safePath(root: string, relative: string): string | null {
  if (!relative || path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) return null
  const full = path.resolve(root, relative)
  const base = path.resolve(root) + path.sep
  if (!full.startsWith(base)) return null
  return full
}
