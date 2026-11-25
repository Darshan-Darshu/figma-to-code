import { AsyncLocalStorage } from 'node:async_hooks'

const FIGMA_API = 'https://api.figma.com'
const BATCH_SIZE = 3

export const RATE_LIMIT_MESSAGE =
  'This token is rate limited. Paste a different personal access token and import again.'

export interface FigmaRequestContext {
  signal?: AbortSignal
  onRateLimit?: () => void
}

const requestContext = new AsyncLocalStorage<FigmaRequestContext>()

export function withFigmaRequestContext<T>(context: FigmaRequestContext, run: () => Promise<T>): Promise<T> {
  return requestContext.run(context, run)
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
  const query = depth ? `?depth=${depth}` : ''
  const response = await figmaRequest(`${FIGMA_API}/v1/files/${fileKey}${query}`, token, fetchImpl)
  return readJson(response)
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
    const response = await figmaRequest(`${FIGMA_API}/v1/files/${fileKey}/nodes?ids=${ids}`, token, fetchImpl)
    const body = await readJson(response)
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
  const images = new Map<string, string | null>()
  for (let index = 0; index < nodeIds.length; index += BATCH_SIZE) {
    const batch = nodeIds.slice(index, index + BATCH_SIZE)
    let rendered: Record<string, string | null> | null = null
    try {
      rendered = await requestImageBatch(fileKey, batch, token, fetchImpl, format, scale)
    } catch (error) {
      if (!isRenderLimit(error)) throw error
      if (batch.length === 1) {
        images.set(batch[0]!, null)
        continue
      }
      for (const id of batch) {
        try {
          const one = await requestImageBatch(fileKey, [id], token, fetchImpl, format, scale)
          images.set(id, one[id] ?? null)
        } catch (singleError) {
          if (!isRenderLimit(singleError)) throw singleError
          images.set(id, null)
        }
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
  const query =
    format === 'svg'
      ? `ids=${ids}&format=svg&use_absolute_bounds=true`
      : `ids=${ids}&format=png&scale=${scale}&use_absolute_bounds=true`
  const response = await figmaRequest(`${FIGMA_API}/v1/images/${fileKey}?${query}`, token, fetchImpl)
  const body = await readJson(response)
  if (!isRecord(body) || !isRecord(body.images)) {
    throw new FigmaApiError('Figma returned image renders in an unexpected shape.', 502)
  }

  const images: Record<string, string | null> = {}
  for (const [id, value] of Object.entries(body.images)) {
    images[id] = typeof value === 'string' ? value : null
  }
  return images
}

async function figmaRequest(url: string, token: string, fetchImpl: typeof fetch): Promise<Response> {
  const context = requestContext.getStore()
  let delayMs = 1000
  for (let attempt = 0; attempt < 4; attempt += 1) {
    throwIfAborted(context?.signal)
    const response = await fetchImpl(url, { headers: { 'X-Figma-Token': token }, signal: context?.signal })
    if (response.status !== 429) return response

    context?.onRateLimit?.()
    const retryAfter = Number(response.headers.get('retry-after'))
    const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : delayMs
    await delay(waitMs, context?.signal)
    delayMs *= 2
  }

  throwIfAborted(context?.signal)
  const response = await fetchImpl(url, { headers: { 'X-Figma-Token': token }, signal: context?.signal })
  if (response.status === 429) {
    context?.onRateLimit?.()
    throw new FigmaApiError(RATE_LIMIT_MESSAGE, 429)
  }
  return response
}

async function readJson(response: Response): Promise<unknown> {
  const body: unknown = await response.json().catch(() => null)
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
