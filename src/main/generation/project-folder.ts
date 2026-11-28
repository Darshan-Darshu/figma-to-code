import { existsSync, statSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const FILE_KEY = /^[A-Za-z0-9]+$/

export async function readProjectFolder(root: string, fileKey: string): Promise<string | null> {
  if (!FILE_KEY.test(fileKey)) return null
  try {
    const parsed = JSON.parse(await readFile(path.join(root, fileKey, 'project-folder.json'), 'utf8')) as { projectDir?: unknown }
    if (typeof parsed.projectDir !== 'string' || !parsed.projectDir.trim()) return null
    const dir = path.resolve(parsed.projectDir)
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return null
    return dir
  } catch {
    return null
  }
}

export async function saveProjectFolder(root: string, fileKey: string, projectDir: string): Promise<{ ok: true; projectDir: string } | { ok: false; message: string }> {
  if (!FILE_KEY.test(fileKey)) return { ok: false, message: 'Open a Figma file first.' }
  const dir = path.resolve(projectDir)
  const generation = path.resolve(root, fileKey)
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return { ok: false, message: 'Choose a project folder that exists.' }
  if (dir === generation || dir.startsWith(generation + path.sep) || generation.startsWith(dir + path.sep)) {
    return { ok: false, message: 'Choose a project folder that is separate from the plan.' }
  }
  await mkdir(generation, { recursive: true })
  await writeFile(path.join(generation, 'project-folder.json'), `${JSON.stringify({ projectDir: dir }, null, 2)}\n`)
  return { ok: true, projectDir: dir }
}
