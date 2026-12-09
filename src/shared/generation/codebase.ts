export interface CodebaseSnapshot {
  packageJson?: string
  entries: string[]
  filePaths?: string[]
  files?: Record<string, string>
}

export function summarizeCodebase(snapshot: CodebaseSnapshot): string {
  const parsed = readPackage(snapshot.packageJson)
  if (!parsed && snapshot.entries.length === 0) return ''
  const lines: string[] = []
  if (parsed?.name) lines.push(`Package: ${parsed.name}`)
  if (parsed?.framework) lines.push(`Detected framework: ${parsed.framework}`)
  if (parsed?.dependencies.length) lines.push(`Dependencies: ${parsed.dependencies.join(', ')}`)
  const folders = snapshot.entries.filter((entry) => entry && !entry.split('/').includes('node_modules') && !entry.startsWith('.'))
  if (folders.length > 0) lines.push(`Folders: ${folders.slice(0, 40).join(', ')}`)
  return lines.join('\n')
}

function readPackage(text: string | undefined): { name: string; framework: string; dependencies: string[] } | null {
  if (!text) return null
  try {
    const value = JSON.parse(text) as { name?: unknown; dependencies?: unknown; devDependencies?: unknown }
    const dependencies = keys(value.dependencies).concat(keys(value.devDependencies))
    return {
      name: typeof value.name === 'string' ? value.name : '',
      framework: detectFramework(dependencies),
      dependencies: dependencies.slice(0, 24)
    }
  } catch {
    return null
  }
}

function detectFramework(dependencies: string[]): string {
  if (dependencies.includes('next')) return 'Next.js'
  if (dependencies.includes('@angular/core')) return 'Angular'
  if (dependencies.includes('vue')) return 'Vue'
  if (dependencies.includes('react')) return 'React'
  return ''
}

function keys(value: unknown): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  return Object.keys(value)
}
