import { stringify } from 'yaml'
import { createHash } from 'node:crypto'
import { backendProfile, backendSetup } from './backend-profile.js'
import { apiContextText, type ApiContextInput } from './api-source.js'
import { reviewAgentPath } from './allow.js'
import { cursorPlanError, readCursorPlan } from './planning-tools.js'
import type { GenerationConfig, ProjectSpec, TaskGraph } from './types.js'

export interface BackendPlanTask {
  id: string
  title: string
  file: string
  test?: string
  testRationale?: string
  goal: string
  testCases: string
  dependsOn: string[]
  operations: string[]
  sources: string[]
  evidence?: string[]
}

export interface BackendPlan {
  overview: string
  specification: string
  operations: { id: string; method: string; path: string; description: string; sourceId: string }[]
  tasks: BackendPlanTask[]
}

export function apiFingerprint(input: ApiContextInput): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex')
}

export function apiArtifactId(input: ApiContextInput, plan: BackendPlan): string {
  return createHash('sha256').update(JSON.stringify({ input, plan })).digest('hex')
}

export { backendSetup } from './backend-profile.js'

interface ImportedApiEndpoint {
  sourceId: string
  method: string
  path: string
}

function normalizedRoute(path: string): string {
  return path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, '{$1}')
}

function importedApiEndpoints(input: ApiContextInput): ImportedApiEndpoint[] {
  const endpoints: ImportedApiEndpoint[] = []
  for (const source of input.sources) for (const sheet of source.sheets) {
    const mapping = input.mappings.find((item) => item.sourceId === source.id && item.sheet === sheet.name)
    if (!mapping?.included || !sheet.rows.length) continue
    const header = sheet.rows.find((row) => row.number === mapping.headerRow)?.cells ?? []
    const headerIndex = (names: string[]) => header.findIndex((cell) => names.includes(cell.trim().toLowerCase().replace(/[\s-]+/g, '_')))
    const methodIndex = mapping.methodColumn ?? headerIndex(['http_method', 'method'])
    const baseIndex = headerIndex(['base_endpoint', 'base_path'])
    const pathIndex = mapping.pathColumn ?? headerIndex(['path', 'endpoint_path'])
    if (methodIndex < 0 || pathIndex < 0) continue
    for (const row of sheet.rows) {
      if (row.number <= mapping.headerRow) continue
      const method = (row.cells[methodIndex] ?? '').trim().toUpperCase()
      const suffix = (row.cells[pathIndex] ?? '').trim()
      const base = baseIndex < 0 ? '' : (row.cells[baseIndex] ?? '').trim()
      if (!method && !suffix && !base) continue
      if (!/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(method) || !suffix.startsWith('/') || (base && !base.startsWith('/'))) continue
      const path = base
        ? suffix === '/' ? base : `${base.replace(/\/+$/, '')}/${suffix.replace(/^\/+/, '')}`
        : suffix
      if (!/^\/[^\s]*$/.test(path)) continue
      endpoints.push({ sourceId: source.id, method, path })
    }
  }
  return endpoints
}

export function compileBackendPlan(input: ApiContextInput, candidate: unknown, evidenceParts?: { id: string; file: string; sourceIds: string[] }[]): { plan: BackendPlan; markdown: string; spec: ProjectSpec; config: GenerationConfig; graph: TaskGraph } {
  const profile = backendProfile(input.framework)
  if (!profile) throw new Error('Choose a backend language and framework.')
  if (!candidate || typeof candidate !== 'object') throw new Error('The API plan is invalid.')
  const rawPlan = candidate as BackendPlan
  if (!Array.isArray(rawPlan.tasks)) throw new Error('The API plan needs a specification, endpoint contracts, and ordered tasks.')
  const plan: BackendPlan = { ...rawPlan, tasks: rawPlan.tasks.map((task) => task && typeof task === 'object' ? {
    ...task,
    ...(Array.isArray(task.testCases) && task.testCases.every((item) => typeof item === 'string') ? { testCases: task.testCases.join('\n') } : {})
  } : task) }
  if (typeof plan.overview !== 'string' || !plan.overview.trim() || typeof plan.specification !== 'string' || !plan.specification.trim() || !Array.isArray(plan.tasks) || !plan.tasks.length || plan.tasks.length > 100 || !Array.isArray(plan.operations) || !plan.operations.length) throw new Error('The API plan needs a specification, endpoint contracts, and ordered tasks.')
  const context = apiContextText(input)
  const sources = new Set(input.sources.map((source) => source.id))
  const importedEndpoints = importedApiEndpoints(input)
  const operations = new Set<string>()
  const endpoints = new Set<string>()
  for (const operation of plan.operations) {
    if (!operation || typeof operation !== 'object') throw new Error('Each API operation must be an object with its source contract fields.')
    if (typeof operation.id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(operation.id)) throw new Error(`API operation ID ${String(operation.id)} is invalid; use a unique alphanumeric ID, underscore or hyphen.`)
    if (operations.has(operation.id)) throw new Error(`API operation ID ${operation.id} is duplicated.`)
    if (typeof operation.method !== 'string' || !/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(operation.method)) throw new Error(`API operation ${operation.id} has invalid method ${String(operation.method)}; use an uppercase HTTP method.`)
    if (typeof operation.path !== 'string' || !/^\/[^\s]*$/.test(operation.path)) throw new Error(`API operation ${operation.id} has invalid path ${String(operation.path)}; paths must start with / and contain no spaces.`)
    if (typeof operation.sourceId !== 'string' || !sources.has(operation.sourceId)) throw new Error(`API operation ${operation.id} cites unknown source ID ${String(operation.sourceId)}; use one of: ${[...sources].join(', ')}.`)
    const structuredMatch = importedEndpoints.some((endpoint) => endpoint.sourceId === operation.sourceId && endpoint.method === operation.method && normalizedRoute(endpoint.path) === normalizedRoute(operation.path))
    if (!context.includes(operation.path) && !structuredMatch) throw new Error(`API operation ${operation.id} path ${operation.path} is not present in imported context or equivalent to an imported structured endpoint; do not invent or normalize the source path.`)
    const key = `${operation.method} ${operation.path}`
    if (endpoints.has(key)) throw new Error(`Duplicate endpoint ${key}.`)
    operations.add(operation.id); endpoints.add(key)
  }
  for (const match of context.matchAll(/^Endpoint: (.+)$/gm)) if (!endpoints.has(match[1]!)) throw new Error(`The plan omits mapped endpoint ${match[1]}.`)
  for (const endpoint of importedEndpoints) if (!plan.operations.some((operation) => operation.sourceId === endpoint.sourceId && operation.method === endpoint.method && normalizedRoute(operation.path) === normalizedRoute(endpoint.path))) throw new Error(`The plan omits imported endpoint ${endpoint.method} ${endpoint.path} from source ${endpoint.sourceId}.`)
  const ids = new Set<string>()
  const paths = new Set<string>()
  const taskShapeErrors: string[] = []
  for (const task of plan.tasks) {
    if (task && typeof task === 'object' && typeof task.file === 'string') {
      if (typeof task.test === 'boolean') taskShapeErrors.push(`${task.id}: test must be a native test-file path string, not a boolean.`)
      if (profile.testPattern.test(task.file)) taskShapeErrors.push(`${task.id}: file ${task.file} is a test file; assign an implementation source/configuration file to file and its paired test path to test.`)
    }
  }
  if (taskShapeErrors.length) throw new Error(`Invalid API task file roles: ${taskShapeErrors.join(' ')}`)
  for (const task of plan.tasks) {
    if (!task || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(task.id) || ['constructor', 'prototype', '__proto__'].includes(task.id) || ids.has(task.id) || typeof task.title !== 'string' || !task.title.trim() || typeof task.goal !== 'string' || !task.goal.trim() || typeof task.testCases !== 'string' || !task.testCases.trim() || !Array.isArray(task.dependsOn) || task.dependsOn.some((id) => !ids.has(id)) || !Array.isArray(task.operations) || task.operations.some((id) => !operations.has(id)) || !Array.isArray(task.sources) || !task.sources.length || task.sources.some((id) => !sources.has(id))) throw new Error('Each API task needs a unique ID, goal, test cases, earlier dependencies, valid operation scope and source citations.')
    for (const file of [task.file, task.test].filter((file): file is string => file !== undefined)) {
      if (typeof file !== 'string' || reviewAgentPath(file) || !/^[\w.@()[\]/-]+\.[A-Za-z0-9]+$/.test(file) || paths.has(file) || file.startsWith('docs/')) throw new Error(`Invalid or duplicate owned file ${file}.`)
      paths.add(file)
    }
    if (!task.file || profile.testPattern.test(task.file)) throw new Error(`Task ${task.id} must own a non-test source/configuration file.`)
    if (evidenceParts && (!Array.isArray(task.evidence) || !task.evidence.length || task.evidence.some((id) => !evidenceParts.some((part) => part.id === id)) || task.sources.some((id) => !task.evidence!.some((partId) => evidenceParts.some((part) => part.id === partId && part.sourceIds.includes(id)))))) throw new Error(`Task ${task.id} needs valid scoped source-part evidence.`)
    if (task.test && !profile.testPattern.test(task.test)) throw new Error(`Task ${task.id} needs a native ${profile.language} test file.`)
    if (!task.test && (!task.testRationale?.trim() || (profile.sourcePattern.test(task.file) && task.file !== 'manage.py' && !/(?:^|\/)__init__\.py$/.test(task.file)))) throw new Error(`Task ${task.id} needs a paired native test; configuration-only tasks need an applicability rationale.`)
    ids.add(task.id)
  }
  if (!paths.has(profile.manifest)) throw new Error(`The plan must own ${profile.manifest} and configure the native test runner.`)
  for (const operation of operations) if (!plan.tasks.some((task) => task.operations.includes(operation))) throw new Error(`No implementation task owns operation ${operation}.`)
  const plain = (value: string) => value.replace(/[\r\n]+/g, ' ').trim()
  const yaml = stringify({ name: 'API implementation', overview: plain(plan.overview), sourceKind: 'api', taskSchemaVersion: 2, testingPolicy: 'integrated-final', todos: plan.tasks.map((task) => ({ id: task.id, content: plain(task.title), status: 'pending', behavior: 'api', category: 'shared-foundation', scope: { operations: task.operations, graphTasks: [task.id], evidence: task.sources.map((id) => `document:${id}`) } })) })
  const contextFiles = (task: BackendPlanTask) => evidenceParts ? ['docs/API_CONTEXT.md', ...new Set(task.evidence!.map((id) => `docs/${evidenceParts.find((part) => part.id === id)!.file}`))].join('; ') : 'docs/API_CONTEXT.md'
  const markdown = `---\n${yaml}---\n\n## Decisions\n- backend: ${plain(profile.label)}; ${plain(plan.overview)}\n\n## Behavior api\nDecision: backend\nGoal: Implement every approved API contract with native tests.\n\n${plan.tasks.map((task) => `### ${task.id}\nUse: ${contextFiles(task)}; ${task.sources.map((id) => `document:${id}`).join(', ')}\nFiles: ${[task.file, task.test].filter(Boolean).join(', ')}\nDepends on: ${task.dependsOn.join(', ') || 'none'}\nGoal: ${plain(task.goal)}\nTest cases: ${plain(task.testCases)}\n${task.test ? '' : `Tests: none - ${plain(task.testRationale!)}\n`}`).join('\n')}\n## Tests\n${plan.tasks.map((task) => `- ${task.id}: ${plain(task.testCases)}`).join('\n')}\n\n## Validation\n- build: The backend compiles and its configuration is valid.\n- test: Native contract and integration tests pass, including every declared endpoint and failure case.\n- read: Review all approved requirements, endpoint/schema contracts, route registration, authentication, persistence and business rules against complete generated source. Decision: backend. Files: docs/PROJECT_SPEC.md\n`
  const issue = cursorPlanError(markdown)
  if (issue || !readCursorPlan(markdown)) throw new Error(issue ?? 'The generated API TODO plan is invalid.')
  const spec: ProjectSpec = { schemaVersion: 1, fileKey: 'api', revision: 1, screens: [], gaps: [], operations: plan.operations.map((operation) => ({ ...operation, name: operation.description || operation.id, parameters: [], requestFields: [], responseFields: [], successStatuses: [], errorStatuses: [] })) }
  const config: GenerationConfig = { sourceKind: 'api', schemaVersion: 1, specRevision: 1, framework: profile.framework, language: profile.language === 'nodejs' ? 'typescript' : profile.language, styling: '', data: 'fetch', status: 'draft', artifactId: apiArtifactId(input, plan), sourceFingerprint: apiFingerprint(input), create: profile.build, install: profile.build, packages: [], directories: [], configFiles: [], verify: profile.build, test: profile.test, setupCommands: backendSetup(profile) }
  const graph: TaskGraph = { schemaVersion: 1, specRevision: 1, tasks: plan.tasks.map((task) => ({ id: task.id, title: task.title, kind: 'integration', phase: 'foundation', dependsOn: task.dependsOn, screenId: null, operationIds: task.operations, files: [task.file, task.test].filter((file): file is string => !!file), checks: [], requirementIds: [], acceptanceCriteria: [task.goal, task.testCases] })) }
  return { plan, markdown, spec, config, graph }
}