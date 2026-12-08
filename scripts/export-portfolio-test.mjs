import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { emptyProject, emptyScreenState } from '../src/shared/annotation/project.ts'
import { portableAnnotations, importPortableAnnotations, stableAnnotationJson } from '../src/shared/annotation/portable.ts'
import { importUiFactoryBundle } from '../src/shared/annotation/ui-factory-import.ts'
import { projectDiagnostics } from '../src/shared/annotation/readiness.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const fileKey = 'PvryE8ovMPqhc9MIoeL6Ro'
const cache = process.argv[2] ?? path.join(os.homedir(), 'Library/Application Support/electron-project/figma-cache')
const design = JSON.parse(await readFile(path.join(cache, 'files', fileKey, 'design.json'), 'utf8'))
assert.equal(design.fileKey, fileKey)
for (const nodeId of ['216:14', '216:16', '216:18', '216:25', '216:29', '216:33']) assert.ok(design.nodes[nodeId], `Missing portfolio layer ${nodeId}`)

const project = emptyProject(fileKey)
project.roles = []
project.permissionGates = []
const screenId = 'portfolio'
const screen = {
  id: screenId, name: 'Portfolio', route: '/',
  frames: [{ nodeId: '216:14', role: 'default', featureName: 'portfolio', renderMode: 'page' }],
  state: emptyScreenState(), queries: [], actions: [], ruleOverrides: []
}
project.screens.push(screen)
const annotation = (nodeId, category, data, suffix = category.toLowerCase()) => {
  project.annotations.push({ id: `portfolio-${nodeId.replace(':', '-')}-${suffix}`, nodeId, screenId, category, data, customFields: [], source: 'manual', expanded: false })
}
const binding = (nodeId, role, extra = {}) => {
  const record = { id: `portfolio-binding-${nodeId.replace(':', '-')}`, nodeId, screenId, role, selectedRuleIds: [], ruleOverrides: [], ...extra }
  project.bindings.push(record)
  return record
}
const schema = (properties, required = []) => ({ type: 'object', properties, required })
const text = { type: 'string' }
const items = (properties) => schema({ items: { type: 'array', items: schema(properties) } })
const definitions = [
  ['getPortfolio', '/api/portfolio', schema({ name: text, intro: text, avatarUrl: text }), { name: 'Test Portfolio', intro: 'Synthetic portfolio content', avatarUrl: 'https://example.invalid/avatar.png' }],
  ['listCaseStudies', '/api/case-studies', items({ id: text, title: text, category: text, summary: text, imageUrl: text, href: text }), { items: ['Fintech', 'EdTech', 'Pharma'].map((category, index) => ({ id: `case-${index + 1}`, title: `Test ${category} project`, category, summary: 'Synthetic case study', imageUrl: `https://example.invalid/case-${index + 1}.png`, href: `https://example.invalid/case-${index + 1}` })) }],
  ['listTestimonials', '/api/testimonials', items({ id: text, clientName: text, quote: text, avatarUrl: text }), { items: Array.from({ length: 4 }, (_, index) => ({ id: `client-${index + 1}`, clientName: `Test Client ${index + 1}`, quote: 'Synthetic testimonial', avatarUrl: `https://example.invalid/client-${index + 1}.png` })) }],
  ['listRecentWork', '/api/works', items({ id: text, title: text, summary: text, imageUrl: text, href: text }), { items: Array.from({ length: 2 }, (_, index) => ({ id: `work-${index + 1}`, title: `Test Work ${index + 1}`, summary: 'Synthetic recent work', imageUrl: `https://example.invalid/work-${index + 1}.png`, href: `https://example.invalid/work-${index + 1}` })) }],
  ['submitContact', '/api/contact', schema({ id: text, status: { type: 'string', enumValues: ['received'] } }), { id: 'TEST-CONTACT-001', status: 'received' }]
]
for (const [operationId, endpoint, responseSchema, example] of definitions) {
  const contact = operationId === 'submitContact'
  project.operations.push({
    id: operationId, operationId, name: operationId, method: contact ? 'POST' : 'GET', path: endpoint,
    source: 'manual', summary: 'TEST ONLY: proposed mock contract, not an existing backend.', parameters: [],
    ...(contact ? { requestBody: schema({ email: { type: 'string', format: 'email' }, mobile: text, message: { type: 'string', minLength: 10, maxLength: 2000 } }, ['email', 'message']) } : {}),
    successResponses: [{ status: contact ? '201' : '200', schema: responseSchema }],
    errorResponses: (contact ? ['422', '429', '500'] : ['500']).map((status) => ({ status, schema: schema({ message: text }) })),
    examples: [{ name: 'TEST ONLY synthetic success', status: contact ? 201 : 200, responseBody: example, ...(contact ? { requestBody: { email: 'tester@example.com', mobile: '+15555550123', message: 'Please discuss this test project.' } } : {}) }],
    tags: ['portfolio', 'test-only'], availability: 'active'
  })
  if (!contact) screen.queries.push({ id: operationId, name: operationId, operationId, trigger: 'enter', requestMap: [], cache: 'reusable' })
}

const areas = [['216:14', 'Whole portfolio page; preserve the supplied design and section order.'], ['216:154', 'Header and profile content.'], ['216:110', 'Three case studies: Fintech, EdTech and Pharma.'], ['216:68', 'Four client testimonials.'], ['216:37', 'Two recent-work items.'], ['216:16', 'Contact form with email, optional mobile and message.'], ['216:243', 'Section navigation, not separate routes.'], ['216:256', 'Social links; real destinations must be supplied before release.']]
for (const [nodeId, description] of areas) annotation(nodeId, 'Content', { description })
for (const [nodeId, operationId] of [['216:154', 'getPortfolio'], ['216:110', 'listCaseStudies'], ['216:68', 'listTestimonials'], ['216:37', 'listRecentWork'], ['216:16', 'submitContact']]) {
  annotation(nodeId, 'API', { operationId, description: `TEST ONLY: ${operationId}. Use the catalog schema and synthetic examples; no live service is configured.` })
  annotation(nodeId, 'Swagger', { operationId, ...(operationId === 'submitContact' ? { actionId: 'submit-contact' } : { queryId: operationId }), mockData: JSON.stringify(project.operations.find((operation) => operation.id === operationId).examples[0].responseBody) })
}
for (const [nodeId, name, label] of [['216:33', 'email', 'Email'], ['216:25', 'mobile', 'Mobile'], ['216:29', 'message', 'Message']]) {
  screen.state.form.push({ id: `contact-${name}`, name, type: 'string' })
  binding(nodeId, 'input', { path: `form.${name}` })
  annotation(nodeId, 'Accessibility', { accessibleName: label, role: 'textbox' })
  annotation(nodeId, 'Notes', { content: `TEST ONLY form field: ${name}. ${name === 'mobile' ? 'Optional telephone input, not a password.' : name === 'message' ? 'Required multiline text, 10-2000 characters, not a password.' : 'Required email address.'}` })
}
screen.state.ui = [
  { id: 'contact-status', name: 'contactStatus', type: 'string', initial: 'idle' },
  { id: 'active-section', name: 'activeSection', type: 'string', initial: 'home' }
]
screen.actions.push({ id: 'submit-contact', name: 'Submit contact enquiry', precondition: 'Validate selected field rules; trim text; block duplicate requests while pending. TEST ONLY policy.', steps: [{ type: 'call', operationId: 'submitContact', requestMap: ['email', 'mobile', 'message'].map((name) => ({ from: `form.${name}`, to: `body.${name}` })) }], onSuccess: [{ type: 'setState', target: 'ui.contactStatus', value: 'success' }], onFailure: [{ type: 'setState', target: 'ui.contactStatus', value: 'error' }] })
binding('216:16', 'form')
binding('216:18', 'button', { actionId: 'submit-contact', event: 'click' })
annotation('216:18', 'Interaction', { trigger: 'click', actionId: 'submit-contact', navigationType: 'none', clarifyingNote: 'Submit validated contact data once. Remain on the page; pending, success and error are proposed inline states.' })
annotation('216:18', 'Accessibility', { accessibleName: 'Submit contact enquiry', role: 'button' })
annotation('216:16', 'Form', { formId: 'contact-form', submitActionId: 'submit-contact', fieldBindingIds: project.bindings.filter((entry) => entry.role === 'input').map((entry) => entry.id), validationMode: 'onSubmit' })
for (const stateType of ['idle', 'loading', 'success', 'error']) annotation('216:16', 'State', { stateType, operationId: 'submitContact', description: `TEST ONLY inline contact state: ${stateType}. ${stateType === 'loading' ? 'Disable submit and announce pending request; restore controls on completion.' : stateType === 'success' ? 'Announce that the enquiry was received.' : stateType === 'error' ? 'Retain entered values, announce failure and allow retry; show field errors for 422.' : 'Editable fields; no request pending.'}` }, `state-${stateType}`)
for (const [name, effect] of [['email', { kind: 'validation', required: true, format: 'email', message: 'Enter a valid email address.' }], ['message', { kind: 'validation', required: true, minLength: 10, maxLength: 2000, message: 'Enter a message between 10 and 2000 characters.' }]]) {
  const input = project.bindings.find((entry) => entry.path === `form.${name}`)
  const ruleId = `contact-${name}-validation`
  project.rules.push({ id: ruleId, title: `TEST ONLY ${name} validation`, description: 'Proposed test requirements, not inferred production policy.', category: 'validation', selector: { kind: 'binding', bindingId: input.id }, effect, severity: 'error', source: 'manual' })
  input.selectedRuleIds.push(ruleId)
}
for (const [nodeId, section] of [['216:244', 'home'], ['216:246', 'case-studies'], ['216:248', 'testimonials'], ['216:250', 'recent-work'], ['216:252', 'contact'], ['216:163', 'contact']]) {
  assert.ok(design.nodes[nodeId], `Missing navigation layer ${nodeId}`)
  const actionId = `section-${nodeId.replace(':', '-')}`
  screen.actions.push({ id: actionId, name: `Show ${section} section`, steps: [{ type: 'setState', target: 'ui.activeSection', value: section }], onSuccess: [], onFailure: [] })
  binding(nodeId, 'button', { actionId, event: 'click', note: `Scroll to #${section}; do not navigate away.` })
  annotation(nodeId, 'Interaction', { trigger: 'click', actionId, navigationType: 'none', clarifyingNote: `TEST ONLY section navigation: scroll to #${section} and update active-section state.` })
  annotation(nodeId, 'Accessibility', { accessibleName: `Go to ${section.replaceAll('-', ' ')}`, role: 'button' })
}
project.documents.push({ id: 'portfolio-test-contract', name: 'TEST ONLY portfolio behavior contract', text: 'Synthetic test fixture, not a production API export. API base URL: https://portfolio.example.invalid (reserved non-routable placeholder). Do not send live requests; intercept or mock all five operations. Preserve Figma visuals and local assets, not placeholder example.invalid image URLs. Contact validation and section-scroll behavior are proposed test requirements. Detail-page and social-link destinations remain unspecified. Inline response states are proposed behavior, not additional Figma frames. On GET failure show retry; empty lists show an inline empty state. Set contactStatus to loading for a pending POST and reset it on completion.' })
project.plan.assumptions = [{ id: 'portfolio-test-only', text: 'Mock APIs, validation thresholds, section scrolling and response states are test-only proposals. No production service or destination URL is verified.' }]

const fields = screen.state.form.map((field) => ({ name: field.name, label: field.name, type: field.name === 'email' ? 'email' : field.name === 'mobile' ? 'tel' : 'textarea', node_id: project.bindings.find((entry) => entry.path === `form.${field.name}`).nodeId }))
const bundle = {
  schema_version: '1.1',
  files: {
    'manifest.json': { schema_version: '1.1', project: { name: 'Personal Portfolio - TEST ONLY Mock Interactions' }, provenance: { figma_file_key: fileKey, figma_version: design.version }, artifacts: { screens: 'screens/index.json', shared_components: 'components/index.json', roles: 'roles.json', apis: 'apis.json', rules: 'rules.json', state: 'state.json', flows: 'flows.json', app_chrome: 'app-chrome.json' } },
    'screens/index.json': { screens: [{ id: screenId, path: 'portfolio.json' }] },
    'screens/portfolio.json': { id: screenId, name: 'Portfolio', display_name: 'Portfolio', component_name: 'Portfolio', type: 'canonical', render_mode: 'page', status: 'active', route: '/', figma: { node_id: '216:14', original_name: design.nodes['216:14'].name }, sections: areas.slice(1).map(([nodeId, description], index) => ({ name: design.nodes[nodeId].name, node_id: nodeId, render_order: index + 1, notes: description })), fields, interactions: [{ id: 'submit-contact', node_id: '216:18', element: 'Submit', label: 'Submit contact enquiry', trigger: 'click', notes: 'TEST ONLY: POST /api/contact. Native companion package preserves the structured call and validation; this importer retains this record as context only.' }], notes: project.documents[0].text },
    'components/index.json': { components: [] },
    'roles.json': { roles: [] },
    'app-chrome.json': [],
    'rules.json': [],
    'state.json': [],
    'flows.json': [],
    'apis.json': { base_url: 'https://portfolio.example.invalid', session_headers: [], endpoints: project.operations.map((operation) => ({ id: operation.id, screen_id: screenId, endpoint: operation.path, method: operation.method, trigger: operation.method === 'POST' ? 'Contact submit' : 'Screen enter', request: operation.requestBody ? 'TEST ONLY JSON body: email (required), mobile (optional), message (required, 10-2000 characters)' : '', response: [...operation.successResponses, ...operation.errorResponses].map((response) => `${response.status}: ${response.status.startsWith('2') ? 'Success' : 'Error'}`).join('; '), auth_required: false, status: 'active', notes: `operationId: ${operation.id}\nTEST ONLY mock contract. Native companion package carries the complete schemas, examples and executable action mappings.` })) }
  },
  export_report: { integrityIssues: [], notes: ['Hand-authored test fixture grounded in cached portfolio node IDs, not a live plugin export.', 'Import the native companion for structured submission, rules, queries and per-layer annotations.'] }
}

const portable = portableAnnotations(project)
assert.deepEqual(JSON.parse(JSON.stringify(importPortableAnnotations(portable, emptyProject(fileKey)).project)), JSON.parse(JSON.stringify(project)))
const parents = new Map(Object.values(design.nodes).map((node) => [node.id, node.parentId]))
assert.deepEqual(projectDiagnostics(project, new Set(Object.keys(design.nodes)), parents, design.nodes), [])
const importedBundle = importUiFactoryBundle(bundle, emptyProject(fileKey), design)
assert.equal(importedBundle.counts.unresolved, 0)
assert.equal(importedBundle.project.operations.length, 5)
assert.equal(importedBundle.project.bindings.filter((entry) => entry.role === 'input').length, 3)
assert.equal(importedBundle.project.annotations.filter((entry) => entry.category === 'API').length, 5)
for (const [name, value] of [['portfolio-annotations.json', portable], ['portfolio-interaction-test.json', bundle]]) await writeFile(path.join(root, 'docs/portfolio-test-preparation', name), stableAnnotationJson(value))
console.log(`Native: ${project.annotations.length} annotations, ${project.bindings.length} bindings, ${project.operations.length} APIs, ${screen.queries.length} queries, ${screen.actions.length} actions, ${project.rules.length} validation rules; no diagnostics.`)
console.log(`Reference-format import: ${importedBundle.project.annotations.length} annotations, 3 inputs, 5 APIs, no unresolved layers. Limitations: ${importedBundle.warnings.join(' ')}`)