import { parseFormField, parseServerPath } from './markup.js'
import { operationAccepts } from './schema.js'
import { activeRules, rulesForBinding } from './rules.js'
import { annotationDiagnostics, annotationsForScreen } from './entries.js'
import { permissionDiagnostics } from './permissions.js'
import { componentDiagnostics } from './components.js'
import type { DesignNode } from '../design.js'
import type { ActionStep, AnnotationProject, Diagnostic, FieldMap, NodeBinding, ScreenAction } from './types.js'

const DISPLAY_ROLES = new Set(['text', 'list', 'image'])

export function projectDiagnostics(project: AnnotationProject, knownIds?: ReadonlySet<string>, parents?: ReadonlyMap<string, string | null>, nodes?: Record<string, DesignNode>): Diagnostic[] {
  const diagnostics: Diagnostic[] = []
  const routes = new Map<string, string>()
  const owners = new Map<string, string>()
  for (const screen of project.screens) {
    for (const frame of screen.frames) {
      const previous = owners.get(frame.nodeId)
      if (previous && previous !== screen.id) {
        for (const owner of [previous, screen.id]) diagnostics.push(issue('project', `owner-${owner}-${frame.nodeId}`, `Frame ${frame.nodeId} belongs to more than one screen.`, owner, 'Assign each frame to one screen.'))
      } else owners.set(frame.nodeId, screen.id)
    }
  }
  for (const screen of project.screens) {
    if (!screen.route?.startsWith('/')) continue
    const previous = routes.get(screen.route)
    if (previous) {
      diagnostics.push(issue('project', `route-${previous}`, `Route ${screen.route} is used by more than one screen.`, previous, 'Give each routed screen its own path.'))
      diagnostics.push(issue('project', `route-${screen.id}`, `Route ${screen.route} is used by more than one screen.`, screen.id, 'Give each routed screen its own path.'))
    }
    routes.set(screen.route, screen.id)
  }
  for (const operation of project.operations) {
    if (operation.availability === 'missing' && operationReferences(project, operation.id)) {
      diagnostics.push(issue('catalog', `missing-${operation.id}`, `${operation.name} was removed from its source and is still used.`, operation.id, 'Map the screen to a current operation or remove the use.'))
    }
  }
  for (const screen of project.screens) diagnostics.push(...screenDiagnostics(project, screen.id, knownIds, parents, nodes))
  for (const warning of project.migrationWarnings) {
    diagnostics.push({ id: `migration-${diagnostics.length}`, severity: 'warning', scope: 'project', message: warning, fix: 'Review the migrated annotation.' })
  }
  return diagnostics
}

export function screenDiagnostics(project: AnnotationProject, screenId: string, knownIds?: ReadonlySet<string>, parents?: ReadonlyMap<string, string | null>, nodes?: Record<string, DesignNode>): Diagnostic[] {
  const screen = project.screens.find((item) => item.id === screenId)
  if (!screen) return [issue('screen', `missing-screen-${screenId}`, 'This screen no longer exists.', screenId)]
  const diagnostics: Diagnostic[] = []
  if (!screen.route) diagnostics.push(issue('screen', `route-${screen.id}`, `${screen.name} needs a route.`, screen.id, 'Set a route such as /login.'))
  else if (!screen.route.startsWith('/')) diagnostics.push(issue('screen', `route-${screen.id}`, `${screen.name} route must start with /.`, screen.id, 'Use a path such as /login.'))
  const features = new Set(screen.frames.map((frame) => frame.featureName))
  const usedFeatures = new Set<string>()
  if (screen.route && !screen.frames.some((frame) => frame.role === 'default')) diagnostics.push(issue('screen', `default-${screen.id}`, `${screen.name} owns a route but has no default frame.`, screen.id, 'Assign one canonical page frame.'))
  if (screen.frames.some((frame) => frame.role === 'default' && frame.renderMode && frame.renderMode !== 'page')) diagnostics.push(issue('screen', `default-render-${screen.id}`, 'A routed canonical frame must render as a page; overlays belong to its group.', screen.id))
  if (screen.frames.filter((frame) => frame.role === 'default').length > 1) diagnostics.push(issue('screen', `defaults-${screen.id}`, `${screen.name} has more than one default frame.`, screen.id, 'Choose one canonical frame.'))
  for (const frame of screen.frames) {
    if (!frame.featureName.trim() || usedFeatures.has(frame.featureName)) diagnostics.push(issue('screen', `feature-name-${screen.id}-${frame.nodeId}`, 'Frame features must have unique, non-empty names.', screen.id))
    usedFeatures.add(frame.featureName)
    if (frame.parentFeature) {
      const seen = new Set([frame.featureName])
      let parent: string | undefined = frame.parentFeature
      while (parent) {
        if (!features.has(parent) || seen.has(parent)) {
          diagnostics.push(issue('screen', `frame-parent-${screen.id}-${frame.nodeId}`, `Frame ${frame.featureName} has a missing or cyclic parent.`, screen.id, 'Choose an existing parent without a cycle.'))
          break
        }
        seen.add(parent)
        parent = screen.frames.find((item) => item.featureName === parent)?.parentFeature
      }
    }
    if (knownIds && !knownIds.has(frame.nodeId)) {
      diagnostics.push(issue('screen', `frame-${frame.nodeId}`, `Frame ${frame.featureName} is detached from the file.`, screen.id, 'Remove the frame or relink it to a current layer.', 'warning'))
    }
  }
  for (const query of screen.queries) {
    const operation = project.operations.find((item) => item.id === query.operationId)
    if (!operation) diagnostics.push(issue('screen', `query-${query.id}`, `Query ${query.name} has no API operation.`, screen.id, 'Choose an operation from the catalog.'))
    else diagnostics.push(...maps(project, screen.id, query.requestMap, operation.id, `query ${query.name}`))
    for (const feature of [query.loadingFeature, query.emptyFeature, query.successFeature, query.errorFeature]) {
      if (feature && !features.has(feature)) diagnostics.push(issue('screen', `feature-${query.id}-${feature}`, `Query ${query.name} points at missing feature ${feature}.`, screen.id, 'Choose a feature that belongs to this screen.'))
    }
  }
  for (const action of screen.actions) diagnostics.push(...actionDiagnostics(project, screen.id, action, features))
  for (const binding of project.bindings.filter((item) => item.screenId === screen.id)) {
    diagnostics.push(...bindingDiagnostics(project, binding, knownIds))
    diagnostics.push(...componentDiagnostics(project, binding, nodes?.[binding.nodeId], knownIds))
  }
  if (parents) diagnostics.push(...formDiagnostics(project, screen, parents))
  for (const entry of annotationsForScreen(project, screen.id, parents)) diagnostics.push(...annotationDiagnostics(project, entry, screen.id, knownIds))
  for (const gate of project.permissionGates?.filter((gate) => gate.screenId === screen.id) ?? []) diagnostics.push(...permissionDiagnostics(project, gate))
  return diagnostics
}

export function screenIsReady(project: AnnotationProject, screenId: string, knownIds?: ReadonlySet<string>, parents?: ReadonlyMap<string, string | null>, nodes?: Record<string, DesignNode>): boolean {
  const blocking = [
    ...screenDiagnostics(project, screenId, knownIds, parents, nodes),
    ...projectDiagnostics(project, knownIds, parents, nodes).filter((diagnostic) => diagnostic.objectId === screenId && diagnostic.scope === 'project')
  ]
  return blocking.every((diagnostic) => diagnostic.severity !== 'error')
}

function actionDiagnostics(project: AnnotationProject, screenId: string, action: ScreenAction, features: Set<string>): Diagnostic[] {
  if (action.steps.length === 0) return [issue('screen', `empty-action-${action.id}`, `Action ${action.name} has no steps.`, screenId, 'Add a primary action step or remove the action.')]
  return [...action.steps, ...action.onSuccess, ...action.onFailure].flatMap((step) => stepDiagnostics(project, screenId, action.name, step, features))
}

function stepDiagnostics(project: AnnotationProject, screenId: string, actionName: string, step: ActionStep, features: Set<string>): Diagnostic[] {
  if (step.type === 'call') {
    const operation = project.operations.find((item) => item.id === step.operationId)
    if (!operation) return [issue('screen', `call-${actionName}`, `Action ${actionName} calls a missing API.`, screenId, 'Choose an operation from the catalog.')]
    return maps(project, screenId, step.requestMap, operation.id, `action ${actionName}`)
  }
  if (step.type === 'feature' && !features.has(step.featureName)) {
    return [issue('screen', `goto-${actionName}-${step.featureName}`, `Action ${actionName} opens missing feature ${step.featureName}.`, screenId, 'Choose a feature on this screen.')]
  }
  if (step.type === 'navigate' && !project.screens.some((screen) => screen.id === step.screenId)) {
    return [issue('screen', `nav-${actionName}`, `Action ${actionName} navigates to a missing screen.`, screenId, 'Choose a code screen.')]
  }
  if (step.type === 'setState' && !sourceExists(project, screenId, step.target)) {
    return [issue('screen', `state-${actionName}`, `Action ${actionName} sets ${step.target || 'an empty field'}, which is not on this screen.`, screenId, 'Choose a state value that already exists.')]
  }
  return []
}

function maps(project: AnnotationProject, screenId: string, mappings: FieldMap[], operationId: string, label: string): Diagnostic[] {
  const operation = project.operations.find((item) => item.id === operationId)
  const screen = project.screens.find((item) => item.id === screenId)
  if (!operation || !screen) return []
  return mappings.flatMap((mapping) => {
    const diagnostics: Diagnostic[] = []
    if (!sourceExists(project, screenId, mapping.from)) {
      diagnostics.push(issue('screen', `from-${label}-${mapping.from}`, `${label} reads ${mapping.from}, which is not on this screen.`, screenId, 'Use form, server, ui, store, or const.'))
    }
    if (!operationAccepts(operation, mapping.to)) {
      diagnostics.push(issue('screen', `to-${label}-${mapping.to}`, `${label} writes ${mapping.to}, which is not on ${operation.name}.`, screenId, 'Pick a body, query, path, or response field from the operation.'))
    }
    return diagnostics
  })
}

function sourceExists(project: AnnotationProject, screenId: string, source: string): boolean {
  if (source.startsWith('const:')) return source.length > 'const:'.length
  const screen = project.screens.find((item) => item.id === screenId)
  if (!screen) return false
  const [scope, name, field] = source.split('.')
  if (scope === 'form') return screen.state.form.some((item) => item.name === name)
  if (scope === 'server') return screen.state.server.some((item) => item.name === name)
  if (scope === 'ui') return screen.state.ui.some((item) => item.name === name)
  if (scope === 'store') {
    const store = project.stores.find((item) => item.id === name || item.name === name)
    return Boolean(store && (!field || store.fields.some((item) => item.name === field)))
  }
  return false
}

function bindingDiagnostics(project: AnnotationProject, binding: AnnotationProject['bindings'][number], knownIds?: ReadonlySet<string>): Diagnostic[] {
  const diagnostics: Diagnostic[] = []
  if (!project.screens.some((screen) => screen.id === binding.screenId)) {
    diagnostics.push(issue('binding', `screen-${binding.id}`, `Binding ${binding.nodeId} points at a missing screen.`, binding.id, 'Choose a code screen.'))
  }
  if (knownIds && !knownIds.has(binding.nodeId)) {
    diagnostics.push(issue('binding', `detached-${binding.id}`, `Layer ${binding.nodeId} is no longer in the file.`, binding.id, 'Relink or remove the binding.', 'warning'))
  }
  const screen = project.screens.find((item) => item.id === binding.screenId)
  if (DISPLAY_ROLES.has(binding.role)) {
    const mapped = parseServerPath(binding.path)
    const listed = mapped && screen?.queries.some((query) => query.id === mapped.queryId)
    if (!listed) {
      diagnostics.push(issue('binding', `path-${binding.id}`, `${binding.role} ${binding.nodeId} is not mapped to a response on this screen.`, binding.id, 'Choose an API this screen loads, then a path in its response.', 'warning'))
    }
  }
  if (binding.role === 'input' && !parseFormField(binding.path)) {
    diagnostics.push(issue('binding', `field-${binding.id}`, `Input ${binding.nodeId} has no field name.`, binding.id, 'Name the form field, such as email.'))
  }
  if (binding.role === 'button' && !buttonActionReady(project, binding.screenId, screen?.actions.find((action) => action.id === binding.actionId))) {
    diagnostics.push(issue('binding', `action-${binding.id}`, `Button ${binding.nodeId} needs a valid action.`, binding.id, 'Call an API, go to a screen, or set a value.'))
  }
  if (binding.role === 'container' && binding.path) {
    const mapped = parseServerPath(binding.path)
    const listed = mapped && screen?.queries.some((query) => query.id === mapped.queryId)
    if (!listed) {
      diagnostics.push(issue('binding', `path-${binding.id}`, `Layer ${binding.nodeId} is not mapped to a response on this screen.`, binding.id, 'Choose an API this screen loads, then a response field.'))
    }
  }
  if (binding.role === 'container' && binding.actionId && !buttonActionReady(project, binding.screenId, screen?.actions.find((action) => action.id === binding.actionId))) {
    diagnostics.push(issue('binding', `action-${binding.id}`, `Layer ${binding.nodeId} needs one result.`, binding.id, 'Call an API, go to a screen, or set a value.'))
  }
  if (binding.role === 'component' && binding.componentId && !project.components.some((component) => component.id === binding.componentId)) {
    diagnostics.push(issue('binding', `component-${binding.id}`, `Component binding ${binding.nodeId} has no component contract.`, binding.id, 'Create or choose a component.'))
  }
  for (const applied of activeRules(rulesForBinding(project, binding))) {
    if (applied.effect.kind === 'note') {
      diagnostics.push(issue('binding', `note-${binding.id}-${applied.rule.id}`, `${applied.rule.title} is still a note.`, binding.id, 'Turn the note into a structured effect before generation.', 'warning'))
    }
  }
  return diagnostics
}

function formDiagnostics(project: AnnotationProject, screen: AnnotationProject['screens'][number], parents: ReadonlyMap<string, string | null>): Diagnostic[] {
  const diagnostics: Diagnostic[] = []
  for (const binding of project.bindings.filter((item) => item.screenId === screen.id && item.role === 'form')) {
    const childIds = [...parents.entries()].filter(([, parent]) => parent === binding.nodeId).map(([id]) => id)
    const submit = project.bindings.some((child) => childIds.includes(child.nodeId) && child.screenId === screen.id && isSubmit(project, child))
    if (!submit) {
      diagnostics.push(issue('binding', `form-submit-${binding.id}`, `Form ${binding.nodeId} has no submit button.`, binding.id, 'Mark a child button that calls an API.', 'warning'))
    }
  }
  return diagnostics
}

function isSubmit(project: AnnotationProject, binding: NodeBinding): boolean {
  if (binding.role !== 'button') return false
  const screen = project.screens.find((item) => item.id === binding.screenId)
  const action = screen?.actions.find((item) => item.id === binding.actionId)
  return Boolean(action && action.steps.length === 1 && action.steps[0]?.type === 'call')
}

function buttonActionReady(project: AnnotationProject, screenId: string, action: ScreenAction | undefined): boolean {
  if (!action || action.steps.length === 0) return false
  const screen = project.screens.find((item) => item.id === screenId)
  const features = new Set(screen?.frames.map((frame) => frame.featureName) ?? [])
  return [...action.steps, ...action.onSuccess, ...action.onFailure]
    .flatMap((item) => stepDiagnostics(project, screenId, action.name, item, features))
    .every((item) => item.severity !== 'error')
}

function singleStep(action: ScreenAction | undefined): boolean {
  return Boolean(action && action.steps.length === 1 && action.onSuccess.length === 0 && action.onFailure.length === 0)
}

function operationReferences(project: AnnotationProject, operationId: string): boolean {
  return project.screens.some((screen) =>
    screen.queries.some((query) => query.operationId === operationId) ||
    screen.actions.some((action) => [...action.steps, ...action.onSuccess, ...action.onFailure].some((step) => step.type === 'call' && step.operationId === operationId))
  )
}

function issue(scope: Diagnostic['scope'], id: string, message: string, objectId?: string, fix?: string, severity: Diagnostic['severity'] = 'error'): Diagnostic {
  return { id, severity, scope, message, objectId, fix }
}
