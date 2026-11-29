import { BrowserWindow, dialog, ipcMain } from 'electron/main'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ImportInput, ImportResult, OpenRecentResult, RecentProject, RenderNodesResult } from '../shared/design.js'
import type { EditLoad, EditSaveResult } from '../shared/edit.js'
import type { ExportNodeResult, SpecLoad, SpecSaveResult } from '../shared/spec.js'
import { emptyEditDocument, parseEditDocument } from '../renderer/edit-model.js'
import { emptyProject, loadProject } from '../shared/annotation/index.js'
import { isIntentInput, isRetrieveInput, isVisionInput, type IntentResult, type RetrieveResult, type VisionResult } from '../shared/agent.js'
import type { GenerationRequest, GenerationResponse } from '../shared/generation/types.js'
import { matchAnnotationVision, parseAnnotationIntent, retrieveDocuments } from './agent/ollama.js'
import { prepareGeneration, readGenerationState } from './generation/prepare.js'
import { readProjectFolder, saveProjectFolder } from './generation/project-folder.js'
import { FigmaApiError, RATE_LIMIT_MESSAGE, withFigmaRequestContext } from './figma/client.js'
import { readEditsFile, readSpecFile, writeEditsFile } from './figma/edits.js'
import { saveAnnotationProject } from './figma/spec-store.js'
import { attachCachedImages, cacheDirectory, exportNodeAssets, importDesign, loadFileStyles, pageNeedsPaint, paintMissingPages, renderCachedPngs } from './figma/import-file.js'
import { listRecents, openRecent, readStoredDesign, rememberProject, saveDesignFile } from './figma/recents.js'
import { FigmaUrlError, parseFigmaFileUrl } from './figma/parse-url.js'
import { loadFigmaToken, saveFigmaToken } from './figma/token-store.js'

let activeImport: AbortController | null = null

export function registerFigmaIpc(userData: string): void {
  const cacheDir = cacheDirectory(userData)

  ipcMain.handle('figma:cancel-import', () => {
    activeImport?.abort()
  })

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

    const abort = new AbortController()
    activeImport = abort
    try {
      let writes = Promise.resolve()
      const file = await withFigmaRequestContext(
        {
          signal: abort.signal,
          onRateLimit() {
            if (!event.sender.isDestroyed()) event.sender.send('figma:rate-limit', RATE_LIMIT_MESSAGE)
          }
        },
        () =>
          importDesign({
            url: input.url,
            token: input.token.trim(),
            fileKey,
            cacheDir,
            persist: (design) => {
              writes = writes.then(() => saveDesignFile(cacheDir, design)).catch(() => undefined)
              return writes
            },
            onProgress: (progress) => {
              if (!event.sender.isDestroyed()) event.sender.send('figma:progress', progress)
            }
          })
      )
      try {
        await saveFigmaToken(input.token.trim())
        const published = writes.then(() => rememberProject(cacheDir, file, input.url.trim()))
        writes = published.then(() => undefined)
        await published
      } catch (error) {
        const message = error instanceof Error ? error.message : 'The Figma token could not be saved.'
        return { ok: false, error: 'figma', message }
      }
      return { ok: true, file }
    } catch (error) {
      if (abort.signal.aborted) return { ok: false, error: 'cancelled', message: 'Import cancelled.' }
      return failureFrom(error)
    } finally {
      if (activeImport === abort) activeImport = null
    }
  })

  ipcMain.handle('figma:list-recents', async (): Promise<RecentProject[]> => listRecents(cacheDir))

  ipcMain.handle('figma:open-recent', async (event, fileKey: unknown): Promise<OpenRecentResult> => {
    if (typeof fileKey !== 'string' || !fileKey) {
      return { ok: false, message: 'This project could not be opened. Import it again.' }
    }
    const opened = await openRecent(cacheDir, fileKey)
    if (!opened.ok) return opened

    const imagesLinked = await attachCachedImages(opened.file, cacheDir)
    if (imagesLinked) await saveDesignFile(cacheDir, opened.file).catch(() => undefined)
    const token = await loadFigmaToken()
    if (token && opened.file.pages.some((page) => pageNeedsPaint(opened.file, page.id))) {
      void paintMissingPages(opened.file, {
        url: '',
        token,
        fileKey: opened.file.fileKey,
        cacheDir,
        persist: (design) => saveDesignFile(cacheDir, design),
        onProgress: (progress) => {
          if (!event.sender.isDestroyed()) event.sender.send('figma:progress', progress)
        }
      }).catch(() => undefined)
    }
    if (token && (opened.file.styles?.length ?? 0) === 0) {
      void loadFileStyles(opened.file.fileKey, token)
        .then(async (styles) => {
          if (!styles || styles.length === 0) return
          opened.file.styles = styles
          await saveDesignFile(cacheDir, opened.file).catch(() => undefined)
          if (!event.sender.isDestroyed()) {
            event.sender.send('figma:progress', {
              fileKey: opened.file.fileKey,
              pageId: opened.file.pages[0]?.id ?? '',
              completedPages: opened.file.pages.length,
              totalPages: opened.file.pages.length,
              updates: [],
              styles
            })
          }
        })
        .catch(() => undefined)
    }
    return opened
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

  ipcMain.handle('figma:load-spec', async (_event, fileKey: unknown): Promise<SpecLoad> => {
    if (typeof fileKey !== 'string' || !fileKey) {
      return { spec: emptyProject(''), warning: SPEC_WARNING }
    }
    const read = await readSpecFile(cacheDir, fileKey)
    if (read.status === 'missing') return { spec: emptyProject(fileKey), warning: null }
    if (read.status === 'corrupt') return { spec: emptyProject(fileKey), warning: SPEC_WARNING }
    const parsed = loadProject(read.value, fileKey)
    if (parsed.corrupt) return { spec: emptyProject(fileKey), warning: SPEC_WARNING }
    const warning = parsed.warnings.length > 0 ? parsed.warnings.join(' ') : null
    return { spec: parsed.project, warning }
  })

  ipcMain.handle('figma:save-spec', async (_event, value: unknown): Promise<SpecSaveResult> => {
    try {
      return await saveAnnotationProject(cacheDir, value)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Annotations could not be saved.'
      return { ok: false, message }
    }
  })

  ipcMain.handle('figma:render-nodes', async (_event, input: unknown): Promise<RenderNodesResult> => {
    if (!isRenderNodesInput(input)) return { ok: false, message: 'These layers could not be rendered.' }
    const nodeIds = [...new Set(input.nodeIds)]
    if (nodeIds.length === 0) return { ok: true, updates: [] }
    const design = await readStoredDesign(cacheDir, input.fileKey)
    if (!design) return { ok: false, message: 'Import the file again before editing this layer.' }
    const token = await loadFigmaToken()
    if (!token) return { ok: false, message: 'Import the file again to save a token for image export.' }
    try {
      const updates = await renderCachedPngs(design, nodeIds, { token, cacheDir })
      await saveDesignFile(cacheDir, design).catch(() => undefined)
      return { ok: true, updates }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'These layers could not be rendered.'
      return { ok: false, message }
    }
  })

  ipcMain.handle('agent:intent', async (_event, input: unknown): Promise<IntentResult> => {
    if (!isIntentInput(input)) return { ok: false, message: 'Enter a screen name, a brief, and the APIs to use.' }
    return parseAnnotationIntent(input)
  })

  ipcMain.handle('agent:vision', async (_event, input: unknown): Promise<VisionResult> => {
    if (!isVisionInput(input)) return { ok: false, message: 'The frame image could not be matched.' }
    return matchAnnotationVision(input, { cacheDir })
  })

  ipcMain.handle('generation:state', async (_event, fileKey: unknown): Promise<{ emptyBuild: boolean; verified: string[] }> => {
    if (typeof fileKey !== 'string') return { emptyBuild: false, verified: [] }
    return readGenerationState(path.join(userData, 'generation'), fileKey)
  })

  ipcMain.handle('generation:project-folder', async (_event, fileKey: unknown): Promise<{ projectDir: string | null }> => {
    if (typeof fileKey !== 'string') return { projectDir: null }
    return { projectDir: await readProjectFolder(path.join(userData, 'generation'), fileKey) }
  })

  ipcMain.handle('generation:choose-folder', async (event, fileKey: unknown): Promise<{ ok: true; projectDir: string } | { ok: false; message: string }> => {
    if (typeof fileKey !== 'string' || !/^[A-Za-z0-9]+$/.test(fileKey)) return { ok: false, message: 'Open a Figma file first.' }
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[],
      buttonLabel: 'Select project folder',
      title: 'Select the project folder'
    }
    const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    const folder = picked.filePaths[0]
    if (picked.canceled || !folder) return { ok: false, message: 'No project folder was selected.' }
    return saveProjectFolder(path.join(userData, 'generation'), fileKey, folder)
  })

  ipcMain.handle('generation:prepare', async (_event, input: unknown): Promise<GenerationResponse> => {
    if (!isGenerationRequest(input)) return { ok: false, message: 'The generation plan could not be prepared.' }
    const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
    return prepareGeneration({
      root: path.join(userData, 'generation'),
      projectRoot,
      extensionPath: path.join(projectRoot, 'editor-extension'),
      cacheDir,
      request: input
    })
  })

  ipcMain.handle('agent:retrieve', async (_event, input: unknown): Promise<RetrieveResult> => {
    if (!isRetrieveInput(input)) return { ok: false, message: 'Documents could not be searched.' }
    return retrieveDocuments(input)
  })

  ipcMain.handle('figma:export-node', async (_event, input: unknown): Promise<ExportNodeResult> => {
    if (!isRecord(input) || typeof input.fileKey !== 'string' || typeof input.nodeId !== 'string' || !input.nodeId) {
      return { ok: false, message: 'This layer could not be exported.' }
    }
    const design = await readStoredDesign(cacheDir, input.fileKey)
    if (!design) {
      return { ok: true, png: null, svg: null, warning: 'Import the file again before exporting this layer.' }
    }
    const token = await loadFigmaToken()
    if (!token) {
      return { ok: true, png: null, svg: null, warning: 'Import the file again to save a token for image export.' }
    }
    try {
      const assets = await exportNodeAssets({
        design,
        nodeId: input.nodeId,
        token,
        cacheDir
      })
      await saveDesignFile(cacheDir, design)
      return { ok: true, png: assets.png, svg: assets.svg, warning: assets.warning }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'This layer could not be exported.'
      return { ok: true, png: null, svg: null, warning: message }
    }
  })
}

const EDIT_WARNING = 'Saved edits could not be read. Starting from the imported file.'
const SPEC_WARNING = 'Saved annotations could not be read. Starting with an empty spec.'

function failureFrom(error: unknown): ImportResult {
  if (error instanceof FigmaApiError) {
    if (error.status === 403) return { ok: false, error: 'unauthorized', message: error.message }
    if (error.status === 404) return { ok: false, error: 'not-found', message: error.message }
    if (error.status === 429) {
      return {
        ok: false,
        error: 'rate-limit',
        message: RATE_LIMIT_MESSAGE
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

function isRenderNodesInput(value: unknown): value is { fileKey: string; nodeIds: string[] } {
  if (!isRecord(value) || typeof value.fileKey !== 'string' || !value.fileKey || !Array.isArray(value.nodeIds)) return false
  return value.nodeIds.every((id) => typeof id === 'string' && id.length > 0)
}

function isGenerationRequest(value: unknown): value is GenerationRequest {
  if (!isRecord(value)) return false
  if (value.action !== 'write' && value.action !== 'approve' && value.action !== 'open') return false
  if (!Array.isArray(value.knownIds) || !value.knownIds.every((id) => typeof id === 'string')) return false
  return 'project' in value && 'design' in value && 'edits' in value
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
