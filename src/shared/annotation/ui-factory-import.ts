import { emptyProject, emptyScreenState } from './project.js'
import { loadProject } from './parse.js'
import { isRecord, normalizePath, schemaType } from './schema.js'
import type { DesignFile } from '../design.js'
import type { AnnotationProject, BusinessRule, CatalogOperation, ComponentContract, FrameRole, HttpMethod, OperationParameter, PermissionGate, RenderMode, RoleDefinition, ScreenAction } from './types.js'

export interface UiFactoryImportResult {
  project: AnnotationProject
  sourceName: string
  warnings: string[]
  counts: {
    screens: number
    frames: number
    operations: number
    components: number
    rules: number
    roles: number
    stores: number
    actions: number
    annotations: number
    bindings: number
    unresolved: number
    unmappedSections: number
    unmappedAppChrome: number
  }
}

const RENDER_MODES: readonly RenderMode[] = ['page', 'modal', 'drawer', 'popover']
const FRAME_ROLES: readonly FrameRole[] = ['default', 'loading', 'empty', 'error', 'success', 'step', 'overlay', 'modal', 'drawer', 'popover', 'chrome', 'tab', 'custom']
const HTTP_METHODS: readonly HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']

export function isUiFactoryBundle(value: unknown): boolean {
  return isRecord(value) && (Object.hasOwn(value, 'schema_version') || isRecord(value.files))
}

function artifact(files: Record<string, unknown>, path: unknown, label: string): unknown {
  if (typeof path !== 'string' || !path || path.startsWith('/') || path.split('/').includes('..')) {
    throw new Error(`The UI Factory manifest has an invalid ${label} path; nothing was imported.`)
  }
  const document = files[path]
  if (document === undefined) throw new Error(`The UI Factory bundle is missing ${label} (${path}); nothing was imported.`)
  return document
}

function records(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`The UI Factory ${label} document is invalid; nothing was imported.`)
  return value
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item'
}

function parseParameters(request: unknown): OperationParameter[] {
  if (typeof request !== 'string') return []
  const parameters: OperationParameter[] = []
  const pattern = /([A-Za-z0-9_.-]+)\s+\((path|query|header|cookie),\s*([A-Za-z0-9_\[\]]+)(?:,\s*(required))?\)/gi
  for (const match of request.matchAll(pattern)) {
    const rawType = match[3]!.replace(/\[\]$/, '')
    parameters.push({
      name: match[1]!,
      in: match[2]!.toLowerCase() as OperationParameter['in'],
      required: Boolean(match[4]),
      schema: { type: match[3]!.endsWith('[]') ? 'array' : schemaType(rawType) }
    })
  }
  return parameters
}

function mapOperation(value: Record<string, unknown>, warnings: string[]): CatalogOperation | null {
  if (typeof value.id !== 'string' || typeof value.endpoint !== 'string' || typeof value.method !== 'string') return null
  if (!HTTP_METHODS.includes(value.method as HttpMethod)) {
    warnings.push(`API ${value.id} uses unsupported HTTP method ${value.method}; it was not imported.`)
    return null
  }
  const notes = typeof value.notes === 'string' ? value.notes : ''
  const operationId = notes.match(/(?:^|\n)operationId:\s*([^\n]+)/i)?.[1]?.trim()
  const tags = notes.match(/(?:^|\n)Tags:\s*([^\n]+)/i)?.[1]?.split(/\s+/).filter(Boolean) ?? []
  const statusCodes = typeof value.response === 'string' ? [...value.response.matchAll(/\b([1-5]\d\d):/g)].map((match) => match[1]!) : []
  const authProfileId = value.auth_required === true ? 'ui-factory-auth-required' : undefined
  return {
    id: value.id,
    name: operationId || `${value.method} ${normalizePath(value.endpoint)}`,
    method: value.method as HttpMethod,
    path: normalizePath(value.endpoint),
    ...(operationId ? { operationId } : {}),
    source: 'manual',
    sourceId: 'ui-factory-manifest',
    summary: [notes, typeof value.on_success === 'string' ? `Success: ${value.on_success}` : '', typeof value.on_error === 'string' ? `Error: ${value.on_error}` : ''].filter(Boolean).join('\n'),
    parameters: parseParameters(value.request),
    successResponses: statusCodes.filter((status) => status.startsWith('2')).map((status) => ({ status })),
    errorResponses: statusCodes.filter((status) => !status.startsWith('2')).map((status) => ({ status })),
    examples: [],
    ...(authProfileId ? { authProfileId } : {}),
    tags,
    availability: value.status === 'active' ? 'active' : 'missing'
  }
}

function mapComponent(value: Record<string, unknown>): ComponentContract | null {
  if (typeof value.id !== 'string' || typeof value.proposed_name !== 'string' || !isRecord(value.identity)) return null
  const props = Array.isArray(value.props) ? value.props.flatMap((prop) => {
    if (!isRecord(prop) || typeof prop.name !== 'string' || typeof prop.type !== 'string') return []
    const source = isRecord(prop.source) ? prop.source : null
    return [{
      name: prop.name,
      type: prop.type,
      ...(typeof prop.required === 'boolean' ? { required: prop.required } : {}),
      ...(prop.default !== undefined ? { defaultValue: prop.default } : {}),
      ...(source && typeof source.figma_id === 'string' ? { figmaProperty: source.figma_id } : {})
    }]
  }) : []
  return {
    id: value.id,
    name: value.proposed_name,
    codeName: value.proposed_name,
    ...(typeof value.identity.figma_name === 'string' ? { figmaName: value.identity.figma_name } : {}),
    ...(typeof value.identity.key === 'string' ? { libraryKey: value.identity.key } : {}),
    props,
    events: []
  }
}

function mapRule(value: Record<string, unknown>, screenIds: ReadonlySet<string>): BusinessRule | null {
  if (typeof value.id !== 'string' || typeof value.screen_id !== 'string' || !screenIds.has(value.screen_id)) return null
  const text = [value.rule, value.given ? `Given ${value.given}` : '', value.when ? `When ${value.when}` : '', value.then ? `Then ${value.then}` : ''].filter((part) => typeof part === 'string' && part).join('\n')
  const severity = value.priority === 'critical' || value.priority === 'high' ? 'error' : 'warning'
  return {
    id: value.id,
    title: typeof value.rule === 'string' ? value.rule : value.id,
    description: text,
    category: typeof value.category === 'string' ? value.category : 'imported',
    selector: { kind: 'screen', screenId: value.screen_id },
    effect: { kind: 'note', text },
    severity,
    source: 'imported',
    ...(typeof value.notes === 'string' ? { note: value.notes } : {})
  }
}

export function importUiFactoryBundle(value: unknown, current: AnnotationProject, design?: DesignFile): UiFactoryImportResult {
  if (!isRecord(value) || value.schema_version !== '1.1' || !isRecord(value.files)) {
    throw new Error('This is not a supported UI Factory manifest bundle (expected schema_version "1.1" and files).')
  }

  const files = value.files
  const manifest = files['manifest.json']
  if (!isRecord(manifest) || manifest.schema_version !== '1.1' || !isRecord(manifest.provenance) || !isRecord(manifest.project) || !isRecord(manifest.artifacts)) {
    throw new Error('The UI Factory bundle is missing a valid manifest.json; nothing was imported.')
  }
  const fileKey = manifest.provenance.figma_file_key
  if (typeof fileKey !== 'string' || fileKey !== current.fileKey) {
    throw new Error('The UI Factory bundle belongs to a different Figma file.')
  }
  const integrityIssues = isRecord(value.export_report) && Array.isArray(value.export_report.integrityIssues)
    ? value.export_report.integrityIssues
    : []
  if (integrityIssues.some((issue) => isRecord(issue) && issue.severity === 'blocking')) {
    throw new Error('The UI Factory bundle has blocking integrity issues; resolve them before importing.')
  }

  const screensPath = manifest.artifacts.screens
  if (typeof screensPath !== 'string') {
    throw new Error('The UI Factory manifest does not declare its screens index; nothing was imported.')
  }
  const screenIndex = artifact(files, screensPath, 'screens index')
  if (!isRecord(screenIndex) || !Array.isArray(screenIndex.screens)) {
    throw new Error('The UI Factory bundle is missing its indexed screens document; nothing was imported.')
  }

  const sourceName = typeof manifest.project.name === 'string' && manifest.project.name.trim()
    ? manifest.project.name.trim()
    : 'UI Factory manifest'
  const project = emptyProject(current.fileKey)
  const warnings: string[] = []
  if (design && design.fileKey !== current.fileKey) throw new Error('The loaded design belongs to a different Figma file.')
  const screenPaths = new Map<string, string>()
  const unmapped = { sections: 0, appChrome: 0, interactions: 0, fieldDetails: 0, stateDetails: 0, componentDetails: 0, apiDetails: 0, flowNotes: 0 }
  if (Array.isArray(integrityIssues)) {
    for (const issue of integrityIssues) {
      if (isRecord(issue) && issue.severity === 'warning' && typeof issue.message === 'string') warnings.push(`Bundle warning: ${issue.message}`)
    }
  }
  for (const entry of screenIndex.screens) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.path !== 'string' || !entry.path || entry.path.includes('..')) {
      throw new Error('The UI Factory screen index contains an invalid entry; nothing was imported.')
    }
    const slash = screensPath.lastIndexOf('/')
    const directory = slash >= 0 ? screensPath.slice(0, slash + 1) : ''
    const path = `${directory}${entry.path}`
    if (!(path in files) || screenPaths.has(entry.id)) {
      throw new Error(`The UI Factory screen index has a missing document or duplicate id (${entry.id}); nothing was imported.`)
    }
    screenPaths.set(entry.id, path)
  }

  const names = new Map<string, string>()
  for (const [id, path] of screenPaths) {
    const source = files[path]
    if (!isRecord(source) || source.id !== id || typeof source.name !== 'string' || typeof source.type !== 'string' || typeof source.render_mode !== 'string') {
      throw new Error(`The UI Factory screen document "${path}" is invalid; nothing was imported.`)
    }
    if (!RENDER_MODES.includes(source.render_mode as RenderMode)) {
      throw new Error(`Screen "${source.name}" has an unsupported render_mode; nothing was imported.`)
    }
    names.set(id, typeof source.display_name === 'string' ? source.display_name : source.name)
  }

  for (const [id, path] of screenPaths) {
    const source = files[path] as Record<string, unknown>
    const figma = isRecord(source.figma) ? source.figma : null
    const nodeId = figma && typeof figma.node_id === 'string' ? figma.node_id : null
    const rawRole = typeof source.render_mode === 'string' && source.render_mode !== 'page'
      ? source.render_mode
      : source.type === 'canonical' ? 'default' : typeof source.type === 'string' ? source.type : 'custom'
    const role = (FRAME_ROLES as readonly string[]).includes(rawRole) ? rawRole as FrameRole : 'custom'
    const parentId = typeof source.parent_id === 'string' ? source.parent_id : null
    const parentFeature = parentId ? names.get(parentId) : undefined
    if (!nodeId) warnings.push(`Screen "${source.name}" has no Figma node ID and was imported without a frame.`)
    const screenId = id
    const importedActions: ScreenAction[] = []
    for (const interaction of Array.isArray(source.interactions) ? source.interactions : []) {
      if (!isRecord(interaction) || typeof interaction.id !== 'string' || typeof interaction.target_screen_id !== 'string') {
        unmapped.interactions += 1
        continue
      }
      if (!screenPaths.has(interaction.target_screen_id)) {
        warnings.push(`Interaction ${interaction.id} targets unknown screen ${interaction.target_screen_id}; its navigation was skipped.`)
        unmapped.interactions += 1
        continue
      }
      if (interaction.type !== undefined || interaction.status !== undefined || interaction.notes !== undefined) unmapped.interactions += 1
      importedActions.push({
        id: interaction.id,
        name: typeof interaction.label === 'string' ? interaction.label : interaction.id,
        ...(typeof interaction.condition === 'string' ? { precondition: interaction.condition } : {}),
        steps: [{ type: 'navigate', screenId: interaction.target_screen_id }],
        onSuccess: [],
        onFailure: []
      })
    }
    const formFields = Array.isArray(source.fields) ? source.fields.flatMap((field, index) => {
      if (!isRecord(field) || typeof field.name !== 'string' || typeof field.type !== 'string') return []
      if (field.required === true) warnings.push(`Field ${field.name} on ${source.name} is required, but the app's state-field model does not carry requiredness.`)
      if (['placeholder', 'options', 'max_length', 'validation_ids', 'notes'].some((key) => field[key] !== undefined)) unmapped.fieldDetails += 1
      return [{
        id: `uifield-${slug(screenId)}-${index + 1}`,
        name: field.name,
        type: field.type === 'number' ? 'number' : field.type === 'checkbox' ? 'boolean' : 'string',
        ...(typeof field.default === 'string' || typeof field.default === 'number' || typeof field.default === 'boolean' ? { initial: String(field.default) } : {}),
        tag: typeof field.label === 'string' ? field.label : undefined
      }]
    }) : []
    unmapped.sections += Array.isArray(source.sections) ? source.sections.length : 0
    project.screens.push({
      id,
      name: typeof source.display_name === 'string' ? source.display_name : source.name as string,
      route: typeof source.route === 'string' ? source.route : null,
      frames: nodeId ? [{
        nodeId,
        role,
        featureName: typeof source.component_name === 'string' ? source.component_name : source.name as string,
        renderMode: source.render_mode as RenderMode,
        ...(parentFeature ? { parentFeature } : {})
      }] : [],
      state: { ...emptyScreenState(), form: formFields },
      queries: [],
      actions: importedActions,
      ruleOverrides: []
    })
  }

  const rolesDoc = artifact(files, manifest.artifacts.roles, 'roles')
  if (!isRecord(rolesDoc) || !Array.isArray(rolesDoc.roles)) throw new Error('The UI Factory roles document is invalid; nothing was imported.')
  project.roles = rolesDoc.roles.flatMap((role): RoleDefinition[] => {
    if (!isRecord(role) || typeof role.id !== 'string' || typeof role.name !== 'string') return []
    if (Array.isArray(role.permissions) && role.permissions.length > 0) warnings.push(`Role ${role.id} has permissions that the app's role model cannot represent.`)
    return [{ id: role.id, name: role.name, description: typeof role.description === 'string' ? role.description : '', idmClaim: role.id }]
  })

  const screenIds = new Set(project.screens.map((screen) => screen.id))
  for (const screenPath of screenPaths.values()) {
    const source = files[screenPath]
    if (!isRecord(source) || !isRecord(source.access)) continue
    const roles = Array.isArray(source.access.roles) ? source.access.roles.filter((role): role is string => typeof role === 'string') : []
    const nodeId = isRecord(source.figma) && typeof source.figma.node_id === 'string' ? source.figma.node_id : null
    if (roles.length > 0 && nodeId && typeof source.id === 'string') {
      const sourceBehavior = source.access.behavior
      const behavior = sourceBehavior === 'disable' ? 'disable' : 'hide'
      if (sourceBehavior === 'forbidden') warnings.push(`Screen ${source.id} uses forbidden access behavior; imported as hide because the app has no forbidden gate behavior.`)
      const gate: PermissionGate = { id: `uifactory-${source.id}-access`, nodeId, screenId: source.id, scope: 'screen', requiredRoleIds: roles, behavior }
      project.permissionGates = [...(project.permissionGates ?? []), gate]
    }
    if (Array.isArray(source.access.permissions) && source.access.permissions.length > 0) warnings.push(`Screen ${String(source.id)} has permission IDs that the app's gate model cannot represent.`)
    if (source.access.authenticated === true && roles.length === 0) warnings.push(`Screen ${String(source.id)} requires authentication without role IDs; the app's permission gate model cannot express this by itself.`)
  }

  const apis = artifact(files, manifest.artifacts.apis, 'apis')
  if (!isRecord(apis) || !Array.isArray(apis.endpoints)) throw new Error('The UI Factory APIs document is invalid; nothing was imported.')
  project.operations = apis.endpoints.flatMap((endpoint) => {
    if (!isRecord(endpoint)) return []
    if (typeof endpoint.response === 'string' && endpoint.response) unmapped.apiDetails += 1
    const operation = mapOperation(endpoint, warnings)
    if (!operation) warnings.push('An incomplete API endpoint was skipped during import.')
    return operation ? [operation] : []
  })
  if (project.operations.some((operation) => operation.authProfileId)) {
    project.authProfiles = [{ id: 'ui-factory-auth-required', name: 'UI Factory required authentication', kind: 'unknown' }]
  }
  if (typeof apis.base_url === 'string' && apis.base_url) {
    project.documents.push({ id: 'ui-factory-api-base-url', name: 'Imported API base URL', text: apis.base_url })
  }
  if (Array.isArray(apis.session_headers) && apis.session_headers.length > 0) warnings.push(`${apis.session_headers.length} API session header(s) were not imported because the app's source bundle does not represent their approved environment configuration.`)

  const componentsPath = manifest.artifacts.shared_components
  const componentIndex = artifact(files, componentsPath, 'shared components index')
  if (!isRecord(componentIndex) || !Array.isArray(componentIndex.components)) throw new Error('The UI Factory components index is invalid; nothing was imported.')
  const slash = (componentsPath as string).lastIndexOf('/')
  const componentDirectory = slash >= 0 ? (componentsPath as string).slice(0, slash + 1) : ''
  project.components = componentIndex.components.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.path !== 'string' || entry.path.includes('..')) return []
    const componentDoc = files[`${componentDirectory}${entry.path}`]
    const component = isRecord(componentDoc) ? mapComponent(componentDoc) : null
    if (!component) warnings.push(`Component ${entry.id} has no importable contract and was skipped.`)
    if (isRecord(componentDoc)) {
      const composition = isRecord(componentDoc.composition) ? componentDoc.composition : null
      if ((Array.isArray(componentDoc.constants) && componentDoc.constants.length > 0) || (composition && (composition.structure !== undefined || composition.children !== undefined))) unmapped.componentDetails += 1
    }
    return component ? [component] : []
  })

  const rulesDoc = artifact(files, manifest.artifacts.rules, 'rules')
  project.rules = records(rulesDoc, 'rules').flatMap((rule) => {
    if (!isRecord(rule)) return []
    const mapped = mapRule(rule, screenIds)
    if (!mapped) warnings.push(`Rule ${String(rule.id ?? '(unknown)')} could not be linked to an imported screen and was skipped.`)
    return mapped ? [mapped] : []
  })

  const stateDoc = artifact(files, manifest.artifacts.state, 'state')
  const stores = new Map<string, AnnotationProject['stores'][number]>()
  for (const state of records(stateDoc, 'state')) {
    if (!isRecord(state) || typeof state.key !== 'string') continue
    if (state.initial_value !== undefined || state.persistence !== undefined || state.reset_on !== undefined || (isRecord(state.shape) && Object.keys(state.shape).length > 0)) unmapped.stateDetails += 1
    const scope = typeof state.scope === 'string' ? state.scope : 'unknown'
    const producer = typeof state.producer_screen_id === 'string' ? state.producer_screen_id : 'project'
    const storeId = `uifactory-${slug(scope)}-${slug(producer)}`
    const store = stores.get(storeId) ?? { id: storeId, name: `${scope} state`, fields: [] }
    store.fields.push({ name: state.key, type: typeof state.ts_type === 'string' ? state.ts_type : 'unknown', tag: producer })
    stores.set(storeId, store)
  }
  project.stores = [...stores.values()]

  const flowsPath = manifest.artifacts.flows
  let flowActionCount = 0
  if (typeof flowsPath === 'string' && flowsPath in files) {
    for (const flow of records(files[flowsPath], 'flows')) {
      if (!isRecord(flow) || typeof flow.name !== 'string' || !Array.isArray(flow.steps)) continue
      for (const step of flow.steps) {
        if (!isRecord(step) || typeof step.screen_id !== 'string') continue
        const screen = project.screens.find((item) => item.id === step.screen_id)
        if (!screen) {
          warnings.push(`Flow "${flow.name}" references unknown screen ${step.screen_id}; its step was skipped.`)
          continue
        }
        const target = typeof step.next_screen_id === 'string' && screenIds.has(step.next_screen_id) ? step.next_screen_id : null
        if (typeof step.next_screen_id === 'string' && !target) warnings.push(`Flow "${flow.name}" references unknown next screen ${step.next_screen_id}; navigation was skipped.`)
        if (step.notes !== undefined) unmapped.flowNotes += 1
        screen.actions.push({
          id: `uiflow-${slug(flow.name)}-${String(step.step ?? screen.actions.length + 1)}`,
          name: `${flow.name}: ${typeof step.action === 'string' ? step.action : 'Step'}`,
          ...(typeof step.notes === 'string' ? { precondition: step.notes } : {}),
          steps: target ? [{ type: 'navigate', screenId: target }] : [],
          onSuccess: [],
          onFailure: []
        })
        flowActionCount += 1
      }
    }
  }

  const appChrome = artifact(files, manifest.artifacts.app_chrome, 'app chrome')
  unmapped.appChrome = Array.isArray(appChrome) ? appChrome.length : 0
  let unresolved = 0
  const normalizeName = (name: string): string => name.replace(/[<>\s_-]/g, '').toLowerCase()
  const owns = (nodeId: string, rootId: string): boolean => {
    const visited = new Set<string>()
    let cursor: string | null = nodeId
    while (cursor && !visited.has(cursor)) {
      if (cursor === rootId) return true
      visited.add(cursor)
      cursor = design?.nodes[cursor]?.parentId ?? null
    }
    return false
  }
  const screenNodes = new Map<string, Map<string, string[]>>()
  const resolveNode = (record: Record<string, unknown>, rootId: string, label: string, reference: string): string | null => {
    const explicit = typeof record.node_id === 'string' ? record.node_id
      : isRecord(record.figma) && typeof record.figma.node_id === 'string' ? record.figma.node_id : null
    if (explicit && (!design || owns(explicit, rootId))) return explicit
    let names = screenNodes.get(rootId)
    if (!names) {
      names = new Map()
      for (const node of Object.values(design?.nodes ?? {})) {
        if (node.id === rootId || !owns(node.id, rootId)) continue
        const key = normalizeName(node.name)
        names.set(key, [...(names.get(key) ?? []), node.id])
      }
      screenNodes.set(rootId, names)
    }
    const candidates = explicit ? [] : names.get(normalizeName(label)) ?? []
    if (candidates.length === 1) return candidates[0]!
    unresolved += 1
    warnings.push(`${reference}: ${candidates.length > 1 ? 'ambiguous' : 'unresolved'} layer "${label}"; no node annotation was attached.`)
    return null
  }
  for (const [screenId, screenPath] of screenPaths) {
    const source = files[screenPath] as Record<string, unknown>
    const screen = project.screens.find((item) => item.id === screenId)!
    const rootId = screen.frames[0]?.nodeId
    if (!rootId) continue
    project.annotations.push({
      id: `uifactory-screen-${screenId}`, nodeId: rootId, screenId, category: 'Content',
      data: { description: [screen.name, typeof source.notes === 'string' ? source.notes : ''].filter(Boolean).join('\n') },
      customFields: [], source: 'manual', expanded: false
    })
    for (const interaction of Array.isArray(source.interactions) ? source.interactions : []) {
      if (!isRecord(interaction) || typeof interaction.id !== 'string') continue
      const action = screen.actions.find((item) => item.id === interaction.id)
      if (!action) continue
      const nodeId = resolveNode(interaction, rootId, String(interaction.element ?? ''), `Interaction ${interaction.id}`)
      if (!nodeId) continue
      const sourceTrigger = typeof interaction.trigger === 'string' ? interaction.trigger
        : typeof interaction.notes === 'string' ? interaction.notes.match(/Trigger:\s*([^.;]+)/)?.[1]?.trim() ?? 'click' : 'click'
      const trigger = sourceTrigger.replace(/^on(?=[A-Z])/, '').replace(/^./, (letter) => letter.toLowerCase())
      if (!['click', 'change', 'submit', 'select'].includes(trigger)) {
        unresolved += 1
        warnings.push(`Interaction ${interaction.id}: unsupported trigger ${trigger}; no node annotation was attached.`)
        continue
      }
      if (project.bindings.some((binding) => binding.nodeId === nodeId && binding.actionId)) {
        unresolved += 1
        warnings.push(`Interaction ${interaction.id}: layer already has an imported action; no additional action was attached.`)
        continue
      }
      const event = trigger as 'click' | 'change' | 'submit' | 'select'
      project.bindings.push({ id: `uifactory-interaction-${interaction.id}`, nodeId, screenId, role: 'button', actionId: action.id, event, selectedRuleIds: [], ruleOverrides: [] })
      project.annotations.push({
        id: `uifactory-interaction-${interaction.id}`, nodeId, screenId, category: 'Interaction',
        data: { trigger: event, actionId: action.id, clarifyingNote: typeof interaction.notes === 'string' ? interaction.notes : undefined },
        customFields: [], source: 'manual', expanded: false
      })
      if (typeof interaction.label === 'string' && interaction.label.trim()) project.annotations.push({
        id: `uifactory-label-${interaction.id}`, nodeId, screenId, category: 'Accessibility',
        data: { accessibleName: interaction.label }, customFields: [], source: 'manual', expanded: false
      })
    }
    for (const [index, field] of (Array.isArray(source.fields) ? source.fields : []).entries()) {
      if (!isRecord(field) || typeof field.name !== 'string') continue
      const nodeId = resolveNode(field, rootId, field.name, `Field ${screenId}.${field.name}`)
      if (!nodeId || project.bindings.some((binding) => binding.nodeId === nodeId)) continue
      const stateField = screen.state.form.find((item) => item.id === `uifield-${slug(screenId)}-${index + 1}`)
      if (!stateField) continue
      project.bindings.push({ id: `uifactory-field-${screenId}-${index}`, nodeId, screenId, role: 'input', path: `form.${stateField.name}`, selectedRuleIds: [], ruleOverrides: [] })
    }
    const sections = Array.isArray(source.sections) ? source.sections : []
    if (sections.length > 0) project.documents.push({ id: `uifactory-sections-${screenId}`, name: `${screen.name} imported sections`, text: JSON.stringify(sections, null, 2) })
    if (Array.isArray(source.interactions) && source.interactions.length > 0) project.annotations.push({
      id: `uifactory-context-${screenId}`, nodeId: rootId, screenId, category: 'Notes',
      data: { content: JSON.stringify(source.interactions, null, 2) }, customFields: [], source: 'manual', expanded: false
    })
  }
  for (const endpoint of apis.endpoints) {
    if (!isRecord(endpoint) || typeof endpoint.id !== 'string' || typeof endpoint.screen_id !== 'string') continue
    const rootId = project.screens.find((screen) => screen.id === endpoint.screen_id)?.frames[0]?.nodeId
    if (!rootId || !project.operations.some((operation) => operation.id === endpoint.id)) continue
    project.annotations.push({
      id: `uifactory-api-${endpoint.id}`, nodeId: rootId, screenId: endpoint.screen_id, category: 'API',
      data: { operationId: endpoint.id, description: JSON.stringify(endpoint, null, 2) },
      customFields: [], source: 'manual', expanded: false
    })
  }
  for (const entry of componentIndex.components) {
    if (!isRecord(entry) || typeof entry.path !== 'string' || typeof entry.id !== 'string') continue
    const componentDoc = files[`${componentDirectory}${entry.path}`]
    if (!isRecord(componentDoc) || !isRecord(componentDoc.figma) || !Array.isArray(componentDoc.figma.node_ids)) continue
    if (!project.components.some((component) => component.id === entry.id)) continue
    for (const nodeId of componentDoc.figma.node_ids) {
      if (typeof nodeId !== 'string' || !design?.nodes[nodeId]) continue
      const screen = project.screens.find((item) => item.frames.some((frame) => owns(nodeId, frame.nodeId)))
      if (!screen) continue
      const existing = project.bindings.find((binding) => binding.nodeId === nodeId)
      if (existing) { existing.componentId = entry.id; continue }
      project.bindings.push({ id: `uifactory-component-${entry.id}-${nodeId}`, nodeId, screenId: screen.id, role: 'component', componentId: entry.id, selectedRuleIds: [], ruleOverrides: [] })
    }
  }
  const validation = loadProject(project, current.fileKey)
  if (validation.corrupt || validation.warnings.some((warning) => /skipped|duplicate|deduplicat/i.test(warning))) {
    throw new Error(`The UI Factory data could not be converted safely: ${validation.warnings.join(' ') || 'invalid project data'}`)
  }

  const uniqueWarnings = [...new Set(warnings)]
  if (unmapped.sections > 0) uniqueWarnings.push(`${unmapped.sections} screen section record(s) were not imported because the app's screen model has no section-level Figma node identity.`)
  if (unmapped.appChrome > 0) uniqueWarnings.push(`${unmapped.appChrome} app-chrome record(s) were not imported because the app has no app-chrome model.`)
  if (unmapped.interactions > 0) uniqueWarnings.push(`${unmapped.interactions} interaction detail record(s) were not mapped; only interactions with explicit valid target screens were imported as navigation actions.`)
  if (unmapped.fieldDetails > 0) uniqueWarnings.push(`${unmapped.fieldDetails} field constraint/detail record(s) were not imported because the app's form state model does not carry those properties.`)
  if (unmapped.stateDetails > 0) uniqueWarnings.push(`${unmapped.stateDetails} state metadata record(s) were not imported because the app's store model does not carry shape, initial value, persistence, or reset policy.`)
  if (unmapped.componentDetails > 0) uniqueWarnings.push(`${unmapped.componentDetails} component composition/constant record(s) were not imported because the app's component contract model does not carry those properties.`)
  if (unmapped.apiDetails > 0) uniqueWarnings.push(`${unmapped.apiDetails} API response contract(s) were not inferred from prose or examples; only response status codes were imported.`)
  if (unmapped.flowNotes > 0) uniqueWarnings.push(`${unmapped.flowNotes} flow note(s) were not imported because the app has no flow-step note field.`)
  return {
    project: validation.project,
    sourceName,
    warnings: uniqueWarnings,
    counts: {
      screens: project.screens.length,
      frames: project.screens.reduce((total, screen) => total + screen.frames.length, 0),
      operations: project.operations.length,
      components: project.components.length,
      rules: project.rules.length,
      roles: project.roles?.length ?? 0,
      stores: project.stores.length,
      actions: project.screens.reduce((total, screen) => total + screen.actions.length, 0),
      annotations: project.annotations.length,
      bindings: project.bindings.length,
      unresolved,
      unmappedSections: unmapped.sections,
      unmappedAppChrome: unmapped.appChrome
    }
  }
}