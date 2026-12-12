import { commandText, frameworkAdapter, type FrameworkId } from './adapter.js'
import { compilerPlanning, compilerSections } from './documents.js'
import type { CompileInput, PlanModel } from './types.js'
import { compileDesignContract } from './design-contract.js'
import { scopedInput } from './scope.js'

const NONE = 'Nothing is recorded.'
const SECTIONS = ['screens', 'design', 'requirements', 'api', 'rules', 'components', 'architecture', 'decisions'] as const

export type PlanSection = typeof SECTIONS[number]

export interface PlanSentence {
  text: string
  sources: string[]
  section: PlanSection
}

export interface PlanQuestion {
  kind: 'route' | 'framework'
  message: string
  fix?: string
  screenId?: string
  screenName: string
  nodeText: string
  annotation: string
}

export function planSystemPrompt(): string {
  return [
    'Return one JSON object and nothing else: {"sentences":[{"text":"Email is required.","sources":["node:2:2"],"section":"requirements"}]}',
    'section is screens, design, requirements, api, rules, components, architecture, or decisions.',
    'Every sentence cites source ids copied from the facts.',
    'Write only what the facts say about the Figma nodes and annotations.',
    'Do not name a framework, a folder, a command, or a test.'
  ].join(' ')
}

export function planFacts(input: CompileInput, model: PlanModel): string {
  input = scopedInput(input)
  const ready = new Set(model.spec.screens.map((screen) => screen.id))
  const screens = model.spec.screens.map((screen) => ({
    source: annotationScreenSource(screen, input.project.screens),
    name: screen.name,
    route: screen.route,
    nodes: [
      ...screen.frames.map((frame) => ({ source: `node:${frame.nodeId}`, name: frame.name, text: frame.text, role: frame.role })),
      ...screen.fields.map((field) => ({ source: `node:${field.nodeId}`, name: field.name, text: field.label }))
    ]
  }))
  const bindings = input.project.bindings.filter((binding) => ready.has(binding.screenId)).map((binding) => ({
    source: `binding:${binding.id}`,
    node: `node:${binding.nodeId}`,
    role: binding.role,
    note: binding.note ?? '',
    path: binding.path ?? ''
  }))
  const plan = input.project.plan
  return JSON.stringify({
    schemaVersion: 2,
    scope: { selectedRootIds: input.selectedRootIds ?? model.spec.screens.flatMap((screen) => screen.frames.filter((frame) => frame.role === 'default').map((frame) => frame.nodeId)), fileKey: input.project.fileKey, designVersion: input.design?.version ?? null },
    policy: { figmaRequired: true, annotationsOptional: true, apiOptional: true, figmaNodeRowFormat: '[id,parentId,childIds,name,kind,[x,y,width,height],text,fill,typeStyle,layout,componentName,variants,asset,positioned,radius,shadows]', missingBehavior: 'Faithful UI and grounded basic local interactions only. Do not invent backend, business rules, permissions or cross-screen flows.', unlinkedApis: 'Reference candidates only. Propose bindings for explicit individual approval; never execute unapproved mappings.' },
    design: model.spec.screens.map((screen) => ({
      source: `screen:${screen.id}`,
      frames: screen.frames.map((frame) => ({
        source: `node:${frame.nodeId}`, role: frame.role,
        contract: planningDesignContract(input.design?.nodes, frame.nodeId, screen.id, input.design?.styles),
        referenceAvailable: Boolean(input.design?.nodes[frame.nodeId]?.imageUrl)
      }))
    })),
    behavior: model.spec.screens.map((screen) => ({ source: `screen:${screen.id}`, contract: screen })),
    apiCatalog: input.project.operations.map((operation) => ({ source: `operation:${operation.id}`, status: model.spec.operations.some((used) => used.id === operation.id) ? 'linked' : 'unlinked', contract: operation })),
    registries: { components: input.project.components, stores: input.project.stores, rules: input.project.rules, authProfiles: input.project.authProfiles.map((profile) => ({ id: profile.id, name: profile.name, kind: profile.kind, headerName: profile.headerName, variableRef: profile.variableRef })) },
    sourceStatus: { annotations: input.project.bindings.length > 0 || input.project.annotations.length > 0 || model.spec.screens.some((screen) => screen.actions.length > 0 || screen.queries.length > 0), api: input.project.operations.length > 0, warnings: input.design?.warnings ?? [] },
    screens,
    bindings,
    rules: model.rules.map((rule) => ({ source: `rule:${rule.id}`, title: rule.title, description: rule.description, effect: rule.effect })),
    documents: input.project.documents.map((document) => ({ source: `document:${document.id}`, name: document.name, text: document.text })),
    answers: {
      framework: plan?.framework ? { source: 'answer:framework', value: plan.framework } : null,
      assumptions: (plan?.assumptions ?? []).map((item) => ({ source: `assumption:${item.id}`, text: item.text })),
      routes: input.project.screens.filter((screen) => screen.route).map((screen) => ({ source: `answer:route:${screen.id}`, screen: screen.name, route: screen.route }))
    }
  })

  function planningDesignContract(nodes: NonNullable<CompileInput['design']>['nodes'] | undefined, rootId: string, screenId: string, styles: NonNullable<CompileInput['design']>['styles']) {
    const contract = compileDesignContract(nodes, rootId, screenId, styles)
    if (!contract) return null
    return {
      screenId: contract.screenId,
      frame: contract.frame,
      tokens: contract.tokens,
      nodes: contract.nodes.map((node) => [
        node.nodeId,
        node.parentId,
        node.childIds,
        node.name,
        node.kind,
        [node.box.x, node.box.y, node.box.width, node.box.height],
        node.text,
        node.fill,
        node.typeStyle,
        node.layout,
        node.componentName,
        node.variants,
        node.asset,
        node.positioned,
        node.radius,
        node.shadows
      ])
    }
  }
}

function planningDesignContract(nodes: CompileInput['design'] extends infer _Design ? Record<string, import('../design.js').DesignNode> | undefined : never, rootId: string, screenId: string, styles: CompileInput['design'] extends infer _Design ? import('../design.js').FileStyle[] | undefined : never) {
  const contract = compileDesignContract(nodes, rootId, screenId, styles)
  if (!contract) return null
  const { sections: _sections, ...withoutDuplicateSections } = contract
  return withoutDuplicateSections
}

export function contextDocuments(input: CompileInput): Record<string, string> {
  input = scopedInput(input)
  const nodes = Object.values(input.design?.nodes ?? {}).sort((left, right) => left.id.localeCompare(right.id))
  const figma = nodes.length === 0
    ? NONE
    : nodes.map((node) => `- ${node.id} ${node.name} (${node.type})${node.text ? ` text ${node.text}` : ''}`).join('\n')
  const screens = input.project.screens.map((screen) => {
    const frames = screen.frames.map((frame) => frame.nodeId).join(', ') || 'none'
    return `- ${screen.name} (${screen.id}) route ${screen.route ?? 'none'} frames ${frames}`
  }).join('\n') || NONE
  const bindings = input.project.bindings.map((binding) => {
    const note = binding.note ? ` note ${binding.note}` : ''
    const field = binding.path ? ` path ${binding.path}` : ''
    return `- ${binding.role} node ${binding.nodeId} screen ${binding.screenId}${field}${note}`
  }).join('\n') || NONE
  const operations = input.project.operations.map((operation) => `- ${operation.method} ${operation.path} ${operation.name}`).join('\n') || NONE
  const rules = input.project.rules.map((rule) => `- ${rule.title}: ${ruleLine(rule)}`).join('\n') || NONE
  const documents = input.project.documents.map((document) => `## ${document.name}\n\n${document.text.trim() || NONE}`).join('\n\n') || NONE
  return {
    'figma.md': markdown('Figma', figma),
    'annotations.md': markdown('Annotations', `## Screens\n\n${screens}\n\n## Bindings\n\n${bindings}`),
    'api.md': markdown('API', operations),
    'business-rules.md': markdown('Business rules', rules),
    'documents.md': markdown('Documents', documents)
  }
}

export function planQuestion(input: CompileInput, model: PlanModel): PlanQuestion | null {
  const route = model.unknowns.find((item) => item.kind === 'route' && item.screenId)
  if (route?.screenId) {
    return {
      kind: 'route',
      message: route.message,
      fix: route.fix,
      screenId: route.screenId,
      ...screenContext(input, route.screenId)
    }
  }
  if (!frameworkAdapter(model.decisions.framework)) {
    const screenId = model.spec.screens[0]?.id ?? input.project.screens[0]?.id
    return {
      kind: 'framework',
      message: 'Select a framework before approving the plan.',
      screenId,
      ...screenContext(input, screenId)
    }
  }
  return null
}

export function planBlock(model: PlanModel): string | null {
  const route = model.unknowns.find((item) => item.kind === 'route' && item.screenId)
  if (route) return route.message
  if (!frameworkAdapter(model.decisions.framework)) return 'Select a framework before approving the plan.'
  return null
}

export function parsePlanSentences(value: unknown): PlanSentence[] | null {
  if (!isRecord(value) || !Array.isArray(value.sentences)) return null
  const sentences: PlanSentence[] = []
  for (const item of value.sentences) {
    if (!isRecord(item) || typeof item.text !== 'string' || typeof item.section !== 'string' || !Array.isArray(item.sources)) return null
    if (!SECTIONS.includes(item.section as PlanSection)) return null
    const sources: string[] = []
    for (const source of item.sources) {
      if (typeof source !== 'string' || !source.trim()) return null
      sources.push(source)
    }
    sentences.push({ text: item.text.trim(), sources, section: item.section as PlanSection })
  }
  return sentences
}

export function annotationScreenSource(screen: { id: string; name: string }, screens: readonly { id: string; name: string }[]): string {
  const name = screen.name.trim()
  const sameName = screens.filter((item) => item.name.trim() === name).length
  const nameIsAnotherId = screens.some((item) => item.id === name && item.id !== screen.id)
  if (!name || sameName !== 1 || nameIsAnotherId) return `screen:${screen.id}`
  return `screen:${name}`
}

export function sourceIds(input: CompileInput): Set<string> {
  input = scopedInput(input)
  const sources = new Set<string>()
  for (const id of Object.keys(input.design?.nodes ?? {})) sources.add(`node:${id}`)
  for (const screen of input.project.screens) {
    sources.add(`screen:${screen.id}`)
    sources.add(annotationScreenSource(screen, input.project.screens))
    for (const frame of screen.frames) sources.add(`node:${frame.nodeId}`)
    if (screen.route) sources.add(`answer:route:${screen.id}`)
  }
  for (const binding of input.project.bindings) {
    sources.add(`binding:${binding.id}`)
    sources.add(`node:${binding.nodeId}`)
  }
  for (const operation of input.project.operations) sources.add(`operation:${operation.id}`)
  for (const rule of input.project.rules) sources.add(`rule:${rule.id}`)
  for (const document of input.project.documents) sources.add(`document:${document.id}`)
  for (const component of input.project.components) sources.add(`component:${component.id}`)
  const plan = input.project.plan
  for (const assumption of plan?.assumptions ?? []) sources.add(`assumption:${assumption.id}`)
  if (plan?.framework) sources.add('answer:framework')
  return sources
}

export function contextSentences(input: CompileInput, model: PlanModel): PlanSentence[] {
  const ready = new Set(model.spec.screens.map((screen) => screen.id))
  const sentences: PlanSentence[] = []
  for (const screen of model.spec.screens) {
    sentences.push({ text: `${screen.name} route ${screen.route ?? 'none'}.`, sources: [`screen:${screen.id}`], section: 'screens' })
    for (const frame of screen.frames) {
      const node = input.design?.nodes[frame.nodeId]
      const text = node?.text || frame.text || node?.name || frame.name
      if (text) sentences.push({ text: `${screen.name} ${frame.role}: ${text}.`, sources: [`node:${frame.nodeId}`], section: 'design' })
    }
    for (const field of screen.fields) {
      const required = field.required ? ' is required' : ''
      const format = field.format ? ` format ${field.format}` : ''
      sentences.push({ text: `${field.name}${required}${format}.`, sources: [`node:${field.nodeId}`], section: 'requirements' })
    }
    for (const action of screen.actions) {
      const call = action.call ? `${action.call.method} ${action.call.path}` : 'no API call'
      const source = action.call ? `operation:${action.call.operationId}` : `screen:${screen.id}`
      sentences.push({ text: `${screen.name} ${action.name} uses ${call}.`, sources: [source], section: 'api' })
    }
  }
  for (const binding of input.project.bindings) {
    if (!ready.has(binding.screenId) || !binding.note?.trim()) continue
    sentences.push({ text: binding.note.trim(), sources: [`binding:${binding.id}`], section: 'requirements' })
  }
  for (const operation of model.spec.operations) {
    sentences.push({ text: `${operation.method} ${operation.path} is ${operation.name}.`, sources: [`operation:${operation.id}`], section: 'api' })
  }
  for (const rule of model.rules) {
    sentences.push({ text: `${rule.title}: ${rule.description || rule.effect}.`, sources: [`rule:${rule.id}`], section: 'rules' })
  }
  for (const document of input.project.documents) {
    if (!document.text.trim()) continue
    sentences.push({ text: `${document.name}: ${document.text.trim()}`, sources: [`document:${document.id}`], section: 'requirements' })
  }
  for (const assumption of model.decisions.assumptions) {
    sentences.push({ text: assumption.text, sources: [`assumption:${assumption.id}`], section: 'decisions' })
  }
  return keepGroundedSentences(sentences, input, model)
}

export function planSentences(modelSentences: PlanSentence[], context: PlanSentence[], input: CompileInput, model: PlanModel): PlanSentence[] {
  const kept = keepGroundedSentences(modelSentences, input, model)
  const covered = new Set(kept.flatMap((sentence) => sentence.sources))
  const rest = context.filter((sentence) => sentence.sources.some((source) => !covered.has(source)))
  return [...kept, ...rest]
}

export function keepGroundedSentences(sentences: PlanSentence[], input: CompileInput, model: PlanModel): PlanSentence[] {
  const allowed = sourceIds(input)
  return sentences.filter((sentence) => {
    if (!sentence.text || sentence.sources.length === 0) return false
    if (sentence.sources.some((source) => !allowed.has(source))) return false
    if (namesUnrecordedStructure(sentence.text, model)) return false
    return true
  })
}

export function composePlanDocuments(model: PlanModel, sentences: PlanSentence[]): Record<string, string> {
  const fixed = compilerSections(model)
  const planning = compilerPlanning(model)
  const narrative = (section: PlanSection) => {
    const lines = sentences.filter((sentence) => sentence.section === section).map((sentence) => sentence.text)
    return lines.length > 0 ? lines.map((line) => line.startsWith('-') ? line : `- ${line}`).join('\n') : NONE
  }
  const spec = [
    '# Project spec',
    '',
    block('Screen specifications', narrative('screens')),
    block('Design system', narrative('design')),
    block('Functional requirements', narrative('requirements')),
    block('API integration', narrative('api')),
    block('Business rules', narrative('rules')),
    block('Component specifications', narrative('components')),
    block('Architecture', narrative('architecture')),
    block('Architecture decisions', narrative('decisions')),
    block('Technology stack', fixed.stack),
    block('Application structure', fixed.structure),
    block('Commands', fixed.commands),
    block('Acceptance criteria', fixed.checks),
    block('Open questions', model.unknowns.length > 0 ? model.unknowns.map((item) => `- ${item.message}${item.fix ? ` ${item.fix}` : ''}`).join('\n') : NONE)
  ].join('\n')
  return {
    'PROJECT_SPEC.md': spec,
    'specs/product-requirements.md': page('Product requirements', narrative('requirements')),
    'specs/design-specification.md': page('Design specification', `${narrative('screens')}\n\n${narrative('design')}`),
    'specs/api-specification.md': page('API specification', narrative('api')),
    'specs/business-rules.md': page('Business rules', narrative('rules')),
    'specs/component-specification.md': page('Component specification', narrative('components')),
    'architecture/architecture.md': page('Architecture', `${narrative('architecture')}\n\n${block('Application structure', fixed.structure)}${block('Commands', fixed.commands)}`),
    'architecture/architecture-decisions.md': page('Architecture decisions', `${narrative('decisions')}\n\n${block('Technology stack', fixed.stack)}`),
    'planning/implementation-plan.md': planning.implementation,
    'planning/task-breakdown.md': planning.tasks
  }
}

function screenContext(input: CompileInput, screenId: string | undefined): Pick<PlanQuestion, 'screenName' | 'nodeText' | 'annotation'> {
  const screen = input.project.screens.find((item) => item.id === screenId)
  const nodeId = screen?.frames[0]?.nodeId ?? input.project.bindings.find((binding) => binding.screenId === screenId)?.nodeId
  const node = nodeId ? input.design?.nodes[nodeId] : undefined
  const bindings = input.project.bindings.filter((binding) => binding.screenId === screenId)
  const annotation = bindings.map((binding) => binding.note || [binding.role, binding.path].filter(Boolean).join(' ')).filter(Boolean).join('; ')
  return {
    screenName: screen?.name ?? '',
    nodeText: node?.text || node?.name || '',
    annotation: annotation || screen?.name || NONE
  }
}

const FRAMEWORK_NAMES: { id: FrameworkId; pattern: RegExp }[] = [
  { id: 'vue', pattern: /\bvue\b/i },
  { id: 'angular', pattern: /\bangular\b/i },
  { id: 'next', pattern: /\bnext\.js\b|\bnextjs\b/i },
  { id: 'react', pattern: /\breact\b/i }
]

export function namesUnrecordedStructure(text: string, model: PlanModel): boolean {
  const adapter = frameworkAdapter(model.decisions.framework)
  if (FRAMEWORK_NAMES.some((item) => item.id !== adapter?.id && !(adapter?.id === 'next' && item.id === 'react') && item.pattern.test(text))) return true
  const directories = adapter?.directories ?? []
  const tokenFile = adapter?.tokenFile ?? ''
  const extraPaths = adapter?.extraPaths ?? []
  for (const match of text.matchAll(/(?:src|app|pages|components|lib)\/[A-Za-z0-9_./-]+/g)) {
    const folder = match[0].replace(/[.,;:]+$/, '')
    if (!recordedPath(folder, directories, tokenFile, extraPaths)) return true
  }
  if (/\b(npm|pnpm|yarn|npx)\b/.test(text)) {
    const recorded = adapter ? [commandText(adapter.create), commandText(adapter.install), commandText(adapter.verify)] : []
    if (!recorded.some((command) => text.includes(command))) return true
  }
  return false
}

function recordedPath(folder: string, directories: string[], tokenFile: string, extraPaths: string[]): boolean {
  if (folder.includes('..')) return false
  if (tokenFile && (folder === tokenFile || folder.startsWith(`${tokenFile}/`))) return true
  if (extraPaths.some((file) => folder === file || folder.startsWith(`${file}/`))) return true
  return directories.some((dir) => folder === dir || folder.startsWith(`${dir}/`))
}

function block(title: string, body: string): string {
  return `## ${title}\n\n${body.trim()}\n\n`
}

function page(title: string, body: string): string {
  return `# ${title}\n\n${body.trim()}\n`
}

function markdown(title: string, body: string): string {
  return `# ${title}\n\n${body.trim()}\n`
}

function ruleLine(rule: CompileInput['project']['rules'][number]): string {
  if (rule.description.trim()) return rule.description.trim()
  const effect = rule.effect
  if (effect.kind === 'message' || effect.kind === 'note') return effect.text
  return effect.kind
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
