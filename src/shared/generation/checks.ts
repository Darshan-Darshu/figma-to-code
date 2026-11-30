import type { CheckResult, GenerationTask, ProjectSpec, SpecScreen } from './types.js'

export function evaluateChecks(task: GenerationTask, spec: ProjectSpec, files: ReadonlyMap<string, string>, verifyCode: number | null): CheckResult[] {
  const screen = spec.screens.find((item) => item.id === task.screenId) ?? null
  const text = task.files.map((file) => files.get(file) ?? '').join('\n')
  return task.checks.map((id) => checkOne(id, screen, text, verifyCode, task.acceptanceCriteria, task.operationIds[0]))
}

function tokenCheck(id: string, text: string, criteria: string[]): CheckResult {
  const missing = criteria.filter((criterion) => !tokenSatisfied(text, criterion))
  const passed = criteria.length > 0 && missing.length === 0
  return { id, passed, detail: passed ? 'Design tokens are present.' : `Missing ${missing[0] ?? 'design token'}.` }
}

function tokenSatisfied(text: string, criterion: string): boolean {
  const trimmed = criterion.trim()
  if (trimmed.startsWith('--')) return text.includes(trimmed.endsWith(';') ? trimmed : `${trimmed};`)
  const value = trimmed.split(' ')[1] ?? ''
  return value.length > 0 && text.includes(value)
}

function checkOne(id: string, screen: SpecScreen | null, text: string, verifyCode: number | null, criteria: string[] = [], operationId?: string): CheckResult {
  if (id === 'design-tokens') return tokenCheck(id, text, criteria)
  if (id === 'component-file') {
    const passed = text.trim().length > 0
    return { id, passed, detail: passed ? 'The component file is present.' : 'The component file is empty.' }
  }
  if (id === 'empty-build' || id.endsWith('-build') || id === 'login-build') {
    const passed = verifyCode === 0
    return { id, passed, detail: passed ? 'The project check passed.' : 'The project check has not passed.' }
  }
  if (!screen) return { id, passed: false, detail: 'The task has no screen.' }
  if (id.endsWith('-fields') || id === 'login-fields') return fieldsCheck(id, screen, text)
  if (id.endsWith('-request') || id === 'login-request' || /-request-\d+$/.test(id) || id.endsWith('-query') || /-query-\d+$/.test(id)) return requestCheck(id, screen, text, operationId)
  if (id.endsWith('-error-frame') || id === 'error-frame') return includes(id, text.toLowerCase(), 'error', 'The error frame is missing from the file.')
  if (id.includes('-section-region-')) {
    const className = id.slice(id.lastIndexOf('region-'))
    return includes(id, text, className, `${className} is missing from the section.`)
  }
  if (id.endsWith('-layout')) return layoutCheck(id, screen, text)
  if (id.endsWith('-navigate') || id === 'navigate-success') {
    const route = screen.actions.flatMap((action) => action.onSuccess).find((step) => step.startsWith('navigate '))?.slice('navigate '.length) ?? ''
    return includes(id, text, route, 'The success route is missing from the file.')
  }
  return { id, passed: false, detail: `Unknown check ${id}.` }
}

function layoutCheck(id: string, screen: SpecScreen, text: string): CheckResult {
  for (const label of screen.visibleText) {
    if (!text.includes(label.text)) return { id, passed: false, detail: `${label.text} is missing from the screen.` }
  }
  const marker = `data-screen="${screen.id}"`
  if (!text.includes(marker)) return { id, passed: false, detail: `The screen root is missing ${marker}.` }
  if (/style=\{\{\s*\}\}/.test(text)) return { id, passed: false, detail: 'The screen has empty styles.' }
  if (!/import\s+['"][^'"]+\.css['"]/.test(text)) return { id, passed: false, detail: 'The screen CSS file is not imported.' }
  const frame = screen.frames.find((item) => item.role === 'default') ?? screen.frames[0]
  if (frame?.fill && !text.includes(frame.fill)) return { id, passed: false, detail: `The frame fill ${frame.fill} is missing from the screen.` }
  for (const region of screen.regions ?? []) {
    if (!text.includes(region.className)) return { id, passed: false, detail: `${region.className} is missing from the screen.` }
  }
  return { id, passed: true, detail: 'The screen shows the Figma labels.' }
}

function fieldsCheck(id: string, screen: SpecScreen, text: string): CheckResult {
  const haystack = text.toLowerCase()
  for (const field of screen.fields) {
    if (!haystack.includes(field.name.toLowerCase())) return { id, passed: false, detail: `${field.name} is missing from the form.` }
    if (field.required && !haystack.includes('required')) return { id, passed: false, detail: `${field.name} is not marked required.` }
    if (field.format && !haystack.includes(field.format.toLowerCase())) return { id, passed: false, detail: `${field.name} is missing format ${field.format}.` }
  }
  return { id, passed: screen.fields.length > 0, detail: screen.fields.length > 0 ? 'The form fields match the spec.' : 'The screen has no fields.' }
}

function requestCheck(id: string, screen: SpecScreen, text: string, operationId?: string): CheckResult {
  const call = callFor(screen, operationId)
  if (!call) return { id, passed: false, detail: 'The screen has no call.' }
  if (!text.includes(call.method) || !text.includes(call.path)) return { id, passed: false, detail: `${call.method} ${call.path} is missing from the file.` }
  for (const map of call.requestMap) {
    const target = map.to.split('.').pop() ?? map.to
    if (!text.includes(target)) return { id, passed: false, detail: `${map.to} is missing from the file.` }
  }
  return { id, passed: true, detail: 'The call matches the spec.' }
}

function callFor(screen: SpecScreen, operationId?: string): { method: string; path: string; requestMap: { from: string; to: string }[] } | null {
  if (operationId) {
    const action = screen.actions.find((item) => item.call?.operationId === operationId)?.call
    if (action) return action
    const query = screen.queries.find((item) => item.operationId === operationId)
    if (query) return { method: query.method, path: query.path, requestMap: query.requestMap }
  }
  return screen.actions.find((action) => action.call)?.call ?? null
}

function includes(id: string, text: string, needle: string, detail: string): CheckResult {
  if (!needle) return { id, passed: false, detail }
  return text.includes(needle) ? { id, passed: true, detail: 'The file matches the spec.' } : { id, passed: false, detail }
}
