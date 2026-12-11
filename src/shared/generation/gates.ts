import type { CheckResult, SpecField, SpecOperation, SpecScreen } from './types.js'
import { regionNames } from './regions.js'

export interface BrowserStep {
  action: 'open' | 'reset' | 'fill' | 'check' | 'checked' | 'value' | 'click' | 'url' | 'text' | 'visible' | 'screenshot'
  url?: string
  selector?: string
  value?: string
  path?: string
  expect?: string
  requestMethod?: string
  requestPath?: string
  requestFields?: string
  responses?: string
}

export function diagnosticGate(baseline: string, current: string): CheckResult {
  const before = new Set(problemLines(baseline))
  const added = problemEntries(current).filter((entry) => !before.has(entry.line))
  if (added.length === 0) return { id: 'diagnostics', passed: true, detail: 'No new language-server problems.' }
  return { id: 'diagnostics', passed: false, detail: added.map((entry) => entry.text).join('\n') }
}

export function browserScript(screen: SpecScreen, capture: 'default' | 'after-actions' = 'after-actions', operations?: SpecOperation[]): BrowserStep[] {
  const route = screen.route?.startsWith('/') ? screen.route : '/'
  const operationIds = new Set([...screen.actions.flatMap((action) => action.call ? [action.call.operationId] : []), ...(screen.queries ?? []).map((query) => query.operationId)])
  const fixtures = (failedOperation = '') => JSON.stringify([...operationIds].map((id) => {
    const operation = operations?.find((item) => item.id === id)
    if (!operation) return { available: false }
    const failed = failedOperation === id
    const example = operation.contract?.examples.find((item) => item.status !== undefined && (failed ? item.status >= 400 && item.status < 600 : item.status >= 200 && item.status < 300) && item.responseBody !== undefined)
    const status = example?.status ?? Number((failed ? operation.errorStatuses : operation.successStatuses).find((item) => (failed ? /^[45]\d\d$/ : /^2\d\d$/).test(item)))
    const response = (failed ? operation.contract?.errorResponses : operation.contract?.successResponses)?.find((item) => Number(item.status) === status)
    return { method: operation.method, path: operation.path, status, ...(example ? { body: example.responseBody } : {}), available: Number.isInteger(status) && (example !== undefined || (response?.schema === undefined && operation.responseFields.length === 0)) }
  }))
  const responses = fixtures()
  const steps: BrowserStep[] = [{ action: 'open', url: `http://127.0.0.1:5173${route}`, ...(operations ? { responses } : {}) }]
  for (const control of screen.localControls ?? []) {
    const selector = `[data-local-control="${attr(control.nodeId)}"]`
    if (control.kind === 'text-input') {
      steps.push({ action: 'fill', selector, value: 'local@example.com' }, { action: 'value', selector, expect: 'local@example.com' })
      steps.push({ action: 'fill', selector, value: 'edited@example.com' }, { action: 'value', selector, expect: 'edited@example.com' })
    } else {
      steps.push({ action: 'check', selector, value: 'true' }, { action: 'checked', selector, expect: 'true' })
      steps.push({ action: 'check', selector, value: 'false' }, { action: 'checked', selector, expect: 'false' })
    }
  }
  const actions = operations ? screen.actions.length > 0 ? screen.actions : [null] : [screen.actions.find((action) => action.call) ?? screen.actions[0] ?? null]
  const scenarios = actions.flatMap((action) => [{ action, failure: false }, ...(operations && action?.call && action.onFailure.length > 0 ? [{ action, failure: true }] : [])])
  for (const [index, scenario] of scenarios.entries()) {
    const { action, failure } = scenario
    if (index > 0) steps.push({ action: 'reset' }, { action: 'open', url: `http://127.0.0.1:5173${route}`, responses: fixtures(failure ? action?.call?.operationId : '') })
    for (const field of screen.fields) {
      steps.push({ action: 'fill', selector: `[data-field="${attr(field.path)}"]`, value: sampleValue(field) })
    }
    if (action) {
      const requestFields = action.call?.requestMap.flatMap((mapping) => {
        const field = screen.fields.find((item) => item.path === mapping.from)
        return field ? [{ path: mapping.to, value: sampleValue(field) }] : []
      }) ?? []
      steps.push({ action: 'click', selector: `[data-action="${attr(action.id)}"]`, ...(operations && action.call ? { requestMethod: action.call.method, requestPath: action.call.path, requestFields: JSON.stringify(requestFields) } : {}) })
    }
    const outcomes = failure ? action?.onFailure : action?.onSuccess
    const success = outcomes?.find((step) => step.startsWith('navigate '))
    const successRoute = success ? success.slice('navigate '.length) : ''
    if (successRoute) steps.push({ action: 'url', expect: successRoute })
    else {
      const feature = operations ? outcomes?.find((step) => step.startsWith('show '))?.slice('show '.length) : undefined
      const frame = feature ? screen.frames.find((item) => item.role === feature || item.featureName === feature) : undefined
      steps.push({ action: 'visible', selector: frame ? `[data-node="${attr(frame.nodeId)}"]` : `[data-screen="${attr(screen.id)}"]`, expect: 'true' })
    }
  }
  const screenshot: BrowserStep = { action: 'screenshot', path: screenshotPath(screen.id) }
  if (capture === 'default') steps.splice(1, 0, { action: 'visible', selector: `[data-screen="${attr(screen.id)}"]`, expect: 'true' }, screenshot)
  else steps.push(screenshot)
  return steps
}

export function browserStepMatches(step: BrowserStep, actual: string): boolean {
  if (step.expect == null) return true
  if (step.action === 'url') {
    try {
      const url = new URL(actual)
      return `${url.pathname}${url.search}` === step.expect
    } catch {
      return false
    }
  }
  if (step.action === 'text') return actual.includes(step.expect)
  return actual.trim() === step.expect
}

export interface ScreenshotIO {
  frameImage?(screenId: string): string | null
  pixels?(screenshotPath: string, referencePath: string): Promise<number | null>
  judge?(screenshotPath: string, referencePath: string, regions?: string): Promise<VisualJudge>
}

export const PIXEL_PASS = 0.005
export const PIXEL_JUDGE_MAX = 0.08
export const VISUAL_ISSUE_LIMIT = 8

export type VisualJudge =
  | { ok: true; match: boolean; differences: string[] }
  | { ok: false; message: string }

export interface VisualVerdict {
  check: CheckResult
  issues: string[]
}

export function inVisionBand(difference: number | null): difference is number {
  return difference != null && Number.isFinite(difference) && difference > PIXEL_PASS && difference <= PIXEL_JUDGE_MAX
}

export function visualVerdict(input: {
  screenName: string
  layoutIssues: readonly string[]
  difference: number | null
  judged?: VisualJudge | null
}): VisualVerdict {
  const layout = input.layoutIssues.map((issue) => issue.trim()).filter(Boolean).slice(0, VISUAL_ISSUE_LIMIT)
  if (layout.length > 0) {
    return { check: { id: 'screenshot', passed: false, detail: layout.join('\n') }, issues: layout }
  }
  const difference = input.difference
  if (difference == null || !Number.isFinite(difference) || difference < 0 || difference > 1) {
    const detail = `${input.screenName}: the screenshot comparison is unavailable. Visual matching has not been verified.`
    return { check: { id: 'screenshot', passed: false, detail }, issues: [detail] }
  }
  if (difference <= PIXEL_PASS) {
    const detail = difference === 0
      ? `${input.screenName}: the decoded screenshot matches the Figma reference.`
      : `${input.screenName}: the screenshot is within ${(PIXEL_PASS * 100).toFixed(1)}% of the Figma reference.`
    return { check: { id: 'screenshot', passed: true, detail }, issues: [] }
  }
  const percent = `${(difference * 100).toFixed(2)}% of pixels`
  if (difference <= PIXEL_JUDGE_MAX) {
    const judged = input.judged
    if (judged?.ok && judged.match) {
      const detail = `${input.screenName}: the vision judge accepted the screenshot (${percent}).`
      return { check: { id: 'screenshot', passed: true, detail }, issues: [] }
    }
    if (judged?.ok) {
      const lines = judged.differences.map((item) => item.trim()).filter(Boolean).slice(0, VISUAL_ISSUE_LIMIT)
      const detail = lines.length > 0 ? lines.join('\n') : `${input.screenName}: the screenshot differs from the Figma reference (${percent}).`
      return { check: { id: 'screenshot', passed: false, detail }, issues: lines.length > 0 ? lines : [detail] }
    }
    const detail = judged && !judged.ok && judged.message
      ? judged.message
      : `${input.screenName}: the screenshot differs from the Figma reference (${percent}). Visual matching has not been verified.`
    return { check: { id: 'screenshot', passed: false, detail }, issues: [detail] }
  }
  const detail = `${input.screenName}: the screenshot differs from the Figma reference (${percent}).`
  return { check: { id: 'screenshot', passed: false, detail }, issues: [detail] }
}

export async function screenshotGate(screen: SpecScreen, io: ScreenshotIO): Promise<CheckResult> {
  const reference = io.frameImage?.(screen.id)
  if (!reference) return { id: 'screenshot', passed: false, detail: `${screen.name}: import the Figma reference frame again.` }
  const screenshot = screenshotPath(screen.id)
  try {
    const difference = await io.pixels?.(screenshot, reference) ?? null
    const judged = inVisionBand(difference)
      ? await io.judge?.(screenshot, reference, regionNames(screen)).catch(() => undefined)
      : undefined
    return visualVerdict({ screenName: screen.name, layoutIssues: [], difference, judged: judged ?? null }).check
  } catch {
    return { id: 'screenshot', passed: false, detail: `${screen.name}: the screenshot comparison failed. Visual matching has not been verified.` }
  }
}

export function screenshotPath(screenId: string): string {
  return `.generation/screenshots/${screenId}.png`
}

export function browserStepIssue(screenName: string, url: string, step: BrowserStep, detail: string): string {
  const target = step.selector || step.expect || step.url || step.action
  const place = url ? ` on ${url}` : ''
  const reason = detail.trim()
  return `${screenName} ${step.action} ${target}${place} failed.${reason ? ` ${reason}` : ''}`
}

export function browserExpectMiss(step: BrowserStep, text: string): string | null {
  if (browserStepMatches(step, text)) return null
  if (step.action === 'visible') return 'The element is not in the page.'
  if (step.action === 'url') return 'The page URL does not match.'
  if (step.action === 'text') return 'The page does not contain the expected text.'
  return step.expect ? `expected ${step.expect}, actual ${text.slice(0, 200)}.` : null
}

export function parseScreenshotJudge(value: unknown): { match: boolean; differences: string[] } | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (typeof record.match !== 'boolean') return null
  const differences = Array.isArray(record.differences)
    ? record.differences
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 8)
      .map((item) => item.slice(0, 200))
    : []
  return { match: record.match, differences }
}

export function lineChange(before: string, after: string): { added: number; removed: number } {
  const left = counts(before)
  const right = counts(after)
  let added = 0
  let removed = 0
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const delta = (right.get(key) ?? 0) - (left.get(key) ?? 0)
    if (delta > 0) added += delta
    else removed += -delta
  }
  return { added, removed }
}

export function firstProblemText(text: string): string | null {
  return problemEntries(text)[0]?.text ?? null
}

function problemLines(text: string): string[] {
  return problemEntries(text).map((entry) => entry.line)
}

function problemEntries(text: string): { line: string; text: string }[] {
  const rows = text.split('\n')
  const entries: { line: string; text: string }[] = []
  for (let index = 0; index < rows.length; index += 1) {
    const line = rows[index]?.trim() ?? ''
    if (!/:\d+:\d+:/.test(line)) continue
    const extra: string[] = []
    while (index + 1 < rows.length && /^\s+\S/.test(rows[index + 1] ?? '')) {
      extra.push((rows[index + 1] ?? '').trim())
      index += 1
    }
    entries.push({ line, text: [line, ...extra].join('\n') })
  }
  return entries
}

function counts(text: string): Map<string, number> {
  const map = new Map<string, number>()
  for (const line of text.split('\n')) map.set(line, (map.get(line) ?? 0) + 1)
  return map
}

function sampleValue(field: SpecField): string {
  const name = field.name.toLowerCase()
  if (field.format === 'email' || name.includes('email')) return 'ada@example.com'
  if (name.includes('password')) return 'secret'
  return 'value'
}

function attr(value: string): string {
  return value.replace(/["\\<>]/g, '')
}
