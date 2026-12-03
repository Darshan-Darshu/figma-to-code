import { frameworkAdapter } from './adapter.js'
import type { GenerationConfig, ProjectSpec } from './types.js'

const TOKEN_STUB = '/* Design tokens are filled from the approved spec. */\n'

export function generationAllowed(spec: ProjectSpec, config: GenerationConfig): { ok: true } | { ok: false; message: string } {
  if (config.status !== 'approved') return { ok: false, message: 'Approve the generation plan before creating the project.' }
  if (config.specRevision !== spec.revision) return { ok: false, message: 'The generation plan was approved for a different spec revision.' }
  if (!frameworkAdapter(config.framework)) return { ok: false, message: `The ${config.framework} command list is not registered.` }
  return { ok: true }
}

export function frameworkConfig(framework: string | null, specRevision: number, status: GenerationConfig['status'] = 'draft'): GenerationConfig | null {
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
    verify: adapter.verify
  }
}

export function reactConfig(specRevision: number, status: GenerationConfig['status'] = 'draft'): GenerationConfig {
  return frameworkConfig('react', specRevision, status) as GenerationConfig
}
