import type { DesignFile, ImportProgress, RecentProject } from '../shared/design.js'
import { mountViewer } from './canvas.js'
import { mergeImportProgress } from './import-progress.js'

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
const importActivity = required<HTMLElement>('#import-activity')
const imageStatus = required<HTMLElement>('#image-status')
const pauseImages = required<HTMLButtonElement>('#pause-images')
const resumeImages = required<HTMLButtonElement>('#resume-images')
const layers = required<HTMLElement>('#layers')
const toolbar = required<HTMLElement>('#toolbar')
const inspector = required<HTMLElement>('#inspector')
const viewport = required<HTMLElement>('#viewport')
const world = required<HTMLElement>('#world')

const viewer = mountViewer(
  {
    pageSelect,
    pageList,
    pageSearch,
    fileName,
    layers,
    toolbar,
    inspector,
    viewport,
    world,
    apiList: required('#api-list'),
    detachedList: required('#detached-list'),
    addApi: required('#add-api'),
    designPane: required('#design-pane'),
    stylesPane: required('#styles-pane'),
    styleList: required('#style-list'),
    behaviorBlock: required('#behavior-block'),
    behaviorForm: required('#behavior-form'),
    apiPane: required('#api-pane'),
    apiEmpty: required('#api-empty'),
    ruleList: required('#rule-list'),
    addRule: required('#add-rule'),
    rulePane: required('#rule-pane'),
    ruleEmpty: required('#rule-empty'),
    documentList: required('#document-list'),
    addDocument: required('#add-document'),
    importDocument: required('#import-document'),
    documentPane: required('#document-pane'),
    documentEmpty: required('#document-empty'),
    annotationEmpty: required('#annotation-empty'),
    agentLayer: required('#agent-layer'),
    openEditor: required('#open-editor'),
    selectProject: required('#select-project'),
    projectFolder: required('#project-folder'),
    agentModal: required('#agent-modal'),
    inspectHost: required('#inspect-view')
  },
  {
    saveEdits(document) {
      return window.api.saveEdits(document)
    },
    saveSpec(spec) {
      return window.api.saveSpec(spec)
    },
    exportNode(input) {
      return window.api.exportNode(input)
    },
    renderNodes(input) {
      return window.api.renderNodes(input)
    },
    setStatus(message) {
      status.textContent = message
    },
    prioritizePage(pageId) {
      if (currentJob) void window.api.prioritizeImportPage(currentJob.jobId, pageId).catch(() => undefined)
    }
  }
)

pageSearchButton.addEventListener('click', () => {
  pageSearch.classList.toggle('is-open')
  if (pageSearch.classList.contains('is-open')) pageSearch.focus()
})

bindTabs(
  [required('#sidebar-tab-design'), required('#sidebar-tab-api'), required('#sidebar-tab-rules'), required('#sidebar-tab-documents')],
  [required('#sidebar-design'), required('#sidebar-api'), required('#sidebar-rules'), required('#sidebar-documents')]
)
bindTabs(
  [required('#inspector-tab-design'), required('#inspector-tab-inspect'), required('#inspector-tab-annotation'), required('#inspector-tab-plan')],
  [required('#inspector-design'), required('#inspector-inspect'), required('#inspector-annotation'), required('#inspector-plan')]
)

function bindTabs(tabs: HTMLButtonElement[], panes: HTMLElement[]): void {
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => {
      tabs.forEach((item, itemIndex) => {
        const selected = itemIndex === index
        item.classList.toggle('is-selected', selected)
        item.setAttribute('aria-selected', selected ? 'true' : 'false')
        panes[itemIndex].hidden = !selected
      })
    })
  })
}

const pendingProgress = new Map<string, ImportProgress>()
let progressTimer: ReturnType<typeof setTimeout> | null = null
let currentJob: { jobId: string; fileKey: string; version: string } | null = null
let viewEpoch = 0
let importing = false
let closeAfterImport = false
let rateLimited = false
let cardError: { fileKey: string; message: string } | null = null

window.api.onImportProgress((progress) => {
  if (!currentJob || progress.jobId !== currentJob.jobId || progress.fileKey !== currentJob.fileKey || progress.version !== currentJob.version) return
  const merged = mergeImportProgress(pendingProgress.get(progress.pageId), progress)
  pendingProgress.delete(progress.pageId)
  pendingProgress.set(progress.pageId, merged)
  if (progressTimer === null) progressTimer = setTimeout(() => {
    progressTimer = null
    const pending = [...pendingProgress.values()]
    pendingProgress.clear()
    for (const event of pending) showProgress(event)
  }, 50)
})

function clearImportView(): void {
  viewEpoch += 1
  currentJob = null
  pendingProgress.clear()
  if (progressTimer !== null) clearTimeout(progressTimer)
  progressTimer = null
  importActivity.hidden = true
}

pauseImages.addEventListener('click', () => {
  if (!currentJob) return
  pauseImages.disabled = true
  void window.api.pauseImportImages(currentJob.jobId).catch((error: unknown) => {
    imageStatus.textContent = error instanceof Error ? error.message : 'Could not pause image loading.'
  }).finally(() => { pauseImages.disabled = false })
})

resumeImages.addEventListener('click', () => {
  if (!currentJob) return
  resumeImages.hidden = true
  pauseImages.hidden = false
  imageStatus.textContent = 'Resuming image loading...'
  void window.api.startImportImages(currentJob.jobId).catch((error: unknown) => {
    imageStatus.textContent = error instanceof Error ? error.message : 'Could not resume image loading.'
    resumeImages.hidden = false
  })
})

window.api.onRateLimit((message) => {
  if (!importing) return
  rateLimited = true
  importStatus.textContent = message
  importStatus.classList.add('is-error')
  cancelImport.disabled = false
})

openImport.addEventListener('click', () => {
  showImport()
})

cancelImport.addEventListener('click', () => {
  if (importing) {
    closeAfterImport = true
    cancelImport.disabled = true
    void window.api.cancelImport()
    return
  }
  hideImport()
})
modalBackdrop.addEventListener('click', hideImport)

importForm.addEventListener('submit', (event) => {
  event.preventDefault()
  void importFile()
})

closeProject.addEventListener('click', () => {
  const jobId = currentJob?.jobId
  clearImportView()
  void window.api.cancelImport(jobId)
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
  clearImportView()
  const epoch = viewEpoch
  const result = await window.api.openRecent(project.fileKey)
  if (epoch !== viewEpoch) return
  if (!result.ok) {
    cardError = { fileKey: project.fileKey, message: result.message }
    await refreshRecents()
    showImport(project.url, result.message)
    return
  }
  cardError = null
  await showFile(result.file, 'recent', result.jobId, epoch)
}

function showImport(url = '', message = ''): void {
  fileUrl.value = url
  token.value = ''
  importStatus.textContent = message
  importStatus.classList.toggle('is-error', message.length > 0)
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
  closeAfterImport = false
  rateLimited = false
  clearImportView()
  const epoch = viewEpoch
  importButton.disabled = true
  cancelImport.disabled = false
  fileUrl.disabled = true
  token.disabled = true
  importStatus.classList.remove('is-error')
  importStatus.textContent = 'Importing from Figma…'
  try {
    const result = await window.api.importFigmaFile({
      url: fileUrl.value,
      token: token.value
    })
    if (epoch !== viewEpoch) return
    if (closeAfterImport || (!result.ok && result.error === 'cancelled')) {
      importModal.hidden = true
      return
    }
    if (!result.ok) {
      importStatus.textContent = result.message
      importStatus.classList.add('is-error')
      if (result.error === 'rate-limit') {
        token.value = ''
        token.focus()
      }
      return
    }
    token.value = ''
    await showFile(result.file, 'import', result.jobId, epoch)
  } catch (error) {
    if (closeAfterImport) {
      importModal.hidden = true
      return
    }
    importStatus.textContent = error instanceof Error ? error.message : 'Import failed.'
    importStatus.classList.add('is-error')
  } finally {
    importing = false
    importButton.disabled = false
    cancelImport.disabled = false
    fileUrl.disabled = false
    token.disabled = false
  }
}

async function showFile(file: DesignFile, source: 'import' | 'recent', jobId?: string, epoch = viewEpoch): Promise<void> {
  cardError = null
  const [loaded, spec] = await Promise.all([window.api.loadEdits(file.fileKey), window.api.loadSpec(file.fileKey)])
  if (epoch !== viewEpoch) return
  currentJob = jobId ? { jobId, fileKey: file.fileKey, version: file.version } : null
  importModal.hidden = true
  home.hidden = true
  workspace.hidden = false
  viewer.setFile(file, loaded.document, spec.spec)
  const warningText = file.warnings.length > 0 ? ` ${file.warnings.length} layers were skipped.` : ''
  const editWarning = loaded.warning ? ` ${loaded.warning}` : ''
  const specWarning = spec.warning ? ` ${spec.warning}` : ''
  status.textContent = source === 'import' ? `Imported ${file.name}.${warningText}${editWarning}${specWarning}` : `${editWarning}${specWarning}`.trim()
  if (jobId) {
    importActivity.hidden = false
    pauseImages.hidden = false
    resumeImages.hidden = true
    imageStatus.textContent = 'Loading page images...'
    const started = await window.api.startImportImages(jobId)
    if (!started && currentJob?.jobId === jobId) {
      imageStatus.textContent = 'Image loading could not be started. Reopen this project to retry.'
      pauseImages.hidden = true
    }
  }
}

function showProgress(progress: ImportProgress): void {
  if (!currentJob || progress.jobId !== currentJob.jobId) return
  viewer.applyProgress(progress)
  const warnings = progress.updates.filter((update) => update.warning).length
  const warningText = warnings > 0 ? ` ${warnings} layers had no render.` : ''
  const terminal = progress.phase === 'complete'
  const stopped = progress.phase === 'paused' || progress.phase === 'failed' || progress.phase === 'cancelled'
  importActivity.hidden = terminal
  pauseImages.hidden = stopped || terminal
  resumeImages.hidden = !stopped
  imageStatus.textContent = progress.message ?? (progress.currentPage !== undefined
    ? `Page ${progress.currentPage}/${progress.totalPages}: ${progress.pageName ?? ''}. Frames ${progress.completedFrames ?? 0}/${progress.totalFrames ?? 0}.${warningText}`
    : `Images: ${progress.completedPages}/${progress.totalPages} pages.${warningText}`)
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
