import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { figmaRequestSignal, recordFigmaTiming } from './client.js'

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath)
    return true
  } catch {
    return false
  }
}

export async function downloadSvg(
  url: string,
  destination: string,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  const signal = figmaRequestSignal()
  const started = performance.now()
  const response = await fetchImpl(url, { signal }).catch((error: unknown) => {
    if (signal.aborted) throw signal.reason
    throw error
  })
  if (!response.ok) {
    throw new Error(`Could not download a Figma render (${response.status}).`)
  }

  const body = await response.arrayBuffer().catch((error: unknown) => {
    if (signal.aborted) throw signal.reason
    throw error
  })
  const bytes = Buffer.from(body)
  signal.throwIfAborted()
  await fs.mkdir(path.dirname(destination), { recursive: true })
  const temporary = `${destination}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(temporary, bytes)
    signal.throwIfAborted()
    await fs.rename(temporary, destination)
    recordFigmaTiming('image-download', performance.now() - started)
  } finally {
    await fs.rm(temporary, { force: true })
  }
}
