import type { DesignFile, ImportProgress, PageListSuccess, RecentProject } from '../shared/design.js'
import { mountViewer } from './canvas.js'
import { mergeImportProgress } from './import-progress.js'
import { mountApiWorkflow } from './api-workflow.js'

function required<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector)
  if (!element) throw new Error('The canvas page is missing a required element.')
  return element
}

const home = required<HTMLElement>('#home')
const workspace = required<HTMLElement>('.workspace')
const recentList = required<HTMLElement>('#recent-list')
const openImport = required<HTMLButtonElement>('#open-import')
const importMorePages = required<HTMLButtonElement>('#import-more-pages')
const importModal = required<HTMLElement>('#import-modal')
const importForm = required<HTMLFormElement>('#import-form')
const cancelImport = required<HTMLButtonElement>('#cancel-import')
const modalBackdrop = required<HTMLButtonElement>('#modal-backdrop')
const closeProject = required<HTMLButtonElement>('#close-project')
const importStatus = required<HTMLElement>('#import-status')
const fileUrl = required<HTMLInputElement>('#file-url')
const token = required<HTMLInputElement>('#token')
const importButton = required<HTMLButtonElement>('#import-button')
const importCredentials = required<HTMLElement>('#import-credentials')
const importPagePicker = required<HTMLElement>('#import-page-picker')
const importPageList = required<HTMLElement>('#import-page-list')
const importFileName = required<HTMLElement>('#import-file-name')
const importPageCount = required<HTMLElement>('#import-page-count')
const importBack = required<HTMLButtonElement>('#import-back')
const selectAllImportPages = required<HTMLInputElement>('#select-all-import-pages')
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
const resumeCredentials = required<HTMLFormElement>('#resume-credentials')
const resumeToken = required<HTMLInputElement>('#resume-token')
const continueLoading = required<HTMLButtonElement>('#continue-loading')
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
  [required('#inspector-tab-design'), required('#inspector-tab-inspect'), required('#inspector-tab-annotation'), required('#inspector-tab-ui'), required('#inspector-tab-api')],
  [required('#inspector-design'), required('#inspector-inspect'), required('#inspector-annotation'), required('#inspector-ui'), required('#inspector-api')]
)
mountApiWorkflow(required('#inspector-api'))
required('#open-api-workspace').addEventListener('click', () => {
  home.hidden = true
  workspace.hidden = false
  workspace.classList.add('api-standalone')
  required<HTMLButtonElement>('#inspector-tab-api').click()
})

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
    tab.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
      tabs[next]?.focus(); tabs[next]?.click()
    })
  })
}

const pendingProgress = new Map<string, ImportProgress>()
let progressTimer: ReturnType<typeof setTimeout> | null = null
let currentJob: { jobId: string; fileKey: string; version: string } | null = null
let viewEpoch = 0
let importing = false
let listingPages = false
let pageListEpoch = 0
let listedPages: PageListSuccess | null = null
let currentFileKey: string | null = null
let closeAfterImport = false
let rateLimited = false
let cardError: { fileKey: string; message: string } | null = null

window.api.onImportProgress((progress) => {
  if (importing && !closeAfterImport && listedPages && progress.phase === 'loading' &&
    progress.sessionId === listedPages.sessionId && progress.fileKey === listedPages.fileKey && progress.version === listedPages.version) {
    importStatus.textContent = progress.message ?? `Loading ${progress.pageName ?? 'selected page'}...`
    return
  }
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
  resumeCredentials.hidden = true
  resumeToken.value = ''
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
  imageStatus.textContent = 'Resuming content loading...'
  void window.api.startImportImages(currentJob.jobId).catch((error: unknown) => {
    imageStatus.textContent = error instanceof Error ? error.message : 'Could not resume image loading.'
    resumeImages.hidden = false
  })
})

resumeCredentials.addEventListener('submit', (event) => {
  event.preventDefault()
  void resumeCurrentImport()
})

window.api.onRateLimit((message) => {
  if (!importing && !listingPages) return
  rateLimited = true
  importStatus.textContent = message
  importStatus.classList.add('is-error')
  cancelImport.disabled = false
})

openImport.addEventListener('click', () => {
  showImport()
})
importMorePages.addEventListener('click', () => {
  if (currentFileKey) showImport(`https://www.figma.com/design/${currentFileKey}`)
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
importBack.addEventListener('click', () => {
  resetPagePicker()
  importStatus.textContent = ''
  fileUrl.focus()
})
fileUrl.addEventListener('input', resetPagePicker)
token.addEventListener('input', resetPagePicker)
selectAllImportPages.addEventListener('change', () => {
  for (const checkbox of importPageList.querySelectorAll<HTMLInputElement>('input:not(:disabled)')) checkbox.checked = selectAllImportPages.checked
  updatePageCount()
})
document.addEventListener('keydown', (event) => {
  if (importModal.hidden) return
  if (event.key === 'Escape') {
    event.preventDefault()
    cancelImport.click()
  } else if (event.key === 'Tab') {
    const controls = [...importForm.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')].filter((element) => element.getClientRects().length > 0)
    const first = controls[0]
    const last = controls.at(-1)
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
  }
})

importForm.addEventListener('submit', (event) => {
  event.preventDefault()
  if (listedPages) void importFile()
  else void listPages()
})

closeProject.addEventListener('click', () => {
  const jobId = currentJob?.jobId
  clearImportView()
  void window.api.cancelImport(jobId)
  workspace.hidden = true
  workspace.classList.remove('api-standalone')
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
  resetPagePicker()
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
  resetPagePicker()
  token.value = ''
  importModal.hidden = true
  if (workspace.hidden) openImport.focus()
  else importMorePages.focus()
}

function resetPagePicker(): void {
  pageListEpoch += 1
  listingPages = false
  listedPages = null
  importPageList.replaceChildren()
  importPagePicker.hidden = true
  importCredentials.hidden = false
  importBack.hidden = true
  importButton.textContent = 'List pages'
  importButton.disabled = false
  fileUrl.disabled = false
  token.disabled = false
  void window.api.cancelPageDiscovery().catch(() => undefined)
}

function updatePageCount(): void {
  const available = [...importPageList.querySelectorAll<HTMLInputElement>('input:not(:disabled)')]
  const count = available.filter((checkbox) => checkbox.checked).length
  importPageCount.textContent = `${count} selected`
  importButton.disabled = count === 0 || importing
  selectAllImportPages.disabled = available.length === 0 || importing
  selectAllImportPages.checked = available.length > 0 && count === available.length
  selectAllImportPages.indeterminate = count > 0 && count < available.length
}

async function listPages(): Promise<void> {
  if (listingPages || importing) return
  const epoch = ++pageListEpoch
  listingPages = true
  importButton.disabled = true
  fileUrl.disabled = true
  token.disabled = true
  importStatus.classList.remove('is-error')
  importStatus.textContent = 'Loading page list...'
  try {
    const result = await window.api.listFigmaPages({ url: fileUrl.value, token: token.value })
    if (epoch !== pageListEpoch) return
    if (!result.ok) {
      if (result.error !== 'cancelled') {
        importStatus.textContent = result.message
        importStatus.classList.add('is-error')
      }
      return
    }
    listedPages = result
    importCredentials.hidden = true
    importPagePicker.hidden = false
    importBack.hidden = false
    importFileName.textContent = result.name
    importFileName.title = result.name
    importPageList.replaceChildren()
    const imported = new Set(result.importedPageIds)
    for (const page of result.pages) {
      const row = document.createElement('label')
      const checkbox = document.createElement('input')
      checkbox.type = 'checkbox'
      checkbox.value = page.id
      checkbox.addEventListener('change', updatePageCount)
      const name = document.createElement('span')
      name.textContent = page.name
      row.append(checkbox, name)
      if (imported.has(page.id)) {
        const badge = document.createElement('small')
        badge.textContent = 'Cached'
        row.append(badge)
      }
      importPageList.append(row)
    }
    importButton.textContent = 'Import selected pages'
    importStatus.textContent = result.pages.length === 0 ? 'This file has no pages.' : ''
    updatePageCount()
    importPageList.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus()
  } catch (error) {
    if (epoch !== pageListEpoch) return
    importStatus.textContent = error instanceof Error ? error.message : 'Could not list pages.'
    importStatus.classList.add('is-error')
  } finally {
    if (epoch === pageListEpoch) {
      listingPages = false
      fileUrl.disabled = false
      token.disabled = false
      if (!listedPages) importButton.disabled = false
    }
  }
}

async function importFile(): Promise<void> {
  if (importing || !listedPages) return
  const sessionId = listedPages.sessionId
  const selectedPageIds = [...importPageList.querySelectorAll<HTMLInputElement>('input:checked:not(:disabled)')].map((checkbox) => checkbox.value)
  if (selectedPageIds.length === 0) return
  importing = true
  closeAfterImport = false
  rateLimited = false
  clearImportView()
  const epoch = viewEpoch
  importButton.disabled = true
  importBack.disabled = true
  for (const checkbox of importPageList.querySelectorAll<HTMLInputElement>('input')) checkbox.disabled = true
  selectAllImportPages.disabled = true
  cancelImport.disabled = false
  fileUrl.disabled = true
  token.disabled = true
  importStatus.classList.remove('is-error')
  importStatus.textContent = 'Importing from Figma…'
  try {
    const result = await window.api.importFigmaFile({
      url: fileUrl.value,
      token: token.value,
      sessionId,
      selectedPageIds
    })
    if (epoch !== viewEpoch) return
    if (closeAfterImport || (!result.ok && result.error === 'cancelled')) {
      resetPagePicker()
      token.value = ''
      importModal.hidden = true
      return
    }
    if (!result.ok) {
      resetPagePicker()
      importStatus.textContent = result.message
      importStatus.classList.add('is-error')
      if (result.error === 'rate-limit') {
        token.value = ''
        token.focus()
      }
      return
    }
    token.value = ''
    await showFile(result.file, 'import', result.jobId, epoch, selectedPageIds[0])
    resetPagePicker()
  } catch (error) {
    if (closeAfterImport) {
      resetPagePicker()
      token.value = ''
      importModal.hidden = true
      return
    }
    importStatus.textContent = error instanceof Error ? error.message : 'Import failed.'
    importStatus.classList.add('is-error')
    resetPagePicker()
  } finally {
    importing = false
    importBack.disabled = false
    importButton.disabled = false
    cancelImport.disabled = false
    fileUrl.disabled = false
    token.disabled = false
  }
}

async function showFile(file: DesignFile, source: 'import' | 'recent', jobId?: string, epoch = viewEpoch, preferredPageId?: string): Promise<void> {
  cardError = null
  const [loaded, spec] = await Promise.all([window.api.loadEdits(file.fileKey), window.api.loadSpec(file.fileKey)])
  if (epoch !== viewEpoch) return
  currentFileKey = file.fileKey
  currentJob = jobId ? { jobId, fileKey: file.fileKey, version: file.version } : null
  importModal.hidden = true
  home.hidden = true
  workspace.hidden = false
  viewer.setFile(file, loaded.document, spec.spec)
  if (preferredPageId && file.pages.some((page) => page.id === preferredPageId)) {
    pageSelect.value = preferredPageId
    pageSelect.dispatchEvent(new Event('change'))
  }
  const warningText = file.warnings.length > 0 ? ` ${file.warnings.length} layers were skipped.` : ''
  const editWarning = loaded.warning ? ` ${loaded.warning}` : ''
  const specWarning = spec.warning ? ` ${spec.warning}` : ''
  status.textContent = source === 'import' ? `Imported ${file.name}.${warningText}${editWarning}${specWarning}` : `${editWarning}${specWarning}`.trim()
  if (jobId) {
    importActivity.hidden = false
    pauseImages.hidden = false
    resumeImages.hidden = true
    resumeCredentials.hidden = true
    resumeToken.value = ''
    imageStatus.textContent = file.pendingNodeIds?.length ? 'Loading node details and page images...' : 'Loading page images...'
    const started = await window.api.startImportImages(jobId)
    if (!started && currentJob?.jobId === jobId) {
      imageStatus.textContent = 'Content loading could not be started. Reopen this project to retry.'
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
  const requiresToken = progress.requiresToken === true
  importActivity.hidden = terminal
  resumeCredentials.hidden = !requiresToken
  pauseImages.hidden = stopped || terminal || requiresToken
  resumeImages.hidden = !stopped || requiresToken
  if (requiresToken) resumeToken.focus()
  imageStatus.textContent = progress.message ?? (progress.currentPage !== undefined
    ? `Page ${progress.currentPage}/${progress.totalPages}: ${progress.pageName ?? ''}. Frames ${progress.completedFrames ?? 0}/${progress.totalFrames ?? 0}.${warningText}`
    : `Images: ${progress.completedPages}/${progress.totalPages} pages.${warningText}`)
}

async function resumeCurrentImport(): Promise<void> {
  const job = currentJob
  const credential = resumeToken.value
  if (!job || !credential.trim()) {
    imageStatus.textContent = 'Enter your Figma personal access token to continue loading.'
    resumeToken.focus()
    return
  }
  continueLoading.disabled = true
  imageStatus.textContent = 'Checking token and resuming content loading...'
  try {
    const result = await window.api.resumeImportWithToken(job.jobId, credential)
    if (currentJob?.jobId !== job.jobId) return
    resumeToken.value = ''
    if (!result.ok) {
      imageStatus.textContent = result.message
      resumeToken.focus()
      return
    }
    resumeCredentials.hidden = true
    resumeImages.hidden = true
    pauseImages.hidden = false
    imageStatus.textContent = 'Resuming content loading...'
  } catch (error) {
    if (currentJob?.jobId !== job.jobId) return
    imageStatus.textContent = error instanceof Error ? error.message : 'Could not reconnect to Figma.'
    resumeToken.focus()
  } finally {
    continueLoading.disabled = false
  }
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
