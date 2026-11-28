import { REACT_CREATE, REACT_DIRECTORIES, REACT_INSTALL, REACT_TOKEN_FILE, REACT_VERIFY } from './adapter.js'
import type { GenerationConfig, ProjectSpec } from './types.js'

export function generationAllowed(spec: ProjectSpec, config: GenerationConfig): { ok: true } | { ok: false; message: string } {
  if (config.status !== 'approved') return { ok: false, message: 'Approve the generation plan before creating the project.' }
  if (config.specRevision !== spec.revision) return { ok: false, message: 'The generation plan was approved for a different spec revision.' }
  if (config.framework !== 'react') return { ok: false, message: `The ${config.framework} command list is not registered.` }
  return { ok: true }
}

export function reactConfig(specRevision: number, status: GenerationConfig['status'] = 'draft'): GenerationConfig {
  return {
    schemaVersion: 1,
    specRevision,
    framework: 'react',
    language: 'typescript',
    styling: 'css',
    data: 'fetch',
    status,
    create: REACT_CREATE,
    install: REACT_INSTALL,
    packages: [],
    directories: [...REACT_DIRECTORIES],
    configFiles: [{ path: REACT_TOKEN_FILE, contents: '/* Design tokens are filled from the approved spec. */\n' }],
    verify: REACT_VERIFY
  }
}
