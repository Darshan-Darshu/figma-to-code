import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { DesignFile, DesignNode, OpenRecentResult, RecentProject } from '../../shared/design.js'
import { createLimiter } from './work-queue.js'

const FILE_KEY = /^[A-Za-z0-9]+$/
const MAX_RECENTS = 30
const OPEN_FAILED = 'This project could not be opened. Import it again.'
const designWrites = new Map<string, ReturnType<typeof createLimiter>>()
const indexWrite = createLimiter(1)

export function createDesignCheckpoint(save: () => Promise<void>, intervalMs = 2000) {
  let dirty = false
  let lastWrite = 0
  let writing: Promise<void> | null = null
  const flush = async (): Promise<void> => {
    if (writing) {
      await writing
      if (dirty) await flush()
      return
    }
    if (!dirty) return
    dirty = false
    writing = Promise.resolve().then(save).then(() => { lastWrite = Date.now() }).catch((error: unknown) => {
      dirty = true
      throw error
    }).finally(() => { writing = null })
    await writing
  }
  return {
    async mark(): Promise<void> {
      dirty = true
      if (Date.now() - lastWrite >= intervalMs) await flush()
    },
    flush
  }
}

export async function listRecents(cacheDir: string): Promise<RecentProject[]> {
  return readIndex(cacheDir)
}

export async function rememberProject(
  cacheDir: string,
  file: DesignFile,
  url: string,
  openedAt = new Date().toISOString()
): Promise<void> {
  if (!FILE_KEY.test(file.fileKey)) throw new Error('This project could not be saved.')
  await writeDesign(cacheDir, file)
  const entry: RecentProject = {
    fileKey: file.fileKey,
    name: file.name,
    url,
    openedAt,
    thumbnailUrl: thumbnailUrl(file)
  }
  await indexWrite(async () => {
    const current = (await readIndex(cacheDir)).filter((project) => project.fileKey !== file.fileKey)
    await writeIndex(cacheDir, [entry, ...current].slice(0, MAX_RECENTS))
  })
}

export async function openRecent(cacheDir: string, fileKey: string): Promise<OpenRecentResult> {
  const file = await readDesign(cacheDir, fileKey)
  if (!file) return { ok: false, message: OPEN_FAILED }
  const existing = (await readIndex(cacheDir)).find((project) => project.fileKey === fileKey)
  await rememberProject(cacheDir, file, existing?.url ?? '', new Date().toISOString())
  return { ok: true, file }
}

export async function readStoredDesign(cacheDir: string, fileKey: string): Promise<DesignFile | null> {
  return readDesign(cacheDir, fileKey)
}

export async function saveDesignFile(cacheDir: string, file: DesignFile): Promise<void> {
  await writeDesign(cacheDir, file)
}

function thumbnailUrl(file: DesignFile): string | null {
  const page = file.pages[0]
  if (!page) return null
  return firstImage(file.nodes, page.childIds, new Set())
}

function firstImage(nodes: Record<string, DesignNode>, ids: string[], seen: Set<string>): string | null {
  for (const id of ids) {
    if (seen.has(id)) continue
    seen.add(id)
    const node = nodes[id]
    if (!node) continue
    if (node.imageUrl) return node.imageUrl
    const nested = firstImage(nodes, node.childIds, seen)
    if (nested) return nested
  }
  return null
}

async function readDesign(cacheDir: string, fileKey: string): Promise<DesignFile | null> {
  const filePath = designPath(cacheDir, fileKey)
  if (!filePath) return null
  try {
    const value = JSON.parse(await fs.readFile(filePath, 'utf8')) as unknown
    return isDesignFile(value, fileKey) ? value : null
  } catch {
    return null
  }
}

async function writeDesign(cacheDir: string, file: DesignFile): Promise<void> {
  const filePath = designPath(cacheDir, file.fileKey)
  if (!filePath) throw new Error('This project could not be saved.')
  let write = designWrites.get(filePath)
  if (!write) {
    write = createLimiter(1)
    designWrites.set(filePath, write)
  }
  await write(() => atomicWrite(filePath, JSON.stringify(file)))
}

async function atomicWrite(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const temporary = `${filePath}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(temporary, content)
    await fs.rename(temporary, filePath)
  } finally {
    await fs.rm(temporary, { force: true })
  }
}

async function readIndex(cacheDir: string): Promise<RecentProject[]> {
  try {
    const value = JSON.parse(await fs.readFile(indexPath(cacheDir), 'utf8')) as unknown
    if (!Array.isArray(value)) return []
    return value.filter(isRecent)
  } catch {
    return []
  }
}

async function writeIndex(cacheDir: string, projects: RecentProject[]): Promise<void> {
  await atomicWrite(indexPath(cacheDir), JSON.stringify(projects))
}

function designPath(cacheDir: string, fileKey: string): string | null {
  if (!FILE_KEY.test(fileKey)) return null
  const root = path.resolve(cacheDir) + path.sep
  const filePath = path.resolve(cacheDir, 'files', fileKey, 'design.json')
  if (!filePath.startsWith(root)) return null
  return filePath
}

function indexPath(cacheDir: string): string {
  return path.join(cacheDir, 'recents.json')
}

function isDesignFile(value: unknown, fileKey: string): value is DesignFile {
  if (!isRecord(value)) return false
  return (
    value.fileKey === fileKey &&
    typeof value.name === 'string' &&
    typeof value.version === 'string' &&
    Array.isArray(value.pages) &&
    isRecord(value.nodes) &&
    Array.isArray(value.warnings)
  )
}

function isRecent(value: unknown): value is RecentProject {
  if (!isRecord(value) || !FILE_KEY.test(String(value.fileKey ?? ''))) return false
  return (
    typeof value.fileKey === 'string' &&
    typeof value.name === 'string' &&
    typeof value.url === 'string' &&
    typeof value.openedAt === 'string' &&
    (value.thumbnailUrl === null || typeof value.thumbnailUrl === 'string')
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
