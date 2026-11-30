import path from 'node:path'
import { commandText } from './adapter.js'
import type { GenerationConfig, ShellCommand } from './types.js'

export const DEV_SERVER: ShellCommand = {
  command: 'npm',
  args: ['run', 'dev', '--', '--host', '127.0.0.1', '--port', '5173', '--strictPort']
}

export const BROWSER_ACTIONS = new Set(['start', 'stop', 'open', 'fill', 'click', 'url', 'text', 'visible', 'screenshot', 'preview'])

export function safeRelative(relative: string): boolean {
  if (relative === '.') return true
  if (!relative || path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) return false
  return true
}

export function reviewEdit(relative: string, allow: readonly string[]): string | null {
  if (!safeRelative(relative) || relative === '.') return `Rejected ${relative}.`
  if (!allow.includes(relative)) return `Rejected ${relative}.`
  return null
}

export function reviewRead(relative: string): string | null {
  if (!safeRelative(relative) || relative === '.') return `Rejected ${relative}.`
  return null
}

const PACKAGE_NAME = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/

export function packageName(specifier: string): string | null {
  const trimmed = specifier.trim()
  if (!trimmed || trimmed.startsWith('.') || trimmed.startsWith('/') || trimmed.startsWith('node:')) return null
  const parts = trimmed.split('/')
  const name = trimmed.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0] ?? ''
  return PACKAGE_NAME.test(name) ? name : null
}

export function missingPackages(text: string): string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(/(?:Cannot find module|Failed to resolve import|Could not resolve)\s+['"]([^'"]+)['"]/g)) {
    const name = packageName(match[1] ?? '')
    if (name && name !== 'node-fetch') found.add(name)
  }
  return [...found]
}

export function reviewShell(role: 'model' | 'session', command: string, args: readonly string[], config: GenerationConfig): string | null {
  const line = [command, ...args].join(' ')
  if (role === 'model') return line === commandText(config.verify) ? null : 'Only the project check command can run.'
  if (command === 'npm' && args[0] === 'install' && args.length > 1 && args.slice(1).every((item) => packageName(item) === item)) return null
  const allowed = sessionCommands(config)
  return allowed.includes(line) ? null : 'Rejected command.'
}

export function sessionCommands(config: GenerationConfig): string[] {
  const commands = [commandText(config.create), commandText(config.install), commandText(config.verify), commandText(DEV_SERVER)]
  if (config.packages.length > 0) commands.push(['npm', 'install', ...config.packages].join(' '))
  return commands
}

export function reviewEnsureDir(relative: string, directories: readonly string[]): string | null {
  if (!safeRelative(relative) || relative === '.') return `Rejected ${relative}.`
  if (directories.includes(relative) || relative === '.generation' || relative.startsWith('.generation/')) return null
  return `Rejected ${relative}.`
}

export function reviewBrowser(input: Record<string, string>): string | null {
  if (!BROWSER_ACTIONS.has(input.action ?? '')) return 'Rejected browser action.'
  if (input.url && !input.url.startsWith('http://127.0.0.1:5173')) return 'Rejected url.'
  if (input.path && (!safeRelative(input.path) || !input.path.startsWith('.generation/screenshots/'))) return `Rejected ${input.path}.`
  return null
}

export function reviewGit(paths: readonly string[]): string | null {
  for (const file of paths) {
    if (!safeRelative(file) || file === '.') return `Rejected ${file}.`
  }
  return null
}

export function splitArgs(value: string | undefined): string[] {
  if (!value) return []
  return value.split('\n').filter((item) => item.length > 0)
}
