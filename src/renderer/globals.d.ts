import type { ImportInput, ImportProgress, ImportResult, OpenRecentResult, RecentProject, RenderNodesInput, RenderNodesResult } from '../shared/design.js'
import type { EditDocument, EditLoad, EditSaveResult } from '../shared/edit.js'
import type { AppSpec, ExportNodeInput, ExportNodeResult, SpecLoad, SpecSaveResult } from '../shared/spec.js'
import type { IntentInput, IntentResult, RetrieveInput, RetrieveResult, VisionInput, VisionResult } from '../shared/agent.js'

declare global {
  interface Window {
    api: {
      importFigmaFile(input: ImportInput): Promise<ImportResult>
      listRecents(): Promise<RecentProject[]>
      openRecent(fileKey: string): Promise<OpenRecentResult>
      loadEdits(fileKey: string): Promise<EditLoad>
      saveEdits(document: EditDocument): Promise<EditSaveResult>
      loadSpec(fileKey: string): Promise<SpecLoad>
      saveSpec(spec: AppSpec): Promise<SpecSaveResult>
      exportNode(input: ExportNodeInput): Promise<ExportNodeResult>
      renderNodes(input: RenderNodesInput): Promise<RenderNodesResult>
      parseAnnotationIntent(input: IntentInput): Promise<IntentResult>
      matchAnnotationVision(input: VisionInput): Promise<VisionResult>
      retrieveAnnotationDocuments(input: RetrieveInput): Promise<RetrieveResult>
      cancelImport(): Promise<void>
      onImportProgress(callback: (progress: ImportProgress) => void): void
      onRateLimit(callback: (message: string) => void): void
    }
  }
}

export {}
