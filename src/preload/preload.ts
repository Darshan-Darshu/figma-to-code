import { contextBridge, ipcRenderer } from 'electron/renderer'
import type { ImportInput, ImportProgress, ImportResult, OpenRecentResult, PageListResult, RecentProject, RenderNodesInput, RenderNodesResult, ResumeImportResult, SelectedImportInput } from '../shared/design.js'
import type { EditDocument, EditLoad, EditSaveResult } from '../shared/edit.js'
import type { AppSpec, ExportNodeInput, ExportNodeResult, SpecLoad, SpecSaveResult } from '../shared/spec.js'
import type { IntentInput, IntentResult, RetrieveInput, RetrieveResult, VisionInput, VisionResult } from '../shared/agent.js'
import type { AnnotationProgress, AnnotationRunRequest } from '../shared/annotation/agent/annotation-harness.js'
import type { ProposalCard } from '../shared/annotation/agent/annotation-resolve.js'
import type { GenerationRequest, GenerationResponse } from '../shared/generation/types.js'

contextBridge.exposeInMainWorld('api', {
  listFigmaPages: (input: ImportInput): Promise<PageListResult> => ipcRenderer.invoke('figma:list-pages', input),
  cancelPageDiscovery: (): Promise<void> => ipcRenderer.invoke('figma:cancel-page-list'),
  importFigmaFile: (input: SelectedImportInput): Promise<ImportResult> => ipcRenderer.invoke('figma:import', input),
  listRecents: (): Promise<RecentProject[]> => ipcRenderer.invoke('figma:list-recents'),
  openRecent: (fileKey: string): Promise<OpenRecentResult> => ipcRenderer.invoke('figma:open-recent', fileKey),
  loadEdits: (fileKey: string): Promise<EditLoad> => ipcRenderer.invoke('figma:load-edits', fileKey),
  saveEdits: (document: EditDocument): Promise<EditSaveResult> => ipcRenderer.invoke('figma:save-edits', document),
  loadSpec: (fileKey: string): Promise<SpecLoad> => ipcRenderer.invoke('figma:load-spec', fileKey),
  saveSpec: (spec: AppSpec): Promise<SpecSaveResult> => ipcRenderer.invoke('figma:save-spec', spec),
  replaceSpec: (spec: AppSpec): Promise<SpecSaveResult> => ipcRenderer.invoke('figma:replace-spec', spec),
  listAnnotationVersions: (fileKey: string) => ipcRenderer.invoke('figma:list-versions', fileKey),
  saveAnnotationVersion: (spec: AppSpec, parentIds?: string[]) => ipcRenderer.invoke('figma:save-version', spec, parentIds ?? []),
  updateAnnotationVersion: (fileKey: string, versionId: string, spec: AppSpec) => ipcRenderer.invoke('figma:update-version', fileKey, versionId, spec),
  readAnnotationVersion: (fileKey: string, versionId: string) => ipcRenderer.invoke('figma:read-version', fileKey, versionId),
  renameAnnotationVersion: (fileKey: string, versionId: string, name: string) => ipcRenderer.invoke('figma:rename-version', fileKey, versionId, name),
  deleteAnnotationVersion: (fileKey: string, versionId: string) => ipcRenderer.invoke('figma:delete-version', fileKey, versionId),
  listGenerationPlans: (fileKey: string) => ipcRenderer.invoke('generation:list-plans', fileKey),
  exportNode: (input: ExportNodeInput): Promise<ExportNodeResult> => ipcRenderer.invoke('figma:export-node', input),
  renderNodes: (input: RenderNodesInput): Promise<RenderNodesResult> => ipcRenderer.invoke('figma:render-nodes', input),
  parseAnnotationIntent: (input: IntentInput): Promise<IntentResult> => ipcRenderer.invoke('agent:intent', input),
  runAnnotationAgent: (input: AnnotationRunRequest): Promise<{ ok: boolean; message: string; cards: ProposalCard[]; skipped: { name: string; reason: string }[]; note: string; reply: string; question: { question: string; choices: string[] } | null }> => ipcRenderer.invoke('agent:annotate', input),
  cancelAnnotationAgent: (): Promise<void> => ipcRenderer.invoke('agent:annotate-cancel'),
  onAnnotationProgress: (callback: (progress: AnnotationProgress) => void): void => {
    ipcRenderer.removeAllListeners('agent:annotation-progress')
    ipcRenderer.on('agent:annotation-progress', (_event, progress: AnnotationProgress) => {
      callback(progress)
    })
  },
  matchAnnotationVision: (input: VisionInput): Promise<VisionResult> => ipcRenderer.invoke('agent:vision', input),
  retrieveAnnotationDocuments: (input: RetrieveInput): Promise<RetrieveResult> => ipcRenderer.invoke('agent:retrieve', input),
  prepareGeneration: (input: GenerationRequest): Promise<GenerationResponse> => ipcRenderer.invoke('generation:prepare', input),
  projectFolder: (fileKey: string): Promise<{ projectDir: string | null }> => ipcRenderer.invoke('generation:project-folder', fileKey),
  chooseProjectFolder: (fileKey: string): Promise<{ ok: true; projectDir: string } | { ok: false; message: string }> => ipcRenderer.invoke('generation:choose-folder', fileKey),
  generationState: (fileKey: string): Promise<{ emptyBuild: boolean; verified: string[] }> => ipcRenderer.invoke('generation:state', fileKey),
  cancelImport: (jobId?: string): Promise<void> => ipcRenderer.invoke('figma:cancel-import', jobId),
  startImportImages: (jobId: string): Promise<boolean> => ipcRenderer.invoke('figma:start-images', jobId),
  resumeImportWithToken: (jobId: string, token: string): Promise<ResumeImportResult> => ipcRenderer.invoke('figma:resume-with-token', jobId, token),
  pauseImportImages: (jobId: string): Promise<void> => ipcRenderer.invoke('figma:pause-images', jobId),
  prioritizeImportPage: (jobId: string, pageId: string): Promise<void> => ipcRenderer.invoke('figma:prioritize-page', jobId, pageId),
  onImportProgress: (callback: (progress: ImportProgress) => void): void => {
    ipcRenderer.on('figma:progress', (_event, progress: ImportProgress) => {
      callback(progress)
    })
  },
  onRateLimit: (callback: (message: string) => void): void => {
    ipcRenderer.on('figma:rate-limit', (_event, message: string) => {
      callback(message)
    })
  }
})
