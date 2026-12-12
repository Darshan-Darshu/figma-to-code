import type { ImportInput, ImportProgress, ImportResult, OpenRecentResult, PageListResult, RecentProject, RenderNodesInput, RenderNodesResult, ResumeImportResult, SelectedImportInput } from '../shared/design.js'
import type { EditDocument, EditLoad, EditSaveResult } from '../shared/edit.js'
import type { AppSpec, ExportNodeInput, ExportNodeResult, SpecLoad, SpecSaveResult } from '../shared/spec.js'
import type { IntentInput, IntentResult, RetrieveInput, RetrieveResult, VisionInput, VisionResult } from '../shared/agent.js'
import type { GenerationRequest, GenerationResponse } from '../shared/generation/types.js'
import type { ApiSheetMapping, ApiSource } from '../shared/generation/api-source.js'

declare global {
  interface Window {
    api: {
      importApiContext(): Promise<{ ok: true; sources: ApiSource[] } | { ok: false; message: string; cancelled?: boolean }>
      chooseApiFolder(): Promise<{ ok: true; projectDir: string } | { ok: false; message: string; cancelled?: boolean }>
      prepareApiEditor(input: { sourceIds: string[]; mappings: ApiSheetMapping[]; reviewed: boolean }): Promise<{ ok: boolean; message: string }>
      listFigmaPages(input: ImportInput): Promise<PageListResult>
      cancelPageDiscovery(): Promise<void>
      importFigmaFile(input: SelectedImportInput): Promise<ImportResult>
      listRecents(): Promise<RecentProject[]>
      openRecent(fileKey: string): Promise<OpenRecentResult>
      loadEdits(fileKey: string): Promise<EditLoad>
      saveEdits(document: EditDocument): Promise<EditSaveResult>
      loadSpec(fileKey: string): Promise<SpecLoad>
      saveSpec(spec: AppSpec): Promise<SpecSaveResult>
      replaceSpec(spec: AppSpec): Promise<SpecSaveResult>
      listAnnotationVersions(fileKey: string): Promise<{ id: string; number: number; name: string; createdAt: string; parentIds: string[] }[]>
      saveAnnotationVersion(spec: AppSpec, parentIds?: string[]): Promise<{ ok: true; entry: { id: string; number: number; name: string; createdAt: string; parentIds: string[] } } | { ok: false; message: string }>
      updateAnnotationVersion(fileKey: string, versionId: string, spec: AppSpec): Promise<{ ok: true; entry: { id: string; number: number; name: string } } | { ok: false; message: string }>
      readAnnotationVersion(fileKey: string, versionId: string): Promise<{ ok: true; entry: { id: string; number: number; name: string }; project: AppSpec } | { ok: false; message: string }>
      renameAnnotationVersion(fileKey: string, versionId: string, name: string): Promise<{ ok: true; entry: { id: string; name: string } } | { ok: false; message: string }>
      deleteAnnotationVersion(fileKey: string, versionId: string): Promise<{ ok: true } | { ok: false; message: string }>
      listGenerationPlans(fileKey: string): Promise<{ id: string; label: string; detail: string }[]>
      exportNode(input: ExportNodeInput): Promise<ExportNodeResult>
      renderNodes(input: RenderNodesInput): Promise<RenderNodesResult>
      parseAnnotationIntent(input: IntentInput): Promise<IntentResult>
      matchAnnotationVision(input: VisionInput): Promise<VisionResult>
      retrieveAnnotationDocuments(input: RetrieveInput): Promise<RetrieveResult>
      prepareGeneration(input: GenerationRequest): Promise<GenerationResponse>
      projectFolder(fileKey: string): Promise<{ projectDir: string | null }>
      chooseProjectFolder(fileKey: string): Promise<{ ok: true; projectDir: string } | { ok: false; message: string }>
      generationState(fileKey: string): Promise<{ emptyBuild: boolean; verified: string[] }>
      cancelImport(jobId?: string): Promise<void>
      startImportImages(jobId: string): Promise<boolean>
      resumeImportWithToken(jobId: string, token: string): Promise<ResumeImportResult>
      pauseImportImages(jobId: string): Promise<void>
      prioritizeImportPage(jobId: string, pageId: string): Promise<void>
      onImportProgress(callback: (progress: ImportProgress) => void): void
      onRateLimit(callback: (message: string) => void): void
    }
  }
}

export {}
