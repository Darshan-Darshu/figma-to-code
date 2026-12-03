import { AsyncLocalStorage } from 'node:async_hooks'
import { createLimiter } from './work-queue.js'

const FIGMA_API = 'https://api.figma.com'
export const RENDER_BATCH_SIZE = 6
const apiLimit = createLimiter(2)
const renderLimit = createLimiter(1)
const cooldowns = new Map<string, number>()

export const RATE_LIMIT_MESSAGE =
  'This token is rate limited. Paste a different personal access token and import again.'

export interface FigmaRequestContext {
  signal?: AbortSignal
  onRateLimit?: () => void
  timeoutMs?: number
  version?: string
  onTiming?: (phase: string, elapsedMs: number) => void
  onRequest?: (event: FigmaRequestEvent) => void
}

export interface FigmaRequestEvent {
  kind: 'pages' | 'nodes' | 'images'
  stage: 'queued' | 'headers' | 'complete' | 'retry' | 'failed'
  nodeCount: number
  depth?: number
  attempt: number
  elapsedMs?: number
  queueMs?: number
  status?: number
  declaredBytes?: number
}

const requestContext = new AsyncLocalStorage<FigmaRequestContext>()

export function withFigmaRequestContext<T>(context: FigmaRequestContext, run: () => Promise<T>): Promise<T> {
  return requestContext.run(context, run)
}

export function withFigmaRequestSignal<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  const context = requestContext.getStore()
  return withFigmaRequestContext({
    ...context,
    signal: context?.signal ? AbortSignal.any([signal, context.signal]) : signal
  }, run)
}

export function figmaRequestSignal(): AbortSignal {
  const context = requestContext.getStore()
  const timeout = AbortSignal.timeout(context?.timeoutMs ?? 120_000)
  return context?.signal ? AbortSignal.any([context.signal, timeout]) : timeout
}

export function recordFigmaTiming(phase: string, elapsedMs: number): void {
  requestContext.getStore()?.onTiming?.(phase, elapsedMs)
}

export function isImportStop(error: unknown): boolean {
  return (error instanceof FigmaApiError && error.status === 429) || (error instanceof Error && error.name === 'AbortError')
}

export class FigmaApiError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'FigmaApiError'
    this.status = status
  }
}

export async function fetchFigmaFile(
  fileKey: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
  depth?: number
): Promise<unknown> {
  const query = new URLSearchParams()
  if (depth) query.set('depth', String(depth))
  const version = requestContext.getStore()?.version
  if (version) query.set('version', version)
  return requestFileJson(`${FIGMA_API}/v1/files/${fileKey}${query.size ? `?${query}` : ''}`, token, fetchImpl, depth === 1 ? requestContext.getStore()?.timeoutMs ?? 60_000 : undefined, 'file metadata')
}

export interface FigmaNodeSource {
  document: unknown
  styles: Record<string, unknown>
  components?: Record<string, unknown>
  componentSets?: Record<string, unknown>
}

export async function fetchFigmaPage(
  fileKey: string,
  pageId: string,
  version: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
  pageName?: string,
  depth = 6
): Promise<FigmaNodeSource> {
  const label = pageName ? `page "${pageName}" structure` : 'page structure'
  const entry = (await fetchFigmaNodes(fileKey, [pageId], version, token, fetchImpl, depth, label)).get(pageId)
  if (!entry) {
    throw new FigmaApiError(`Figma did not return the requested page (${pageId}). Import stopped to avoid missing content.`, 502)
  }
  return entry
}

export async function fetchFigmaNodes(
  fileKey: string,
  nodeIds: string[],
  version: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
  depth = 6,
  timeoutLabel = 'page structure'
): Promise<Map<string, FigmaNodeSource>> {
  const query = new URLSearchParams({ ids: nodeIds.join(','), version, depth: String(depth) })
  const body = await requestFileJson(`${FIGMA_API}/v1/files/${fileKey}/nodes?${query}`, token, fetchImpl, requestContext.getStore()?.timeoutMs ?? (depth <= 2 ? 60_000 : 300_000), timeoutLabel)
  const nodes = isRecord(body) && isRecord(body.nodes) ? body.nodes : null
  if (!nodes) throw new FigmaApiError('Figma returned an invalid node batch while loading page structure.', 502)
  const result = new Map<string, FigmaNodeSource>()
  for (const id of nodeIds) {
    const entry = nodes[id]
    if (isRecord(entry) && isRecord(entry.document)) {
      result.set(id, {
        document: entry.document, styles: isRecord(entry.styles) ? entry.styles : {},
        ...(isRecord(entry.components) ? { components: entry.components } : {}),
        ...(isRecord(entry.componentSets) ? { componentSets: entry.componentSets } : {})
      })
    }
  }
  return result
}

async function requestFileJson(
  url: string,
  token: string,
  fetchImpl: typeof fetch,
  timeoutMs?: number,
  timeoutLabel = 'file download'
): Promise<unknown> {
  const signal = requestContext.getStore()?.signal
  for (let attempt = 0; ; attempt += 1) {
    throwIfAborted(signal)
    try {
      return await figmaRequest(url, token, fetchImpl, timeoutMs, timeoutLabel)
    } catch (error) {
      throwIfAborted(signal)
      if (!isConnectionInterruption(error)) throw error
      if (attempt === 2) {
        throw new FigmaApiError(
          'The Figma file download was interrupted after 3 attempts. Check your network or VPN/proxy connection and try again.',
          502
        )
      }
      requestContext.getStore()?.onRequest?.({ ...requestDetails(url), stage: 'retry', attempt: attempt + 2 })
      await delay(250 * 2 ** attempt, signal)
    }
  }
}

function isConnectionInterruption(error: unknown): boolean {
  if (!(error instanceof TypeError)) return false
  if (error.message === 'terminated') return true
  const cause: unknown = error.cause
  return isRecord(cause) && typeof cause.code === 'string' &&
    ['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT'].includes(cause.code)
}

export async function fetchNodeDocuments(
  fileKey: string,
  nodeIds: string[],
  token: string,
  fetchImpl: typeof fetch = fetch
): Promise<unknown[]> {
  const documents: unknown[] = []
  for (let index = 0; index < nodeIds.length; index += 20) {
    const batch = nodeIds.slice(index, index + 20)
    const ids = batch.map((id) => encodeURIComponent(id)).join(',')
    const version = requestContext.getStore()?.version
    const query = `ids=${ids}${version ? `&version=${encodeURIComponent(version)}` : ''}`
    const body = await figmaRequest(`${FIGMA_API}/v1/files/${fileKey}/nodes?${query}`, token, fetchImpl)
    if (!isRecord(body) || !isRecord(body.nodes)) continue
    for (const value of Object.values(body.nodes)) {
      if (!isRecord(value)) continue
      documents.push(value.document)
    }
  }
  return documents
}

export async function renderNodeImages(
  fileKey: string,
  nodeIds: string[],
  token: string,
  fetchImpl: typeof fetch = fetch,
  format: 'png' | 'svg' = 'png',
  scale = 2
): Promise<Map<string, string | null>> {
  return renderLimit(() => renderImageNodes(fileKey, nodeIds, token, fetchImpl, format, scale), requestContext.getStore()?.signal)
}

async function renderImageNodes(
  fileKey: string,
  nodeIds: string[],
  token: string,
  fetchImpl: typeof fetch,
  format: 'png' | 'svg',
  scale: number
): Promise<Map<string, string | null>> {
  const images = new Map<string, string | null>()
  for (let index = 0; index < nodeIds.length; index += RENDER_BATCH_SIZE) {
    const batch = nodeIds.slice(index, index + RENDER_BATCH_SIZE)
    let rendered: Record<string, string | null> | null = null
    try {
      rendered = await requestImageBatch(fileKey, batch, token, fetchImpl, format, scale)
    } catch (error) {
      if (!isRenderLimit(error)) throw error
      if (batch.length === 1) {
        images.set(batch[0]!, null)
        continue
      }
      const middle = Math.ceil(batch.length / 2)
      for (const part of [batch.slice(0, middle), batch.slice(middle)]) {
        const result = await renderImageNodes(fileKey, part, token, fetchImpl, format, scale)
        for (const [id, image] of result) images.set(id, image)
      }
    }
    if (!rendered) continue
    for (const id of batch) images.set(id, rendered[id] ?? null)
  }
  return images
}

function isRenderLimit(error: unknown): boolean {
  return error instanceof FigmaApiError && (error.status === 400 || error.status === 500)
}

async function requestImageBatch(
  fileKey: string,
  nodeIds: string[],
  token: string,
  fetchImpl: typeof fetch,
  format: 'png' | 'svg',
  scale = 2
): Promise<Record<string, string | null>> {
  const ids = nodeIds.map((id) => encodeURIComponent(id)).join(',')
  let query =
    format === 'svg'
      ? `ids=${ids}&format=svg&use_absolute_bounds=true`
      : `ids=${ids}&format=png&scale=${scale}&use_absolute_bounds=true`
  const version = requestContext.getStore()?.version
  if (version) query += `&version=${encodeURIComponent(version)}`
  const body = await figmaRequest(`${FIGMA_API}/v1/images/${fileKey}?${query}`, token, fetchImpl, undefined, 'image render')
  if (!isRecord(body) || !isRecord(body.images)) {
    throw new FigmaApiError('Figma returned image renders in an unexpected shape.', 502)
  }

  const images: Record<string, string | null> = {}
  for (const [id, value] of Object.entries(body.images)) {
    images[id] = typeof value === 'string' ? value : null
  }
  return images
}

async function figmaRequest(
  url: string,
  token: string,
  fetchImpl: typeof fetch,
  timeoutMs?: number,
  timeoutLabel = 'request'
): Promise<unknown> {
  const context = requestContext.getStore()
  let delayMs = 1000
  for (let attempt = 0; ; attempt += 1) {
    throwIfAborted(context?.signal)
    const queued = performance.now()
    const details = requestDetails(url)
    context?.onRequest?.({ ...details, stage: 'queued', attempt: attempt + 1 })
    const result = await apiLimit(async () => {
      const remaining = (cooldowns.get(token) ?? 0) - Date.now()
      if (remaining > 30_000) throw new FigmaApiError(RATE_LIMIT_MESSAGE, 429)
      if (remaining > 0) await delay(remaining, context?.signal)
      const started = performance.now()
      const queueMs = Math.round(started - queued)
      const signal = AbortSignal.any([
        ...(context?.signal ? [context.signal] : []),
        AbortSignal.timeout(timeoutMs ?? context?.timeoutMs ?? 120_000)
      ])
      try {
        const response = await fetchImpl(url, { headers: { 'X-Figma-Token': token }, signal })
        const headersAt = performance.now()
        const length = response.headers.get('content-length')
        context?.onRequest?.({ ...details, stage: 'headers', attempt: attempt + 1, queueMs,
          elapsedMs: Math.round(headersAt - started), status: response.status,
          ...(length && Number.isFinite(Number(length)) ? { declaredBytes: Number(length) } : {}) })
        if (response.status !== 429) {
          const body = await readJson(response)
          context?.onTiming?.('response-body', performance.now() - headersAt)
          context?.onRequest?.({ ...details, stage: 'complete', attempt: attempt + 1, queueMs, elapsedMs: Math.round(performance.now() - started), status: response.status })
          return { limited: false as const, body }
        }
        context?.onRateLimit?.()
        throwIfAborted(context?.signal)
        const header = response.headers.get('retry-after')
        const seconds = Number(header)
        const datedWait = header ? Date.parse(header) - Date.now() : NaN
        const waitMs = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000
          : Number.isFinite(datedWait) && datedWait > 0 ? datedWait : delayMs
        cooldowns.set(token, Math.max(cooldowns.get(token) ?? 0, Date.now() + waitMs))
        await response.body?.cancel()
        return { limited: true as const, waitMs }
      } catch (error) {
        context?.onRequest?.({ ...details, stage: 'failed', attempt: attempt + 1, queueMs, elapsedMs: Math.round(performance.now() - started) })
        if (signal.aborted) {
          if (signal.reason instanceof Error && signal.reason.name === 'TimeoutError') {
            throw new FigmaApiError(`The Figma ${timeoutLabel} request timed out. Check the network connection and retry.`, 504)
          }
          throw signal.reason
        }
        throw error
      } finally {
        context?.onTiming?.(url.includes('/images/') ? 'render-api' : 'structure-api', performance.now() - started)
      }
    }, context?.signal)
    if (!result.limited) return result.body
    if (attempt === 4 || result.waitMs > 30_000) throw new FigmaApiError(RATE_LIMIT_MESSAGE, 429)
    context?.onRequest?.({ ...details, stage: 'retry', attempt: attempt + 2, elapsedMs: result.waitMs })
    await delay(result.waitMs, context?.signal)
    delayMs *= 2
  }
}

function requestDetails(url: string): Pick<FigmaRequestEvent, 'kind' | 'nodeCount' | 'depth'> {
  const parsed = new URL(url)
  const ids = parsed.searchParams.get('ids')
  const depth = parsed.searchParams.get('depth')
  return { kind: parsed.pathname.includes('/images/') ? 'images' : parsed.pathname.endsWith('/nodes') ? 'nodes' : 'pages',
    nodeCount: ids ? ids.split(',').length : 0, ...(depth ? { depth: Number(depth) } : {}) }
}

async function readJson(response: Response): Promise<unknown> {
  let body: unknown
  try {
    body = await response.json()
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error
    if (response.ok) {
      if (!(error instanceof SyntaxError)) throw error
      const mediaType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
      const contentType = mediaType && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(mediaType)
        ? mediaType
        : 'unknown'
      const hint = contentType === 'text/html' ? ' Check whether a proxy, VPN, or sign-in page is intercepting the request.' : ''
      throw new FigmaApiError(`Figma API returned invalid JSON (HTTP ${response.status}, content type: ${contentType}).${hint}`, 502)
    }
    body = null
  }
  if (response.ok) return body

  const detail = isRecord(body) && typeof body.err === 'string' ? body.err : ''
  if (response.status === 403) {
    throw new FigmaApiError('Figma rejected the token, or this account cannot open the file.', 403)
  }
  if (response.status === 404) {
    throw new FigmaApiError('Figma could not find that file.', 404)
  }
  throw new FigmaApiError(detail || `Figma request failed (${response.status}).`, response.status)
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError())
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(abortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError()
}

function abortError(): Error {
  const error = new Error('The import was cancelled.')
  error.name = 'AbortError'
  return error
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
