import type { GenerationTask, ProjectSpec, SpecCall, SpecMap, SpecScreen } from './types.js'

export interface KnownRequestFile {
  path: string
  contents: string
  label: string
}

export function knownRequestSource(task: GenerationTask, spec: ProjectSpec): KnownRequestFile | null {
  const file = task.files.length === 1 ? task.files[0] : ''
  if (!file || !file.endsWith('.ts') || file.endsWith('.tsx')) return null
  if (task.operationIds.length === 0 || task.checks.length === 0) return null
  if (!task.checks.every(isRequestCheck)) return null
  const screen = spec.screens.find((item) => item.id === task.screenId)
  if (!screen) return null
  const calls = callsFor(task, screen, spec)
  if (calls.length === 0) return null
  const used = new Set<string>()
  const functions = calls.map((call) => renderCall(call, used))
  return {
    path: file,
    contents: `${functions.join('\n\n')}\n`,
    label: calls.map((call) => `${call.method} ${call.path}`).join(', ')
  }
}

function isRequestCheck(id: string): boolean {
  return id.endsWith('-request') || id === 'login-request' || /-request-\d+$/.test(id) || id.endsWith('-query') || /-query-\d+$/.test(id)
}

interface ResolvedCall {
  name: string
  method: string
  path: string
  requestMap: SpecMap[]
}

function callsFor(task: GenerationTask, screen: SpecScreen, spec: ProjectSpec): ResolvedCall[] {
  const ids = new Set(task.operationIds)
  const calls: ResolvedCall[] = []
  const seen = new Set<string>()
  const add = (call: SpecCall, fallback: string) => {
    if (!ids.has(call.operationId)) return
    const key = `${call.method} ${call.path}`
    if (seen.has(key)) return
    seen.add(key)
    const operation = spec.operations.find((item) => item.id === call.operationId)
    calls.push({ name: operation?.name || fallback, method: call.method, path: call.path, requestMap: call.requestMap })
  }
  for (const action of screen.actions) {
    if (action.call) add(action.call, action.name)
  }
  for (const query of screen.queries) {
    add({ operationId: query.operationId, method: query.method, path: query.path, requestMap: query.requestMap }, query.name)
  }
  return calls
}

function renderCall(call: ResolvedCall, used: Set<string>): string {
  const name = unique(identifier(call.name, call.path), used)
  const fields = fieldNames(call.requestMap)
  const request = fields.length > 0 ? `  const request = { ${fields.map((field) => `${field}: ''`).join(', ')} }\n` : ''
  const body = fields.length > 0 ? ", headers: { 'content-type': 'application/json' }, body: JSON.stringify(request)" : ''
  return `export function ${name}(): Promise<Response> {\n${request}  return fetch('${call.path}', { method: '${call.method}'${body} })\n}`
}

function fieldNames(maps: SpecMap[]): string[] {
  const names: string[] = []
  for (const map of maps) {
    const target = map.to.split('.').pop() ?? ''
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(target) && !names.includes(target)) names.push(target)
  }
  return names
}

function identifier(name: string, path: string): string {
  const parts = (name.trim() || path.split('/').filter(Boolean).pop() || 'request').split(/[^A-Za-z0-9]+/).filter(Boolean)
  if (parts.length === 0) return 'request'
  const [head, ...rest] = parts
  const camel = `${head.charAt(0).toLowerCase()}${head.slice(1)}${rest.map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`).join('')}`
  return /^[A-Za-z_]/.test(camel) ? camel : `call${camel}`
}

function unique(name: string, used: Set<string>): string {
  let next = name
  let index = 2
  while (used.has(next)) {
    next = `${name}${index}`
    index += 1
  }
  used.add(next)
  return next
}
