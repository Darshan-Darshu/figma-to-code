import type { CheckResult, SpecField, SpecScreen } from './types.js'

export interface BrowserStep {
  action: 'open' | 'fill' | 'click' | 'url' | 'text' | 'visible' | 'screenshot'
  url?: string
  selector?: string
  value?: string
  path?: string
  expect?: string
}

export function diagnosticGate(baseline: string, current: string): CheckResult {
  const before = new Set(problemLines(baseline))
  const added = problemLines(current).filter((line) => !before.has(line))
  if (added.length === 0) return { id: 'diagnostics', passed: true, detail: 'No new language-server problems.' }
  return { id: 'diagnostics', passed: false, detail: added[0] ?? 'A new language-server problem was found.' }
}

export function browserScript(screen: SpecScreen): BrowserStep[] {
  const route = screen.route?.startsWith('/') ? screen.route : '/'
  const steps: BrowserStep[] = [{ action: 'open', url: `http://127.0.0.1:5173${route}` }]
  for (const field of screen.fields) {
    steps.push({ action: 'fill', selector: `[data-field="${attr(field.path)}"]`, value: sampleValue(field) })
  }
  const action = screen.actions.find((item) => item.call) ?? screen.actions[0]
  if (action) steps.push({ action: 'click', selector: `[data-action="${attr(action.id)}"]` })
  const success = screen.actions.flatMap((item) => item.onSuccess).find((step) => step.startsWith('navigate '))
  const successRoute = success ? success.slice('navigate '.length) : ''
  if (successRoute) steps.push({ action: 'url', expect: successRoute })
  else if (screen.frames.some((frame) => frame.role === 'error')) {
    const text = screen.frames.find((frame) => frame.role === 'error')?.text || 'error'
    steps.push({ action: 'text', expect: text })
  } else steps.push({ action: 'visible', selector: `[data-screen="${attr(screen.id)}"]`, expect: 'true' })
  steps.push({ action: 'screenshot', path: screenshotPath(screen.id) })
  return steps
}

export function screenshotPath(screenId: string): string {
  return `.generation/screenshots/${screenId}.png`
}

export function parseScreenshotJudge(value: unknown): { match: boolean; differences: string[] } | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (typeof record.match !== 'boolean') return null
  const differences = Array.isArray(record.differences) ? record.differences.filter((item): item is string => typeof item === 'string') : []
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

function problemLines(text: string): string[] {
  return text.split('\n').map((line) => line.trim()).filter(Boolean)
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
