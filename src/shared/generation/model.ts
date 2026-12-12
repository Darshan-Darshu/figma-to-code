import { projectDiagnostics } from '../annotation/readiness.js'
import type { CatalogOperation, NodeBinding, RuleEffect } from '../annotation/types.js'
import type { DesignNode } from '../design.js'
import { adapterFor, commandText, frameworkAdapter } from './adapter.js'
import { compileDesignContract } from './design-contract.js'
import { declarationsFromContracts, declarationsFromTokens } from './token-css.js'
import { frameworkConfig } from './config.js'
import { compileProjectSpec } from './spec.js'
import { scopedInput } from './scope.js'
import { applyScreenDelta, compareScreenSources } from './screen-delta.js'
import { compileTaskGraph } from './task-graph.js'
import type { ApiContract, CompileInput, DesignMapping, DesignMappingNode, DesignToken, GenerationConfig, PlanModel, PlanUnknown, ProjectSpec, Requirement, RequirementSource, SpecCall, SpecField, SpecScreen } from './types.js'

export function compilePlanModel(input: CompileInput, status: GenerationConfig['status'] = 'draft'): PlanModel {
  input = scopedInput(input)
  const spec = compileProjectSpec(input)
  const plan = input.project.plan ?? { framework: null, assumptions: [], extraCriteria: [], links: [] }
  const mapping = designMapping(input, spec)
  const tokens = designTokens(mapping.nodes)
  const declarations = tokenDeclarations(input, spec, tokens)
  const apis = { schemaVersion: 1 as const, operations: spec.operations.map((operation) => apiContract(input, operation.id, operation)) }
  const components = componentRegistry(input, spec)
  const unknowns = [
    ...sourceUnknowns(input),
    ...apiUnknowns(input, spec)
  ].sort((left, right) => left.id.localeCompare(right.id))
  const requirements = applyExtras([
    ...screenRequirements(input, spec),
    ...documentRequirements(input),
    ...adapterRequirements(plan.framework),
    ...tokenRequirements(declarations, tokens),
    ...componentRequirements(components.components)
  ], plan.extraCriteria).sort((left, right) => left.id.localeCompare(right.id))
  const compiledGraph = compileTaskGraph(spec, {
    framework: plan.framework,
    requirements,
    tokens,
    components: components.components,
    links: plan.links
  })
  const delta = input.screenSources ? applyScreenDelta(compiledGraph, spec.screens, compareScreenSources(spec.screens, input.screenSources)) : null
  const graph = delta?.graph ?? compiledGraph
  return {
    spec,
    mapping,
    apis,
    components,
    requirements,
    decisions: {
      schemaVersion: 1,
      framework: plan.framework,
      adapterId: adapterFor(plan.framework),
      assumptions: plan.assumptions,
      extraCriteria: plan.extraCriteria,
      links: plan.links
    },
    unknowns,
    tokens,
    rules: referencedRules(input, spec),
    graph,
    config: frameworkConfig(plan.framework, spec.revision, status, true),
    planIdentity: input.planIdentity,
    planDelta: delta ? { omitted: delta.omitted, planned: delta.planned } : undefined
  }
}

function designMapping(input: CompileInput, spec: PlanModel['spec']): DesignMapping {
  const ready = new Set(spec.screens.map((screen) => screen.id))
  const ids = new Set<string>()
  for (const screen of spec.screens) {
    for (const frame of screen.frames) ids.add(frame.nodeId)
    for (const field of screen.fields) ids.add(field.nodeId)
  }
  for (const binding of input.project.bindings) {
    if (ready.has(binding.screenId)) ids.add(binding.nodeId)
  }
  const nodes = [...ids].sort().flatMap((id) => {
    const node = input.design?.nodes[id]
    return node ? [mappingNode(node)] : []
  })
  const included = new Set(nodes.map((node) => node.nodeId))
  for (const node of nodes) {
    if (node.parentId && !included.has(node.parentId)) delete node.parentId
  }
  return { schemaVersion: 1, fileKey: input.project.fileKey, nodes }
}

const FRAME_NODE_LIMIT = 40

export function frameSubtree(nodes: Record<string, DesignNode> | undefined, rootId: string): DesignMappingNode[] {
  if (!nodes || !rootId) return []
  const listed: DesignMappingNode[] = []
  const seen = new Set<string>()
  const walk = (id: string) => {
    if (listed.length >= FRAME_NODE_LIMIT || seen.has(id)) return
    const node = nodes[id]
    if (!node) return
    seen.add(id)
    listed.push(mappingNode(node))
    for (const child of node.childIds ?? []) walk(child)
  }
  walk(rootId)
  return listed
}

export function frameSubtreeText(nodes: Record<string, DesignNode> | undefined, rootId: string): string {
  const listed = frameSubtree(nodes, rootId)
  return listed.length === 0 ? '' : JSON.stringify(listed)
}

function mappingNode(node: DesignNode): DesignMappingNode {
  const mapped: DesignMappingNode = { nodeId: node.id, name: node.name, type: node.type }
  if (node.parentId) mapped.parentId = node.parentId
  if (node.bounds) mapped.bounds = { x: node.bounds.x, y: node.bounds.y, width: node.bounds.width, height: node.bounds.height }
  if (node.text) mapped.text = node.text
  if (node.fontSize != null) mapped.fontSize = node.fontSize
  if (node.fontWeight != null) mapped.fontWeight = node.fontWeight
  if (node.fill) mapped.fill = node.fill
  if (node.cornerRadius != null) mapped.cornerRadius = node.cornerRadius
  if (node.opacity != null) mapped.opacity = node.opacity
  if (node.imageRef) mapped.imageRef = node.imageRef
  const layout = node.inspect?.layout
  if (layout) {
    mapped.layout = {
      direction: layout.direction,
      gap: layout.gap,
      paddingTop: layout.paddingTop,
      paddingRight: layout.paddingRight,
      paddingBottom: layout.paddingBottom,
      paddingLeft: layout.paddingLeft
    }
  }
  if (node.inspect?.fontFamily) mapped.fontFamily = node.inspect.fontFamily
  if (node.inspect?.lineHeight != null) mapped.lineHeight = node.inspect.lineHeight
  if (node.inspect?.letterSpacing != null) mapped.letterSpacing = node.inspect.letterSpacing
  if (node.inspect?.componentName) mapped.componentName = node.inspect.componentName
  return mapped
}

function designTokens(nodes: DesignMappingNode[]): DesignToken[] {
  const tokens: DesignToken[] = []
  const seen = new Set<string>()
  const add = (nodeId: string, property: DesignToken['property'], value: string) => {
    const key = `${property} ${value}`
    if (seen.has(key)) return
    seen.add(key)
    tokens.push({ nodeId, property, value })
  }
  for (const node of nodes) {
    if (node.fill) add(node.nodeId, 'fill', node.fill)
    if (node.fontSize != null) add(node.nodeId, 'fontSize', String(node.fontSize))
    if (node.fontWeight != null) add(node.nodeId, 'fontWeight', String(node.fontWeight))
    if (node.cornerRadius != null) add(node.nodeId, 'cornerRadius', String(node.cornerRadius))
  }
  return tokens
}

function tokenDeclarations(input: CompileInput, spec: ProjectSpec, tokens: DesignToken[]): string[] {
  const contracts = []
  for (const screen of spec.screens) {
    for (const frame of screen.frames) {
      const contract = compileDesignContract(input.design?.nodes, frame.nodeId, screen.id, input.design?.styles ?? [])
      if (contract) contracts.push(contract)
    }
  }
  return [...new Set([...declarationsFromContracts(contracts), ...declarationsFromTokens(tokens)])]
}

function apiContract(input: CompileInput, id: string, operation: { name: string; method: string; path: string; parameters: { name: string; in: string; required: boolean }[]; requestFields: string[]; successStatuses: string[]; errorStatuses: string[] }): ApiContract {
  const catalog = input.project.operations.find((item) => item.id === id)
  const contract: ApiContract = {
    id,
    name: operation.name,
    method: operation.method,
    path: operation.path,
    parameters: operation.parameters,
    requestFields: operation.requestFields,
    ...(catalog?.requestBody ? { requestSchema: catalog.requestBody } : {}),
    ...(catalog ? { responses: [...catalog.successResponses, ...catalog.errorResponses].map((response) => ({ status: response.status, ...(response.schema ? { schema: response.schema } : {}) })) } : {}),
    successStatuses: operation.successStatuses,
    errorStatuses: operation.errorStatuses
  }
  if (catalog?.authProfileId) contract.authProfileId = catalog.authProfileId
  return contract
}

function componentRegistry(input: CompileInput, spec: PlanModel['spec']): PlanModel['components'] {
  const ready = new Set(spec.screens.map((screen) => screen.id))
  const used = new Map<string, string[]>()
  for (const binding of input.project.bindings) {
    if (!binding.componentId || !ready.has(binding.screenId)) continue
    const screens = used.get(binding.componentId) ?? []
    if (!screens.includes(binding.screenId)) screens.push(binding.screenId)
    used.set(binding.componentId, screens)
  }
  return {
    schemaVersion: 1,
    components: input.project.components.filter((component) => used.has(component.id)).map((component) => ({
      id: component.id,
      name: component.name,
      ...(component.figmaName ? { figmaName: component.figmaName } : {}),
      props: component.props.map((prop) => ({
        name: prop.name,
        type: prop.type,
        ...(prop.required !== undefined ? { required: prop.required } : {}),
        ...(prop.defaultValue !== undefined ? { defaultValue: prop.defaultValue } : {}),
        ...(prop.figmaProperty ? { figmaProperty: prop.figmaProperty } : {})
      })),
      events: component.events.map((event) => event.name),
      screenIds: used.get(component.id) ?? [],
      ...(component.slots ? { slots: component.slots.map((slot) => ({ name: slot.name, required: slot.required })) } : {})
    }))
  }
}

function sourceUnknowns(input: CompileInput): PlanUnknown[] {
  const parents = new Map(Object.values(input.design?.nodes ?? {}).map((node) => [node.id, node.parentId]))
  return projectDiagnostics(input.project, input.knownIds, parents)
    .filter((diagnostic) => diagnostic.severity === 'error')
    .map((diagnostic) => ({
      id: diagnostic.id,
      kind: diagnostic.id.startsWith('route-') ? 'route' as const : 'source' as const,
      message: diagnostic.message,
      fix: diagnostic.fix,
      screenId: diagnostic.scope === 'screen' ? diagnostic.objectId : undefined
    }))
}

function apiUnknowns(input: CompileInput, spec: PlanModel['spec']): PlanUnknown[] {
  const unknowns: PlanUnknown[] = []
  for (const operation of spec.operations) {
    const catalog = input.project.operations.find((item) => item.id === operation.id)
    if (!hasResponseBody(catalog)) {
      unknowns.push({
        id: `response-${operation.id}`,
        kind: 'schema',
        message: `Response body of ${operation.method} ${operation.path} is not documented.`,
        fix: 'Add a response schema or example to the API collection.'
      })
    }
    if (!catalog?.authProfileId) {
      unknowns.push({
        id: `auth-${operation.id}`,
        kind: 'auth',
        message: `Authentication for ${operation.method} ${operation.path} is not documented.`,
        fix: 'Choose an auth profile on the operation.'
      })
    }
  }
  return unknowns
}

function hasResponseBody(operation: CatalogOperation | undefined): boolean {
  if (!operation) return false
  if (operation.successResponses.some((response) => response.schema)) return true
  if (operation.errorResponses.some((response) => response.schema)) return true
  return operation.examples.some((example) => example.responseBody !== undefined)
}

function screenRequirements(input: CompileInput, spec: PlanModel['spec']): Requirement[] {
  const requirements: Requirement[] = []
  for (const screen of spec.screens) {
    requirements.push(layoutRequirement(screen))
    for (const control of screen.localControls ?? []) {
      requirements.push({
        id: `REQ-${screen.id}-local-${control.nodeId}`,
        title: `${control.kind} local interaction`,
        description: `The Figma component at ${control.nodeId} supports local interaction without inferred backend behavior.`,
        sources: [{ type: 'figma_node', id: control.nodeId }],
        acceptanceCriteria: [control.kind === 'text-input' ? `Text entered into data-local-control="${control.nodeId}" remains editable.` : `data-local-control="${control.nodeId}" can be checked and unchecked.`],
        screenId: screen.id
      })
    }
    const bindings = input.project.bindings.filter((binding) => binding.screenId === screen.id)
    for (const action of screen.actions) {
      requirements.push({
        id: `REQ-${screen.id}-${action.id}`,
        title: action.name,
        description: `${action.name} on ${screen.name}.`,
        sources: actionSources(screen, action.id, bindings),
        acceptanceCriteria: [
          ...screen.fields.flatMap(fieldCriteria),
          ...(action.call ? callCriteria(action.call) : []),
          ...action.onSuccess,
          ...action.onFailure
        ],
        screenId: screen.id
      })
    }
    for (const query of screen.queries) {
      requirements.push({
        id: `REQ-${screen.id}-query-${query.id}`,
        title: query.name,
        description: `${query.name} on ${screen.name}.`,
        sources: [
          { type: 'operation', id: query.operationId },
          ...bindings.filter((binding) => binding.screenId === screen.id).flatMap((binding) => binding.selectedRuleIds.map((id) => ({ type: 'rule' as const, id })))
        ],
        acceptanceCriteria: callCriteria({ operationId: query.operationId, method: query.method, path: query.path, requestMap: query.requestMap }),
        screenId: screen.id
      })
    }
  }
  return requirements
}

function layoutRequirement(screen: SpecScreen): Requirement {
  const labels = screen.visibleText.map((label) => label.text)
  return {
    id: `REQ-${screen.id}-layout`,
    title: `${screen.name} layout`,
    description: `The screen CSS styles the regions of ${screen.name}.`,
    sources: screen.frames.map((frame) => ({ type: 'figma_node' as const, id: frame.nodeId })),
    acceptanceCriteria: [
      ...(labels.length > 0 ? labels : [`data-screen="${screen.id}" is present`]),
      'The screen CSS styles each region.'
    ],
    screenId: screen.id
  }
}

function actionSources(screen: SpecScreen, actionId: string, bindings: NodeBinding[]): RequirementSource[] {
  const sources: RequirementSource[] = []
  for (const field of screen.fields) sources.push({ type: 'figma_node', id: field.nodeId })
  for (const frame of screen.frames) sources.push({ type: 'figma_node', id: frame.nodeId })
  for (const binding of bindings) {
    if (binding.actionId === actionId || binding.role === 'input') sources.push({ type: 'annotation', id: binding.id })
    if (binding.actionId === actionId && binding.role === 'button') sources.push({ type: 'figma_node', id: binding.nodeId })
  }
  const call = screen.actions.find((action) => action.id === actionId)?.call
  if (call) sources.push({ type: 'operation', id: call.operationId })
  const rules = [...new Set(bindings.flatMap((binding) => binding.selectedRuleIds))]
  for (const id of rules) sources.push({ type: 'rule', id })
  return sources
}

function fieldCriteria(field: SpecField): string[] {
  const lines: string[] = []
  if (field.required) lines.push(`${field.name} is required`)
  if (field.format) lines.push(`${field.name} uses format ${field.format}`)
  return lines
}

function callCriteria(call: SpecCall): string[] {
  const targets = call.requestMap.map((item) => item.to)
  return [targets.length > 0 ? `${call.method} ${call.path} is called with ${targets.join(', ')}` : `${call.method} ${call.path} is called`]
}

function documentRequirements(input: CompileInput): Requirement[] {
  return input.project.documents.map((document) => ({
    id: `REQ-doc-${document.id}`,
    title: document.name,
    description: document.text,
    sources: [{ type: 'document' as const, id: document.id }],
    acceptanceCriteria: [],
    screenId: null
  }))
}

function adapterRequirements(framework: string | null): Requirement[] {
  const adapter = frameworkAdapter(framework)
  if (!adapter) return []
  const decision = { type: 'decision' as const, id: adapter.id }
  const configLine = adapter.writeTokenStub ? `Write ${adapter.tokenFile}` : `Use ${adapter.tokenFile} for design tokens`
  return [
    requirement(`REQ-${adapter.id}-create`, 'Create the project', `Create the project with ${commandText(adapter.create)}`, decision),
    requirement(`REQ-${adapter.id}-install`, 'Install packages', `Install packages with ${commandText(adapter.install)}`, decision),
    requirement(`REQ-${adapter.id}-structure`, 'Structure the project', adapter.directories.map((dir) => `Create ${dir}`).join('\n'), decision, adapter.directories.map((dir) => `Create ${dir}`)),
    requirement(`REQ-${adapter.id}-config`, 'Add config', configLine, decision),
    requirement(`REQ-${adapter.id}-verify`, 'Empty project check', `The project check is ${commandText(adapter.verify)}`, decision)
  ]
}

function requirement(id: string, title: string, criterion: string, source: RequirementSource, criteria = [criterion]): Requirement {
  return { id, title, description: title, sources: [source], acceptanceCriteria: criteria, screenId: null }
}

function tokenRequirements(declarations: string[], tokens: DesignToken[]): Requirement[] {
  if (declarations.length === 0) return []
  return [{
    id: 'REQ-design-tokens',
    title: 'Design tokens',
    description: 'Colors, type, space, radius, and shadow from the design contract.',
    sources: [...new Set(tokens.map((token) => token.nodeId))].map((id) => ({ type: 'figma_node' as const, id })),
    acceptanceCriteria: declarations,
    screenId: null
  }]
}

function componentRequirements(components: PlanModel['components']['components']): Requirement[] {
  return components.map((component) => {
    const criteria = [
      ...component.props.map((prop) => `${component.name} ${prop.name} is ${prop.type}`),
      ...component.events.map((event) => `${component.name} event ${event}`)
    ]
    return {
      id: `REQ-component-${component.id}`,
      title: component.name,
      description: `${component.name} is registered.`,
      sources: [{ type: 'annotation' as const, id: component.id }],
      acceptanceCriteria: criteria.length > 0 ? criteria : [`${component.name} is registered.`],
      screenId: null
    }
  })
}

function referencedRules(input: CompileInput, spec: PlanModel['spec']): PlanModel['rules'] {
  const ready = new Set(spec.screens.map((screen) => screen.id))
  const ids = new Set(input.project.bindings.filter((binding) => ready.has(binding.screenId)).flatMap((binding) => binding.selectedRuleIds))
  return input.project.rules.filter((rule) => ids.has(rule.id)).map((rule) => ({
    id: rule.id,
    title: rule.title,
    description: rule.description,
    effect: effectText(rule.effect)
  }))
}

function effectText(effect: RuleEffect): string {
  if (effect.kind === 'validation') {
    const parts = [
      effect.required ? 'required' : '',
      effect.format ? `format ${effect.format}` : '',
      effect.pattern ? `pattern ${effect.pattern}` : '',
      effect.message ?? ''
    ].filter(Boolean)
    return parts.join(', ') || 'validation'
  }
  if (effect.kind === 'message' || effect.kind === 'note') return effect.text
  if (effect.kind === 'format') return effect.transform
  if (effect.kind === 'visibility') return effect.when
  if (effect.kind === 'authorization') return effect.profileId
  if (effect.kind === 'payload') return effect.transform
  return effect.value
}

function applyExtras(requirements: Requirement[], extras: { requirementId: string; criteria: string[] }[]): Requirement[] {
  return requirements.map((requirement) => {
    const extra = extras.find((item) => item.requirementId === requirement.id)
    if (!extra) return requirement
    const added = extra.criteria.map((line) => line.trim()).filter((line) => line && !requirement.acceptanceCriteria.includes(line))
    return { ...requirement, acceptanceCriteria: [...requirement.acceptanceCriteria, ...added] }
  })
}
