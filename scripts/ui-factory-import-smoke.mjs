import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'

const root = resolve(fileURLToPath(new URL('../', import.meta.url)))
const fixture = resolve(root, '../ui-factory/annotator-output/customer-care-u08/customer-care-interaction-test.json')
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' }
const server = createServer(async (request, response) => {
  try {
    const path = resolve(root, `.${decodeURIComponent(new URL(request.url, 'http://localhost').pathname)}`)
    if (!path.startsWith(`${root}${sep}`)) { response.writeHead(403); response.end(); return }
    response.writeHead(200, { 'Content-Type': mime[extname(path)] || 'application/octet-stream' })
    response.end(await readFile(path))
  } catch { response.writeHead(404); response.end() }
})

await new Promise((done) => server.listen(0, '127.0.0.1', done))
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/renderer/app.js', (route) => route.fulfill({ contentType: 'text/javascript', body: '' }))
  await page.goto(`http://127.0.0.1:${server.address().port}/dist/renderer/index.html`)
  await page.evaluate(async () => {
    const { mountAnnotations } = await import('./annotations.js')
    const { emptyProject } = await import('../shared/annotation/project.js')
    const fileKey = 'cmw9ubhMUkqQoSRfkhHPsN'
    const file = { fileKey, version: '1', name: 'Customer Care', warnings: [], pages: [], nodes: {
      '3161:37178': { id: '3161:37178', name: 'HomeSearchDefault', parentId: null },
      'logout-button': { id: 'logout-button', name: '<IconButton>', parentId: '3161:37178' }
    } }
    const ids = {
      apiList: 'api-list', detachedList: 'detached-list', addApi: 'add-api', designPane: 'design-pane', stylesPane: 'styles-pane', styleList: 'style-list', behaviorBlock: 'behavior-block', behaviorForm: 'behavior-form', apiPane: 'api-pane', apiEmpty: 'api-empty', ruleList: 'rule-list', addRule: 'add-rule', rulePane: 'rule-pane', ruleEmpty: 'rule-empty', documentList: 'document-list', addDocument: 'add-document', importDocument: 'import-document', documentPane: 'document-pane', documentEmpty: 'document-empty', annotationEmpty: 'annotation-empty', agentLayer: 'agent-layer', openEditor: 'open-editor', selectProject: 'select-project', projectFolder: 'project-folder'
    }
    window.api = { projectFolder: async () => ({ projectDir: '' }), listAnnotationVersions: async () => [], listGenerationPlans: async () => [] }
    window.saved = null
    window.annotations = mountAnnotations(Object.fromEntries(Object.entries(ids).map(([key, id]) => [key, document.getElementById(id)])), {
      file: () => file,
      knownIds: () => new Set(Object.keys(file.nodes)),
      edits: () => null,
      saveSpec: async (project) => {
        window.saved = JSON.parse(JSON.stringify({ ...project, revision: project.revision + 1 }))
        return { ok: true, revision: project.revision + 1 }
      },
      exportNode: async () => ({ ok: false, message: 'Not part of this fixture' }),
      setStatus: (message) => { document.getElementById('status').textContent = message },
      onChange: () => {},
      openAgentAnnotation: () => {}
    })
    window.annotations.setSpec(emptyProject(fileKey))
    document.getElementById('home').hidden = true
    document.querySelector('.workspace').hidden = false
    document.getElementById('inspector-design').hidden = true
    document.getElementById('inspector-annotation').hidden = false
  })

  await page.getByRole('button', { name: 'Review', exact: true }).click()
  const input = page.locator('#annotation-package')
  const chooseImport = async () => {
    await page.getByRole('button', { name: 'Import annotations', exact: true }).click()
    await input.setInputFiles(fixture)
    await expect(page.getByText('Customer Care - TEST ONLY Mock Interactions', { exact: true })).toBeVisible()
    await expect(page.locator('[data-action="apply-ui-factory-import"]')).toBeEnabled()
  }

  await chooseImport()
  await expect(page.getByText('Unmapped sections / app chrome', { exact: true })).toBeVisible()
  await page.locator('details summary').filter({ hasText: 'Import warnings' }).click()
  await expect(page.getByText(/screen section record\(s\) were not imported/)).toBeVisible()
  await page.locator('[data-action="cancel-annotation-import"]').click()
  assert.equal(await page.evaluate(() => window.annotations.project().screens.length), 0)
  assert.equal(await page.evaluate(() => window.saved), null)

  await chooseImport()
  await page.locator('[data-action="apply-ui-factory-import"]').click()
  await expect.poll(() => page.evaluate(() => window.saved?.screens?.length ?? 0)).toBe(133)
  assert.equal(await page.evaluate(() => window.saved.operations.length), 14)
  assert.equal(await page.evaluate(() => window.saved.components.length), 61)
  assert.ok(await page.evaluate(() => window.saved.annotations.some((entry) => entry.nodeId === 'logout-button' && entry.category === 'Interaction')))
  assert.ok(await page.evaluate(() => window.annotations.annotatedIds().has('logout-button')))
  await expect(page.locator('#status')).toContainText('UI Factory merge saved')
  await page.evaluate(() => window.annotations.setSpec(window.saved))
  assert.ok(await page.evaluate(() => window.annotations.annotatedIds().has('logout-button')))
  assert.equal(await page.evaluate(() => window.annotations.project().screens.length), 133)
  assert.deepEqual(errors, [])
  console.log('UI Factory import preview, cancel, merge, and persistence smoke passed.')
} finally {
  await browser.close()
  await new Promise((done) => server.close(done))
}