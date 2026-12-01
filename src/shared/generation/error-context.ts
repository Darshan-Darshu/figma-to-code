export interface ErrorLocation {
  path: string
  line: number
}

export interface SourceWindow {
  start: number
  end: number
  body: string
}

const ERROR_LOCATION = /^(.+)\((\d+),\d+\):\s+error\s+TS\d+\b/

export function errorLocations(output: string, limit = 3): ErrorLocation[] {
  const found: ErrorLocation[] = []
  const seen = new Set<string>()
  for (const raw of output.split('\n')) {
    const match = raw.trim().match(ERROR_LOCATION)
    if (!match) continue
    const path = (match[1] ?? '').replace(/\\/g, '/').replace(/^\.\//, '')
    const line = Number(match[2])
    if (!path || !Number.isInteger(line) || line < 1) continue
    const key = `${path}:${line}`
    if (seen.has(key)) continue
    seen.add(key)
    found.push({ path, line })
    if (found.length >= limit) break
  }
  return found
}

export function sourceWindow(text: string, line: number, before = 20, after = 8): SourceWindow {
  const lines = text.split('\n')
  const target = Math.min(Math.max(line, 1), Math.max(lines.length, 1))
  const start = Math.max(1, target - before)
  const end = Math.min(lines.length, target + after)
  return { start, end, body: lines.slice(start - 1, end).join('\n') }
}

export function formatExcerpt(path: string, window: SourceWindow): string {
  return `${path} lines ${window.start}-${window.end}:\n${window.body}`
}

export function prependExcerpts(compilerText: string, excerpts: string[]): string {
  const blocks = excerpts.filter((item) => item.length > 0)
  if (blocks.length === 0) return compilerText
  return `${blocks.join('\n\n')}\n\n${compilerText}`
}

export function missedPatchExcerpt(path: string, fileText: string, snippet: string): string {
  const lines = fileText.split('\n')
  const wanted = snippet.split('\n')
  let bestStart = 0
  let bestScore = -1
  for (let index = 0; index < lines.length; index += 1) {
    let score = 0
    const limit = Math.min(wanted.length, lines.length - index)
    for (let offset = 0; offset < limit; offset += 1) {
      const have = lines[index + offset] ?? ''
      const need = wanted[offset] ?? ''
      if (have.trimEnd() === need.trimEnd()) score += need.trimEnd().length + 1
    }
    if (score > bestScore) {
      bestScore = score
      bestStart = index
    }
  }
  const length = Math.min(Math.max(wanted.length, 1), 80, Math.max(lines.length - bestStart, 0))
  const start = bestStart + 1
  const end = bestStart + length
  return formatExcerpt(path, { start, end, body: lines.slice(bestStart, end).join('\n') })
}
