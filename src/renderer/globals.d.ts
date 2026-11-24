import type { ImportInput, ImportProgress, ImportResult, OpenRecentResult, RecentProject } from '../shared/design.js'
import type { EditDocument, EditLoad, EditSaveResult } from '../shared/edit.js'

declare global {
  interface Window {
    api: {
      importFigmaFile(input: ImportInput): Promise<ImportResult>
      listRecents(): Promise<RecentProject[]>
      openRecent(fileKey: string): Promise<OpenRecentResult>
      loadEdits(fileKey: string): Promise<EditLoad>
      saveEdits(document: EditDocument): Promise<EditSaveResult>
      onImportProgress(callback: (progress: ImportProgress) => void): void
    }
  }
}

export {}
