import { cp, lstat, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'

const PLAN_DOCS = ['PROJECT_SPEC.md', 'specs', 'architecture', 'planning', 'generation']

export async function planDocumentPath(target: string, name: string): Promise<string> {
  if (!name.endsWith('.md') || name.split(/[\\/]/).some((part) => !part || part === '..' || part === '.') || path.isAbsolute(name)) {
    throw new Error('Invalid generated plan document path.')
  }
  let current = path.resolve(target)
  for (const part of ['docs', ...name.split(/[\\/]/)]) {
    current = path.join(current, part)
    try {
      if ((await lstat(current)).isSymbolicLink()) throw new Error('Generated plan documents cannot use symbolic links.')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return current
}

export async function removeGeneratedPlanDocs(target: string, documents: string[]): Promise<void> {
  const files = await Promise.all(documents.map((name) => planDocumentPath(target, name)))
  for (const file of files) await rm(file, { force: true })
}

export async function linkProjectFolder(blueprintDir: string, targetDir: string): Promise<void> {
  const blueprint = path.resolve(blueprintDir)
  const target = path.resolve(targetDir)
  assertSeparate(blueprint, target)
  await mkdir(target, { recursive: true })
  await writeFile(path.join(target, '.figma-blueprint.json'), `${JSON.stringify({ blueprintDir: blueprint }, null, 2)}\n`)
}

export async function publishPlanDocs(blueprintDir: string, targetDir: string): Promise<void> {
  const blueprint = path.resolve(blueprintDir)
  const target = path.resolve(targetDir)
  assertSeparate(blueprint, target)
  await mkdir(path.join(target, 'docs'), { recursive: true })
  for (const name of PLAN_DOCS) {
    const from = path.join(blueprint, name)
    if (!existsSync(from)) continue
    await copyMarkdown(from, path.join(target, 'docs', name))
  }
  await writeFile(path.join(target, '.figma-blueprint.json'), `${JSON.stringify({ blueprintDir: blueprint }, null, 2)}\n`)
}

function assertSeparate(blueprint: string, target: string): void {
  if (target === blueprint || target.startsWith(blueprint + path.sep) || blueprint.startsWith(target + path.sep)) {
    throw new Error('Choose a project folder that is separate from the plan.')
  }
}

async function copyMarkdown(from: string, to: string): Promise<void> {
  const info = await stat(from)
  if (info.isFile()) {
    if (!from.endsWith('.md')) return
    await mkdir(path.dirname(to), { recursive: true })
    await cp(from, to)
    return
  }
  const entries = await readdir(from)
  for (const entry of entries) await copyMarkdown(path.join(from, entry), path.join(to, entry))
}
