import { randomUUID } from 'node:crypto'
import type { DesignFile, ImportInput, ImportProgress } from '../../shared/design.js'
import { FigmaApiError, fetchFigmaFile, withFigmaRequestContext, withFigmaRequestSignal } from './client.js'
import { attachCachedImages, hydrateDesignStructure, loadDesignStructure, loadFileStyles, pageNeedsPaint, parseFileJson, paintMissingPages, type ImportDesignOptions } from './import-file.js'
import { createDesignCheckpoint, readStoredDesign, rememberProject, saveDesignFile } from './recents.js'
import { createLimiter } from './work-queue.js'
import type { FigmaFileJson } from './model.js'

interface ImportJob {
  id: string
  fileKey: string
  file: DesignFile | null
  token: string
  url: string
  abort: AbortController
  phase: NonNullable<ImportProgress['phase']>
  priority: string | null
  task: Promise<void>
  assets: ReturnType<typeof createLimiter>
  operations: Set<Promise<unknown>>
  checkpoint: ReturnType<typeof createDesignCheckpoint>
  started: number
  timings: Record<string, { count: number; elapsedMs: number }>
}

export class ImportJobManager {
  private readonly jobs = new Map<number, ImportJob>()
  private readonly cacheDir: string
  private readonly send: (owner: number, progress: ImportProgress) => void
  private readonly fetchImpl: typeof fetch

  constructor(
    cacheDir: string,
    send: (owner: number, progress: ImportProgress) => void,
    fetchImpl: typeof fetch = fetch
  ) {
    this.cacheDir = cacheDir
    this.send = send
    this.fetchImpl = fetchImpl
  }

  async load(owner: number, fileKey: string, input: ImportInput, scope?: { metadata: FigmaFileJson; selectedPageIds: string[]; sessionId?: string }): Promise<{ file: DesignFile; jobId: string }> {
    return this.install(owner, fileKey, input, async (job) => {
      const file = await loadDesignStructure({
        ...input,
        ...scope,
        inventoryOnly: Boolean(scope),
        fileKey,
        cacheDir: this.cacheDir,
        fetchImpl: this.fetchImpl,
        cachedDesign: await readStoredDesign(this.cacheDir, fileKey),
        onTiming: (phase, elapsedMs) => this.timing(job, phase, elapsedMs),
        onProgress: (progress) => {
          if (scope?.sessionId) this.publish(owner, job, { ...progress, sessionId: scope.sessionId })
        }
      })
      job.priority = scope?.selectedPageIds[0] ?? null
      return file
    })
  }

  async adopt(owner: number, file: DesignFile, token: string, url: string): Promise<{ file: DesignFile; jobId: string }> {
    return this.install(owner, file.fileKey, { token, url }, async () => {
      await attachCachedImages(file, this.cacheDir)
      return file
    })
  }

  private async install(
    owner: number,
    fileKey: string,
    input: ImportInput,
    load: (job: ImportJob) => Promise<DesignFile>
  ): Promise<{ file: DesignFile; jobId: string }> {
    const previous = this.jobs.get(owner)
    previous?.abort.abort()
    const job: ImportJob = {
      id: randomUUID(), fileKey, file: null, token: input.token, url: input.url,
      abort: new AbortController(), phase: 'loading', priority: null,
      task: Promise.resolve(), assets: createLimiter(1),
      operations: new Set(),
      checkpoint: createDesignCheckpoint(async () => {
        if (!job.file) return
        const started = performance.now()
        await saveDesignFile(this.cacheDir, job.file)
        this.timing(job, 'checkpoint', performance.now() - started)
      }),
      started: performance.now(), timings: {}
    }
    this.jobs.set(owner, job)
    const loading = this.context(job, async () => {
      await previous?.task
      if (previous) await Promise.allSettled([...previous.operations])
      job.abort.signal.throwIfAborted()
      job.file = await load(job)
      job.abort.signal.throwIfAborted()
      await rememberProject(this.cacheDir, job.file, job.url)
      job.abort.signal.throwIfAborted()
      job.phase = 'ready'
      this.timing(job, 'structure-saved', performance.now() - job.started)
      return { file: job.file, jobId: job.id }
    })
    job.task = loading.then(() => undefined, () => undefined)
    try {
      return await loading
    } catch (error) {
      if (this.jobs.get(owner) === job) this.jobs.delete(owner)
      throw error
    }
  }

  start(owner: number, jobId: string): boolean {
    const job = this.jobs.get(owner)
    if (!job || job.id !== jobId || !job.file || job.abort.signal.aborted) return false
    if (job.phase === 'rendering' || job.phase === 'complete') return true
    if (job.timings['editor-acknowledged'] === undefined) this.timing(job, 'editor-acknowledged', performance.now() - job.started)
    job.phase = 'rendering'
    job.task = this.context(job, async () => {
      let message = ''
      let requiresToken = false
      try {
        if (!job.token && (job.file!.pendingNodeIds?.length || job.file!.pages.some((page) => pageNeedsPaint(job.file!, page.id)))) {
          requiresToken = true
          throw new Error('A Figma token is required. Enter it here to continue loading.')
        }
        const options: ImportDesignOptions = {
          url: job.url, token: job.token, fileKey: job.fileKey, cacheDir: this.cacheDir,
          fetchImpl: this.fetchImpl,
          priorityPage: () => job.priority,
          runBatch: (task) => job.assets(task, job.abort.signal),
          persist: () => job.checkpoint.mark(),
          flush: () => job.checkpoint.flush(),
          onProgress: (progress) => this.publish(owner, job, progress)
        }
        const workers = new AbortController()
        const failures: unknown[] = []
        const watch = (task: Promise<void>): Promise<void> => task.catch((error: unknown) => {
          failures.push(error)
          workers.abort(error)
          throw error
        })
        await withFigmaRequestSignal(workers.signal, () => Promise.allSettled([
          watch(hydrateDesignStructure(job.file!, options)),
          watch(paintMissingPages(job.file!, options, this.fetchImpl))
        ]))
        if (failures.length > 0) throw failures[0]
        if (job.file!.pendingNodeIds !== undefined) await paintMissingPages(job.file!, options, this.fetchImpl)
        job.abort.signal.throwIfAborted()
        if (job.token && !job.file!.structureComplete && !job.file!.styles?.length) {
          const styles = await loadFileStyles(job.fileKey, job.token, this.fetchImpl)
          job.file!.styles = styles
          this.publish(owner, job, { ...this.progress(job, ''), styles })
        }
        const missing = job.file!.pages.filter((page) => pageNeedsPaint(job.file!, page.id)).length
        if (job.file!.pendingNodeIds?.length) throw new Error('Node details are incomplete. Resume loading to retry.')
        if (missing > 0) throw new Error(`${missing} page(s) still have missing images. Resume loading to retry.`)
        await job.checkpoint.flush()
        await rememberProject(this.cacheDir, job.file!, job.url)
        job.phase = 'complete'
        message = job.file!.warnings.length > 0 ? `Content loaded with ${job.file!.warnings.length} render warning(s).` : 'Content loaded.'
      } catch (error) {
        job.phase = job.abort.signal.aborted ? 'cancelled'
          : error instanceof FigmaApiError && error.status === 429 ? 'paused' : 'failed'
        message = error instanceof Error ? error.message : 'Content loading failed.'
      } finally {
        try {
          if (job.phase !== 'complete') {
            await job.checkpoint.mark()
            await job.checkpoint.flush()
          }
        } catch (error) {
          job.phase = 'failed'
          message = error instanceof Error ? error.message : 'The import checkpoint could not be saved.'
        }
        this.publish(owner, job, { ...this.progress(job, message), ...(requiresToken ? { requiresToken: true } : {}) })
        this.timing(job, 'background-finished', performance.now() - job.started)
        console.info('[figma-import]', JSON.stringify({ jobId: job.id, phase: job.phase, timings: job.timings }))
      }
    })
    return true
  }

  async resumeWithToken(owner: number, jobId: string, token: string, persistToken: (token: string) => Promise<void>): Promise<boolean> {
    const job = this.jobs.get(owner)
    const credential = token.trim()
    if (!job || job.id !== jobId || !job.file) throw new Error('This import is no longer available to resume.')
    if (job.phase !== 'failed' && job.phase !== 'paused') throw new Error('Pause the current import before reconnecting.')
    if (!credential) throw new Error('Enter your Figma personal access token to resume.')
    const remote = parseFileJson(await fetchFigmaFile(job.fileKey, credential, this.fetchImpl, 1))
    if (remote.version !== job.file.version) throw new Error('The Figma file changed since this checkpoint. Start a fresh import to load the new version.')
    await persistToken(credential)
    job.token = credential
    return this.start(owner, jobId)
  }

  prioritize(owner: number, jobId: string, pageId: string): void {
    const job = this.jobs.get(owner)
    if (job?.id === jobId && job.file?.pages.some((page) => page.id === pageId)) job.priority = pageId
  }

  async pause(owner: number, jobId: string): Promise<void> {
    const job = this.jobs.get(owner)
    if (!job || job.id !== jobId) return
    job.abort.abort()
    await job.task
    await Promise.allSettled([...job.operations])
    if (this.jobs.get(owner) !== job) return
    job.abort = new AbortController()
    job.phase = 'paused'
    this.publish(owner, job, this.progress(job, 'Content loading paused.'))
  }

  async cancel(owner: number, jobId?: string): Promise<void> {
    const job = this.jobs.get(owner)
    if (!job || (jobId && job.id !== jobId)) return
    job.abort.abort()
    await job.task
    await Promise.allSettled([...job.operations])
    if (this.jobs.get(owner) === job) this.jobs.delete(owner)
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.jobs.keys()].map((owner) => this.cancel(owner)))
  }

  file(owner: number, fileKey: string): DesignFile | null {
    const job = this.jobs.get(owner)
    return job?.fileKey === fileKey ? job.file : null
  }

  async withAssets<Output>(owner: number, fileKey: string, task: (file: DesignFile) => Promise<Output>): Promise<Output | undefined> {
    const job = this.jobs.get(owner)
    if (!job || job.fileKey !== fileKey || !job.file) return undefined
    if (job.file.pendingNodeIds?.length) throw new Error('Node details are still loading. Retry after content loading completes.')
    const operation = job.assets(() => this.context(job, async () => {
      const result = await task(job.file!)
      await job.checkpoint.mark()
      await job.checkpoint.flush()
      return result
    }), job.abort.signal)
    job.operations.add(operation)
    try { return await operation } finally { job.operations.delete(operation) }
  }

  async finish(owner: number, fileKey: string): Promise<DesignFile | null> {
    const job = this.jobs.get(owner)
    if (!job || job.fileKey !== fileKey || !job.file) return null
    this.start(owner, job.id)
    await job.task
    if (job.abort.signal.aborted || job.phase !== 'complete' || job.file.pendingNodeIds?.length) throw new Error('Image loading is incomplete. Resume content loading before generating code.')
    return job.file
  }

  private context<Output>(job: ImportJob, task: () => Promise<Output>): Promise<Output> {
    return withFigmaRequestContext({
      signal: job.abort.signal,
      version: job.file?.version,
      onTiming: (phase, elapsedMs) => this.timing(job, phase, elapsedMs),
      onRequest: (event) => console.info('[figma-request]', JSON.stringify({ jobId: job.id, ...event }))
    }, task)
  }

  private timing(job: ImportJob, phase: string, elapsedMs: number): void {
    const timing = job.timings[phase] ?? { count: 0, elapsedMs: 0 }
    timing.count += 1
    timing.elapsedMs += Math.round(elapsedMs)
    job.timings[phase] = timing
  }

  private progress(job: ImportJob, message: string): ImportProgress {
    return {
      fileKey: job.fileKey, pageId: job.priority ?? job.file?.pages[0]?.id ?? '',
      completedPages: job.phase === 'complete' ? job.file?.pages.length ?? 0 : 0,
      totalPages: job.file?.pages.length ?? 0,
      updates: [], message
    }
  }

  private publish(owner: number, job: ImportJob, progress: ImportProgress): void {
    if (this.jobs.get(owner) !== job) return
    this.send(owner, { ...progress, jobId: job.id, version: job.file?.version ?? progress.version, phase: job.phase })
  }
}