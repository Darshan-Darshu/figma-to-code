import type { SpecScreen } from './types.js'

export function repairMissingControl(source: string, detail: string, screen: SpecScreen): string | null {
  const selector = detail.match(/Selector (\[[^\]]+\])/)?.[1] ?? ''
  const actionId = selector.match(/data-action="([^"]+)"/)?.[1]
  if (actionId) {
    const marker = `data-action="${actionId}"`
    if (source.includes(marker)) return null
    const label = screen.actions.find((action) => action.id === actionId)?.name || actionId
    return insertBeforeLastClose(source, `<button type="button" ${marker}>${escapeText(label)}</button>`)
  }
  const fieldPath = selector.match(/data-field="([^"]+)"/)?.[1]
  if (!fieldPath) return null
  const marker = `data-field="${fieldPath}"`
  if (source.includes(marker)) return null
  const name = screen.fields.find((field) => field.path === fieldPath)?.name || fieldPath
  return insertBeforeLastClose(source, `<input ${marker} name="${escapeText(name)}" />`)
}

function insertBeforeLastClose(source: string, element: string): string | null {
  const closers = [...source.matchAll(/<\/(div|main|section|form)>/g)]
  const close = closers[closers.length - 1]
  if (!close || close.index === undefined) return null
  return `${source.slice(0, close.index)}${element}\n${source.slice(close.index)}`
}

function escapeText(value: string): string {
  return value.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] ?? char)
}

export interface AppScreenMount {
  route: string
  component: string
  file: string
  source: string
}

export function repairAppRoutes(appSource: string, screens: AppScreenMount[]): string | null {
  const mounts = screens.filter((screen) => screen.route.startsWith('/') && screen.component && screen.source.trim())
  const missing = mounts.filter((screen) => !appMounts(appSource, screen))
  if (missing.length === 0) return null
  const query = mounts.some((screen) => /@tanstack\/react-query|\buseQuery\s*\(/.test(screen.source))
  const hasRouter = /<Routes[\s>]/.test(appSource)
  const hasQuery = /QueryClientProvider/.test(appSource)
  if (hasRouter && (!query || hasQuery)) return insertRoutes(appSource, missing)
  return renderRouterApp(mounts, query)
}

function appMounts(appSource: string, screen: AppScreenMount): boolean {
  const route = screen.route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const component = screen.component.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`path=["']${route}["']`).test(appSource) && new RegExp(`<${component}\\b`).test(appSource)
}

function insertRoutes(source: string, missing: AppScreenMount[]): string | null {
  let next = source
  for (const screen of missing) {
    const line = importLine(screen)
    if (!next.includes(line)) next = `${line}\n${next}`
    const route = `          <Route path="${screen.route}" element={<${screen.component} />} />`
    if (!next.includes(`path="${screen.route}"`) && next.includes('</Routes>')) next = next.replace('</Routes>', `${route}\n        </Routes>`)
  }
  return next === source ? null : next
}

function renderRouterApp(screens: AppScreenMount[], query: boolean): string {
  const imports = [
    ...(query ? ["import { QueryClient, QueryClientProvider } from '@tanstack/react-query'"] : []),
    "import { BrowserRouter, Route, Routes } from 'react-router-dom'",
    ...screens.map(importLine)
  ]
  const body = [
    ...(query ? ['    <QueryClientProvider client={queryClient}>'] : []),
    '      <BrowserRouter>',
    '        <Routes>',
    ...screens.map((screen) => `          <Route path="${screen.route}" element={<${screen.component} />} />`),
    '        </Routes>',
    '      </BrowserRouter>',
    ...(query ? ['    </QueryClientProvider>'] : [])
  ]
  const client = query ? '\nconst queryClient = new QueryClient()\n' : '\n'
  return `${imports.join('\n')}\n${client}export default function App() {\n  return (\n${body.join('\n')}\n  )\n}\n`
}

function importLine(screen: AppScreenMount): string {
  const specifier = `./${screen.file.replace(/^src\//, '').replace(/\.tsx?$/, '')}`
  if (namedExport(screen.source, screen.component)) return `import { ${screen.component} } from '${specifier}'`
  return `import ${screen.component} from '${specifier}'`
}

function namedExport(source: string, component: string): boolean {
  const name = component.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`export\\s+(?:async\\s+)?function\\s+${name}\\b`).test(source)
    || new RegExp(`export\\s+(?:const|let|var)\\s+${name}\\b`).test(source)
    || new RegExp(`export\\s*\\{[^}]*\\b${name}\\b`).test(source)
}

export function repairKnownIssues(source: string, diagnostic: string, modules: ReadonlyMap<string, string> = new Map()): string | null {
  let next = source
  const suggested = diagnostic.match(/Did you mean to use 'import ([^']+)'/)
  if (suggested?.[1]) {
    const statement = `import ${suggested[1]}`
    const modulePath = statement.match(/from\s+['"]([^'"]+)['"]/)?.[1]
    if (modulePath) {
      const lines = next.split('\n')
      const index = lines.findIndex((line) => line.includes(`'${modulePath}'`) || line.includes(`"${modulePath}"`))
      if (index >= 0 && lines[index] !== `${statement};`) {
        lines[index] = `${statement};`
        next = lines.join('\n')
      }
    }
  }
  const renamed = renameMissingExport(next, diagnostic, modules)
  const namedExportChanged = renamed !== next
  next = renamed
  if (namedExportChanged || ((/queryKey/.test(diagnostic) && /missing/.test(diagnostic)) || /No overload matches this call/.test(diagnostic))) {
    next = rewritePositionalUseQuery(next)
  }
  next = removeUnusedImports(next, diagnostic)
  next = next.split('\n').filter((line) => !/from\s+['"]node-fetch['"]/.test(line)).join('\n')
  return next === source ? null : next
}

export function missingMemberImport(source: string, diagnostic: string): string | null {
  const name = diagnostic.match(/no exported member '([^']+)'/)?.[1] ?? ''
  if (!name) return null
  return findNamedImport(source, name)
}

function renameMissingExport(source: string, diagnostic: string, modules: ReadonlyMap<string, string>): string {
  const name = diagnostic.match(/no exported member '([^']+)'/)?.[1] ?? ''
  const specifier = name ? findNamedImport(source, name) : null
  if (!name || !specifier) return source
  const exported = exportedFunctions(modules.get(specifier) ?? '')
  if (exported.includes(name) || exported.length !== 1) return source
  const replacement = exported[0] ?? ''
  if (!replacement) return source
  return source.replace(new RegExp(`\\b${escapeRegExp(name)}\\b`, 'g'), replacement)
}

function findNamedImport(source: string, name: string): string | null {
  for (const match of source.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/g)) {
    const bindings = (match[1] ?? '').split(',').map((part) => part.trim()).filter(Boolean)
    const direct = bindings.some((binding) => binding === name)
    if (direct && (match[2] ?? '').startsWith('.')) return match[2] ?? null
  }
  return null
}

function exportedFunctions(source: string): string[] {
  const names: string[] = []
  const add = (name: string) => {
    if (/^[A-Za-z_$][\w$]*$/.test(name) && !names.includes(name)) names.push(name)
  }
  for (const match of source.matchAll(/export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)) add(match[1] ?? '')
  for (const match of source.matchAll(/export\s*\{([^}]+)\}/g)) {
    for (const part of (match[1] ?? '').split(',')) {
      const pieces = part.trim().split(/\s+as\s+/)
      add((pieces[1] ?? pieces[0] ?? '').trim())
    }
  }
  return names
}

function rewritePositionalUseQuery(source: string): string {
  return source.replace(/useQuery\(\s*(\[[\s\S]*?\])\s*,\s*([^)]+?)\s*\)/g, 'useQuery({ queryKey: $1, queryFn: $2 })')
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function removeUnusedImports(source: string, diagnostic: string): string {
  const names = [...diagnostic.matchAll(/'([^']+)' is declared but (?:its value is never read|never used)/g)].map((match) => match[1] ?? '').filter(Boolean)
  let next = source
  for (const name of names) next = removeImportedName(next, name)
  return removeUnusedBindings(next, names)
}

function removeUnusedBindings(source: string, names: string[]): string {
  let next = source
  for (const name of names) {
    next = next.replace(/^([ \t]*)(const|let|var)\s*\{([^}]*)\}\s*=\s*([^;\n]+);?/gm, (match, indent: string, kind: string, inside: string, expr: string) => {
      const parts = inside.split(',').map((part) => part.trim()).filter(Boolean)
      const kept = parts.filter((part) => localBinding(part) !== name)
      if (kept.length === parts.length) return match
      if (kept.length === 0) return `${indent}${expr.trim()};`
      return `${indent}${kind} { ${kept.join(', ')} } = ${expr.trim()};`
    })
    next = next.replace(new RegExp(`^([ \\t]*)(const|let|var)\\s+${escapeRegExp(name)}\\s*=\\s*([^;\\n]+);?`, 'gm'), (_match, indent: string, _kind: string, expr: string) => `${indent}${expr.trim()};`)
  }
  return next
}

function localBinding(part: string): string {
  const withoutDefault = (part.split('=')[0] ?? part).trim()
  const alias = withoutDefault.includes(':') ? (withoutDefault.split(':').pop() ?? withoutDefault) : withoutDefault
  return alias.trim().replace(/^\.\.\./, '').split(/\s+/).pop() ?? ''
}

function removeImportedName(source: string, name: string): string {
  const lines = source.split('\n').flatMap((line) => {
    const trimmed = line.trim()
    if (!trimmed.startsWith('import ') || !new RegExp(`\\b${name}\\b`).test(trimmed)) return [line]
    if (new RegExp(`^import\\s+${name}\\s+from\\s+`).test(trimmed)) return []
    if (new RegExp(`^import\\s+${name}\\s*,`).test(trimmed)) return [line.replace(new RegExp(`\\b${name}\\s*,\\s*`), '')]
    if (!trimmed.includes('{')) return [line]
    const updated = line.replace(new RegExp(`\\b${name}\\s*,\\s*`), '').replace(new RegExp(`,\\s*${name}\\b`), '')
    if (/import\s*\{\s*\}/.test(updated)) return []
    return [updated]
  })
  return lines.join('\n')
}

