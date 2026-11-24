import type { DesignFile, ImportProgress, RecentProject } from '../shared/design.js'
import { mountViewer } from './canvas.js'

function required<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector)
  if (!element) throw new Error('The canvas page is missing a required element.')
  return element
}

const home = required<HTMLElement>('#home')
const workspace = required<HTMLElement>('.workspace')
const recentList = required<HTMLElement>('#recent-list')
const openImport = required<HTMLButtonElement>('#open-import')
const importModal = required<HTMLElement>('#import-modal')
const importForm = required<HTMLFormElement>('#import-form')
const cancelImport = required<HTMLButtonElement>('#cancel-import')
const modalBackdrop = required<HTMLButtonElement>('#modal-backdrop')
const closeProject = required<HTMLButtonElement>('#close-project')
const importStatus = required<HTMLElement>('#import-status')
const fileUrl = required<HTMLInputElement>('#file-url')
const token = required<HTMLInputElement>('#token')
const importButton = required<HTMLButtonElement>('#import-button')
const pageSelect = required<HTMLSelectElement>('#page-select')
const pageList = required<HTMLElement>('#page-list')
const pageSearch = required<HTMLInputElement>('#page-search')
const pageSearchButton = required<HTMLButtonElement>('#page-search-button')
const fileName = required<HTMLElement>('#file-name')
const status = required<HTMLElement>('#status')
const layers = required<HTMLElement>('#layers')
const toolbar = required<HTMLElement>('#toolbar')
const inspector = required<HTMLElement>('#inspector')
const viewport = required<HTMLElement>('#viewport')
const world = required<HTMLElement>('#world')

const viewer = mountViewer(
  { pageSelect, pageList, pageSearch, fileName, layers, toolbar, inspector, viewport, world },
  {
    saveEdits(document) {
      return window.api.saveEdits(document)
    },
    setStatus(message) {
      status.textContent = message
    }
  }
)

pageSearchButton.addEventListener('click', () => {
  pageSearch.classList.toggle('is-open')
  if (pageSearch.classList.contains('is-open')) pageSearch.focus()
})

const queuedProgress: ImportProgress[] = []
let importing = false
let cardError: { fileKey: string; message: string } | null = null

window.api.onImportProgress((progress) => {
  if (importing) {
    queuedProgress.push(progress)
    return
  }
  showProgress(progress)
})

openImport.addEventListener('click', () => {
  showImport()
})

cancelImport.addEventListener('click', hideImport)
modalBackdrop.addEventListener('click', hideImport)

importForm.addEventListener('submit', (event) => {
  event.preventDefault()
  void importFile()
})

closeProject.addEventListener('click', () => {
  workspace.hidden = true
  home.hidden = false
  void refreshRecents()
})

void refreshRecents()

async function refreshRecents(): Promise<void> {
  const projects = await window.api.listRecents()
  recentList.replaceChildren()
  for (const project of projects) renderCard(project)
}

function renderCard(project: RecentProject): void {
  const card = document.createElement('button')
  card.type = 'button'
  card.className = 'recent-card'
  const preview = document.createElement('span')
  preview.className = 'recent-preview'
  if (project.thumbnailUrl) {
    const image = document.createElement('img')
    image.alt = ''
    image.src = project.thumbnailUrl
    preview.append(image)
  }
  const name = document.createElement('span')
  name.className = 'recent-name'
  name.textContent = project.name
  const time = document.createElement('span')
  time.className = 'recent-time'
  time.textContent = formatEdited(project.openedAt)
  card.append(preview, name, time)
  if (cardError?.fileKey === project.fileKey) {
    const message = document.createElement('span')
    message.className = 'recent-error'
    message.textContent = cardError.message
    card.append(message)
  }
  card.addEventListener('click', () => {
    void openSaved(project)
  })
  recentList.append(card)
}

async function openSaved(project: RecentProject): Promise<void> {
  const result = await window.api.openRecent(project.fileKey)
  if (!result.ok) {
    cardError = { fileKey: project.fileKey, message: result.message }
    await refreshRecents()
    showImport(project.url, result.message)
    return
  }
  cardError = null
  await showFile(result.file, 'recent')
}

function showImport(url = '', message = ''): void {
  fileUrl.value = url
  token.value = ''
  importStatus.textContent = message
  importModal.hidden = false
  if (url) token.focus()
  else fileUrl.focus()
}

function hideImport(): void {
  if (importing) return
  importModal.hidden = true
}

async function importFile(): Promise<void> {
  importing = true
  queuedProgress.length = 0
  importButton.disabled = true
  cancelImport.disabled = true
  fileUrl.disabled = true
  token.disabled = true
  importStatus.textContent = 'Importing from Figma…'
  let imported = false
  try {
    const result = await window.api.importFigmaFile({
      url: fileUrl.value,
      token: token.value
    })
    if (!result.ok) {
      importStatus.textContent = result.message
      if (result.error === 'rate-limit') {
        token.value = ''
        token.focus()
      }
      return
    }
    token.value = ''
    await showFile(result.file, 'import')
    imported = true
  } catch (error) {
    importStatus.textContent = error instanceof Error ? error.message : 'Import failed.'
  } finally {
    importing = false
    importButton.disabled = false
    cancelImport.disabled = false
    fileUrl.disabled = false
    token.disabled = false
    const pending = queuedProgress.splice(0)
    if (imported) {
      for (const progress of pending) showProgress(progress)
    }
  }
}

async function showFile(file: DesignFile, source: 'import' | 'recent'): Promise<void> {
  cardError = null
  const loaded = await window.api.loadEdits(file.fileKey)
  importModal.hidden = true
  home.hidden = true
  workspace.hidden = false
  viewer.setFile(file, loaded.document)
  const warningText = file.warnings.length > 0 ? ` ${file.warnings.length} layers were skipped.` : ''
  const editWarning = loaded.warning ? ` ${loaded.warning}` : ''
  status.textContent = source === 'import' ? `Imported ${file.name}.${warningText}${editWarning}` : editWarning.trim()
}

function showProgress(progress: ImportProgress): void {
  viewer.applyProgress(progress)
  const warnings = progress.updates.filter((update) => update.warning).length
  const warningText = warnings > 0 ? ` ${warnings} layers had no render.` : ''
  status.textContent = `Loaded ${progress.completedPages} of ${progress.totalPages} pages.${warningText}`
}

function formatEdited(openedAt: string, now = Date.now()): string {
  const then = Date.parse(openedAt)
  if (Number.isNaN(then)) return 'Edited'
  const minutes = Math.floor((now - then) / 60000)
  if (minutes < 1) return 'Edited just now'
  if (minutes < 60) return `Edited ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `Edited ${hours} ${hours === 1 ? 'hour' : 'hours'} ago`
  const days = Math.floor(hours / 24)
  if (days < 30) return `Edited ${days} ${days === 1 ? 'day' : 'days'} ago`
  const months = Math.max(1, Math.floor(days / 30))
  return `Edited ${months} ${months === 1 ? 'month' : 'months'} ago`
}
