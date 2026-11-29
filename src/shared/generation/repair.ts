export function repairKnownIssues(source: string, diagnostic: string): string | null {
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
  if ((/queryKey/.test(diagnostic) && /missing/.test(diagnostic)) || /No overload matches this call/.test(diagnostic)) {
    const replaced = next.replace(/useQuery\(\s*(\[[\s\S]*?\])\s*,\s*([^)]+?)\s*\)/g, 'useQuery({ queryKey: $1, queryFn: $2 })')
    if (replaced !== next) next = replaced
  }
  next = removeUnusedImports(next, diagnostic)
  next = next.split('\n').filter((line) => !/from\s+['"]node-fetch['"]/.test(line)).join('\n')
  return next === source ? null : next
}

function removeUnusedImports(source: string, diagnostic: string): string {
  const names = [...diagnostic.matchAll(/'([^']+)' is declared but (?:its value is never read|never used)/g)].map((match) => match[1] ?? '').filter(Boolean)
  let next = source
  for (const name of names) next = removeImportedName(next, name)
  return next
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

