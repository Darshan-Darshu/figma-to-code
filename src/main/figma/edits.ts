import fs from 'node:fs/promises'
import path from 'node:path'

const FILE_KEY = /^[A-Za-z0-9]+$/

export type EditsFile =
  | { status: 'missing' }
  | { status: 'ok'; value: unknown }
  | { status: 'corrupt' }

export function editsPath(cacheDir: string, fileKey: string): string | null {
  if (!FILE_KEY.test(fileKey)) return null
  const root = path.resolve(cacheDir) + path.sep
  const filePath = path.resolve(cacheDir, fileKey, 'edits.json')
  if (!filePath.startsWith(root)) return null
  return filePath
}

export async function readEditsFile(cacheDir: string, fileKey: string): Promise<EditsFile> {
  const filePath = editsPath(cacheDir, fileKey)
  if (!filePath) return { status: 'corrupt' }
  try {
    const text = await fs.readFile(filePath, 'utf8')
    return { status: 'ok', value: JSON.parse(text) as unknown }
  } catch (error) {
    if (isMissing(error)) return { status: 'missing' }
    return { status: 'corrupt' }
  }
}

export async function writeEditsFile(cacheDir: string, fileKey: string, value: unknown): Promise<void> {
  const filePath = editsPath(cacheDir, fileKey)
  if (!filePath) throw new Error('Edits could not be saved.')
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, JSON.stringify(value))
}

export function specPath(cacheDir: string, fileKey: string): string | null {
  if (!FILE_KEY.test(fileKey)) return null
  const root = path.resolve(cacheDir) + path.sep
  const filePath = path.resolve(cacheDir, fileKey, 'spec.json')
  if (!filePath.startsWith(root)) return null
  return filePath
}

export async function readSpecFile(cacheDir: string, fileKey: string): Promise<EditsFile> {
  const filePath = specPath(cacheDir, fileKey)
  if (!filePath) return { status: 'corrupt' }
  try {
    const text = await fs.readFile(filePath, 'utf8')
    return { status: 'ok', value: JSON.parse(text) as unknown }
  } catch (error) {
    if (isMissing(error)) return { status: 'missing' }
    return { status: 'corrupt' }
  }
}

export async function writeSpecFile(cacheDir: string, fileKey: string, value: unknown): Promise<void> {
  const filePath = specPath(cacheDir, fileKey)
  if (!filePath) throw new Error('Annotations could not be saved.')
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const temporary = `${filePath}.${process.pid}.tmp`
  await fs.writeFile(temporary, JSON.stringify(value))
  await fs.rename(temporary, filePath)
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}
