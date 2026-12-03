import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile, mkdir } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'

const root = resolve(fileURLToPath(new URL('../', import.meta.url)))
const output = resolve(process.env.ANNOTATION_SMOKE_OUTPUT || '/tmp/figma-to-code-annotation-smoke')
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' }
const server = createServer(async (request, response) => {
  try {
    const path = resolve(root, `.${decodeURIComponent(new URL(request.url, 'http://localhost').pathname)}`)
    if (!path.startsWith(`${root}${sep}`)) { response.writeHead(403); response.end(); return }
    const body = await readFile(path)
    response.writeHead(200, { 'Content-Type': mime[extname(path)] || 'application/octet-stream' })
    response.end(body)
  } catch { response.writeHead(404); response.end() }
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const browser = await chromium.launch()
try {
  await mkdir(output, { recursive: true })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/renderer/app.js', (route) => route.fulfill({ contentType: 'text/javascript', body: '' }))
  await page.goto(`http://127.0.0.1:${server.address().port}/dist/renderer/index.html`)
  await page.evaluate(async () => {
    const { mountAnnotations } = await import('./annotations.js')
    const { emptyProject, addManualOperation, addScreen } = await import('../shared/annotation/project.js')
    const { loadProject } = await import('../shared/annotation/parse.js')
    const { compileProjectSpec } = await import('../shared/generation/spec.js')
    window.api = { projectFolder: async () => ({ projectDir: '' }) }
    const node = (id, type, parentId, childIds = []) => ({ id, name: id, type, parentId, childIds, visible: true, bounds: { x: 0, y: 0, width: 400, height: 700 }, renderBounds: null, imageUrl: null, imageRef: null, text: type === 'TEXT' ? 'Sign in' : null, fontSize: 16, fontWeight: 400, fill: '#ffffff', cornerRadius: 0, opacity: 1 })
    const file = { fileKey: 'browser-fixture', version: '1', name: 'Login', warnings: [], pages: [{ id: 'page', name: 'Design', childIds: ['section'] }], nodes: {
      section: node('section', 'SECTION', 'page', ['root', 'dialog']), root: node('root', 'FRAME', 'section', ['label', 'button']),
      label: node('label', 'TEXT', 'root'), button: node('button', 'FRAME', 'root'), dialog: node('dialog', 'FRAME', 'section')
    } }
    const created = addScreen(addManualOperation(emptyProject(file.fileKey)), 'Login')
    created.screen.route = '/login'
    created.screen.frames = [{ nodeId: 'root', role: 'default', featureName: 'default' }]
    created.screen.state.ui = [{ id: 'open', name: 'open', type: 'boolean', initial: 'false' }]
    created.screen.queries = [{ id: 'query', name: 'Load', operationId: created.project.operations[0].id, trigger: 'enter', requestMap: [], cache: 'reusable' }]
    created.screen.actions = [{ id: 'chain', name: 'Open', steps: [{ type: 'setState', target: 'ui.open', value: 'true' }, { type: 'setState', target: 'ui.open', value: 'false' }], onSuccess: [], onFailure: [] }]
    created.project.bindings = [{ id: 'button-binding', nodeId: 'button', screenId: created.screen.id, role: 'button', actionId: 'chain', event: 'click', selectedRuleIds: [], ruleOverrides: [] }]
    const ids = {
      apiList: 'api-list', detachedList: 'detached-list', addApi: 'add-api', designPane: 'design-pane', stylesPane: 'styles-pane', styleList: 'style-list', behaviorBlock: 'behavior-block', behaviorForm: 'behavior-form', apiPane: 'api-pane', apiEmpty: 'api-empty', ruleList: 'rule-list', addRule: 'add-rule', rulePane: 'rule-pane', ruleEmpty: 'rule-empty', documentList: 'document-list', addDocument: 'add-document', importDocument: 'import-document', documentPane: 'document-pane', documentEmpty: 'document-empty', annotationEmpty: 'annotation-empty', agentLayer: 'agent-layer', openEditor: 'open-editor', selectProject: 'select-project', projectFolder: 'project-folder'
    }
    let revision = 0
    window.saveFailures = []
    window.failNextSave = false
    window.saved = null
    window.annotations = mountAnnotations(Object.fromEntries(Object.entries(ids).map(([key, id]) => [key, document.getElementById(id)])), {
      file: () => file, knownIds: () => new Set(Object.keys(file.nodes)), edits: () => null,
      saveSpec: async (project) => {
        await Promise.resolve()
        if (window.failNextSave) { window.failNextSave = false; return { ok: false, message: 'Fixture save failed' } }
        if (project.revision !== revision) { window.saveFailures.push([project.revision, revision]); return { ok: false, message: 'Stale fixture revision' } }
        window.saved = JSON.parse(JSON.stringify({ ...project, revision: revision + 1 }))
        return { ok: true, revision: ++revision }
      },
      exportNode: async () => ({ ok: false, message: 'Not part of this fixture' }), setStatus: (message) => { document.getElementById('status').textContent = message }, onChange: () => {}, openAgentAnnotation: () => {}, onSelectNode: (id) => window.annotations.focusNode(id),
      prepareGeneration: async (action, selectedRootIds) => { window.generationSelection = { action, selectedRootIds } }
    })
    window.reloadAnnotations = () => { window.annotations.setSpec(loadProject(window.saved, file.fileKey).project); window.annotations.focusNode('label') }
    window.compileAnnotations = () => compileProjectSpec({ project: window.annotations.project(), design: file })
    window.annotations.setSpec(created.project)
    window.annotations.focusNode('label')
    document.getElementById('home').hidden = true
    document.querySelector('.workspace').hidden = false
    document.getElementById('inspector-design').hidden = true
    document.getElementById('inspector-annotation').hidden = false
  })
  const editor = page.locator('[data-annotation-entries="label"]')
  for (const category of ['Swagger', 'Interaction', 'Permission', 'Accessibility', 'Content', 'State', 'API', 'Form', 'Asset', 'Notes']) {
    await editor.getByRole('combobox', { name: 'Annotation category' }).selectOption(category)
    await editor.getByRole('button', { name: 'Add annotation', exact: true }).click()
  }
  await expect(editor.locator('[data-annotation-id]')).toHaveCount(10)
  const notes = editor.locator('.annotation-entry').filter({ has: page.locator('summary', { hasText: /^Notes$/ }) })
  await notes.getByLabel('Notes', { exact: true }).fill('<script>alert("untrusted")</script> retained draft')
  await notes.getByLabel('Notes', { exact: true }).blur()
  await notes.getByRole('button', { name: 'Duplicate', exact: true }).click()
  await expect(editor.locator('[data-annotation-id]')).toHaveCount(11)
  await notes.first().getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(editor.locator('[data-annotation-id]')).toHaveCount(10)
  assert.equal(await page.evaluate(() => window.annotations.project().annotations.find((entry) => entry.category === 'Notes').data.content), '<script>alert("untrusted")</script> retained draft')
  const beforeUndo = await page.evaluate(() => window.annotations.project().revision)
  await page.getByRole('button', { name: 'Undo annotation change', exact: true }).click()
  await expect(editor.locator('[data-annotation-id]')).toHaveCount(11)
  await page.getByRole('button', { name: 'Redo annotation change', exact: true }).click()
  await expect(editor.locator('[data-annotation-id]')).toHaveCount(10)
  assert.ok(await page.evaluate(() => window.annotations.project().revision) > beforeUndo)
  await page.evaluate(() => { window.failNextSave = true })
  const currentNotes = notes.first().getByLabel('Notes', { exact: true })
  await currentNotes.fill('Recoverable note')
  await currentNotes.blur()
  await page.getByRole('button', { name: 'Retry save', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Retry save', exact: true })).toBeHidden()
  assert.equal(await page.evaluate(() => window.saved.annotations.find((entry) => entry.category === 'Notes').data.content), 'Recoverable note')
  const asset = editor.locator('.annotation-entry').filter({ has: page.locator('summary', { hasText: /^Asset$/ }) })
  await asset.getByLabel('Focal X', { exact: true }).fill('0.25')
  await asset.getByLabel('Focal X', { exact: true }).blur()
  await expect(asset.getByRole('status')).toContainText('Draft retained')
  await page.evaluate(() => { window.annotations.focusNode('button'); window.annotations.focusNode('label') })
  await expect(asset.getByLabel('Focal X', { exact: true })).toHaveValue('0.25')
  await asset.getByLabel('Focal Y', { exact: true }).fill('0.75')
  await asset.getByLabel('Focal Y', { exact: true }).blur()
  await expect(asset.getByRole('status')).not.toContainText('Draft retained')
  assert.deepEqual(await page.evaluate(() => window.annotations.project().annotations.find((entry) => entry.category === 'Asset').data.focalPoint), { x: 0.25, y: 0.75 })
  await page.evaluate(() => window.reloadAnnotations())
  await expect(editor.locator('[data-annotation-id]')).toHaveCount(10)
  await page.evaluate(() => window.annotations.focusNode('button'))
  const buttonEditor = page.locator('[data-layer-node="button"]')
  await buttonEditor.locator('[name="add-piece"]').selectOption('custom')
  await buttonEditor.getByRole('textbox').fill('Keep my complete action')
  await buttonEditor.getByRole('textbox').blur()
  assert.equal(await page.evaluate(() => window.annotations.project().screens[0].actions[0].steps.length), 2)
  assert.equal(await page.evaluate(() => window.annotations.project().bindings.find((binding) => binding.nodeId === 'button').role), 'button')
  await page.getByRole('button', { name: 'Screens', exact: true }).click()
  await page.locator('[data-action="select-screen"]').click()
  await page.getByRole('button', { name: 'Assign frame', exact: true }).click()
  assert.deepEqual(await page.evaluate(() => window.annotations.project().screens[0].frames.map((frame) => frame.nodeId)), ['root', 'dialog'], 'Assignment must retain the existing owner and use the selected candidate')
  const dialog = page.locator('[data-frame-edit="dialog"]')
  await dialog.getByLabel('Role', { exact: true }).selectOption('modal')
  await dialog.getByLabel('Render', { exact: true }).selectOption('modal')
  await dialog.getByLabel('Parent feature', { exact: true }).selectOption('default')
  const query = page.locator('[data-query-edit="query"]')
  await query.getByLabel('Cache', { exact: true }).selectOption('always')
  await query.getByLabel('Loading feature', { exact: true }).selectOption('dialog')
  const grouped = await page.evaluate(() => window.annotations.project().screens[0])
  assert.equal(grouped.frames[1].renderMode, 'modal')
  assert.equal(grouped.frames[1].parentFeature, 'default')
  assert.equal(grouped.queries[0].cache, 'always')
  assert.equal(grouped.queries[0].loadingFeature, 'dialog')
  const chain = page.locator('[data-action-edit="chain"]')
  await chain.locator('summary').click()
  await chain.getByRole('button', { name: 'Add on success step', exact: true }).click()
  await chain.locator('[data-action-branch="onSuccess"]').getByLabel('Feature', { exact: true }).selectOption('dialog')
  await chain.getByLabel('Precondition', { exact: true }).fill('ui.open')
  await chain.getByLabel('Precondition', { exact: true }).blur()
  assert.deepEqual(await page.evaluate(() => window.annotations.project().screens[0].actions[0].onSuccess), [{ type: 'feature', featureName: 'dialog' }])
  assert.equal(await page.evaluate(() => window.annotations.project().screens[0].actions[0].precondition), 'ui.open')
  await dialog.getByLabel('Feature', { exact: true }).fill('details-overlay')
  await dialog.getByLabel('Feature', { exact: true }).blur()
  assert.equal(await page.evaluate(() => window.annotations.project().screens[0].queries[0].loadingFeature), 'details-overlay')
  assert.deepEqual(await page.evaluate(() => window.annotations.project().screens[0].actions[0].onSuccess), [{ type: 'feature', featureName: 'details-overlay' }])
  await page.getByRole('button', { name: 'Remove frame', exact: true }).nth(1).click()
  await expect(page.locator('#status')).toContainText('referenced')
  await page.locator('#inspector').screenshot({ path: resolve(output, 'screens-1280.png') })
  await page.setViewportSize({ width: 900, height: 780 })
  await page.locator('#inspector').screenshot({ path: resolve(output, 'screens-900.png') })
  assert.equal(await page.locator('#behavior-form').evaluate((form) => form.scrollWidth > form.clientWidth + 1), false, 'Inspector content must not overflow horizontally')
  await page.evaluate(() => window.annotations.focusNode('label'))
  await page.locator('#inspector').screenshot({ path: resolve(output, 'categories-900.png') })
  assert.equal(await page.locator('#behavior-form').evaluate((form) => form.scrollWidth > form.clientWidth + 1), false, 'Category content must not overflow horizontally')
  await page.getByRole('button', { name: 'Handoff', exact: true }).click()
  await page.getByRole('button', { name: 'Export handoff', exact: true }).click()
  await expect(page.locator('#status')).toContainText('Handoff is blocked')
  const downloadEvent = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export annotations', exact: true }).click()
  const download = await downloadEvent
  const packagePath = resolve(output, 'annotations.json')
  await download.saveAs(packagePath)
  const exported = JSON.parse(await readFile(packagePath, 'utf8'))
  assert.equal(exported.kind, 'figma-to-code.annotations')
  const beforeImport = exported.project.annotations.length
  exported.project.annotations.push({ id: 'imported-note', nodeId: 'label', screenId: exported.project.screens[0].id, category: 'Notes', data: { content: 'Imported with explicit preview' }, customFields: [], source: 'manual', expanded: true })
  exported.project.revision = 999
  const chooserEvent = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Import annotations', exact: true }).click()
  const chooser = await chooserEvent
  await chooser.setFiles({ name: 'annotations.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(exported)) })
  await expect(page.getByRole('button', { name: 'Apply replacement', exact: true })).toBeVisible()
  assert.equal(await page.evaluate(() => window.annotations.project().annotations.length), beforeImport)
  await page.getByRole('button', { name: 'Apply replacement', exact: true }).click()
  assert.equal(await page.evaluate(() => window.annotations.project().annotations.length), beforeImport + 1)
  assert.notEqual(await page.evaluate(() => window.annotations.project().revision), 999)
  await page.getByRole('button', { name: 'Undo annotation change', exact: true }).click()
  assert.equal(await page.evaluate(() => window.annotations.project().annotations.length), beforeImport)
  await page.locator('#inspector').screenshot({ path: resolve(output, 'handoff-900.png') })
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Add role', exact: true }).click()
  await page.getByLabel('Role name', { exact: true }).fill('Admin')
  await page.getByLabel('Role name', { exact: true }).blur()
  await page.getByLabel('Exact runtime claim', { exact: true }).fill('App.Admin')
  await page.getByLabel('Exact runtime claim', { exact: true }).blur()
  await page.getByRole('button', { name: 'Add store', exact: true }).click()
  await page.getByLabel('Store name', { exact: true }).fill('Session')
  await page.getByLabel('Store name', { exact: true }).blur()
  await page.getByRole('button', { name: 'Add store fields', exact: true }).click()
  await page.getByLabel('Store fields name 1', { exact: true }).fill('roles')
  await page.getByLabel('Store fields name 1', { exact: true }).blur()
  await page.getByLabel('Store fields type 1', { exact: true }).fill('string[]')
  await page.getByLabel('Store fields type 1', { exact: true }).blur()
  await page.getByRole('button', { name: 'Add gate', exact: true }).click()
  const storeId = await page.evaluate(() => window.annotations.project().stores[0].id)
  const roleId = await page.evaluate(() => window.annotations.project().roles[0].id)
  await page.getByLabel('Role store', { exact: true }).selectOption(storeId)
  await page.getByLabel('Role field', { exact: true }).selectOption('roles')
  await page.getByLabel('Required roles', { exact: true }).selectOption(roleId)
  await page.getByRole('button', { name: 'Delete role', exact: true }).click()
  await expect(page.locator('[data-role-id]')).toContainText('This role is referenced')
  await page.locator('#inspector').screenshot({ path: resolve(output, 'settings-900.png') })
  assert.equal(await page.locator('#behavior-form').evaluate((form) => form.scrollWidth > form.clientWidth + 1), false, 'Settings must fit the inspector')
  await page.evaluate(() => window.annotations.focusNode('label'))
  const card = (category) => editor.locator('.annotation-entry').filter({ has: page.locator('summary', { hasText: new RegExp(`^${category}$`) }) })
  const operationId = await page.evaluate(() => window.annotations.project().operations[0].id)
  await card('Swagger').getByLabel('Operation', { exact: true }).selectOption(operationId)
  await card('Swagger').getByLabel('Query', { exact: true }).selectOption('query')
  await card('Interaction').getByLabel('Action', { exact: true }).selectOption('chain')
  await card('Permission').getByLabel('Required roles', { exact: true }).selectOption(roleId)
  const gateId = await page.evaluate(() => window.annotations.project().permissionGates[0].id)
  await card('Permission').getByLabel('Gate', { exact: true }).selectOption(gateId)
  await card('Accessibility').getByLabel('Accessible name', { exact: true }).fill('Sign in')
  await card('Accessibility').getByLabel('Accessible name', { exact: true }).blur()
  for (const [category, label] of [['Content', 'Content'], ['State', 'Description'], ['API', 'Data description'], ['Form', 'Form ID']]) {
    await card(category).getByLabel(label, { exact: true }).fill(category === 'Form' ? 'login-form' : 'Fixture content')
    await card(category).getByLabel(label, { exact: true }).blur()
  }
  const compiled = await page.evaluate(() => window.compileAnnotations())
  assert.equal(compiled.screens.length, 1)
  assert.equal(compiled.screens[0].annotations.length, 10)
  assert.equal(compiled.screens[0].permissions.gates[0].id, gateId)
  assert.equal(compiled.screens[0].permissions.roles[0].idmClaim, 'App.Admin')
  assert.deepEqual(compiled.screens[0].permissions.source, { storeId, field: 'roles' })
  await page.getByRole('button', { name: 'Handoff', exact: true }).click()
  await expect(page.locator('#behavior-form')).toContainText('1 / 1 groups ready')
  const handoffDownloadEvent = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export handoff', exact: true }).click()
  const handoffDownload = await handoffDownloadEvent
  const handoffPath = resolve(output, 'handoff.json')
  await handoffDownload.saveAs(handoffPath)
  const handoff = JSON.parse(await readFile(handoffPath, 'utf8'))
  assert.equal(handoff.verification.compilation, 'ready')
  assert.equal(handoff.verification.visual, 'unverified')
  assert.equal(handoff.generationSpec.screens[0].annotations.length, 10)
  await page.evaluate(() => window.annotations.focusNode('label'))
  await page.getByRole('button', { name: 'Components', exact: true }).click()
  await page.getByRole('button', { name: 'Add component', exact: true }).click()
  await page.getByLabel('Component name', { exact: true }).fill('Label')
  await page.getByLabel('Component name', { exact: true }).blur()
  await page.getByLabel('Code component name', { exact: true }).fill('Label')
  await page.getByLabel('Code component name', { exact: true }).blur()
  await page.getByRole('button', { name: 'Add prop', exact: true }).click()
  await page.getByLabel('Prop name', { exact: true }).fill('disabled')
  await page.getByLabel('Prop name', { exact: true }).blur()
  await page.getByLabel('Prop type', { exact: true }).selectOption('boolean')
  await page.getByLabel('Required prop', { exact: true }).check()
  await page.getByLabel('Code default JSON', { exact: true }).fill('false')
  await page.getByLabel('Code default JSON', { exact: true }).blur()
  const componentId = await page.evaluate(() => window.annotations.project().components[0].id)
  await page.getByLabel('Instance contract', { exact: true }).selectOption(componentId)
  await page.getByRole('button', { name: 'Delete component', exact: true }).click()
  await expect(page.locator('[data-component-status]')).toContainText('This component is referenced')
  const componentSpec = await page.evaluate(() => window.compileAnnotations())
  assert.equal(componentSpec.screens[0].bindings.find((binding) => binding.component?.contract.id === componentId).component.props.disabled, false)
  await page.locator('#inspector').screenshot({ path: resolve(output, 'components-900.png') })
  assert.equal(await page.locator('#behavior-form').evaluate((form) => form.scrollWidth > form.clientWidth + 1), false, 'Components must fit the inspector')
  await page.getByRole('button', { name: 'Layer', exact: true }).click()
  await card('Notes').getByLabel('Notes', { exact: true }).fill('Component mapping retained')
  await card('Notes').getByLabel('Notes', { exact: true }).blur()
  assert.equal(await page.evaluate(() => window.annotations.project().bindings.find((binding) => binding.nodeId === 'label').componentId), componentId)
  assert.deepEqual(errors, [])
  assert.deepEqual(await page.evaluate(() => window.saveFailures), [])
  await page.evaluate(() => { window.api.projectFolder = async () => ({ projectDir: '/tmp/generation-fixture' }); document.getElementById('open-editor').click() })
  const selection = page.locator('dialog.generation-scope')
  await expect(selection).toBeVisible()
  await expect(selection.locator('input[value="root"]')).toBeChecked()
  await selection.getByRole('button', { name: 'Cancel', exact: true }).click()
  assert.equal(await page.evaluate(() => window.generationSelection), undefined)
  await page.evaluate(async () => {
    const { emptyProject } = await import('../shared/annotation/project.js')
    window.annotations.setSpec(emptyProject('browser-fixture'))
    document.getElementById('open-editor').click()
  })
  await expect(selection).toBeVisible()
  await expect(selection.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled()
  await selection.locator('input[value="root"]').check()
  await selection.screenshot({ path: resolve(output, 'generation-selection-desktop.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  const box = await selection.boundingBox()
  assert.ok(box && box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 844, 'Generation selection must fit a mobile viewport')
  await selection.screenshot({ path: resolve(output, 'generation-selection-mobile.png') })
  await selection.getByRole('button', { name: 'Continue', exact: true }).click()
  assert.deepEqual(await page.evaluate(() => window.generationSelection), { action: 'open', selectedRootIds: ['root'] })
  assert.deepEqual(await page.evaluate(() => window.annotations.project().screens), [])
  assert.deepEqual(errors, [])
  console.log(`Annotation UI smoke passed: ten authored categories -> compiled contract, component contracts/defaults/reference protection, role/gate Settings, permission matrix, safe notes, duplicate/delete, drafts/reload, undo/redo, save recovery/revisions, action chains, frame grouping, query states, reference protection, Handoff, native import/export and narrow layout. Screenshots: ${output}`)
} finally {
  await browser.close()
  await new Promise((done) => server.close(done))
}