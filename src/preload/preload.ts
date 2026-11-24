import { contextBridge, ipcRenderer } from 'electron/renderer'
import type { ImportInput, ImportProgress, ImportResult, OpenRecentResult, RecentProject } from '../shared/design.js'
import type { EditDocument, EditLoad, EditSaveResult } from '../shared/edit.js'

contextBridge.exposeInMainWorld('api', {
  importFigmaFile: (input: ImportInput): Promise<ImportResult> => ipcRenderer.invoke('figma:import', input),
  listRecents: (): Promise<RecentProject[]> => ipcRenderer.invoke('figma:list-recents'),
  openRecent: (fileKey: string): Promise<OpenRecentResult> => ipcRenderer.invoke('figma:open-recent', fileKey),
  loadEdits: (fileKey: string): Promise<EditLoad> => ipcRenderer.invoke('figma:load-edits', fileKey),
  saveEdits: (document: EditDocument): Promise<EditSaveResult> => ipcRenderer.invoke('figma:save-edits', document),
  onImportProgress: (callback: (progress: ImportProgress) => void): void => {
    ipcRenderer.on('figma:progress', (_event, progress: ImportProgress) => {
      callback(progress)
    })
  }
})
