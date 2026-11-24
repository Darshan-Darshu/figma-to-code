import { ipcMain } from 'electron/main'
import type { ImportInput, ImportResult, OpenRecentResult, RecentProject } from '../shared/design.js'
import type { EditLoad, EditSaveResult } from '../shared/edit.js'
import { emptyEditDocument, parseEditDocument } from '../renderer/edit-model.js'
import { FigmaApiError } from './figma/client.js'
import { readEditsFile, writeEditsFile } from './figma/edits.js'
import { cacheDirectory, importDesign } from './figma/import-file.js'
import { listRecents, openRecent, rememberProject } from './figma/recents.js'
import { FigmaUrlError, parseFigmaFileUrl } from './figma/parse-url.js'
import { saveFigmaToken } from './figma/token-store.js'

export function registerFigmaIpc(userData: string): void {
  const cacheDir = cacheDirectory(userData)

  ipcMain.handle('figma:import', async (event, input: unknown): Promise<ImportResult> => {
    if (!isImportInput(input)) {
      return { ok: false, error: 'bad-url', message: 'Enter a Figma file URL and a personal access token.' }
    }
    if (!input.token.trim()) {
      return { ok: false, error: 'unauthorized', message: 'Enter a personal access token.' }
    }

    let fileKey: string
    try {
      fileKey = parseFigmaFileUrl(input.url).fileKey
    } catch (error) {
      const message = error instanceof FigmaUrlError ? error.message : 'Enter a Figma file URL.'
      return { ok: false, error: 'bad-url', message }
    }

    try {
      const file = await importDesign({
        url: input.url,
        token: input.token.trim(),
        fileKey,
        cacheDir,
        onProgress: (progress) => {
          if (!event.sender.isDestroyed()) event.sender.send('figma:progress', progress)
        }
      })
      try {
        await saveFigmaToken(input.token.trim())
        await rememberProject(cacheDir, file, input.url.trim())
      } catch (error) {
        const message = error instanceof Error ? error.message : 'The Figma token could not be saved.'
        return { ok: false, error: 'figma', message }
      }
      return { ok: true, file }
    } catch (error) {
      return failureFrom(error)
    }
  })

  ipcMain.handle('figma:list-recents', async (): Promise<RecentProject[]> => listRecents(cacheDir))

  ipcMain.handle('figma:open-recent', async (_event, fileKey: unknown): Promise<OpenRecentResult> => {
    if (typeof fileKey !== 'string' || !fileKey) {
      return { ok: false, message: 'This project could not be opened. Import it again.' }
    }
    return openRecent(cacheDir, fileKey)
  })

  ipcMain.handle('figma:load-edits', async (_event, fileKey: unknown): Promise<EditLoad> => {
    if (typeof fileKey !== 'string' || !fileKey) {
      return { document: emptyEditDocument(''), warning: EDIT_WARNING }
    }
    const read = await readEditsFile(cacheDir, fileKey)
    if (read.status === 'missing') return { document: emptyEditDocument(fileKey), warning: null }
    if (read.status === 'corrupt') return { document: emptyEditDocument(fileKey), warning: EDIT_WARNING }
    const parsed = parseEditDocument(read.value, fileKey)
    return { document: parsed.document, warning: parsed.corrupt ? EDIT_WARNING : null }
  })

  ipcMain.handle('figma:save-edits', async (_event, value: unknown): Promise<EditSaveResult> => {
    if (!isRecord(value) || typeof value.fileKey !== 'string') {
      return { ok: false, message: 'Edits could not be saved.' }
    }
    const parsed = parseEditDocument(value, value.fileKey)
    if (parsed.corrupt) return { ok: false, message: 'Edits could not be saved.' }
    try {
      await writeEditsFile(cacheDir, parsed.document.fileKey, parsed.document)
      return { ok: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Edits could not be saved.'
      return { ok: false, message }
    }
  })
}

const EDIT_WARNING = 'Saved edits could not be read. Starting from the imported file.'

function failureFrom(error: unknown): ImportResult {
  if (error instanceof FigmaApiError) {
    if (error.status === 403) return { ok: false, error: 'unauthorized', message: error.message }
    if (error.status === 404) return { ok: false, error: 'not-found', message: error.message }
    if (error.status === 429) {
      return {
        ok: false,
        error: 'rate-limit',
        message: 'This token is rate limited. Paste a different personal access token and import again.'
      }
    }
    return { ok: false, error: 'figma', message: error.message }
  }
  if (error instanceof FigmaUrlError) return { ok: false, error: 'bad-url', message: error.message }
  const message = error instanceof Error ? error.message : 'Import failed.'
  return { ok: false, error: 'figma', message }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isImportInput(value: unknown): value is ImportInput {
  return (
    typeof value === 'object' &&
    value !== null &&
    'url' in value &&
    'token' in value &&
    typeof value.url === 'string' &&
    typeof value.token === 'string'
  )
}
