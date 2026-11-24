const FIGMA_API = 'https://api.figma.com'
const BATCH_SIZE = 10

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
  fetchImpl: typeof fetch = fetch
): Promise<unknown> {
  const response = await figmaRequest(`${FIGMA_API}/v1/files/${fileKey}`, token, fetchImpl)
  return readJson(response)
}

export async function renderNodeImages(
  fileKey: string,
  nodeIds: string[],
  token: string,
  fetchImpl: typeof fetch = fetch
): Promise<Map<string, string | null>> {
  const images = new Map<string, string | null>()
  for (let index = 0; index < nodeIds.length; index += BATCH_SIZE) {
    const batch = nodeIds.slice(index, index + BATCH_SIZE)
    const rendered = await requestImageBatch(fileKey, batch, token, fetchImpl)
    for (const id of batch) {
      images.set(id, rendered[id] ?? null)
    }
  }
  return images
}

async function requestImageBatch(
  fileKey: string,
  nodeIds: string[],
  token: string,
  fetchImpl: typeof fetch
): Promise<Record<string, string | null>> {
  const ids = nodeIds.map((id) => encodeURIComponent(id)).join(',')
  const response = await figmaRequest(
    `${FIGMA_API}/v1/images/${fileKey}?ids=${ids}&format=png&scale=2&use_absolute_bounds=true`,
    token,
    fetchImpl
  )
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
  let delayMs = 1000
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await fetchImpl(url, { headers: { 'X-Figma-Token': token } })
    if (response.status !== 429) return response

    const retryAfter = Number(response.headers.get('retry-after'))
    const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : delayMs
    await delay(waitMs)
    delayMs *= 2
  }

  const response = await fetchImpl(url, { headers: { 'X-Figma-Token': token } })
  if (response.status === 429) {
    throw new FigmaApiError('Figma rate-limited the import. Wait a moment and try again.', 429)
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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
