import { commandText, frameworkAdapter, normalizeFramework } from './adapter.js'
import type { GenerationConfig, ProjectSpec } from './types.js'

const TOKEN_STUB = '/* Design tokens are filled from the approved spec. */\n'

export function generationAllowed(spec: ProjectSpec, config: GenerationConfig): { ok: true } | { ok: false; message: string } {
  if (config.status !== 'approved') return { ok: false, message: 'Approve the generation plan before creating the project.' }
  if (config.specRevision !== spec.revision) return { ok: false, message: 'The generation plan was approved for a different spec revision.' }
  if (!frameworkAdapter(config.framework)) return { ok: false, message: `The ${config.framework} command list is not registered.` }
  if (config.frontendProfileVersion !== undefined && (config.frontendProfileVersion !== 1 || !config.test || !config.devPackages?.length)) return { ok: false, message: 'The approved frontend test profile is incomplete or unsupported.' }
  return { ok: true }
}

export function frameworkConfig(framework: string | null, specRevision: number, status: GenerationConfig['status'] = 'draft', frontendProfile = false): GenerationConfig | null {
  const adapter = frameworkAdapter(framework)
  if (!adapter) return null
  return {
    schemaVersion: 1,
    specRevision,
    framework: adapter.id,
    language: 'typescript',
    styling: adapter.styling,
    data: adapter.data,
    status,
    create: adapter.create,
    install: adapter.install,
    packages: [],
    directories: [...adapter.directories],
    configFiles: adapter.writeTokenStub ? [{ path: adapter.tokenFile, contents: TOKEN_STUB }] : [],
    verify: adapter.verify,
    ...(frontendProfile ? {
      frontendProfileVersion: 1 as const,
      devPackages: ['vitest@4.0.18', 'jsdom@27.4.0', ...(adapter.id === 'vue' ? ['@vitejs/plugin-vue@6.0.5'] : [])],
      test: adapter.id === 'angular'
        ? { command: 'npm', args: ['exec', '--no', '--', 'ng', 'test', '--watch=false'] }
        : { command: 'npm', args: ['exec', '--no', '--', 'vitest', 'run', '--config', 'vitest.generation.mts'] },
      configFiles: [
        ...(adapter.writeTokenStub ? [{ path: adapter.tokenFile, contents: TOKEN_STUB }] : []),
        ...(adapter.id === 'angular' ? [] : [{ path: 'vitest.generation.mts', contents: `import { defineConfig } from 'vitest/config'\n${adapter.id === 'vue' ? "import vue from '@vitejs/plugin-vue'\n" : ''}export default defineConfig({\n  ${adapter.id === 'vue' ? 'plugins: [vue()],' : "esbuild: { jsx: 'automatic' },"}\n  resolve: { alias: { '@': new URL('${adapter.id === 'next' ? '.' : './src'}', import.meta.url).pathname } },\n  test: { environment: 'jsdom', globals: true, include: ['**/*.{test,spec}.{ts,tsx}'], exclude: ['node_modules/**', '.next/**', 'dist/**'] }\n})\n` }])
      ]
    } : {})
  }
}

export function dependencyInstallCommands(config: GenerationConfig): import('./types.js').ShellCommand[] {
  return [
    config.install,
    ...(config.packages.length ? [{ command: 'npm', args: ['install', ...config.packages] }] : []),
    ...(config.frontendProfileVersion === 1 && config.devPackages?.length ? [{ command: 'npm', args: ['install', '--save-dev', ...config.devPackages] }] : [])
  ]
}

export function frontendTestGuidance(config: GenerationConfig | null): string {
  if (!config?.test) return 'Preserve the approved legacy test command and existing test runner.'
  return `Approved frontend test profile ${config.frontendProfileVersion}: ${commandText(config.test)}. Dev dependencies: ${config.devPackages?.join(', ')}. The scaffold provisions the runner; do not install unapproved packages or overwrite existing runner configuration. Use Vitest imports and concrete assertions; Vue tests import SFCs and mount with createApp from vue; Angular tests use TestBed and the Angular CLI test builder. Next unit tests cover client components and pure modules; server routing is checked by production build and browser validation. Do not use node:test, --passWithNoTests, watch mode, or automatic package downloads for generated tests.`
}

export function reactConfig(specRevision: number, status: GenerationConfig['status'] = 'draft'): GenerationConfig {
  return frameworkConfig('react', specRevision, status) as GenerationConfig
}
