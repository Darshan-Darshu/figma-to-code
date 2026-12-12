import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import type { ApiSource, ApiSourceSection, ApiWorkbookSheet } from '../../shared/generation/api-source.js'

export async function importApiSource(file: string, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<ApiSource> {
  const extension = path.extname(file).toLowerCase()
  if (!['.xlsx', '.docx', '.pdf'].includes(extension)) throw new Error('Select XLSX, DOCX, or a text-based PDF. Convert legacy XLS/DOC files before importing.')
  const metadata = await stat(file)
  if (!metadata.isFile() || metadata.size > 20_000_000) throw new Error('Select a document smaller than 20 MB.')
  const bytes = await readFile(file)
  if (bytes.length > 20_000_000) throw new Error('The document exceeds 20 MB.')
  if (options.signal?.aborted) throw new Error('Document import cancelled.')
  const hash = createHash('sha256').update(bytes).digest('hex')
  const result = await new Promise<{ sections: ApiSourceSection[]; sheets: ApiWorkbookSheet[] }>((resolve, reject) => {
    const workerUrl = new URL(import.meta.url.endsWith('.ts') ? './api-source-worker.ts' : './api-source-worker.js', import.meta.url)
    const worker = new Worker(workerUrl, { workerData: { bytes, extension }, resourceLimits: { maxOldGenerationSizeMb: 128 } })
    const settle = (error?: Error, value?: { sections: ApiSourceSection[]; sheets: ApiWorkbookSheet[] }) => {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', abort)
      worker.removeAllListeners()
      void worker.terminate()
      if (error) reject(error)
      else if (value) resolve(value)
    }
    const abort = () => settle(new Error('Document import cancelled.'))
    const timer = setTimeout(() => settle(new Error('Document extraction timed out. Reduce or convert the document.')), options.timeoutMs ?? 15_000)
    options.signal?.addEventListener('abort', abort, { once: true })
    worker.once('error', (error: unknown) => settle(error instanceof Error ? error : new Error('Document extraction failed.')))
    worker.once('exit', () => settle(new Error('Document extraction stopped before completion.')))
    worker.once('message', (message: { ok: boolean; message?: string; sections: ApiSourceSection[]; sheets: ApiWorkbookSheet[] }) => message.ok ? settle(undefined, message) : settle(new Error(message.message ?? 'Document extraction failed.')))
  })
  return { id: hash.slice(0, 24), hash, name: path.basename(file), kind: extension === '.xlsx' ? 'excel' : extension === '.docx' ? 'word' : 'pdf', ...result }
}