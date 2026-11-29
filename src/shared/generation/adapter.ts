import type { ShellCommand } from './types.js'

export const REACT_DIRECTORIES = ['src/components/ui', 'src/components/screens', 'src/lib/api', 'src/lib/tokens']
export const REACT_TOKEN_FILE = 'src/lib/tokens/tokens.css'
export const REACT_CREATE: ShellCommand = { command: 'npm', args: ['create', 'vite@latest', '.', '--', '--template', 'react-ts'] }
export const REACT_INSTALL: ShellCommand = { command: 'npm', args: ['install'] }
export const REACT_VERIFY: ShellCommand = { command: 'npm', args: ['run', 'build'] }

export function commandText(command: ShellCommand): string {
  return [command.command, ...command.args].join(' ')
}

export function reactRules(): string[] {
  return [
    'Use TypeScript.',
    'Style with CSS.',
    'Call APIs with fetch.',
    'Write only the files named by the task.',
    'Do not add a dependency that is not in the approved command list.',
    'Put data-screen on the screen root, data-field on each field, and data-action on each action, using the ids from the spec.'
  ]
}

export interface FrameworkAdapter {
  id: 'react'
  directories: string[]
  create: ShellCommand
  install: ShellCommand
  verify: ShellCommand
  tokenFile: string
  rules: string[]
}

export function frameworkAdapter(framework: string | null): FrameworkAdapter | null {
  if (framework !== 'react') return null
  return {
    id: 'react',
    directories: REACT_DIRECTORIES,
    create: REACT_CREATE,
    install: REACT_INSTALL,
    verify: REACT_VERIFY,
    tokenFile: REACT_TOKEN_FILE,
    rules: reactRules()
  }
}

export function adapterFor(framework: string | null): 'react' | null {
  return frameworkAdapter(framework)?.id ?? null
}
