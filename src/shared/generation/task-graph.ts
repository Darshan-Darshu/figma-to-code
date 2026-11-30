import { REACT_TOKEN_FILE } from './adapter.js'
import type { DesignToken, GenerationTask, PlanLink, ProjectSpec, RegistryComponent, Requirement, SpecScreen, TaskGraph, TaskPhase } from './types.js'

export interface TaskGraphOptions {
  framework?: string | null
  requirements?: Requirement[]
  tokens?: DesignToken[]
  components?: RegistryComponent[]
  links?: PlanLink[]
}

export function compileTaskGraph(spec: ProjectSpec, options: TaskGraphOptions = {}): TaskGraph {
  const framework = options.framework === undefined ? 'react' : options.framework
  const useAdapter = framework === 'react'
  const requirements = options.requirements
  const links = options.links ?? []
  const tasks: GenerationTask[] = []
  if (useAdapter) {
    tasks.push(
      scaffold('create-project', 'Create the project', [], 'REQ-react-create', requirements),
      scaffold('install-packages', 'Install packages', ['create-project'], 'REQ-react-install', requirements),
      scaffold('write-structure', 'Structure the project', ['install-packages'], 'REQ-react-structure', requirements),
      scaffold('write-config', 'Add config', ['write-structure'], 'REQ-react-config', requirements),
      scaffold('empty-build', 'Empty project check', ['write-config'], 'REQ-react-verify', requirements, { checks: ['empty-build'] })
    )
  }
  const anchor = tasks[tasks.length - 1]?.id ?? ''
  const hasTokens = (options.tokens?.length ?? 0) > 0 || (requirements ?? []).some((item) => item.id === 'REQ-design-tokens' && item.acceptanceCriteria.length > 0)
  let previous = anchor
  if (useAdapter && hasTokens) {
    tasks.push(task('design-tokens', 'Implement design tokens', 'ui', 'foundation', anchor ? [anchor] : [], {
      files: [REACT_TOKEN_FILE],
      checks: ['design-tokens'],
      ...cite(requirements, ['REQ-design-tokens'])
    }))
    previous = 'design-tokens'
  }
  for (const screen of spec.screens) {
    const pieces = screenTasks(screen, previous, useAdapter, requirements, links)
    tasks.push(...pieces)
    if (pieces.length > 0) previous = pieces[pieces.length - 1]?.id ?? previous
  }
  for (const component of options.components ?? []) {
    if (!useAdapter) continue
    tasks.push(task(`component-${slugOf(component.name)}`, `Implement ${component.name}`, 'ui', 'screen', anchor ? [anchor] : [], {
      files: [`src/components/ui/${pascalName(component.name)}.tsx`],
      checks: ['component-file'],
      ...cite(requirements, [`REQ-component-${component.id}`])
    }))
  }
  return { schemaVersion: 1, specRevision: spec.revision, tasks }
}

export function renderTaskPlan(graph: TaskGraph): string {
  const lines = ['# Implementation plan', '']
  graph.tasks.forEach((item, index) => {
    const files = item.files.length > 0 ? ` (${item.files.join(', ')})` : ''
    lines.push(`${index + 1}. ${item.id} — ${item.title}${files}`)
  })
  lines.push('')
  return lines.join('\n')
}

function screenTasks(screen: SpecScreen, previousId: string, useAdapter: boolean, requirements: Requirement[] | undefined, links: PlanLink[]): GenerationTask[] {
  const ids = pieceIds(screen.name)
  const pascal = pascalName(screen.name)
  const cited = cite(requirements, screenRequirementIds(requirements ?? [], screen.id, links))
  const pieces: GenerationTask[] = []
  let previous = previousId
  const depend = (): string[] => (previous ? [previous] : [])
  if (screen.fields.length > 0) {
    pieces.push(task(ids.form, `${screen.name} form`, 'ui', 'screen', depend(), {
      screenId: screen.id,
      files: useAdapter ? [`src/components/screens/${pascal}Form.tsx`] : [],
      checks: [ids.fieldCheck],
      ...cited
    }))
    previous = ids.form
  }
  const call = screen.actions.find((action) => action.call)
  if (call?.call) {
    pieces.push(task(ids.submit, `${screen.name} submit`, 'integration', 'screen', depend(), {
      screenId: screen.id,
      operationIds: [call.call.operationId],
      files: useAdapter ? [`src/lib/api/${apiFileName(call.call.path)}`] : [],
      checks: [ids.requestCheck],
      ...cited
    }))
    previous = ids.submit
  }
  screen.actions.filter((action) => action.call).slice(1).forEach((action, index) => {
    const call = action.call
    if (!call) return
    const id = `${ids.submit}-${index + 2}`
    pieces.push(task(id, `${screen.name} ${action.name}`, 'integration', 'screen', depend(), {
      screenId: screen.id,
      operationIds: [call.operationId],
      files: useAdapter ? [`src/lib/api/${apiFileName(call.path)}`] : [],
      checks: [`${ids.requestCheck}-${index + 2}`],
      ...cited
    }))
    previous = id
  })
  screen.queries.forEach((query, index) => {
    const slug = slugOf(screen.name)
    const id = index === 0 ? `${slug}-query` : `${slug}-query-${index + 1}`
    pieces.push(task(id, `${screen.name} ${query.name}`, 'integration', 'screen', depend(), {
      screenId: screen.id,
      operationIds: [query.operationId],
      files: useAdapter ? [`src/lib/api/${apiFileName(query.path)}`] : [],
      checks: [index === 0 ? `${slug}-query` : `${slug}-query-${index + 1}`],
      ...cited
    }))
    previous = id
  })
  if (screen.frames.some((frame) => frame.role === 'error')) {
    pieces.push(task(ids.error, 'Error frame', 'ui', 'screen', depend(), {
      screenId: screen.id,
      files: useAdapter ? [`src/components/screens/${pascal}Error.tsx`] : [],
      checks: [ids.errorCheck],
      ...cited
    }))
    previous = ids.error
  }
  if (screen.actions.some((action) => action.onSuccess.some((step) => step.startsWith('navigate ')))) {
    pieces.push(task(ids.navigate, 'Success navigation', 'ui', 'screen', depend(), {
      screenId: screen.id,
      files: useAdapter ? [`src/components/screens/${pascal}Screen.tsx`] : [],
      checks: [ids.navigateCheck],
      ...cited
    }))
    previous = ids.navigate
  }
  for (const region of screen.regions ?? []) {
    if (region.kind !== 'section' && region.kind !== 'cards' && region.kind !== 'chart') continue
    const id = `${slugOf(screen.name)}-section-${region.className}`
    pieces.push(task(id, `${screen.name} ${region.name}`, 'ui', 'screen', depend(), {
      screenId: screen.id,
      files: useAdapter ? [sectionComponentFile(screen.name, region.className)] : [],
      checks: [id],
      ...cited
    }))
    previous = id
  }
  pieces.push(task(ids.screen, `${screen.name} screen`, 'ui', 'screen', depend(), {
    screenId: screen.id,
    files: useAdapter ? [screenComponentFile(screen.name), screenStyleFile(screen.name)] : [],
    checks: [ids.layoutCheck],
    ...cited
  }))
  previous = ids.screen
  if (pieces.length > 0) {
    pieces.push(task(ids.checks, `${screen.name} checks`, 'verify', 'verification', depend(), {
      screenId: screen.id,
      checks: [ids.buildCheck],
      ...cited
    }))
  }
  return pieces
}

function screenRequirementIds(requirements: Requirement[], screenId: string, links: PlanLink[]): string[] {
  const own = requirements.filter((item) => item.screenId === screenId).map((item) => item.id)
  const linked = links.filter((link) => own.includes(link.screenRequirementId)).map((link) => link.requirementId)
  return [...new Set([...own, ...linked])]
}

function cite(requirements: Requirement[] | undefined, ids: string[]): Pick<GenerationTask, 'requirementIds' | 'acceptanceCriteria'> {
  if (!requirements) return { requirementIds: [], acceptanceCriteria: [] }
  const wanted = new Set(ids)
  const acceptanceCriteria = requirements.filter((item) => wanted.has(item.id)).flatMap((item) => item.acceptanceCriteria)
  return { requirementIds: ids, acceptanceCriteria }
}

function scaffold(
  id: string,
  title: string,
  dependsOn: string[],
  requirementId: string,
  requirements: Requirement[] | undefined,
  extra: Partial<Pick<GenerationTask, 'checks'>> = {}
): GenerationTask {
  return task(id, title, 'scaffold', 'foundation', dependsOn, { ...extra, ...cite(requirements, [requirementId]) })
}

function pieceIds(name: string): {
  form: string
  submit: string
  error: string
  navigate: string
  screen: string
  checks: string
  fieldCheck: string
  requestCheck: string
  errorCheck: string
  navigateCheck: string
  layoutCheck: string
  buildCheck: string
} {
  const slug = slugOf(name)
  if (slug === 'login') {
    return {
      form: 'login-form',
      submit: 'login-submit',
      error: 'error-frame',
      navigate: 'success-navigation',
      screen: 'login-screen',
      checks: 'login-checks',
      fieldCheck: 'login-fields',
      requestCheck: 'login-request',
      errorCheck: 'error-frame',
      navigateCheck: 'navigate-success',
      layoutCheck: 'login-layout',
      buildCheck: 'login-build'
    }
  }
  return {
    form: `${slug}-form`,
    submit: `${slug}-submit`,
    error: `${slug}-error-frame`,
    navigate: `${slug}-navigation`,
    screen: `${slug}-screen`,
    checks: `${slug}-checks`,
    fieldCheck: `${slug}-fields`,
    requestCheck: `${slug}-request`,
    errorCheck: `${slug}-error-frame`,
    navigateCheck: `${slug}-navigate`,
    layoutCheck: `${slug}-layout`,
    buildCheck: `${slug}-build`
  }
}

function task(
  id: string,
  title: string,
  kind: GenerationTask['kind'],
  phase: TaskPhase,
  dependsOn: string[],
  extra: Partial<Pick<GenerationTask, 'screenId' | 'operationIds' | 'files' | 'checks' | 'requirementIds' | 'acceptanceCriteria'>> = {}
): GenerationTask {
  return {
    id,
    title,
    kind,
    phase,
    dependsOn,
    screenId: extra.screenId ?? null,
    operationIds: extra.operationIds ?? [],
    files: extra.files ?? [],
    checks: extra.checks ?? [],
    requirementIds: extra.requirementIds ?? [],
    acceptanceCriteria: extra.acceptanceCriteria ?? []
  }
}

function apiFileName(path: string): string {
  const parts = path.split('/').filter(Boolean)
  const name = parts.length >= 3 ? parts[parts.length - 2] : parts[parts.length - 1]
  return `${slugOf(name ?? 'api')}.ts`
}

export function pascalName(value: string): string {
  const parts = value.split(/[^A-Za-z0-9]+/).filter(Boolean)
  const name = parts.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('')
  return name || 'Screen'
}

export function screenComponentFile(name: string): string {
  return `src/components/screens/${pascalName(name)}Screen.tsx`
}

export function sectionComponentFile(screenName: string, className: string): string {
  return `src/components/screens/${pascalName(screenName)}${pascalName(className)}.tsx`
}

export function screenStyleFile(name: string): string {
  return `src/components/screens/${pascalName(name)}Screen.css`
}

function slugOf(value: string | undefined): string {
  return (value ?? 'screen').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'screen'
}
