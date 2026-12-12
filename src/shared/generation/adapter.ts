import type { ShellCommand } from './types.js'

export const REACT_DIRECTORIES = ['src/components/ui', 'src/components/screens', 'src/lib/api', 'src/lib/tokens']
export const REACT_TOKEN_FILE = 'src/lib/tokens/tokens.css'
export const REACT_CREATE: ShellCommand = { command: 'npm', args: ['create', 'vite@latest', '.', '--', '--template', 'react-ts'] }
export const REACT_INSTALL: ShellCommand = { command: 'npm', args: ['install'] }
export const REACT_VERIFY: ShellCommand = { command: 'npm', args: ['run', 'build'] }

const VUE_CREATE: ShellCommand = { command: 'npm', args: ['create', 'vite@latest', '.', '--', '--template', 'vue-ts'] }
const NEXT_CREATE: ShellCommand = {
  command: 'npx',
  args: ['create-next-app@latest', '.', '--typescript', '--eslint', '--app', '--no-src-dir', '--tailwind', '--use-npm', '--import-alias', '@/*', '--yes']
}
const ANGULAR_CREATE: ShellCommand = {
  command: 'npx',
  args: ['-y', '@angular/cli@21.2.27', 'new', 'temp', '--directory', '.', '--routing', '--style', 'css', '--ssr', 'false', '--skip-git', '--skip-tests', '--test-runner', 'vitest', '--file-name-style-guide', '2016', '--defaults']
}

const MARKERS = 'Put data-screen on the screen root, data-field on each field, and data-action on each action, using the ids from the spec.'
const SHARED = [
  'Use TypeScript.',
  'Write only the files named by the task.',
  'Do not add a dependency that is not in the approved command list.',
  MARKERS
]

export type FrameworkId = 'react' | 'next' | 'vue' | 'angular'

export function normalizeFramework(value: string | null | undefined): FrameworkId | null {
  const name = value?.trim().toLowerCase().replace(/\s+/g, '')
  if (name === 'react' || name === 'react.js' || name === 'reactjs') return 'react'
  if (name === 'vue' || name === 'vue.js' || name === 'vuejs') return 'vue'
  if (name === 'next' || name === 'next.js' || name === 'nextjs') return 'next'
  if (name === 'angular') return 'angular'
  return null
}

export function packageFramework(packageJson: string): FrameworkId | null {
  try {
    const value = JSON.parse(packageJson)
    const dependencies = { ...value.dependencies, ...value.devDependencies }
    if (dependencies.next) return 'next'
    if (dependencies['@angular/core']) return 'angular'
    if (dependencies.vue) return 'vue'
    if (dependencies.react) return 'react'
  } catch {}
  return null
}

export function frameworkLaunch(framework: string): ShellCommand {
  if (framework === 'next') return { command: 'npm', args: ['run', 'dev', '--', '--hostname', '127.0.0.1', '--port', '5173'] }
  if (framework === 'angular') return { command: 'npm', args: ['run', 'start', '--', '--host', '127.0.0.1', '--port', '5173'] }
  return { command: 'npm', args: ['run', 'dev', '--', '--host', '127.0.0.1', '--port', '5173', '--strictPort'] }
}

export interface ScreenTarget {
  name: string
  route: string | null
}

export interface FrameworkAdapter {
  id: FrameworkId
  label: string
  directories: string[]
  create: ShellCommand
  install: ShellCommand
  verify: ShellCommand
  tokenFile: string
  tokenFiles: string[]
  writeTokenStub: boolean
  styling: 'css' | 'tailwind'
  data: 'fetch' | 'httpclient'
  rules: string[]
  readyGroups: string[][]
  extraPaths: string[]
  formFiles: (screen: ScreenTarget) => string[]
  apiFile: (apiPath: string) => string
  errorFiles: (screen: ScreenTarget) => string[]
  navigationFiles: (screen: ScreenTarget) => string[]
  sectionFiles: (screen: ScreenTarget, className: string) => string[]
  screenFiles: (screen: ScreenTarget) => string[]
  componentFiles: (name: string) => string[]
}

export function frontendTestProfile(framework: string): { test: ShellCommand; packages: string[]; configFiles: { path: string; contents: string }[] } {
  const packages = ['vitest@4.0.18', 'jsdom@27.4.0']
  if (framework === 'angular') return { test: { command: 'npm', args: ['exec', '--no', '--', 'ng', 'test', '--watch=false'] }, packages, configFiles: [] }
  const contents = [
    "import { defineConfig } from 'vitest/config'",
    ...(framework === 'vue' ? ["import vue from '@vitejs/plugin-vue'"] : []),
    'export default defineConfig({',
    ...(framework === 'vue' ? ['  plugins: [vue()],'] : []),
    "  resolve: { alias: { '@': new URL('.', import.meta.url).pathname } },",
    "  esbuild: { jsx: 'automatic' },",
    "  test: { environment: 'jsdom', globals: true, include: ['{src,app,components,lib,tests}/**/*.{test,spec}.{ts,tsx}'] }",
    '})', ''
  ].join('\n')
  return { test: { command: 'npm', args: ['exec', '--no', '--', 'vitest', 'run', '--config', 'vitest.config.ts'] }, packages, configFiles: [{ path: 'vitest.config.ts', contents }] }
}

export function commandText(command: ShellCommand): string {
  return [command.command, ...command.args].join(' ')
}

export function reactRules(): string[] {
  return frameworkAdapter('react')?.rules ?? []
}

export function pascalName(value: string): string {
  const parts = value.split(/[^A-Za-z0-9]+/).filter(Boolean)
  const name = parts.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('')
  return name || 'Screen'
}

export function screenComponentFile(name: string): string {
  return reactScreen(name)[0] ?? `src/components/screens/${pascalName(name)}Screen.tsx`
}

export function screenStyleFile(name: string): string {
  return `src/components/screens/${pascalName(name)}Screen.css`
}

export function sectionComponentFile(screenName: string, className: string): string {
  return `src/components/screens/${pascalName(screenName)}${pascalName(className)}.tsx`
}

export function projectReady(framework: string | null, entries: Set<string>, packageJson?: string): boolean {
  const adapter = frameworkAdapter(framework)
  if (!adapter || !entries.has('package.json')) return false
  if (packageJson !== undefined && packageFramework(packageJson) !== adapter.id) return false
  return adapter.readyGroups.every((group) => group.some((name) => entries.has(name)))
}

export function frameworkAdapter(framework: string | null): FrameworkAdapter | null {
  framework = normalizeFramework(framework)
  if (framework === 'react') return reactAdapter()
  if (framework === 'next') return nextAdapter()
  if (framework === 'vue') return vueAdapter()
  if (framework === 'angular') return angularAdapter()
  return null
}

export function adapterFor(framework: string | null): FrameworkId | null {
  return frameworkAdapter(framework)?.id ?? null
}

export function nextPageFile(name: string, route: string | null): string {
  const segment = routeSegments(route, name)
  return segment ? `app/${segment}/page.tsx` : 'app/page.tsx'
}

function reactAdapter(): FrameworkAdapter {
  return {
    id: 'react',
    label: 'React',
    directories: REACT_DIRECTORIES,
    create: REACT_CREATE,
    install: REACT_INSTALL,
    verify: REACT_VERIFY,
    tokenFile: REACT_TOKEN_FILE,
    tokenFiles: [REACT_TOKEN_FILE],
    writeTokenStub: true,
    styling: 'css',
    data: 'fetch',
    rules: ['Use TypeScript.', 'Style with CSS.', 'Call APIs with fetch.', ...SHARED.slice(1)],
    readyGroups: [['vite.config.ts', 'vite.config.js']],
    extraPaths: [],
    formFiles: (screen) => [`src/components/screens/${pascalName(screen.name)}Form.tsx`],
    apiFile: (apiPath) => `src/lib/api/${apiSlug(apiPath)}`,
    errorFiles: (screen) => [`src/components/screens/${pascalName(screen.name)}Error.tsx`],
    navigationFiles: (screen) => [screenComponentFile(screen.name)],
    sectionFiles: (screen, className) => [sectionComponentFile(screen.name, className)],
    screenFiles: (screen) => reactScreen(screen.name),
    componentFiles: (name) => [`src/components/ui/${pascalName(name)}.tsx`]
  }
}

function vueAdapter(): FrameworkAdapter {
  const directories = REACT_DIRECTORIES
  return {
    id: 'vue',
    label: 'Vue',
    directories,
    create: VUE_CREATE,
    install: REACT_INSTALL,
    verify: REACT_VERIFY,
    tokenFile: REACT_TOKEN_FILE,
    tokenFiles: [REACT_TOKEN_FILE],
    writeTokenStub: true,
    styling: 'css',
    data: 'fetch',
    rules: [
      'Use TypeScript.',
      'Style with CSS inside the component.',
      'Call APIs with fetch.',
      'Use Vue 3 single-file components.',
      ...SHARED.slice(1)
    ],
    readyGroups: [['vite.config.ts', 'vite.config.js']],
    extraPaths: [],
    formFiles: (screen) => [`src/components/screens/${pascalName(screen.name)}Form.vue`],
    apiFile: (apiPath) => `src/lib/api/${apiSlug(apiPath)}`,
    errorFiles: (screen) => [`src/components/screens/${pascalName(screen.name)}Error.vue`],
    navigationFiles: (screen) => [`src/components/screens/${pascalName(screen.name)}Screen.vue`],
    sectionFiles: (screen, className) => [`src/components/screens/${pascalName(screen.name)}${pascalName(className)}.vue`],
    screenFiles: (screen) => [`src/components/screens/${pascalName(screen.name)}Screen.vue`],
    componentFiles: (name) => [`src/components/ui/${pascalName(name)}.vue`]
  }
}

function nextAdapter(): FrameworkAdapter {
  return {
    id: 'next',
    label: 'Next.js',
    directories: ['app', 'components/ui', 'components/screens', 'lib/api'],
    create: NEXT_CREATE,
    install: REACT_INSTALL,
    verify: REACT_VERIFY,
    tokenFile: 'app/globals.css',
    tokenFiles: ['app/globals.css'],
    writeTokenStub: false,
    styling: 'tailwind',
    data: 'fetch',
    rules: [
      'Use TypeScript.',
      'Style with Tailwind utility classes.',
      'Do not add a CSS module or a companion stylesheet.',
      'Call APIs with fetch.',
      "Mark interactive pages with 'use client'.",
      ...SHARED.slice(1)
    ],
    readyGroups: [['next.config.ts', 'next.config.mjs', 'next.config.js']],
    extraPaths: [],
    formFiles: (screen) => [`components/screens/${pascalName(screen.name)}Form.tsx`],
    apiFile: (apiPath) => `lib/api/${apiSlug(apiPath)}`,
    errorFiles: (screen) => [`components/screens/${pascalName(screen.name)}Error.tsx`],
    navigationFiles: (screen) => [nextPageFile(screen.name, screen.route)],
    sectionFiles: (screen, className) => [`components/screens/${pascalName(screen.name)}${pascalName(className)}.tsx`],
    screenFiles: (screen) => [nextPageFile(screen.name, screen.route)],
    componentFiles: (name) => [`components/ui/${pascalName(name)}.tsx`]
  }
}

function angularAdapter(): FrameworkAdapter {
  return {
    id: 'angular',
    label: 'Angular',
    directories: ['src/app/ui', 'src/app/screens', 'src/app/api', 'src/app/tokens'],
    create: ANGULAR_CREATE,
    install: REACT_INSTALL,
    verify: REACT_VERIFY,
    tokenFile: 'src/app/tokens/tokens.css',
    tokenFiles: ['src/app/tokens/tokens.css', 'angular.json'],
    writeTokenStub: true,
    styling: 'css',
    data: 'httpclient',
    rules: [
      'Use TypeScript.',
      'Style with CSS.',
      'Call APIs with HttpClient.',
      'Use standalone components.',
      'Add src/app/tokens/tokens.css to the styles array in angular.json.',
      ...SHARED.slice(1)
    ],
    readyGroups: [['angular.json']],
    extraPaths: ['src/app/app.routes.ts', 'angular.json'],
    formFiles: (screen) => angularComponent('screens', `${kebabName(screen.name)}-form`),
    apiFile: (apiPath) => `src/app/api/${apiSlug(apiPath)}`,
    errorFiles: (screen) => angularComponent('screens', `${kebabName(screen.name)}-error`),
    navigationFiles: (screen) => angularComponent('screens', kebabName(screen.name)),
    sectionFiles: (screen, className) => angularComponent('screens', `${kebabName(screen.name)}-${kebabName(className)}`),
    screenFiles: (screen) => [
      ...angularComponent('screens', kebabName(screen.name)),
      ...(screen.route?.trim() ? ['src/app/app.routes.ts'] : [])
    ],
    componentFiles: (name) => angularComponent('ui', kebabName(name))
  }
}

function reactScreen(name: string): string[] {
  return [screenPath(name), screenStyleFile(name)]
}

function screenPath(name: string): string {
  return `src/components/screens/${pascalName(name)}Screen.tsx`
}

function angularComponent(folder: string, name: string): string[] {
  const base = `src/app/${folder}/${name}/${name}.component`
  return [`${base}.ts`, `${base}.html`, `${base}.css`]
}

function kebabName(value: string): string {
  const parts = value.split(/[^A-Za-z0-9]+/).filter(Boolean)
  const raw = parts.map((part) => part.replace(/([a-z0-9])([A-Z])/g, '$1-$2')).join('-').toLowerCase()
  return raw.replace(/[^a-z0-9-]+/g, '').replace(/^-|-$/g, '') || 'screen'
}

export function routeSegments(route: string | null, name: string): string {
  const raw = route?.trim() ?? ''
  const source = raw ? raw : slugOf(name)
  const parts = source.split('/').filter(Boolean).map((part) => {
    if (part.startsWith(':')) {
      const param = part.slice(1).replace(/[^A-Za-z0-9_]/g, '') || 'id'
      return `[${param}]`
    }
    const cleaned = part.replace(/[^A-Za-z0-9_-]+/g, '')
    return cleaned || slugOf(part)
  })
  return parts.join('/')
}

function apiSlug(apiPath: string): string {
  const parts = apiPath.split('/').filter(Boolean)
  const name = parts.length >= 3 ? parts[parts.length - 2] : parts[parts.length - 1]
  return `${slugOf(name ?? 'api')}.ts`
}

function slugOf(value: string | undefined): string {
  return (value ?? 'screen').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'screen'
}
