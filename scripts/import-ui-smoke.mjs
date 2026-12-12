import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile, mkdir } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { chromium, expect } from '@playwright/test'

const { renderPlan } = createRequire(import.meta.url)('../editor-extension/plan-view.js')
const apiPlanStatus = { sourceKind: 'api', mode: 'failed', framework: 'gin', language: 'go', backendFrameworks: [{ language: 'go', value: 'gin', label: 'Gin' }], approved: false, canRetry: false, canContinuePass: true, canReplan: true, message: 'API planning time allowance exhausted. Progress is saved; use Continue to start a new bounded pass.', inventory: { screens: 0, apis: 3, rules: 0, documents: 1 }, screens: [], operations: [], rules: [], requirementDocuments: [{ name: 'SmartComm requirements.xlsx' }], questions: [], answers: [], warnings: [], contextProgress: { total: 12, completed: 4, synthesis: 0, review: 0 }, planningBudget: { pass: 1, turns: 14, elapsedMs: 600000, lifetimeTurns: 14 }, contextDocuments: [{ file: 'docs/api-context/INDEX.md', label: 'API context parts' }] }
const root = resolve(fileURLToPath(new URL('../', import.meta.url)))
const output = resolve(process.env.IMPORT_SMOKE_OUTPUT || '/tmp/figma-to-code-import-smoke')
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' }
const server = createServer(async (request, response) => {
  try {
    if (request.url === '/api-plan-questions-smoke.html') {
      const status = { ...apiPlanStatus, mode: 'questions', sessionStatus: 'awaiting_clarification', canContinuePass: false, message: '', questions: [{ id: 'database', prompt: 'What persistence/database is required?', mandatory: true, type: 'text', options: [], source: 'API architecture' }, { id: 'authentication', prompt: 'What authentication/authorization is required?', mandatory: true, type: 'text', options: [], source: 'API architecture' }] }
      response.writeHead(200, { 'Content-Type': 'text/html' })
      response.end(renderPlan({ hasFolder: true, folder: '/fixture/api-project', status, planned: false, running: false, activity: [] }))
      return
    }
    if (request.url === '/api-plan-smoke.html') {
      response.writeHead(200, { 'Content-Type': 'text/html' })
      response.end(renderPlan({ hasFolder: true, folder: '/fixture/api-project', status: apiPlanStatus, planned: false, running: false, activity: [], error: apiPlanStatus.message }))
      return
    }
    if (request.url === '/fixture-image.svg') {
      response.writeHead(200, { 'Content-Type': 'image/svg+xml' })
      response.end('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#eeeef0"/><text x="24" y="60" font-size="24">Checkout preview</text></svg>')
      return
    }
    const filePath = resolve(root, `.${decodeURIComponent(new URL(request.url, 'http://localhost').pathname)}`)
    if (!filePath.startsWith(`${root}${sep}`)) { response.writeHead(403); response.end(); return }
    const body = await readFile(filePath)
    response.writeHead(200, { 'Content-Type': mime[extname(filePath)] || 'application/octet-stream' })
    response.end(body)
  } catch { response.writeHead(404); response.end() }
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
let browser
try {
  browser = await chromium.launch()
  await mkdir(output, { recursive: true })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(() => {
    const state = window.fixture = {
      calls: [], imports: [], imported: [], pending: [], images: [], savedEdits: [], imageStarts: [], resumeCalls: [], cancelledImports: 0,
      session: 0, holdListing: false, holdImport: false, failure: null, empty: false,
      pages: [
        { id: 'A', name: 'Checkout' }, { id: 'B', name: 'Checkout' },
        { id: 'C', name: 'AReallyLongPageNameWithoutSpacesThatMustWrapInsideTheImportDialogOnMobile' },
        ...Array.from({ length: 25 }, (_, index) => ({ id: `extra-${index}`, name: `Reference page ${index + 1}` }))
      ]
    }
    const node = (id, parentId, type, childIds = []) => ({
      id, parentId, type, childIds, name: id, bounds: { x: 0, y: 0, width: 320, height: 180 },
      renderBounds: { x: 0, y: 0, width: 320, height: 180 }, visible: true, imageUrl: null,
      imageRef: null, text: type === 'TEXT' ? 'Selected page' : null, fontSize: 16,
      fontWeight: 400, fill: type === 'FRAME' ? '#eeeef0' : '#222222', cornerRadius: 0, opacity: 1
    })
    const file = () => ({
      name: 'Page import fixture', fileKey: 'FileKey', version: '42', scopedImport: true, structureComplete: state.pending.length === 0,
      pendingNodeIds: state.pending.map((id) => `${id}-frame`),
      metadataVersion: 1, warnings: [], styles: [],
      pages: state.pages.filter((item) => state.imported.includes(item.id)).map((item) => ({ ...item, childIds: [`${item.id}-frame`] })),
      nodes: Object.fromEntries(state.imported.flatMap((id) => [
        [`${id}-frame`, { ...node(`${id}-frame`, id, 'FRAME', state.pending.includes(id) ? [] : [`${id}-text`]), imageUrl: state.images.includes(id) ? '/fixture-image.svg' : null }],
        ...state.pending.includes(id) ? [] : [[`${id}-text`, node(`${id}-text`, `${id}-frame`, 'TEXT')]]
      ]))
    })
    let progress
    window.api = {
      onImportProgress: (callback) => { progress = callback }, onRateLimit: () => {},
      importApiContext: async () => ({ ok: true, sources: [{
        id: 'api-workbook', hash: 'api-workbook-hash', name: 'EndpointRequirementsWorkbookWithALongName.xlsx', kind: 'excel', sections: [],
        sheets: [{ name: 'Endpoints', rows: [{ number: 1, cells: ['Method', 'Path', 'Response'] }, { number: 2, cells: ['GET', '/items', 'array of items'] }] }]
      }] }),
      chooseApiFolder: async () => ({ ok: true, projectDir: '/fixture/api-project' }),
      prepareApiEditor: async (input) => { state.apiEditorInput = input; return { ok: true, message: 'Opened' } },
      listRecents: async () => state.imported.length ? [{ fileKey: 'FileKey', name: 'Page import fixture', url: 'https://www.figma.com/design/FileKey', openedAt: new Date().toISOString(), thumbnailUrl: null }] : [],
      listFigmaPages: async () => {
        state.calls.push('list')
        const sessionId = String(++state.session)
        if (state.holdListing) await new Promise((done) => { state.releaseListing = done })
        if (state.failure) { const result = state.failure; state.failure = null; return result }
        return { ok: true, sessionId, fileKey: 'FileKey', name: 'Page import fixture', version: '42', pages: state.empty ? [] : state.pages, importedPageIds: state.imported }
      },
      cancelPageDiscovery: async () => { state.calls.push('cancel-list') },
      importFigmaFile: async (input) => {
        state.imports.push({ sessionId: input.sessionId, selectedPageIds: input.selectedPageIds })
        if (state.holdImport) {
          progress({ sessionId: input.sessionId, jobId: 'loading-job', fileKey: 'FileKey', version: '42', phase: 'loading', pageId: input.selectedPageIds[0], completedPages: 0, totalPages: input.selectedPageIds.length, updates: [], message: 'Loading structure for selected page...' })
          progress({ sessionId: 'stale-session', jobId: 'old-job', fileKey: 'FileKey', version: '42', phase: 'loading', pageId: 'stale-page', completedPages: 0, totalPages: 9, updates: [], message: 'Stale message must not replace current progress' })
          await new Promise((done) => { state.releaseImport = done })
          return { ok: false, error: 'cancelled', message: 'Import cancelled.' }
        }
        state.pending.push(...input.selectedPageIds.filter((id) => !state.imported.includes(id)))
        state.imported = [...new Set([...state.imported, ...input.selectedPageIds])]
        return { ok: true, file: file(), jobId: `job-${state.imports.length}` }
      },
      cancelImport: async () => { state.cancelledImports += 1; state.releaseImport?.() },
      openRecent: async () => ({ ok: true, file: file(), jobId: 'reopened-job' }),
      loadEdits: async (fileKey) => {
        const { emptyEditDocument } = await import('/dist/renderer/edit-model.js')
        const document = emptyEditDocument(fileKey)
        document.names['not-in-imported-scope'] = 'Preserve my edit'
        return { document, warning: null }
      },
      saveEdits: async (document) => { state.savedEdits.push(document); return { ok: true } },
      loadSpec: async (fileKey) => {
        const { emptyProject } = await import('/dist/shared/annotation/project.js')
        return { spec: emptyProject(fileKey), warning: null }
      },
      saveSpec: async () => ({ ok: true, revision: 1 }),
      projectFolder: async () => ({ projectDir: null }),
      generationState: async () => ({ emptyBuild: true, verified: [] }),
      startImportImages: async (jobId) => {
        state.imageStarts.push({ jobId, editorVisible: !document.querySelector('.workspace').hidden, page: document.getElementById('page-select').value })
        if (jobId === 'reopened-job') progress({ jobId, fileKey: 'FileKey', version: '42', phase: 'failed', requiresToken: true,
          pageId: 'B', completedPages: 0, totalPages: 1, updates: [], message: 'A Figma token is required. Enter it here to continue loading.' })
        return true
      },
      resumeImportWithToken: async (jobId, token) => {
        state.resumeCalls.push({ jobId, token })
        if (token !== 'resume-fixture') return { ok: false, message: 'Figma rejected this token.' }
        progress({ jobId, fileKey: 'FileKey', version: '42', phase: 'rendering', pageId: 'B', completedPages: 0, totalPages: 1, updates: [], message: 'Resuming content loading...' })
        return { ok: true }
      },
      pauseImportImages: async () => {}, prioritizeImportPage: async () => {},
      renderNodes: async () => ({ ok: true, updates: [] })
    }
    state.image = (jobId, pageId) => {
      if (!state.images.includes(pageId)) state.images.push(pageId)
      progress({ jobId, fileKey: 'FileKey', version: '42', phase: 'rendering', pageId,
        completedPages: 0, totalPages: state.imported.length, message: 'Loading node details...',
        updates: [{ nodeId: `${pageId}-frame`, imageUrl: '/fixture-image.svg' }] })
    }
    state.complete = (jobId) => {
      for (const id of [...state.pending]) {
        state.pending = state.pending.filter((item) => item !== id)
        progress({ jobId, fileKey: 'FileKey', version: '42', phase: 'rendering', pageId: id, completedPages: 0,
          totalPages: state.imported.length, message: 'Node details loaded.', updates: [], nodeDetails: {
            nodes: { [`${id}-frame`]: node(`${id}-frame`, id, 'FRAME', [`${id}-text`]), [`${id}-text`]: node(`${id}-text`, `${id}-frame`, 'TEXT') },
            pendingNodeIds: state.pending.map((item) => `${item}-frame`), complete: state.pending.length === 0
          } })
      }
      progress({ jobId, fileKey: 'FileKey', version: '42', phase: 'complete', pageId: state.imported[0], completedPages: state.imported.length, totalPages: state.imported.length, updates: [], message: 'Content loaded.' })
    }
  })
  await page.goto(`http://127.0.0.1:${server.address().port}/dist/renderer/index.html`)
  await page.locator('#open-api-workspace').click()
  const apiPanel = page.locator('#inspector-api')
  await expect(apiPanel).toBeVisible()
  assert.equal(await page.evaluate(() => window.fixture.imports.length), 0)
  const apiOpen = apiPanel.getByRole('button', { name: 'Open in editor', exact: true })
  await expect(apiOpen).toBeDisabled()
  await apiPanel.getByRole('button', { name: 'Add context', exact: true }).click()
  await expect(apiPanel.getByRole('textbox', { name: 'API context preview' })).toContainText('')
  await apiPanel.getByRole('button', { name: 'Select project folder', exact: true }).click()
  await expect(apiOpen).toBeDisabled()
  await apiPanel.getByLabel('HTTP method', { exact: true }).selectOption('0')
  await expect(apiPanel.getByLabel('Context reviewed')).toBeDisabled()
  await apiPanel.getByLabel('Endpoint path', { exact: true }).selectOption('1')
  await expect(apiPanel.getByRole('textbox', { name: 'API context preview' })).toHaveValue(/Endpoint: GET \/items/)
  await apiPanel.getByLabel('Context reviewed').check()
  await expect(apiOpen).toBeEnabled()
  await apiOpen.click()
  assert.deepEqual(await page.evaluate(() => window.fixture.apiEditorInput), {
    sourceIds: ['api-workbook'], mappings: [{ sourceId: 'api-workbook', sheet: 'Endpoints', headerRow: 1, methodColumn: 0, pathColumn: 1, included: true }], reviewed: true
  })
  await page.screenshot({ path: `${output}/api-workspace-desktop.png` })
  assert.equal(await apiPanel.evaluate((element) => element.scrollWidth <= element.clientWidth), true)
  await page.setViewportSize({ width: 390, height: 780 })
  await expect(apiPanel.getByRole('button', { name: 'Projects', exact: true })).toBeVisible()
  const apiBounds = await apiPanel.boundingBox()
  assert.ok(apiBounds.x >= 0 && apiBounds.x + apiBounds.width <= 390)
  assert.equal(await apiPanel.evaluate((element) => element.scrollWidth <= element.clientWidth), true)
  await page.screenshot({ path: `${output}/api-workspace-mobile.png` })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.locator('#inspector-tab-ui').click()
  await expect(page.locator('#inspector-ui #select-project')).toBeVisible()
  await expect(page.locator('#inspector-ui #open-editor')).toBeVisible()
  await page.locator('#inspector-tab-ui').press('ArrowRight')
  await expect(apiPanel).toBeVisible()
  await apiPanel.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(apiOpen).toBeDisabled()
  await page.locator('#close-project').click()
  await expect(page.locator('#home')).toBeVisible()
  const modal = page.locator('#import-modal')
  const submit = page.locator('#import-button')
  const checkbox = (id) => page.locator(`#import-page-list input[value="${id}"]`)
  const credentials = async () => {
    await page.locator('#file-url').fill('https://www.figma.com/design/FileKey')
    await page.locator('#token').fill('fixture-only')
  }
  const listPages = async () => {
    await credentials()
    await submit.click()
    await expect(page.locator('#import-page-picker')).toBeVisible()
  }

  await page.locator('#open-import').click()
  await listPages()
  await expect(page.locator('#import-page-list input')).toHaveCount(28)
  await expect(submit).toBeDisabled()
  assert.equal(await page.evaluate(() => window.fixture.imports.length), 0)
  await page.locator('#select-all-import-pages').check()
  await expect(page.locator('#import-page-count')).toHaveText('28 selected')
  await page.locator('#select-all-import-pages').uncheck()
  await expect(submit).toBeDisabled()
  await checkbox('B').check()
  await expect(page.locator('#import-page-count')).toHaveText('1 selected')
  await page.screenshot({ path: `${output}/picker-desktop.png` })
  await page.setViewportSize({ width: 390, height: 780 })
  await page.screenshot({ path: `${output}/picker-mobile.png` })
  assert.equal(await page.locator('#import-form').evaluate((element) => element.scrollWidth <= element.clientWidth), true)
  const bounds = await page.locator('#import-form').boundingBox()
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.y >= 0 && bounds.y + bounds.height <= 780)
  await page.setViewportSize({ width: 1280, height: 900 })
  await submit.click()
  await expect(modal).toBeHidden()
  await expect(page.locator('#page-select option')).toHaveCount(1)
  await expect(page.locator('#page-select')).toHaveValue('B')
  assert.deepEqual(await page.evaluate(() => window.fixture.imports[0].selectedPageIds), ['B'])
  assert.deepEqual(await page.evaluate(() => window.fixture.imageStarts[0]), { jobId: 'job-1', editorVisible: true, page: 'B' })
  assert.deepEqual(await page.evaluate(() => window.fixture.savedEdits), [])
  await expect(page.locator('#image-status')).toHaveText('Loading node details and page images...')
  await expect(page.locator('#layers [data-node-id="B-frame"]')).toBeVisible()
  await expect(page.locator('#layers [data-node-id="B-text"]')).toHaveCount(0)
  await page.locator('.page-ai').click()
  await expect(page.locator('#agent-status')).toContainText('Node details are still loading.')
  await page.locator('#agent-form').evaluate((form) => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  await expect(page.locator('#agent-status')).toContainText('before AI annotation.')
  await page.locator('#agent-cancel').click()
  await page.evaluate(() => window.fixture.image('job-1', 'B'))
  await expect(page.locator('#world img')).toHaveCount(1)
  await expect.poll(() => page.locator('#world img').evaluate((image) => image.complete && image.naturalWidth > 0)).toBe(true)
  await page.screenshot({ path: `${output}/inventory-early-image.png` })
  await page.locator('#layers [data-node-id="B-frame"]').click()
  await page.locator('#close-project').click()
  await expect(page.locator('#home')).toBeVisible()
  await page.locator('.recent-card').click()
  await expect(page.locator('#resume-credentials')).toBeVisible()
  await expect(page.locator('#image-status')).toContainText('Figma token is required')
  assert.deepEqual(await page.evaluate(() => window.fixture.imageStarts[1]), { jobId: 'reopened-job', editorVisible: true, page: 'B' })
  await expect(page.locator('#world img')).toHaveCount(1)
  await page.screenshot({ path: `${output}/resume-token-desktop.png` })
  await page.setViewportSize({ width: 390, height: 780 })
  assert.equal(await page.locator('#resume-credentials').evaluate((element) => element.scrollWidth <= element.clientWidth), true)
  await page.screenshot({ path: `${output}/resume-token-mobile.png` })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.locator('#resume-token').fill('bad-fixture')
  await page.locator('#continue-loading').click()
  await expect(page.locator('#image-status')).toHaveText('Figma rejected this token.')
  await expect(page.locator('#resume-credentials')).toBeVisible()
  await page.locator('#resume-token').fill('resume-fixture')
  await page.locator('#continue-loading').click()
  await expect(page.locator('#resume-credentials')).toBeHidden()
  assert.deepEqual(await page.evaluate(() => window.fixture.resumeCalls), [
    { jobId: 'reopened-job', token: 'bad-fixture' }, { jobId: 'reopened-job', token: 'resume-fixture' }
  ])
  await page.evaluate(() => window.fixture.complete('reopened-job'))
  await expect(page.locator('#import-activity')).toBeHidden()
  await page.locator('#layers [data-node-id="B-frame"] .chevron').click()
  await expect(page.locator('#layers [data-node-id="B-text"]')).toBeVisible()
  await expect(page.locator('#world img')).toHaveCount(1)
  assert.deepEqual(await page.evaluate(() => window.fixture.savedEdits), [])

  await page.locator('#import-more-pages').click()
  await listPages()
  await expect(checkbox('B')).not.toBeChecked()
  await expect(checkbox('B')).toBeEnabled()
  await checkbox('A').check()
  await submit.click()
  await expect(modal).toBeHidden()
  await expect(page.locator('#page-select option')).toHaveCount(2)
  await expect(page.locator('#page-select')).toHaveValue('A')
  assert.deepEqual(await page.evaluate(() => window.fixture.imports[1].selectedPageIds), ['A'])
  assert.equal(await page.locator('#page-select option[value="C"]').count(), 0)
  await page.evaluate(() => window.fixture.complete('job-2'))
  await expect(page.locator('#import-activity')).toBeHidden()
  await page.screenshot({ path: `${output}/imported-desktop.png` })

  const cancelledBeforeListing = await page.evaluate(() => window.fixture.cancelledImports)
  await page.locator('#import-more-pages').click()
  await credentials()
  await page.evaluate(() => { window.fixture.holdListing = true })
  await submit.click()
  await expect(page.locator('#import-status')).toHaveText('Loading page list...')
  await page.locator('#cancel-import').click()
  await expect(modal).toBeHidden()
  assert.equal(await page.evaluate(() => window.fixture.cancelledImports), cancelledBeforeListing)
  await page.evaluate(() => { window.fixture.holdListing = false; window.fixture.releaseListing() })
  await expect(modal).toBeHidden()
  await expect(page.locator('#page-select option')).toHaveCount(2)

  await page.locator('#import-more-pages').click()
  await credentials()
  await page.evaluate(() => { window.fixture.failure = { ok: false, error: 'rate-limit', message: 'Fixture rate limit. Retry.' } })
  await submit.click()
  await expect(page.locator('#import-status')).toHaveText('Fixture rate limit. Retry.')
  await expect(submit).toBeEnabled()
  await submit.click()
  await expect(page.locator('#import-page-picker')).toBeVisible()
  await page.locator('#import-back').click()
  await expect(page.locator('#import-credentials')).toBeVisible()
  await page.evaluate(() => { window.fixture.empty = true })
  await submit.click()
  await expect(page.locator('#import-status')).toHaveText('This file has no pages.')
  await expect(submit).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(modal).toBeHidden()
  await expect(page.locator('#import-more-pages')).toBeFocused()

  await page.evaluate(() => { window.fixture.empty = false; window.fixture.holdImport = true })
  await page.locator('#import-more-pages').click()
  await listPages()
  await checkbox('C').check()
  await submit.click()
  await expect(page.locator('#import-status')).toHaveText('Loading structure for selected page...')
  await page.locator('#cancel-import').click()
  await expect(modal).toBeHidden()
  await expect(page.locator('#token')).toHaveValue('')
  await expect(page.locator('#page-select option')).toHaveCount(2)

  await page.locator('#close-project').click()
  await expect(page.locator('#home')).toBeVisible()
  await page.locator('.recent-card').click()
  await expect(page.locator('#page-select option')).toHaveCount(2)
  await page.evaluate(() => {
    window.fixture.holdImport = false
    window.fixture.pages = window.fixture.pages.filter((item) => window.fixture.imported.includes(item.id))
  })
  await page.locator('#import-more-pages').click()
  await listPages()
  await expect(page.locator('#import-page-list input')).toHaveCount(2)
  await expect(page.locator('#import-page-list input:disabled')).toHaveCount(0)
  await expect(page.locator('#import-page-list small')).toHaveText(['Cached', 'Cached'])
  await expect(page.locator('#import-page-count')).toHaveText('0 selected')
  await expect(submit).toBeDisabled()
  await checkbox('B').check()
  await expect(submit).toBeEnabled()
  await expect(page.locator('#import-page-count')).toHaveText('1 selected')
  await page.screenshot({ path: `${output}/picker-cached-desktop.png` })
  await page.setViewportSize({ width: 390, height: 780 })
  await page.screenshot({ path: `${output}/picker-cached-mobile.png` })
  await page.locator('#select-all-import-pages').check()
  await expect(page.locator('#import-page-count')).toHaveText('2 selected')
  await page.locator('#select-all-import-pages').uncheck()
  await expect(submit).toBeDisabled()
  await checkbox('B').check()
  await submit.click()
  await expect(modal).toBeHidden()
  await expect(page.locator('#page-select')).toHaveValue('B')
  assert.deepEqual(await page.evaluate(() => window.fixture.imports.at(-1).selectedPageIds), ['B'])
  await page.addInitScript(() => {
    window.acquireVsCodeApi = () => ({ getState: () => ({}), setState() {}, postMessage: (message) => { window.fixture.planMessages = [...(window.fixture.planMessages || []), message] } })
  })
  await page.goto(`http://127.0.0.1:${server.address().port}/api-plan-smoke.html`)
  await expect(page.locator('.header')).toContainText('Research 4/12')
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeEnabled()
  for (const width of [280, 390, 600]) {
    await page.setViewportSize({ width, height: 780 })
    assert.equal(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth), true)
    await page.screenshot({ path: `${output}/api-plan-recovery-${width}.png` })
  }
  await page.locator('.sources > summary').click()
  await page.getByRole('button', { name: 'Open API context parts', exact: true }).click()
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  assert.equal(await page.evaluate(() => window.fixture.planMessages.some((message) => message.command === 'open-doc' && message.file === 'docs/api-context/INDEX.md')), true)
  assert.equal(await page.evaluate(() => window.fixture.planMessages.some((message) => message.command === 'continue-pass')), true)
  await page.goto(`http://127.0.0.1:${server.address().port}/api-plan-questions-smoke.html`)
  await expect(page.getByRole('heading', { name: 'What persistence/database is required?', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Skip', exact: true })).toBeEnabled()
  for (const width of [280, 390, 600]) {
    await page.setViewportSize({ width, height: 780 })
    assert.equal(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth), true)
    await page.screenshot({ path: `${output}/api-plan-skip-${width}.png` })
  }
  await page.getByRole('button', { name: 'Skip', exact: true }).click()
  assert.equal(await page.evaluate(() => window.fixture.planMessages.some((message) => message.command === 'answer' && message.question === 'database' && message.notDecided === true)), true)
  assert.deepEqual(errors, [])
  console.log(`Import UI smoke passed: standalone API mapping, visible API questions and Skip, checkpoint recovery panel, bounded Continue, source links, shallow inventory, early image, reopen in place, token validation and resume, selected-only/additive, stale discovery, cancellation, retry, all-cached reimport, desktop/mobile. Screenshots: ${output}`)
} finally {
  await browser?.close()
  await new Promise((done) => server.close(done))
}