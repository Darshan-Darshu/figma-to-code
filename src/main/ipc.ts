import { app, BrowserWindow, dialog, ipcMain, webContents } from 'electron/main'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { DesignFile, ImportFailure, ImportInput, ImportResult, OpenRecentResult, PageListResult, RecentProject, RenderNodesResult, ResumeImportResult, SelectedImportInput } from '../shared/design.js'
import type { EditLoad, EditSaveResult } from '../shared/edit.js'
import type { ExportNodeResult, SpecLoad, SpecSaveResult } from '../shared/spec.js'
import { emptyEditDocument, parseEditDocument } from '../renderer/edit-model.js'
import { emptyProject, loadProject } from '../shared/annotation/index.js'
import { isIntentInput, isRetrieveInput, isVisionInput, type IntentResult, type RetrieveResult, type VisionResult } from '../shared/agent.js'
import type { GenerationRequest, GenerationResponse } from '../shared/generation/types.js'
import { matchAnnotationVision, parseAnnotationIntent, retrieveDocuments } from './agent/ollama.js'
import { prepareGeneration, readGenerationState } from './generation/prepare.js'
import { readProjectFolder, saveProjectFolder } from './generation/project-folder.js'
import { FigmaApiError, RATE_LIMIT_MESSAGE } from './figma/client.js'
import { readEditsFile, readSpecFile, writeEditsFile } from './figma/edits.js'
import { replaceAnnotationProject, saveAnnotationProject } from './figma/spec-store.js'
import { deleteAnnotationVersion, listAnnotationVersions, readAnnotationVersion, renameAnnotationVersion, saveAnnotationVersion, updateAnnotationVersion } from './figma/version-store.js'
import { legacyPlanExists, listStoredPlans } from './generation/plan-store.js'
import { cacheDirectory, exportNodeAssets, renderCachedPngs } from './figma/import-file.js'
import { ImportJobManager } from './figma/import-jobs.js'
import { PageDiscovery } from './figma/page-discovery.js'
import { listRecents, readStoredDesign, saveDesignFile } from './figma/recents.js'
import { FigmaUrlError } from './figma/parse-url.js'
import { loadFigmaToken, saveFigmaToken } from './figma/token-store.js'
import { importApiSource } from './generation/api-source-import.js'
import { prepareApiEditor } from './generation/api-prepare.js'
import type { ApiSource, ApiSheetMapping } from '../shared/generation/api-source.js'

export function registerFigmaIpc(userData: string): void {
  const cacheDir = cacheDirectory(userData)
  const apiSources = new Map<number, Map<string, ApiSource>>()
  const apiFolders = new Map<number, string>()
  const apiImports = new Map<number, AbortController>()
  ipcMain.handle('api:import-context', async (event) => {
    if (apiImports.has(event.sender.id)) return { ok: false, message: 'A document import is already running.' }
    watch(event.sender.id)
    const controller = new AbortController()
    apiImports.set(event.sender.id, controller)
    try {
      const picked = await dialog.showOpenDialog({ title: 'Select API context', properties: ['openFile', 'multiSelections'], filters: [{ name: 'API context', extensions: ['xlsx', 'docx', 'pdf'] }] })
      if (picked.canceled || controller.signal.aborted) return { ok: false, cancelled: true, message: 'No context selected.' }
      if (picked.filePaths.length > 10) return { ok: false, message: 'Select at most 10 documents per import.' }
      const sources: ApiSource[] = []
      for (const file of picked.filePaths) sources.push(await importApiSource(file, { signal: controller.signal }))
      const stored = apiSources.get(event.sender.id) ?? new Map<string, ApiSource>()
      if (stored.size + sources.filter((source) => !stored.has(source.id)).length > 20) throw new Error('The project supports at most 20 context documents.')
      for (const source of sources) stored.set(source.id, source)
      apiSources.set(event.sender.id, stored)
      return { ok: true, sources }
    } catch (error) { return { ok: false, message: error instanceof Error ? error.message : 'Context import failed.' } }
    finally { if (apiImports.get(event.sender.id) === controller) apiImports.delete(event.sender.id) }
  })
  ipcMain.handle('api:choose-folder', async (event) => {
    watch(event.sender.id)
    const picked = await dialog.showOpenDialog({ title: 'Select API project folder', properties: ['openDirectory', 'createDirectory'] })
    if (picked.canceled || !picked.filePaths[0] || event.sender.isDestroyed()) return { ok: false, cancelled: true, message: 'No folder selected.' }
    apiFolders.set(event.sender.id, picked.filePaths[0])
    return { ok: true, projectDir: picked.filePaths[0] }
  })
  ipcMain.handle('api:prepare-editor', async (event, input: unknown) => {
    try {
      if (!isRecord(input) || input.reviewed !== true || !Array.isArray(input.sourceIds) || input.sourceIds.some((id) => typeof id !== 'string') || !Array.isArray(input.mappings)) throw new Error('Review the selected API context.')
      const target = apiFolders.get(event.sender.id)
      if (!target) throw new Error('Select an API project folder.')
      const sources = input.sourceIds.map((id) => apiSources.get(event.sender.id)?.get(id as string))
      if (!sources.length || sources.some((source) => !source)) throw new Error('Reimport the selected context documents.')
      for (const mapping of input.mappings) {
        if (!isRecord(mapping) || typeof mapping.sourceId !== 'string' || typeof mapping.sheet !== 'string' || !Number.isInteger(mapping.headerRow) || typeof mapping.included !== 'boolean' || [mapping.methodColumn, mapping.pathColumn].some((column) => column !== null && (!Number.isInteger(column) || Number(column) < 0))) throw new Error('Invalid workbook mapping.')
      }
      const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
      await prepareApiEditor({ root: path.join(userData, 'generation'), projectRoot, input: { kind: 'api', schemaVersion: 1, target, sources: sources as ApiSource[], mappings: input.mappings as ApiSheetMapping[], reviewed: true, framework: null } })
      return { ok: true, message: 'Opened the API project in the editor.' }
    } catch (error) { return { ok: false, message: error instanceof Error ? error.message : 'The API project could not be opened.' } }
  })
  const discovery = new PageDiscovery(cacheDir)
  const jobs = new ImportJobManager(cacheDir, (owner, progress) => {
    const sender = webContents.fromId(owner)
    if (sender && !sender.isDestroyed()) sender.send('figma:progress', progress)
  })
  const viewRequests = new Map<number, number>()
  const nextRequest = (owner: number): number => {
    const request = (viewRequests.get(owner) ?? 0) + 1
    viewRequests.set(owner, request)
    return request
  }
  const watched = new Set<number>()
  const clearApi = (owner: number): void => {
    apiImports.get(owner)?.abort()
    apiImports.delete(owner)
    apiSources.delete(owner)
    apiFolders.delete(owner)
  }
  const watch = (owner: number): void => {
    const sender = webContents.fromId(owner)
    if (!sender || watched.has(owner)) return
    watched.add(owner)
    sender.once('destroyed', () => {
      watched.delete(owner)
      clearApi(owner)
      discovery.cancel(owner)
      viewRequests.delete(owner)
      void jobs.cancel(owner)
    })
    sender.on('render-process-gone', () => { clearApi(owner); discovery.cancel(owner); void jobs.cancel(owner) })
    sender.on('did-start-navigation', (_event, _url, _inPlace, isMainFrame) => {
      if (isMainFrame) {
        clearApi(owner)
        discovery.cancel(owner)
        nextRequest(owner)
        void jobs.cancel(owner)
      }
    })
  }
  let stopping = false
  app.on('before-quit', (event) => {
    if (stopping) return
    event.preventDefault()
    for (const owner of apiImports.keys()) clearApi(owner)
    for (const owner of watched) discovery.cancel(owner)
    void jobs.stopAll().finally(() => { stopping = true; app.quit() })
  })

  ipcMain.handle('figma:cancel-import', (event, jobId?: unknown) => {
    if (typeof jobId !== 'string') {
      discovery.cancel(event.sender.id)
      nextRequest(event.sender.id)
    }
    return jobs.cancel(event.sender.id, typeof jobId === 'string' ? jobId : undefined)
  })

  ipcMain.handle('figma:start-images', (event, jobId: unknown) =>
    typeof jobId === 'string' && jobs.start(event.sender.id, jobId))

  ipcMain.handle('figma:resume-with-token', async (event, jobId: unknown, token: unknown): Promise<ResumeImportResult> => {
    if (typeof jobId !== 'string' || typeof token !== 'string' || !token.trim()) {
      return { ok: false, message: 'Enter your Figma personal access token to resume.' }
    }
    try {
      const resumed = await jobs.resumeWithToken(event.sender.id, jobId, token, saveFigmaToken)
      if (!resumed) return { ok: false, message: 'This import is no longer available to resume.' }
      return { ok: true }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'Could not reconnect to Figma.' }
    }
  })

  ipcMain.handle('figma:pause-images', (event, jobId: unknown) => {
    if (typeof jobId === 'string') return jobs.pause(event.sender.id, jobId)
  })

  ipcMain.handle('figma:prioritize-page', (event, jobId: unknown, pageId: unknown) => {
    if (typeof jobId === 'string' && typeof pageId === 'string') jobs.prioritize(event.sender.id, jobId, pageId)
  })

  ipcMain.handle('figma:list-pages', async (event, input: unknown): Promise<PageListResult> => {
    if (!isImportInput(input)) return { ok: false, error: 'bad-url', message: 'Enter a Figma file URL and a personal access token.' }
    try {
      watch(event.sender.id)
      return await discovery.list(event.sender.id, input)
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return { ok: false, error: 'cancelled', message: 'Page listing cancelled.' }
      return failureFrom(error)
    }
  })

  ipcMain.handle('figma:cancel-page-list', (event) => discovery.cancel(event.sender.id))

  ipcMain.handle('figma:import', async (event, input: unknown): Promise<ImportResult> => {
    if (!isSelectedImportInput(input)) {
      return { ok: false, error: 'figma', message: 'List pages and select the pages to import first.' }
    }
    if (!input.token.trim()) {
      return { ok: false, error: 'unauthorized', message: 'Enter a personal access token.' }
    }

    try {
      const scope = discovery.take(event.sender.id, input)
      const request = nextRequest(event.sender.id)
      watch(event.sender.id)
      const credentials = { url: input.url.trim(), token: input.token.trim() }
      const loaded = await jobs.load(event.sender.id, scope.fileKey, credentials, { ...scope, sessionId: input.sessionId })
      if (viewRequests.get(event.sender.id) !== request) {
        await jobs.cancel(event.sender.id, loaded.jobId)
        return { ok: false, error: 'cancelled', message: 'Import cancelled.' }
      }
      await saveFigmaToken(input.token.trim())
      return { ok: true, ...loaded }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return { ok: false, error: 'cancelled', message: 'Import cancelled.' }
      return failureFrom(error)
    }
  })

  ipcMain.handle('figma:list-recents', async (): Promise<RecentProject[]> => listRecents(cacheDir))

  ipcMain.handle('figma:open-recent', async (event, fileKey: unknown): Promise<OpenRecentResult> => {
    if (typeof fileKey !== 'string' || !fileKey) {
      return { ok: false, message: 'This project could not be opened. Import it again.' }
    }
    const request = nextRequest(event.sender.id)
    try {
      watch(event.sender.id)
      discovery.cancel(event.sender.id)
      await jobs.cancel(event.sender.id)
      const file = await readStoredDesign(cacheDir, fileKey)
      if (!file) return { ok: false, message: 'This project could not be opened. Import it again.' }
      const token = await loadFigmaToken()
      const recent = (await listRecents(cacheDir)).find((project) => project.fileKey === fileKey)
      if (viewRequests.get(event.sender.id) !== request) return { ok: false, message: 'Project opening cancelled.' }
      const loaded = await jobs.adopt(event.sender.id, file, token ?? '', recent?.url ?? '')
      if (viewRequests.get(event.sender.id) !== request) {
        await jobs.cancel(event.sender.id, loaded.jobId)
        return { ok: false, message: 'Project opening cancelled.' }
      }
      return { ok: true, ...loaded }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'This project could not be opened.' }
    }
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

  ipcMain.handle('figma:replace-spec', async (_event, value: unknown): Promise<SpecSaveResult> => {
    try {
      return await replaceAnnotationProject(cacheDir, value)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Annotations could not be saved.'
      return { ok: false, message }
    }
  })

  ipcMain.handle('figma:list-versions', async (_event, fileKey: unknown) => {
    if (typeof fileKey !== 'string' || !fileKey) return []
    return listAnnotationVersions(cacheDir, fileKey)
  })

  ipcMain.handle('figma:save-version', async (_event, value: unknown, parentIds: unknown) => {
    const parents = Array.isArray(parentIds) && parentIds.every((id) => typeof id === 'string') ? parentIds : []
    return saveAnnotationVersion(cacheDir, value, parents)
  })

  ipcMain.handle('figma:update-version', async (_event, fileKey: unknown, versionId: unknown, value: unknown) => {
    if (typeof fileKey !== 'string' || typeof versionId !== 'string') return { ok: false, message: 'Choose a saved annotation version.' }
    return updateAnnotationVersion(cacheDir, fileKey, versionId, value)
  })

  ipcMain.handle('figma:read-version', async (_event, fileKey: unknown, versionId: unknown) => {
    if (typeof fileKey !== 'string' || typeof versionId !== 'string') return { ok: false, message: 'Choose a saved annotation version.' }
    return readAnnotationVersion(cacheDir, fileKey, versionId)
  })

  ipcMain.handle('figma:delete-version', async (_event, fileKey: unknown, versionId: unknown) => {
    if (typeof fileKey !== 'string' || typeof versionId !== 'string') return { ok: false, message: 'This annotation version is already gone.' }
    return deleteAnnotationVersion(cacheDir, fileKey, versionId)
  })

  ipcMain.handle('figma:rename-version', async (_event, fileKey: unknown, versionId: unknown, name: unknown) => {
    if (typeof fileKey !== 'string' || typeof versionId !== 'string' || typeof name !== 'string') return { ok: false, message: 'Choose a saved annotation version.' }
    return renameAnnotationVersion(cacheDir, fileKey, versionId, name)
  })

  ipcMain.handle('generation:list-plans', async (_event, fileKey: unknown) => {
    if (typeof fileKey !== 'string' || !fileKey) return []
    const root = path.join(userData, 'generation')
    const stored = await listStoredPlans(root, fileKey)
    const plans = stored.map((plan) => ({ id: plan.id, label: plan.label, detail: `${plan.screenNames.join(', ') || 'No screens'} · ${plan.versionName}` }))
    if (legacyPlanExists(root, fileKey)) plans.unshift({ id: 'legacy', label: 'Earlier plan', detail: 'Saved before annotation versions' })
    return plans
  })

  ipcMain.handle('figma:render-nodes', async (event, input: unknown): Promise<RenderNodesResult> => {
    if (!isRenderNodesInput(input)) return { ok: false, message: 'These layers could not be rendered.' }
    const nodeIds = [...new Set(input.nodeIds)]
    if (nodeIds.length === 0) return { ok: true, updates: [] }
    try {
      const managed = await jobs.withAssets(event.sender.id, input.fileKey, async (design) => {
        const token = await loadFigmaToken()
        if (!token) throw new Error('Import the file again to save a token for image export.')
        return renderCachedPngs(design, nodeIds, { token, cacheDir })
      })
      if (managed) return { ok: true, updates: managed }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'These layers could not be rendered.' }
    }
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

  ipcMain.handle('generation:prepare', async (event, input: unknown): Promise<GenerationResponse> => {
    if (!isGenerationRequest(input)) return { ok: false, message: 'The generation plan could not be prepared.' }
    let request = input
    if (isRecord(input.design) && typeof input.design.fileKey === 'string') {
      try {
        const design = await jobs.finish(event.sender.id, input.design.fileKey)
        if (design) request = { ...input, design, knownIds: [...new Set([...input.knownIds, ...Object.keys(design.nodes)])] }
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : 'Images are still loading.' }
      }
    }
    const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
    return prepareGeneration({
      root: path.join(userData, 'generation'),
      projectRoot,
      extensionPath: path.join(projectRoot, 'editor-extension'),
      cacheDir,
      request
    })
  })

  ipcMain.handle('agent:retrieve', async (_event, input: unknown): Promise<RetrieveResult> => {
    if (!isRetrieveInput(input)) return { ok: false, message: 'Documents could not be searched.' }
    return retrieveDocuments(input)
  })

  ipcMain.handle('figma:export-node', async (event, input: unknown): Promise<ExportNodeResult> => {
    if (!isRecord(input) || typeof input.fileKey !== 'string' || typeof input.nodeId !== 'string' || !input.nodeId) {
      return { ok: false, message: 'This layer could not be exported.' }
    }
    const { fileKey, nodeId } = input
    try {
      const assets = await jobs.withAssets(event.sender.id, fileKey, async (design) => {
        const token = await loadFigmaToken()
        if (!token) throw new Error('Import the file again to save a token for image export.')
        return exportNodeAssets({ design, nodeId, token, cacheDir })
      })
      if (assets) return { ok: true, ...assets }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'This layer could not be exported.' }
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

function failureFrom(error: unknown): ImportFailure {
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
  if (value.selectedRootIds !== undefined && (!Array.isArray(value.selectedRootIds) || !value.selectedRootIds.every((id) => typeof id === 'string' && id.length > 0))) return false
  if (value.annotationVersionId !== undefined && typeof value.annotationVersionId !== 'string') return false
  if (value.planId !== undefined && typeof value.planId !== 'string') return false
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

function isSelectedImportInput(value: unknown): value is SelectedImportInput {
  return isImportInput(value) && 'sessionId' in value && typeof value.sessionId === 'string' &&
    'selectedPageIds' in value && Array.isArray(value.selectedPageIds) && value.selectedPageIds.length > 0 &&
    value.selectedPageIds.every((id) => typeof id === 'string' && id.length > 0)
}
