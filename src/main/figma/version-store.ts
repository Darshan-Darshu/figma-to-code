import fs from 'node:fs/promises'
import path from 'node:path'
import { loadProject } from '../../shared/annotation/index.js'
import type { AnnotationProject } from '../../shared/annotation/types.js'
import { nextVersionNumber, versionName, type AnnotationVersionEntry } from '../../shared/annotation/versions.js'

const FILE_KEY = /^[A-Za-z0-9]+$/
const VERSION_ID = /^version-[A-Za-z0-9-]+$/

export type VersionSaveResult =
  | { ok: true; entry: AnnotationVersionEntry }
  | { ok: false; message: string }

export type VersionReadResult =
  | { ok: true; entry: AnnotationVersionEntry; project: AnnotationProject }
  | { ok: false; message: string }

interface VersionIndex {
  fileKey: string
  versions: AnnotationVersionEntry[]
}

export async function listAnnotationVersions(cacheDir: string, fileKey: string): Promise<AnnotationVersionEntry[]> {
  const index = await readIndex(cacheDir, fileKey)
  return index?.versions ?? []
}

export async function saveAnnotationVersion(cacheDir: string, value: unknown, parentIds: string[] = []): Promise<VersionSaveResult> {
  if (!isRecord(value) || typeof value.fileKey !== 'string' || !FILE_KEY.test(value.fileKey)) return { ok: false, message: 'This annotation version could not be saved.' }
  const loaded = loadProject(value, value.fileKey)
  if (loaded.corrupt) return { ok: false, message: 'This annotation version could not be saved.' }
  const fileKey = loaded.project.fileKey
  const index = (await readIndex(cacheDir, fileKey)) ?? { fileKey, versions: [] }
  if (parentIds.some((id) => !index.versions.some((entry) => entry.id === id))) return { ok: false, message: 'Choose two saved versions to merge.' }
  const number = nextVersionNumber(index.versions)
  const entry: AnnotationVersionEntry = {
    id: `version-${number}-${Math.random().toString(36).slice(2, 10)}`,
    number,
    name: versionName(number),
    createdAt: new Date().toISOString(),
    parentIds
  }
  const filePath = versionPath(cacheDir, fileKey, entry.id)
  if (!filePath) return { ok: false, message: 'This annotation version could not be saved.' }
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await writeJson(filePath, loaded.project)
  index.versions = [...index.versions, entry]
  await writeIndex(cacheDir, index)
  return { ok: true, entry }
}

export async function updateAnnotationVersion(cacheDir: string, fileKey: string, versionId: string, value: unknown): Promise<VersionSaveResult> {
  if (!FILE_KEY.test(fileKey) || !VERSION_ID.test(versionId)) return { ok: false, message: 'Choose a saved annotation version.' }
  const loaded = loadProject(value, fileKey)
  if (loaded.corrupt || loaded.project.fileKey !== fileKey) return { ok: false, message: 'This annotation version could not be saved.' }
  const index = await readIndex(cacheDir, fileKey)
  const entry = index?.versions.find((item) => item.id === versionId)
  if (!index || !entry) return { ok: false, message: 'Choose a saved annotation version.' }
  const filePath = versionPath(cacheDir, fileKey, versionId)
  if (!filePath) return { ok: false, message: 'This annotation version could not be saved.' }
  await writeJson(filePath, loaded.project)
  return { ok: true, entry }
}

export async function readAnnotationVersion(cacheDir: string, fileKey: string, versionId: string): Promise<VersionReadResult> {
  if (!FILE_KEY.test(fileKey) || !VERSION_ID.test(versionId)) return { ok: false, message: 'Choose a saved annotation version.' }
  const index = await readIndex(cacheDir, fileKey)
  const entry = index?.versions.find((item) => item.id === versionId)
  if (!entry) return { ok: false, message: 'Choose a saved annotation version.' }
  const filePath = versionPath(cacheDir, fileKey, versionId)
  if (!filePath) return { ok: false, message: 'Choose a saved annotation version.' }
  try {
    const loaded = loadProject(JSON.parse(await fs.readFile(filePath, 'utf8')) as unknown, fileKey)
    if (loaded.corrupt || loaded.project.fileKey !== fileKey) return { ok: false, message: 'This annotation version could not be read.' }
    return { ok: true, entry, project: loaded.project }
  } catch {
    return { ok: false, message: 'This annotation version could not be read.' }
  }
}

export async function deleteAnnotationVersion(cacheDir: string, fileKey: string, versionId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!FILE_KEY.test(fileKey) || !VERSION_ID.test(versionId)) return { ok: false, message: 'This annotation version is already gone.' }
  const index = await readIndex(cacheDir, fileKey)
  const entry = index?.versions.find((item) => item.id === versionId)
  if (!index || !entry) return { ok: false, message: 'This annotation version is already gone.' }
  const filePath = versionPath(cacheDir, fileKey, versionId)
  if (filePath) await fs.rm(filePath, { force: true })
  index.versions = index.versions.filter((item) => item.id !== versionId)
  await writeIndex(cacheDir, index)
  return { ok: true }
}

export async function renameAnnotationVersion(cacheDir: string, fileKey: string, versionId: string, name: string): Promise<VersionSaveResult> {
  const trimmed = name.trim()
  if (!trimmed) return { ok: false, message: 'Enter a version name.' }
  const index = await readIndex(cacheDir, fileKey)
  if (!index) return { ok: false, message: 'Choose a saved annotation version.' }
  const entry = index.versions.find((item) => item.id === versionId)
  if (!entry) return { ok: false, message: 'Choose a saved annotation version.' }
  const renamed = { ...entry, name: trimmed }
  index.versions = index.versions.map((item) => item.id === versionId ? renamed : item)
  await writeIndex(cacheDir, index)
  return { ok: true, entry: renamed }
}

async function readIndex(cacheDir: string, fileKey: string): Promise<VersionIndex | null> {
  const filePath = indexPath(cacheDir, fileKey)
  if (!filePath) return null
  try {
    const value = JSON.parse(await fs.readFile(filePath, 'utf8')) as VersionIndex
    if (!value || value.fileKey !== fileKey || !Array.isArray(value.versions)) return null
    return value
  } catch {
    return null
  }
}

async function writeIndex(cacheDir: string, index: VersionIndex): Promise<void> {
  const filePath = indexPath(cacheDir, index.fileKey)
  if (!filePath) throw new Error('This annotation version could not be saved.')
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await writeJson(filePath, index)
}

function indexPath(cacheDir: string, fileKey: string): string | null {
  if (!FILE_KEY.test(fileKey)) return null
  return contained(cacheDir, path.join('versions', fileKey, 'index.json'))
}

function versionPath(cacheDir: string, fileKey: string, versionId: string): string | null {
  if (!FILE_KEY.test(fileKey) || !VERSION_ID.test(versionId)) return null
  return contained(cacheDir, path.join('versions', fileKey, `${versionId}.json`))
}

function contained(cacheDir: string, relative: string): string | null {
  const root = path.resolve(cacheDir) + path.sep
  const filePath = path.resolve(cacheDir, relative)
  if (!filePath.startsWith(root)) return null
  return filePath
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  const temporary = `${filePath}.${process.pid}.tmp`
  await fs.writeFile(temporary, JSON.stringify(value))
  await fs.rename(temporary, filePath)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
