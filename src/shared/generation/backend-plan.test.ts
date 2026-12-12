import assert from 'node:assert/strict'
import { it } from 'node:test'
import { createRequire } from 'node:module'
import { BACKEND_PROFILES } from './backend-profile.ts'
import { compileBackendPlan, apiFingerprint, type BackendPlan } from './backend-plan.ts'
import type { ApiContextInput } from './api-source.ts'
import { reviewShell } from './allow.ts'

const require = createRequire(import.meta.url)
const editorAllow = require('../../../editor-extension/allow.js') as { reviewShell: typeof reviewShell }

export const apiInput: ApiContextInput = { kind: 'api', schemaVersion: 1, target: '/api-project', framework: 'gin', reviewed: true, sources: [{ id: 'source', hash: 'hash', kind: 'word', name: 'API.docx', sheets: [], sections: [{ reference: 'Paragraph 1', text: 'GET /items returns items; invalid requests return 400.' }] }], mappings: [] }

export function apiCandidate(file = 'routes.go', test = 'routes_test.go', manifest = 'go.mod'): BackendPlan {
  return { overview: 'Implement items API.', specification: 'GET /items is public and has no persistence.', operations: [{ id: 'items', method: 'GET', path: '/items', description: 'List items', sourceId: 'source' }], tasks: [
    { id: 'foundation', title: 'Configure backend dependencies', file: manifest, testRationale: 'Dependency configuration is covered by final native checks.', goal: 'Configure the approved framework and test runner.', testCases: 'Native build and test commands are available.', dependsOn: [], operations: [], sources: ['source'] },
    { id: 'items', title: 'Implement and test items', file, test, goal: 'Register GET /items and implement its approved response and errors.', testCases: 'Success returns items; invalid input returns 400.', dependsOn: ['foundation'], operations: ['items'], sources: ['source'] }
  ] }
}

it('compiles native plans for all six frameworks without screens or UI checks', () => {
  for (const profile of BACKEND_PROFILES) {
    const file = profile.language === 'java' ? 'src/main/java/Api.java' : profile.language === 'python' ? 'app/api.py' : profile.language === 'go' ? 'routes.go' : 'src/api.ts'
    const test = profile.language === 'java' ? 'src/test/java/ApiTest.java' : profile.language === 'python' ? 'tests/test_api.py' : profile.language === 'go' ? 'routes_test.go' : 'src/api.test.ts'
    const result = compileBackendPlan({ ...apiInput, framework: profile.framework }, apiCandidate(file, test, profile.manifest))
    assert.equal(result.spec.screens.length, 0)
    assert.equal(result.graph.tasks.length, 2)
    assert.doesNotMatch(result.markdown, /measure screen|api-client/)
    for (const allow of [reviewShell, editorAllow.reviewShell]) {
      assert.equal(allow('model', profile.test.command, profile.test.args, result.config), null)
      assert.notEqual(allow('model', 'sh', ['-c', 'rm -rf .'], result.config), null)
      assert.notEqual(allow('model', 'npm', ['install', 'unapproved'], result.config), null)
      for (const command of result.config.setupCommands!) {
        assert.equal(allow('session', command.command, command.args, result.config), null)
        assert.notEqual(allow('model', command.command, command.args, result.config), null)
      }
    }
  }
})

it('rejects invalid ownership, future dependencies and missing native tests', () => {
  const plan = apiCandidate()
  plan.tasks[1]!.file = '../escape.go'
  assert.throws(() => compileBackendPlan(apiInput, plan), /Invalid/)
  const missing = apiCandidate()
  delete missing.tasks[1]!.test
  assert.throws(() => compileBackendPlan(apiInput, missing), /paired native test/)
  const future = apiCandidate()
  future.tasks[0]!.dependsOn = ['items']
  assert.throws(() => compileBackendPlan(apiInput, future), /earlier dependencies/)
  assert.notEqual(apiFingerprint(apiInput), apiFingerprint({ ...apiInput, framework: 'fastapi' }))
})

it('reports actionable API operation validation failures', () => {
  const rejectsOperation = (change: (operation: BackendPlan['operations'][number]) => void, message: RegExp) => {
    const plan = apiCandidate()
    change(plan.operations[0]!)
    assert.throws(() => compileBackendPlan(apiInput, plan), message)
  }
  rejectsOperation((operation) => { operation.id = 'bad id' }, /operation ID bad id is invalid/)
  rejectsOperation((operation) => { operation.method = 'get' }, /invalid method get/)
  rejectsOperation((operation) => { operation.path = 'items' }, /invalid path items/)
  rejectsOperation((operation) => { operation.path = '/not-imported' }, /not present in imported context or equivalent/)
  rejectsOperation((operation) => { operation.sourceId = 'unknown' }, /cites unknown source ID unknown/)
  const duplicateId = apiCandidate()
  duplicateId.operations.push({ ...duplicateId.operations[0]!, method: 'POST', path: '/items' })
  assert.throws(() => compileBackendPlan(apiInput, duplicateId), /operation ID items is duplicated/)
})

it('composes structured workbook endpoint paths and accepts equivalent named parameter syntax', () => {
  const input: ApiContextInput = {
    ...apiInput,
    sources: [{ ...apiInput.sources[0]!, kind: 'excel', sections: [], sheets: [{ name: 'api_endpoints', rows: [
      { number: 1, cells: ['endpoint_id', 'http_method', 'base_endpoint', 'path'] },
      { number: 2, cells: ['EP-001', 'GET', '/api/v1/documents', '/'] },
      { number: 3, cells: ['EP-002', 'GET', '/api/v1/documents', '/{docId}'] },
      { number: 4, cells: ['EP-003', 'GET', '/api/v1/documents', '/{docId}/pages/{page}'] }
    ] }], hash: 'workbook' }],
    mappings: [{ sourceId: 'source', sheet: 'api_endpoints', headerRow: 1, methodColumn: null, pathColumn: null, included: true }]
  }
  const plan = apiCandidate()
  plan.operations = [
    { id: 'listDocuments', method: 'GET', path: '/api/v1/documents', description: 'List documents', sourceId: 'source' },
    { id: 'getDocument', method: 'GET', path: '/api/v1/documents/:docId', description: 'Get document', sourceId: 'source' },
    { id: 'getDocumentPage', method: 'GET', path: '/api/v1/documents/:docId/pages/:page', description: 'Get page', sourceId: 'source' }
  ]
  plan.tasks[1]!.operations = plan.operations.map((operation) => operation.id)
  const result = compileBackendPlan(input, plan)
  assert.deepEqual(result.spec.operations.map((operation) => operation.path), plan.operations.map((operation) => operation.path))
  const wrongParameter = structuredClone(plan)
  wrongParameter.operations[1]!.path = '/api/v1/documents/:documentId'
  assert.throws(() => compileBackendPlan(input, wrongParameter), /not present in imported context or equivalent/)
  const inventedStaticPath = structuredClone(plan)
  inventedStaticPath.operations[1]!.path = '/api/v2/documents/:docId'
  assert.throws(() => compileBackendPlan(input, inventedStaticPath), /not present in imported context or equivalent/)
  const omitted = structuredClone(plan)
  omitted.operations.pop()
  omitted.tasks[1]!.operations.pop()
  assert.throws(() => compileBackendPlan(input, omitted), /omits imported endpoint GET \/api\/v1\/documents\/\{docId\}\/pages\/\{page\}/)
})

it('normalizes lossless test-case arrays and identifies test-only implementation tasks', () => {
  const plan = apiCandidate()
  plan.tasks[0]!.testCases = ['Build succeeds.', 'Tests run.'] as unknown as string
  const result = compileBackendPlan(apiInput, plan)
  assert.match(result.markdown, /Build succeeds\. Tests run\./)
  const testOnly = apiCandidate()
  testOnly.tasks[1]!.file = 'tests/routes_test.go'
  testOnly.tasks[1]!.test = true as unknown as string
  assert.throws(() => compileBackendPlan(apiInput, testOnly), /Invalid API task file roles:.*test must be a native test-file path string.*file tests\/routes_test\.go is a test file/)
})