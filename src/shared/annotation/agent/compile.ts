import type { GroundHit } from './ground.js'
import type { CallMention, Intent, StateMention } from './intent.js'
import { formPath } from '../markup.js'
import { bindingFor, emptyScreenState, updateOperation, updateScreen, upsertBinding, upsertRule } from '../project.js'
import { operationAccepts, operationKey } from '../schema.js'
import type {
  ActionStep,
  AnnotationProject,
  BusinessRule,
  CatalogOperation,
  CodeScreen,
  FieldMap,
  FrameRole,
  NodeBinding,
  NodeRole,
  SchemaNode,
  ScreenAction,
  ScreenFrame
} from '../types.js'

export type PlanStatus = 'add' | 'fill' | 'conflict' | 'unmapped' | 'outside'

export interface PlanRow {
  key: string
  label: string
  nodeId: string | null
  nodeName: string
  summary: string
  status: PlanStatus
}

export interface PlanInput {
  project: AnnotationProject
  screenId: string
  scopeRootId: string | null
  intent: Intent
  hits: GroundHit[]
}

export interface CompiledPlan {
  project: AnnotationProject
  rows: PlanRow[]
}

interface WrittenField {
  label: string
  name: string
  path: string
  required: boolean
}

export function compilePlan(input: PlanInput): CompiledPlan {
  const rows: PlanRow[] = []
  let project = cloneProject(input.project)
  const screen = project.screens.find((item) => item.id === input.screenId)
  if (!screen) return { project, rows }

  for (const hit of input.hits) {
    if (hit.status === 'outside') {
      rows.push({
        key: hit.key,
        label: hit.mention.kind === 'feature' ? hit.mention.role : hit.mention.label,
        nodeId: hit.nodeId,
        nodeName: hit.nodeName,
        summary: 'outside the selection',
        status: 'outside'
      })
    }
  }

  const written: WrittenField[] = []
  for (const hit of input.hits) {
    if (hit.status !== 'ready' || hit.mention.kind !== 'field') continue
    const result = writeField(project, screen.id, hit)
    project = result.project
    rows.push(result.row)
    if (result.field) written.push(result.field)
  }

  for (const hit of input.hits) {
    if (hit.status !== 'ready' || hit.mention.kind !== 'feature') continue
    const result = writeFeature(project, screen.id, hit)
    project = result.project
    rows.push(result.row)
  }

  const navigations = new Map<'success' | 'failure', string>()
  const routeScreen = new Map<string, string>()
  for (const hit of input.hits) {
    if (hit.status !== 'ready' || (hit.mention.kind !== 'navigate' && hit.mention.kind !== 'route')) continue
    if (hit.mention.kind === 'route' && !controlReady(input.hits, hit.mention.controlLabel)) continue
    const result = writeNavigate(project, hit)
    project = result.project
    rows.push(result.row)
    if (!result.screenId) continue
    if (hit.mention.kind === 'navigate') navigations.set(hit.mention.when, result.screenId)
    else routeScreen.set(hit.mention.controlLabel.toLowerCase(), result.screenId)
  }

  const calls = input.intent.mentions.filter((mention): mention is CallMention => mention.kind === 'call')
  const mapped = new Set<string>()
  const wroteInput = project.bindings.some((binding) => binding.screenId === screen.id && binding.role === 'input')
  let wroteSubmit = false
  const featureHits = input.hits.filter((hit) => hit.status === 'ready' && hit.mention.kind === 'feature')
  const stateFeature = new Map<string, string>()
  for (const hit of input.hits) {
    if (hit.status !== 'ready' || hit.mention.kind !== 'state') continue
    const label = hit.mention.controlLabel.toLowerCase()
    if (!controlReady(input.hits, hit.mention.controlLabel)) continue
    if (calls.some((item) => item.controlLabel.toLowerCase() === label) || routeScreen.has(label)) {
      rows.push({ key: hit.key, label: hit.mention.label, nodeId: hit.nodeId, nodeName: hit.nodeName, summary: calls.some((item) => item.controlLabel.toLowerCase() === label) ? 'kept the API call' : 'kept the route', status: 'conflict' })
      continue
    }
    const result = writeStateFrame(project, screen.id, hit)
    project = result.project
    rows.push(result.row)
    if (result.featureName) stateFeature.set(label, result.featureName)
  }

  for (const hit of input.hits) {
    if (hit.status !== 'ready') continue
    const mention = hit.mention
    if (mention.kind !== 'control') continue
    const call = calls.find((item) => item.controlLabel.toLowerCase() === mention.label.toLowerCase())
    const label = mention.label.toLowerCase()
    if (!call) {
      const routeId = routeScreen.get(label)
      const featureName = stateFeature.get(label)
      if (!routeId && !featureName) continue
      const step: ActionStep = routeId ? { type: 'navigate', screenId: routeId } : { type: 'feature', featureName: featureName! }
      const target = project.screens.find((item) => item.id === routeId)
      const stateLabel = input.intent.mentions.find((item): item is StateMention => item.kind === 'state' && item.controlLabel.toLowerCase() === label)?.label
      const summary = routeId ? openSummary(target?.name ?? mention.label, target?.route ?? null) : `shows ${stateLabel ?? featureName} on this screen`
      const result = writeClick(project, screen.id, input.scopeRootId, hit, step, summary)
      project = result.project
      rows.push(result.row)
      continue
    }
    const result = writeControl(project, screen.id, input.scopeRootId, hit, call, written, featureHits, navigations, routeScreen.get(label) ?? null)
    project = result.project
    for (const path of result.mapped) mapped.add(path)
    rows.push(result.row)
    if (result.submit) wroteSubmit = true
  }

  if (calls.length > 0) {
    for (const row of rows) {
      const field = written.find((item) => item.label.toLowerCase() === row.label.toLowerCase() && item.path)
      if (!field || row.status === 'conflict' || row.status === 'outside') continue
      if (!mapped.has(field.path) && (row.status === 'add' || row.status === 'fill')) {
        row.status = 'unmapped'
        row.summary = `${field.path} stays on the form, unmapped`
      }
    }
  }

  if (input.scopeRootId && wroteInput && wroteSubmit) {
    const result = writeForm(project, screen.id, input.scopeRootId)
    project = result.project
    if (result.row) rows.push(result.row)
  }

  return { project, rows }
}

function writeField(
  project: AnnotationProject,
  screenId: string,
  hit: Extract<GroundHit, { status: 'ready' }>
): { project: AnnotationProject; row: PlanRow; field: WrittenField | null } {
  const mention = hit.mention
  if (mention.kind !== 'field') {
    return { project, field: null, row: rowOf(hit, 'Skipped', 'conflict') }
  }
  const name = fieldSlug(mention.label)
  const path = name ? formPath(name) : null
  const existing = bindingFor(project, hit.nodeId)
  const base = {
    key: hit.key,
    label: mention.label,
    nodeId: hit.nodeId,
    nodeName: hit.nodeName
  }
  if (!name || !path) {
    return { project, field: null, row: { ...base, summary: `${mention.label} has no field name`, status: 'conflict' } }
  }
  if (existing && (existing.role !== 'input' || (existing.path && existing.path !== path))) {
    return {
      project,
      field: null,
      row: { ...base, summary: `kept ${existing.path ?? existing.role}`, status: 'conflict' }
    }
  }
  const wantedRules = ruleIds(name, mention.required === true, mention.format)
  const rulesConflict = Boolean(existing && existing.selectedRuleIds.length > 0 && !sameIds(existing.selectedRuleIds, wantedRules))
  const ruleList = rulesConflict ? existing!.selectedRuleIds : wantedRules
  if (!rulesConflict) {
    project = ensureRules(project, existing?.id ?? bindingId(hit.nodeId), mention.label, name, mention.required === true, mention.format)
  }
  const binding = existing
    ? { ...existing, screenId, role: 'input' as const, path, tag: existing.tag ?? 'input', selectedRuleIds: ruleList }
    : createBinding(hit.nodeId, screenId, 'input', { path, tag: 'input', selectedRuleIds: ruleList })
  project = upsertBinding(project, binding)
  project = ensureFormField(project, screenId, name)
  const details = [path, mention.required ? 'required' : '', mention.format ? `${mention.format} format` : ''].filter(Boolean).join(', ')
  return {
    project,
    field: { label: mention.label, name, path, required: mention.required === true },
    row: {
      ...base,
      summary: rulesConflict ? `kept rules, ${details}` : details,
      status: rulesConflict ? 'conflict' : existing ? 'fill' : 'add'
    }
  }
}

function writeFeature(
  project: AnnotationProject,
  screenId: string,
  hit: Extract<GroundHit, { status: 'ready' }>
): { project: AnnotationProject; row: PlanRow } {
  const mention = hit.mention
  if (mention.kind !== 'feature') return { project, row: rowOf(hit, 'Skipped', 'conflict') }
  const role = mention.role as FrameRole
  const nextFrame: ScreenFrame = { nodeId: hit.nodeId, role, featureName: mention.role }
  let status: PlanStatus = 'add'
  let summary = `${hit.nodeName} as ${mention.role} on this screen`
  project = updateScreen(project, editScreen(project, screenId, (screen) => {
    const existing = screen.frames.find((frame) => frame.nodeId === hit.nodeId)
    if (!existing) return { ...screen, frames: [...screen.frames, nextFrame] }
    if (existing.role === role && existing.featureName === mention.role) {
      status = 'fill'
      return screen
    }
    status = 'conflict'
    summary = `kept ${existing.role} on ${hit.nodeName}`
    return screen
  }))
  return {
    project,
    row: { key: hit.key, label: mention.role, nodeId: hit.nodeId, nodeName: hit.nodeName, summary, status }
  }
}

function writeNavigate(
  project: AnnotationProject,
  hit: Extract<GroundHit, { status: 'ready' }>
): { project: AnnotationProject; row: PlanRow; screenId: string | null } {
  const mention = hit.mention
  if (mention.kind !== 'navigate' && mention.kind !== 'route') return { project, screenId: null, row: rowOf(hit, 'Skipped', 'conflict') }
  const opens = mention.kind === 'route'
  const slug = token(mention.label)
  const route = `/${slug}`
  const existing = project.screens.find((screen) => screen.name.toLowerCase() === mention.label.toLowerCase())
  if (existing) {
    return {
      project,
      screenId: existing.id,
      row: {
        key: hit.key,
        label: mention.label,
        nodeId: hit.nodeId,
        nodeName: hit.nodeName,
        summary: opens ? openSummary(existing.name, existing.route) : `navigate to ${existing.name}`,
        status: 'fill'
      }
    }
  }
  if (project.screens.some((screen) => screen.route === route)) {
    return {
      project,
      screenId: null,
      row: {
        key: hit.key,
        label: mention.label,
        nodeId: hit.nodeId,
        nodeName: hit.nodeName,
        summary: `kept existing route ${route}`,
        status: 'conflict'
      }
    }
  }
  const created: CodeScreen = {
    id: `agent-screen-${slug}`,
    name: mention.label,
    route,
    frames: [{ nodeId: hit.nodeId, role: 'default', featureName: 'default' }],
    state: emptyScreenState(),
    queries: [],
    actions: [],
    ruleOverrides: []
  }
  return {
    project: { ...project, screens: [...project.screens, created] },
    screenId: created.id,
    row: {
      key: hit.key,
      label: mention.label,
      nodeId: hit.nodeId,
      nodeName: hit.nodeName,
        summary: opens ? openSummary(mention.label, route) : `navigate to ${mention.label} · ${route}`,
      status: 'add'
    }
  }
}

function writeControl(
  project: AnnotationProject,
  screenId: string,
  scopeRootId: string | null,
  hit: Extract<GroundHit, { status: 'ready' }>,
  call: CallMention,
  fields: WrittenField[],
  featureHits: GroundHit[],
  navigations: Map<'success' | 'failure', string>,
  extraSuccess: string | null
): { project: AnnotationProject; row: PlanRow; mapped: string[]; submit: boolean } {
  const mention = hit.mention
  if (mention.kind !== 'control') {
    return { project, mapped: [], submit: false, row: rowOf(hit, 'Skipped', 'conflict') }
  }
  const frameId = scopeRootId ?? project.screens.find((screen) => screen.id === screenId)?.frames.find((frame) => frame.role === 'default')?.nodeId ?? screenId
  const actionId = `agent-${token(frameId)}-${token(mention.label)}`
  const existing = bindingFor(project, hit.nodeId)
  const base = { key: hit.key, label: mention.label, nodeId: hit.nodeId, nodeName: hit.nodeName }
  if (existing && (existing.role !== 'button' || (existing.actionId && existing.actionId !== actionId))) {
    return {
      project,
      mapped: [],
      submit: false,
      row: { ...base, summary: `kept ${existing.actionId ?? existing.role}`, status: 'conflict' }
    }
  }

  const operation = ensureOperation(project, call, fields)
  project = operation.project
  const requestMap: FieldMap[] = []
  const mapped: string[] = []
  for (const field of fields) {
    const target = `body.${field.name}`
    if (!operationAccepts(operation.operation, target)) continue
    requestMap.push({ from: field.path, to: target })
    mapped.push(field.path)
  }

  const onSuccess: ActionStep[] = []
  const onFailure: ActionStep[] = []
  const successId = navigations.get('success') ?? extraSuccess
  const failureId = navigations.get('failure')
  if (successId) onSuccess.push({ type: 'navigate', screenId: successId })
  if (failureId) onFailure.push({ type: 'navigate', screenId: failureId })
  for (const featureHit of featureHits) {
    if (featureHit.mention.kind !== 'feature') continue
    if (!screenHasFeature(project, screenId, featureHit.mention.role)) continue
    const step: ActionStep = { type: 'feature', featureName: featureHit.mention.role }
    if (featureHit.mention.when === 'success') onSuccess.push(step)
    else onFailure.push(step)
  }

  const action: ScreenAction = {
    id: actionId,
    name: mention.label,
    steps: [{ type: 'call', operationId: operation.operation.id, requestMap }],
    onSuccess,
    onFailure
  }
  project = updateScreen(project, editScreen(project, screenId, (screen) => ({
    ...screen,
    actions: screen.actions.some((item) => item.id === actionId)
      ? screen.actions.map((item) => (item.id === actionId ? action : item))
      : [...screen.actions, action]
  })))
  const binding = existing
    ? { ...existing, screenId, role: 'button' as const, event: mention.event, actionId, tag: existing.tag ?? 'button' }
    : createBinding(hit.nodeId, screenId, 'button', { event: mention.event, actionId, tag: 'button', selectedRuleIds: [] })
  project = upsertBinding(project, binding)
  const parts = [`calls ${call.method} ${call.path}`]
  if (onSuccess.some((step) => step.type === 'navigate')) parts.push('navigates on success')
  if (onFailure.some((step) => step.type === 'feature')) parts.push('opens error on failure')
  return {
    project,
    mapped,
    submit: true,
    row: { ...base, summary: parts.join(', '), status: existing ? 'fill' : 'add' }
  }
}

function writeStateFrame(
  project: AnnotationProject,
  screenId: string,
  hit: Extract<GroundHit, { status: 'ready' }>
): { project: AnnotationProject; featureName: string | null; row: PlanRow } {
  const mention = hit.mention
  if (mention.kind !== 'state') return { project, featureName: null, row: rowOf(hit, 'Skipped', 'conflict') }
  const owner = project.screens.find((screen) => screen.id !== screenId && screen.frames.some((frame) => frame.nodeId === hit.nodeId))
  if (owner) {
    return {
      project,
      featureName: null,
      row: { key: hit.key, label: mention.label, nodeId: hit.nodeId, nodeName: hit.nodeName, summary: `kept ${owner.name}`, status: 'conflict' }
    }
  }
  const screen = project.screens.find((item) => item.id === screenId)
  const existing = screen?.frames.find((frame) => frame.nodeId === hit.nodeId)
  if (existing) {
    return { project, featureName: existing.featureName, row: rowOf(hit, `${hit.nodeName} on this screen`, 'fill') }
  }
  const used = new Set(screen?.frames.map((frame) => frame.featureName) ?? [])
  let featureName = token(mention.label)
  let index = 2
  while (used.has(featureName)) {
    featureName = `${token(mention.label)}-${index}`
    index += 1
  }
  const nextFrame: ScreenFrame = { nodeId: hit.nodeId, role: 'custom', featureName }
  return {
    project: updateScreen(project, editScreen(project, screenId, (current) => ({ ...current, frames: [...current.frames, nextFrame] }))),
    featureName,
    row: rowOf(hit, `${hit.nodeName} on this screen`, 'add')
  }
}

function writeClick(
  project: AnnotationProject,
  screenId: string,
  scopeRootId: string | null,
  hit: Extract<GroundHit, { status: 'ready' }>,
  step: ActionStep,
  summary: string
): { project: AnnotationProject; row: PlanRow } {
  const mention = hit.mention
  if (mention.kind !== 'control') return { project, row: rowOf(hit, 'Skipped', 'conflict') }
  const frameId = scopeRootId ?? project.screens.find((screen) => screen.id === screenId)?.frames.find((frame) => frame.role === 'default')?.nodeId ?? screenId
  const actionId = `agent-${token(frameId)}-${token(mention.label)}`
  const existing = bindingFor(project, hit.nodeId)
  const base = { key: hit.key, label: mention.label, nodeId: hit.nodeId, nodeName: hit.nodeName }
  if (existing && (existing.role !== 'button' || (existing.actionId && existing.actionId !== actionId))) {
    return { project, row: { ...base, summary: `kept ${existing.actionId ?? existing.role}`, status: 'conflict' } }
  }
  const action: ScreenAction = { id: actionId, name: mention.label, steps: [step], onSuccess: [], onFailure: [] }
  project = updateScreen(project, editScreen(project, screenId, (screen) => ({
    ...screen,
    actions: screen.actions.some((item) => item.id === actionId)
      ? screen.actions.map((item) => (item.id === actionId ? action : item))
      : [...screen.actions, action]
  })))
  const binding = existing
    ? { ...existing, screenId, role: 'button' as const, event: mention.event, actionId, tag: existing.tag ?? 'button' }
    : createBinding(hit.nodeId, screenId, 'button', { event: mention.event, actionId, tag: 'button', selectedRuleIds: [] })
  return {
    project: upsertBinding(project, binding),
    row: { ...base, summary, status: existing ? 'fill' : 'add' }
  }
}

function openSummary(name: string, route: string | null): string {
  return route ? `opens ${name} · ${route}` : `opens ${name}`
}

function controlReady(hits: GroundHit[], label: string): boolean {
  return hits.some((hit) => hit.status === 'ready' && hit.mention.kind === 'control' && hit.mention.label.toLowerCase() === label.toLowerCase())
}

function screenHasFeature(project: AnnotationProject, screenId: string, featureName: string): boolean {
  const screen = project.screens.find((item) => item.id === screenId)
  return Boolean(screen?.frames.some((frame) => frame.role === featureName && frame.featureName === featureName))
}

function writeForm(project: AnnotationProject, screenId: string, nodeId: string): { project: AnnotationProject; row: PlanRow | null } {
  const existing = bindingFor(project, nodeId)
  const base = { key: `form:${nodeId}`, label: 'form', nodeId, nodeName: existing?.role ?? 'form' }
  if (existing && (existing.role !== 'form' || existing.path || existing.actionId)) {
    return { project, row: { ...base, nodeName: nodeId, summary: `kept ${existing.path ?? existing.role}`, status: 'conflict' } }
  }
  const binding = existing
    ? { ...existing, screenId, role: 'form' as const, tag: existing.tag ?? 'form' }
    : createBinding(nodeId, screenId, 'form', { tag: 'form', selectedRuleIds: [] })
  return {
    project: upsertBinding(project, binding),
    row: { ...base, nodeName: nodeId, summary: 'form', status: existing ? 'fill' : 'add' }
  }
}

function ensureOperation(project: AnnotationProject, call: CallMention, fields: WrittenField[]): { project: AnnotationProject; operation: CatalogOperation } {
  const key = operationKey(call.method, call.path)
  const existing = project.operations.find((operation) => operationKey(operation.method, operation.path) === key)
  if (existing) return { project, operation: existing }
  const names = fields.map((field) => field.name)
  const requestBody: SchemaNode = {
    type: 'object',
    required: fields.filter((field) => field.required).map((field) => field.name),
    properties: Object.fromEntries(names.map((name) => [name, { type: 'string' }]))
  }
  const operation: CatalogOperation = {
    id: `agent-op-${token(call.method)}-${token(call.path)}`,
    name: `${call.method} ${call.path}`,
    method: call.method,
    path: call.path,
    source: 'manual',
    parameters: [],
    requestBody: names.length > 0 ? requestBody : undefined,
    successResponses: [],
    errorResponses: [],
    examples: [],
    tags: [],
    availability: 'active'
  }
  return { project: updateOperation(project, operation), operation }
}

function ensureFormField(project: AnnotationProject, screenId: string, name: string): AnnotationProject {
  return updateScreen(project, editScreen(project, screenId, (screen) => {
    if (screen.state.form.some((field) => field.name === name)) return screen
    return {
      ...screen,
      state: {
        ...screen.state,
        form: [...screen.state.form, { id: `agent-field-${name}`, name, type: 'string' }]
      }
    }
  }))
}

function ensureRules(
  project: AnnotationProject,
  bindingId: string,
  label: string,
  name: string,
  required: boolean,
  format: 'email' | undefined
): AnnotationProject {
  if (required) project = upsertRule(project, validationRule(`agent-rule-${name}-required`, `${label} is required`, bindingId, { required: true }))
  if (format === 'email') project = upsertRule(project, validationRule(`agent-rule-${name}-email`, `${label} format`, bindingId, { format: 'email' }))
  return project
}

function validationRule(id: string, title: string, bindingId: string, effect: { required?: boolean; format?: string }): BusinessRule {
  return {
    id,
    title,
    description: '',
    category: 'validation',
    selector: { kind: 'binding', bindingId },
    effect: { kind: 'validation', ...effect },
    severity: 'error',
    source: 'manual'
  }
}

function ruleIds(name: string, required: boolean, format: 'email' | undefined): string[] {
  const ids: string[] = []
  if (required) ids.push(`agent-rule-${name}-required`)
  if (format === 'email') ids.push(`agent-rule-${name}-email`)
  return ids
}

function editScreen(project: AnnotationProject, screenId: string, edit: (screen: CodeScreen) => CodeScreen): CodeScreen {
  const screen = project.screens.find((item) => item.id === screenId)
  if (!screen) throw new Error('Annotation screen is missing.')
  return edit(screen)
}

function createBinding(nodeId: string, screenId: string, role: NodeRole, extra: Partial<NodeBinding>): NodeBinding {
  return {
    id: bindingId(nodeId),
    nodeId,
    screenId,
    role,
    selectedRuleIds: [],
    ruleOverrides: [],
    ...extra
  }
}

function bindingId(nodeId: string): string {
  return `bind-${token(nodeId)}`
}

function rowOf(hit: Extract<GroundHit, { status: 'ready' }>, summary: string, status: PlanStatus): PlanRow {
  const label = hit.mention.kind === 'feature' ? hit.mention.role : hit.mention.label
  return { key: hit.key, label, nodeId: hit.nodeId, nodeName: hit.nodeName, summary, status }
}

function sameIds(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((id) => right.includes(id))
}

function fieldSlug(label: string): string | null {
  const name = label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '')
  return name || null
}

function token(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item'
}

function cloneProject(project: AnnotationProject): AnnotationProject {
  return structuredClone(project)
}
