import type { CheckResult, SpecField, SpecScreen } from './types.js'
import { regionNames } from './regions.js'

export interface BrowserStep {
  action: 'open' | 'fill' | 'check' | 'checked' | 'value' | 'click' | 'url' | 'text' | 'visible' | 'screenshot'
  url?: string
  selector?: string
  value?: string
  path?: string
  expect?: string
}

export function diagnosticGate(baseline: string, current: string): CheckResult {
  const before = new Set(problemLines(baseline))
  const added = problemEntries(current).filter((entry) => !before.has(entry.line))
  if (added.length === 0) return { id: 'diagnostics', passed: true, detail: 'No new language-server problems.' }
  return { id: 'diagnostics', passed: false, detail: added.map((entry) => entry.text).join('\n') }
}

export function browserScript(screen: SpecScreen, capture: 'default' | 'after-actions' = 'after-actions'): BrowserStep[] {
  const route = screen.route?.startsWith('/') ? screen.route : '/'
  const steps: BrowserStep[] = [{ action: 'open', url: `http://127.0.0.1:5173${route}` }]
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
  for (const field of screen.fields) {
    steps.push({ action: 'fill', selector: `[data-field="${attr(field.path)}"]`, value: sampleValue(field) })
  }
  const action = screen.actions.find((item) => item.call) ?? screen.actions[0]
  if (action) steps.push({ action: 'click', selector: `[data-action="${attr(action.id)}"]` })
  const success = action?.onSuccess.find((step) => step.startsWith('navigate '))
  const successRoute = success ? success.slice('navigate '.length) : ''
  if (successRoute) steps.push({ action: 'url', expect: successRoute })
  else steps.push({ action: 'visible', selector: `[data-screen="${attr(screen.id)}"]`, expect: 'true' })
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
  judge?(screenshotPath: string, referencePath: string, regions?: string): Promise<{ ok: true; match: boolean; differences: string[] } | { ok: false; message: string }>
}

export async function screenshotGate(screen: SpecScreen, io: ScreenshotIO): Promise<CheckResult> {
  const reference = io.frameImage?.(screen.id)
  if (!reference) return { id: 'screenshot', passed: false, detail: `${screen.name}: import the Figma reference frame again.` }
  const screenshot = screenshotPath(screen.id)
  try {
    const difference = await io.pixels?.(screenshot, reference)
    if (difference == null || !Number.isFinite(difference) || difference < 0 || difference > 1) {
      return { id: 'screenshot', passed: false, detail: `${screen.name}: the screenshot comparison is unavailable. Visual matching has not been verified.` }
    }
    if (difference === 0) return { id: 'screenshot', passed: true, detail: `${screen.name}: the decoded screenshot matches the Figma reference.` }
    const judged = await io.judge?.(screenshot, reference, regionNames(screen)).catch(() => undefined)
    const explanation = judged?.ok ? judged.differences.filter(Boolean).join('\n') : ''
    return { id: 'screenshot', passed: false, detail: `${screen.name}: the screenshot differs from the Figma reference (${(difference * 100).toFixed(2)}% of pixels).${explanation ? `\n${explanation}` : ''}` }
  } catch {
    return { id: 'screenshot', passed: false, detail: `${screen.name}: the screenshot comparison failed. Visual matching has not been verified.` }
  }
}

export function screenshotPath(screenId: string): string {
  return `.generation/screenshots/${screenId}.png`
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
