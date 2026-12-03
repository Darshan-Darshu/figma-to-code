import { randomUUID } from 'node:crypto'
import type { ImportInput, PageListSuccess, SelectedImportInput } from '../../shared/design.js'
import { FigmaApiError, fetchFigmaFile, withFigmaRequestContext } from './client.js'
import { parseFileJson } from './import-file.js'
import type { FigmaFileJson } from './model.js'
import { parseFigmaFileUrl } from './parse-url.js'
import { readStoredDesign } from './recents.js'

interface DiscoverySession {
  id: string
  abort: AbortController
  input: ImportInput
  fileKey: string
  metadata?: FigmaFileJson
  expires: number
}

export class PageDiscovery {
  private readonly sessions = new Map<number, DiscoverySession>()
  private readonly cacheDir: string
  private readonly fetchImpl: typeof fetch

  constructor(cacheDir: string, fetchImpl: typeof fetch = fetch) {
    this.cacheDir = cacheDir
    this.fetchImpl = fetchImpl
  }

  cancel(owner: number): void {
    this.sessions.get(owner)?.abort.abort()
    this.sessions.delete(owner)
  }

  async list(owner: number, input: ImportInput): Promise<PageListSuccess> {
    this.cancel(owner)
    const credentials = { url: input.url.trim(), token: input.token.trim() }
    if (!credentials.token) throw new FigmaApiError('Enter a personal access token.', 403)
    const fileKey = parseFigmaFileUrl(credentials.url).fileKey
    const session: DiscoverySession = {
      id: randomUUID(), abort: new AbortController(), input: credentials, fileKey,
      expires: Date.now() + 10 * 60_000
    }
    this.sessions.set(owner, session)
    try {
      const [metadata, cached] = await withFigmaRequestContext({ signal: session.abort.signal }, () => Promise.all([
        fetchFigmaFile(fileKey, credentials.token, this.fetchImpl, 1).then(parseFileJson),
        readStoredDesign(this.cacheDir, fileKey)
      ]))
      session.abort.signal.throwIfAborted()
      if (this.sessions.get(owner) !== session) throw new DOMException('Page listing cancelled.', 'AbortError')
      const pages = metadata.document.children ?? []
      if (pages.some((page) => page.type !== 'CANVAS') || new Set(pages.map((page) => page.id)).size !== pages.length) {
        throw new FigmaApiError('Figma returned an invalid page list.', 502)
      }
      session.metadata = metadata
      return {
        ok: true, sessionId: session.id, fileKey, name: metadata.name, version: metadata.version,
        pages: pages.map(({ id, name }) => ({ id, name })),
        importedPageIds: cached?.pages.map((page) => page.id) ?? []
      }
    } catch (error) {
      if (this.sessions.get(owner) === session) this.cancel(owner)
      throw error
    }
  }

  take(owner: number, input: SelectedImportInput): { fileKey: string; metadata: FigmaFileJson; selectedPageIds: string[] } {
    const session = this.sessions.get(owner)
    if (!session?.metadata || session.id !== input.sessionId || session.expires < Date.now() ||
      session.input.url !== input.url.trim() || session.input.token !== input.token.trim()) {
      throw new FigmaApiError('The page list has expired or changed. List pages again.', 400)
    }
    const selected = [...new Set(input.selectedPageIds)]
    if (selected.length === 0 || selected.some((id) => !session.metadata!.document.children?.some((page) => page.id === id))) {
      throw new FigmaApiError('Select at least one valid page from the page list.', 400)
    }
    this.sessions.delete(owner)
    return { fileKey: session.fileKey, metadata: session.metadata, selectedPageIds: selected }
  }
}