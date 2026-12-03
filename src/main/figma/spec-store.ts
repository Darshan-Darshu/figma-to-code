import { loadProject } from '../../shared/annotation/index.js'
import type { SpecSaveResult } from '../../shared/spec.js'
import { readSpecFile, writeSpecFile } from './edits.js'

const queues = new Map<string, Promise<void>>()

export async function saveAnnotationProject(cacheDir: string, value: unknown): Promise<SpecSaveResult> {
  if (!isRecord(value) || typeof value.fileKey !== 'string' || !value.fileKey) {
    return { ok: false, message: 'Annotations could not be saved.' }
  }
  const loaded = loadProject(value, value.fileKey)
  if (loaded.corrupt) return { ok: false, message: 'Annotations could not be saved.' }
  const fileKey = loaded.project.fileKey
  return enqueue(fileKey, async () => {
    const current = await readSpecFile(cacheDir, fileKey)
    let storedRevision = 0
    if (current.status === 'ok') {
      const existing = loadProject(current.value, fileKey)
      if (!existing.corrupt) storedRevision = existing.project.revision
    } else if (current.status === 'corrupt') {
      return { ok: false, message: 'Saved annotations could not be read. Import the annotation file again before saving.' }
    }
    if (loaded.project.revision < storedRevision) {
      return { ok: false, message: 'Annotations changed in another save. Reload the project before editing again.' }
    }
    const next = { ...loaded.project, revision: storedRevision + 1 }
    await writeSpecFile(cacheDir, fileKey, next)
    return { ok: true, revision: next.revision }
  })
}

export async function replaceAnnotationProject(cacheDir: string, value: unknown): Promise<SpecSaveResult> {
  if (!isRecord(value) || typeof value.fileKey !== 'string' || !value.fileKey) {
    return { ok: false, message: 'Annotations could not be saved.' }
  }
  const loaded = loadProject(value, value.fileKey)
  if (loaded.corrupt) return { ok: false, message: 'Annotations could not be saved.' }
  const fileKey = loaded.project.fileKey
  return enqueue(fileKey, async () => {
    const current = await readSpecFile(cacheDir, fileKey)
    let storedRevision = 0
    if (current.status === 'ok') {
      const existing = loadProject(current.value, fileKey)
      if (!existing.corrupt) storedRevision = existing.project.revision
    } else if (current.status === 'corrupt') {
      return { ok: false, message: 'Saved annotations could not be read. Import the annotation file again before saving.' }
    }
    const next = { ...loaded.project, revision: storedRevision + 1 }
    await writeSpecFile(cacheDir, fileKey, next)
    return { ok: true, revision: next.revision }
  })
}

function enqueue<T>(fileKey: string, job: () => Promise<T>): Promise<T> {
  const previous = queues.get(fileKey) ?? Promise.resolve()
  const run = previous.then(job, job)
  const settled = run.then(
    () => undefined,
    () => undefined
  )
  queues.set(fileKey, settled)
  return run
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
