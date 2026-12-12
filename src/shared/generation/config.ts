import { frontendTestProfile, frameworkAdapter } from './adapter.js'
import { backendProfile, backendSetup } from './backend-profile.js'
import type { GenerationConfig, ProjectSpec } from './types.js'

const TOKEN_STUB = '/* Design tokens are filled from the approved spec. */\n'

export function generationAllowed(spec: ProjectSpec, config: GenerationConfig): { ok: true } | { ok: false; message: string } {
  if (config.status !== 'approved') return { ok: false, message: 'Approve the generation plan before creating the project.' }
  if (config.specRevision !== spec.revision) return { ok: false, message: 'The generation plan was approved for a different spec revision.' }
  if (config.sourceKind === 'api') {
    const profile = backendProfile(config.framework)
    if (!profile || config.language !== (profile.language === 'nodejs' ? 'typescript' : profile.language) || JSON.stringify(config.verify) !== JSON.stringify(profile.build) || JSON.stringify(config.test) !== JSON.stringify(profile.test) || JSON.stringify(config.setupCommands) !== JSON.stringify(backendSetup(profile))) return { ok: false, message: 'The backend profile or native setup/validation commands are invalid.' }
    return { ok: true }
  }
  const adapter = frameworkAdapter(config.framework)
  if (!adapter) return { ok: false, message: `The ${config.framework} command list is not registered.` }
  if (config.framework !== adapter.id || config.language !== 'typescript' || config.styling !== adapter.styling || config.data !== adapter.data || JSON.stringify(config.verify) !== JSON.stringify(adapter.verify)) return { ok: false, message: 'The selected frontend framework, styling, data access, or build command is inconsistent.' }
  if (config.frontendProfileVersion !== undefined) {
    const profile = frontendTestProfile(adapter.id)
    if (config.frontendProfileVersion !== 1 || JSON.stringify(config.test) !== JSON.stringify(profile.test) || JSON.stringify(config.create) !== JSON.stringify(adapter.create) || JSON.stringify(config.install) !== JSON.stringify(adapter.install) || JSON.stringify(config.packages) !== JSON.stringify(profile.packages) || config.setupCommands?.length) return { ok: false, message: 'The approved frontend setup or nonwatch test profile is invalid.' }
    for (const file of profile.configFiles) if (!config.configFiles.some((entry) => entry.path === file.path && entry.contents === file.contents)) return { ok: false, message: `The approved frontend runner config ${file.path} is missing or invalid.` }
  }
  return { ok: true }
}

export function frameworkConfig(framework: string | null, specRevision: number, status: GenerationConfig['status'] = 'draft'): GenerationConfig | null {
  const adapter = frameworkAdapter(framework)
  if (!adapter) return null
  const profile = frontendTestProfile(adapter.id)
  return {
    frontendProfileVersion: 1,
    schemaVersion: 1,
    specRevision,
    framework: adapter.id,
    language: 'typescript',
    styling: adapter.styling,
    data: adapter.data,
    status,
    create: adapter.create,
    install: adapter.install,
    packages: [...profile.packages],
    directories: [...adapter.directories],
    configFiles: [...(adapter.writeTokenStub ? [{ path: adapter.tokenFile, contents: TOKEN_STUB }] : []), ...profile.configFiles],
    test: profile.test,
    verify: adapter.verify
  }
}

export function reactConfig(specRevision: number, status: GenerationConfig['status'] = 'draft'): GenerationConfig {
  return frameworkConfig('react', specRevision, status) as GenerationConfig
}
