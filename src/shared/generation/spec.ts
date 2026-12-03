import { compileGenerationIr, type CompileInput } from '../annotation/compile.js'
import { parseFormField, parseServerPath } from '../annotation/markup.js'
import { activeRules, rulesForBinding } from '../annotation/rules.js'
import type { ActionStep, AnnotationProject, AppliedRule, CatalogOperation, IrBinding, NodeAnnotation, NodeBinding } from '../annotation/types.js'
import type { DesignFile } from '../design.js'
import { compileDesignContract } from './design-contract.js'
import { screenRegions } from './regions.js'
import { scopedInput, scopeError } from './scope.js'
import type { ProjectSpec, SpecAction, SpecCall, SpecField, SpecFrame, SpecGap, SpecOperation, SpecQuery, SpecScreen, SpecVisibleLabel } from './types.js'

const VISIBLE_TEXT_LIMIT = 24

export function compileProjectSpec(input: CompileInput): ProjectSpec {
  if (input.selectedRootIds !== undefined) {
    const error = scopeError(input)
    if (error) return { schemaVersion: 1, fileKey: input.project.fileKey, revision: input.project.revision, screens: [], operations: [], gaps: [{ screenId: '', name: 'Figma selection', message: error }] }
  }
  input = scopedInput(input)
  const ir = compileGenerationIr(input)
  const ready = new Set(ir.screens.filter((screen) => screen.ready).map((screen) => screen.id))
  const screens = ir.screens.filter((screen) => screen.ready).map((screen) => screenSpec(input.project, input.design, screen.id, screen.bindings, screen.annotations ?? []))
  const operationIds = new Set<string>()
  for (const screen of screens) {
    for (const action of screen.actions) {
      if (action.call) operationIds.add(action.call.operationId)
      for (const step of [...(action.steps ?? []), ...(action.successSteps ?? []), ...(action.failureSteps ?? [])]) {
        if (step.type === 'call') operationIds.add(step.operationId)
      }
    }
    for (const query of screen.queries) operationIds.add(query.operationId)
    for (const annotation of screen.annotations ?? []) {
      if ('operationId' in annotation.data && annotation.data.operationId) operationIds.add(annotation.data.operationId)
    }
  }
  return {
    schemaVersion: 1,
    fileKey: input.project.fileKey,
    revision: input.project.revision,
    screens,
    operations: input.project.operations.filter((operation) => operationIds.has(operation.id)).map(operationSpec),
    gaps: ir.screens.filter((screen) => !ready.has(screen.id)).flatMap((screen) => gapLines(screen.id, screen.name, screen.diagnostics)),
    stores: input.project.stores,
    components: input.project.components,
    rules: input.project.rules
  }
}

export function renderProjectSpec(spec: ProjectSpec): string {
  const lines = ['# Project spec', '']
  if (spec.screens.length === 0) lines.push('No screen is ready for generation.', '')
  for (const screen of spec.screens) {
    lines.push(`## ${screen.name}`, '', `Route: ${screen.route ?? 'none'}`, '', '### Frames')
    for (const frame of screen.frames) {
      const size = frame.bounds ? ` ${frame.bounds.width}x${frame.bounds.height}` : ''
      const text = frame.text ? ` "${frame.text}"` : ''
      lines.push(`- ${frame.role} ${frame.name}${size}${text}`)
    }
    lines.push('', '### Fields')
    if (screen.fields.length === 0) lines.push('- none')
    for (const field of screen.fields) {
      const required = field.required ? ' required' : ''
      const format = field.format ? ` format ${field.format}` : ''
      lines.push(`- ${field.name}${required}${format}`)
    }
    lines.push('', '### Actions')
    if (screen.actions.length === 0) lines.push('- none')
    for (const action of screen.actions) {
      const call = action.call ? `${action.call.method} ${action.call.path}` : 'no call'
      lines.push(`- ${action.name} ${action.event ?? 'event'} ${call}`)
      for (const map of action.call?.requestMap ?? []) lines.push(`  - ${map.from} -> ${map.to}`)
      for (const step of action.onSuccess) lines.push(`  - success: ${step}`)
      for (const step of action.onFailure) lines.push(`  - failure: ${step}`)
    }
    lines.push('')
  }
  lines.push('## Gaps')
  if (spec.gaps.length === 0) lines.push('- none')
  for (const gap of spec.gaps) lines.push(`- ${gap.name}: ${gap.message}`)
  lines.push('')
  return lines.join('\n')
}

function screenSpec(project: AnnotationProject, design: DesignFile | null | undefined, screenId: string, irBindings: IrBinding[], annotations: NodeAnnotation[]): SpecScreen {
  const screen = project.screens.find((item) => item.id === screenId)
  if (!screen) {
    return { id: screenId, name: screenId, route: null, frames: [], fields: [], queries: [], actions: [], visibleText: [], regions: [] }
  }
  const bindings = project.bindings.filter((binding) => binding.screenId === screen.id)
  const frames = screen.frames.map((frame) => ({ ...frameSpec(design, frame.nodeId, frame.role, frame.featureName), renderMode: frame.renderMode ?? (frame.role === 'modal' || frame.role === 'drawer' || frame.role === 'popover' ? frame.role : 'page'), parentFeature: frame.parentFeature }))
  const root = frames.find((frame) => frame.role === 'default') ?? frames[0]
  return {
    id: screen.id,
    name: screen.name,
    route: screen.route,
    frames,
    state: screen.state,
    ruleOverrides: screen.ruleOverrides,
    annotations,
    localControls: localControls(design, root?.nodeId ?? '', bindings),
    permissions: {
      gates: project.permissionGates?.filter((gate) => gate.screenId === screen.id) ?? [],
      roles: project.roles ?? [], source: project.roleSource ?? null
    },
    bindings: irBindings,
    fields: bindings.filter((binding) => binding.role === 'input').flatMap((binding) => fieldSpec(project, binding)),
    queries: screen.queries.map((query) => ({ ...query, ...querySpec(project, query.id, query.name, query.operationId, query.requestMap) })),
    actions: screen.actions.map((action) => ({ ...actionSpec(project, bindings, action.id, action.name, action.steps, action.onSuccess, action.onFailure), precondition: action.precondition, steps: action.steps, successSteps: action.onSuccess, failureSteps: action.onFailure })),
    visibleText: visibleLabels(design, root?.nodeId ?? '', bindings),
    regions: screenRegions(design?.nodes, root?.nodeId ?? '')
  }
}

function localControls(design: DesignFile | null | undefined, rootId: string, bindings: NodeBinding[]): NonNullable<SpecScreen['localControls']> {
  const contract = compileDesignContract(design?.nodes, rootId, '')
  return (contract?.nodes ?? []).flatMap((node): NonNullable<SpecScreen['localControls']> => {
    if (!node.componentName || bindings.some((binding) => binding.nodeId === node.nodeId)) return []
    if (node.variants.some((variant) => /disabled|readonly/i.test(variant.name) && /true|disabled/i.test(variant.value))) return []
    const component = node.componentName.toLowerCase().split(/[\s/_.-]+/)
    if (component.some((name) => ['textfield', 'input', 'textarea'].includes(name))) return [{ nodeId: node.nodeId, kind: 'text-input' as const, source: 'figma-component' as const }]
    if (component.some((name) => ['checkbox', 'switch', 'toggle'].includes(name))) return [{ nodeId: node.nodeId, kind: 'toggle' as const, source: 'figma-component' as const }]
    return []
  })
}

function visibleLabels(design: DesignFile | null | undefined, rootId: string, bindings: NodeBinding[]): SpecVisibleLabel[] {
  const root = rootId ? design?.nodes[rootId] : undefined
  if (!root) return []
  const found: { text: string; path: string | null; y: number; x: number }[] = []
  const seen = new Set<string>()
  const walk = (id: string) => {
    if (seen.has(id)) return
    const node = design?.nodes[id]
    if (!node || node.visible === false) return
    seen.add(id)
    const text = node.text?.trim() ?? ''
    if (text) {
      const mapped = bindings.find((binding) => binding.nodeId === id && parseServerPath(binding.path))
      found.push({ text, path: mapped?.path ?? null, y: node.bounds?.y ?? 0, x: node.bounds?.x ?? 0 })
    }
    for (const child of node.childIds) walk(child)
  }
  for (const child of root.childIds) walk(child)
  found.sort((left, right) => left.y - right.y || left.x - right.x || left.text.localeCompare(right.text))
  const labels: SpecVisibleLabel[] = []
  const used = new Set<string>()
  for (const item of found) {
    if (used.has(item.text)) continue
    used.add(item.text)
    labels.push({ text: item.text, path: item.path })
    if (labels.length >= VISIBLE_TEXT_LIMIT) break
  }
  return labels
}

function frameSpec(design: DesignFile | null | undefined, nodeId: string, role: string, featureName: string): SpecFrame {
  const node = design?.nodes[nodeId]
  return {
    nodeId,
    role,
    featureName,
    name: node?.name ?? nodeId,
    text: node?.text ?? null,
    bounds: node?.bounds ? { x: node.bounds.x, y: node.bounds.y, width: node.bounds.width, height: node.bounds.height } : null,
    fontSize: node?.fontSize ?? null,
    fill: node?.fill ?? null
  }
}

function fieldSpec(project: AnnotationProject, binding: NodeBinding): SpecField[] {
  const name = parseFormField(binding.path)
  if (!name || !binding.path) return []
  const rules = activeRules(rulesForBinding(project, binding))
  return [{
    nodeId: binding.nodeId,
    name,
    label: name,
    path: binding.path,
    required: rules.some((rule) => rule.effect.kind === 'validation' && rule.effect.required === true),
    format: validationFormat(rules),
    rules
  }]
}

function validationFormat(rules: AppliedRule[]): string | null {
  for (const rule of rules) {
    if (rule.effect.kind === 'validation' && rule.effect.format) return rule.effect.format
  }
  return null
}

function querySpec(project: AnnotationProject, id: string, name: string, operationId: string, requestMap: { from: string; to: string }[]): SpecQuery {
  const operation = project.operations.find((item) => item.id === operationId)
  return {
    id,
    name,
    operationId,
    method: operation?.method ?? 'GET',
    path: operation?.path ?? '',
    requestMap
  }
}

function actionSpec(
  project: AnnotationProject,
  bindings: NodeBinding[],
  id: string,
  name: string,
  steps: ActionStep[],
  onSuccess: ActionStep[],
  onFailure: ActionStep[]
): SpecAction {
  const callStep = steps.find((step) => step.type === 'call')
  const binding = bindings.find((item) => item.actionId === id)
  return {
    id,
    name,
    event: binding?.event ?? null,
    call: callStep && callStep.type === 'call' ? callSpec(project, callStep.operationId, callStep.requestMap) : null,
    onSuccess: onSuccess.map((step) => stepText(project, step)),
    onFailure: onFailure.map((step) => stepText(project, step))
  }
}

function callSpec(project: AnnotationProject, operationId: string, requestMap: { from: string; to: string }[]): SpecCall {
  const operation = project.operations.find((item) => item.id === operationId)
  return {
    operationId,
    method: operation?.method ?? 'POST',
    path: operation?.path ?? '',
    requestMap
  }
}

function stepText(project: AnnotationProject, step: ActionStep): string {
  if (step.type === 'navigate') {
    const screen = project.screens.find((item) => item.id === step.screenId)
    return `navigate ${screen?.route ?? step.screenId}`
  }
  if (step.type === 'feature') return `show ${step.featureName}`
  if (step.type === 'setState') return `set ${step.target}`
  const operation = project.operations.find((item) => item.id === step.operationId)
  return operation ? `${operation.method} ${operation.path}` : step.operationId
}

function operationSpec(operation: CatalogOperation): SpecOperation {
  return {
    id: operation.id,
    name: operation.name,
    method: operation.method,
    path: operation.path,
    parameters: operation.parameters.map((parameter) => ({ name: parameter.name, in: parameter.in, required: parameter.required })),
    requestFields: Object.keys(operation.requestBody?.properties ?? {}),
    responseFields: responseFieldNames(operation),
    successStatuses: operation.successResponses.map((response) => response.status),
    errorStatuses: operation.errorResponses.map((response) => response.status),
    contract: operation
  }
}

function responseFieldNames(operation: CatalogOperation): string[] {
  for (const response of operation.successResponses) {
    const names = Object.keys(response.schema?.properties ?? {})
    if (names.length > 0) return names
  }
  return []
}

function gapLines(screenId: string, name: string, diagnostics: { severity: string; message: string }[]): SpecGap[] {
  const errors = diagnostics.filter((diagnostic) => diagnostic.severity === 'error')
  if (errors.length === 0) return [{ screenId, name, message: `${name} is not ready.` }]
  return errors.map((diagnostic) => ({ screenId, name, message: diagnostic.message }))
}
