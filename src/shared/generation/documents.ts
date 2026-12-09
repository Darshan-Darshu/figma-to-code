import { commandText, frameworkAdapter, type FrameworkAdapter } from './adapter.js'
import type { PlanModel, SpecScreen } from './types.js'

const NONE = 'Nothing is recorded.'
const NO_FRAMEWORK = 'No framework is selected.'

const REFERENCES = [
  'specs/product-requirements.md',
  'specs/design-specification.md',
  'specs/api-specification.md',
  'specs/business-rules.md',
  'specs/component-specification.md',
  'architecture/architecture.md',
  'architecture/architecture-decisions.md',
  'planning/implementation-plan.md',
  'planning/task-breakdown.md',
  'planning/task-graph.json',
  'contracts/project-spec.json',
  'contracts/design-mapping.json',
  'contracts/api-contracts.json',
  'contracts/component-registry.json',
  'contracts/requirements.json',
  'contracts/decisions.json',
  'generation/generation-rules.md',
  'generation/coding-conventions.md'
]

export function renderPlanDocuments(model: PlanModel): Record<string, string> {
  const overview = overviewText(model)
  const objectives = objectivesText(model)
  const stack = stackText(model)
  const structure = structureText(model)
  const screens = screenText(model)
  const design = designText(model)
  const requirements = requirementText(model)
  const apis = apiText(model)
  const rules = ruleText(model)
  const components = componentText(model)
  const decisions = decisionText(model)
  const assumptions = assumptionText(model)
  const questions = questionText(model)
  const criteria = criteriaText(model)
  const references = REFERENCES.map((file) => `- ${file}`).join('\n')
  const spec = [
    '# Project spec',
    '',
    section('Project overview', overview),
    section('Product objectives', objectives),
    section('Technology stack', stack),
    section('Application structure', structure),
    section('Screen specifications', screens),
    section('Design system', design),
    section('Functional requirements', requirements),
    section('API integration', apis),
    section('Business rules', rules),
    section('Component specifications', components),
    section('Architecture decisions', decisions),
    section('Non-functional requirements', nonFunctionalText(model)),
    section('Assumptions', assumptions),
    section('Open questions', questions),
    section('Acceptance criteria', criteria),
    section('References', references)
  ].join('\n')
  return {
    'PROJECT_SPEC.md': spec,
    'specs/product-requirements.md': doc('Product requirements', requirements),
    'specs/design-specification.md': doc('Design specification', `${screens}\n\n${design}`),
    'specs/api-specification.md': doc('API specification', apis),
    'specs/business-rules.md': doc('Business rules', rules),
    'specs/component-specification.md': doc('Component specification', components),
    'architecture/architecture.md': doc('Architecture', architectureText(model)),
    'architecture/architecture-decisions.md': doc('Architecture decisions', decisions),
    'planning/implementation-plan.md': implementationPlan(model),
    'planning/task-breakdown.md': taskBreakdown(model),
    'generation/generation-rules.md': doc('Generation rules', rulesText(model)),
    'generation/coding-conventions.md': doc('Coding conventions', rulesText(model))
  }
}

function section(title: string, body: string): string {
  return `## ${title}\n\n${body.trim()}\n`
}

function doc(title: string, body: string): string {
  return `# ${title}\n\n${body.trim()}\n`
}

function identityText(model: PlanModel): string {
  const identity = model.planIdentity
  if (!identity) return ''
  const lines = [
    identity.label,
    `Annotation version: ${identity.versionNumber} ${identity.versionName} (${identity.versionId})`,
    `Screens: ${identity.screenNames.join(', ') || 'none'}`
  ]
  if (model.planDelta?.planned.length) lines.push('Planned:', ...model.planDelta.planned.map((line) => `- ${line}`))
  if (model.planDelta?.omitted.length) lines.push('Already implemented:', ...model.planDelta.omitted.map((line) => `- ${line}`))
  return lines.join('\n')
}

function overviewText(model: PlanModel): string {
  const file = model.mapping.fileKey || 'unknown file'
  const identity = identityText(model)
  const summary = model.enrichment?.summary.map((item) => item.text) ?? []
  const lines = [...(identity ? [identity] : []), ...summary, `File: ${file}`, `Ready screens: ${model.spec.screens.length}`, `Open questions: ${openUnknowns(model).length}`]
  if (model.codebaseSummary) lines.push(model.codebaseSummary)
  return lines.join('\n')
}

function objectivesText(model: PlanModel): string {
  const written = model.enrichment?.objectives.map((item) => `- ${item.text}`) ?? []
  const journeys = model.enrichment?.journeys.map((item) => `- Journey: ${item.text}`) ?? []
  const documents = model.requirements.filter((item) => item.id.startsWith('REQ-doc-')).map((item) => `- ${item.title}: ${item.description}`)
  const lines = [...written, ...journeys, ...documents]
  return lines.length > 0 ? lines.join('\n') : NONE
}

function selectedAdapter(model: PlanModel): FrameworkAdapter | null {
  return frameworkAdapter(model.decisions.framework)
}

function rulesText(model: PlanModel): string {
  const adapter = selectedAdapter(model)
  if (!adapter) return NO_FRAMEWORK
  return adapter.rules.map((rule) => `- ${rule}`).join('\n')
}

function stylingLabel(adapter: FrameworkAdapter): string {
  return adapter.styling === 'tailwind' ? 'Tailwind' : 'CSS'
}

function dataLabel(adapter: FrameworkAdapter): string {
  return adapter.data === 'httpclient' ? 'HttpClient' : 'fetch'
}

function stackText(model: PlanModel): string {
  const adapter = selectedAdapter(model)
  if (!adapter) return NO_FRAMEWORK
  return [
    `Framework: ${adapter.label}`,
    `Create: ${commandText(adapter.create)}`,
    `Install: ${commandText(adapter.install)}`,
    `Check: ${commandText(adapter.verify)}`,
    'Language: TypeScript',
    `Styling: ${stylingLabel(adapter)}`,
    `Data: ${dataLabel(adapter)}`
  ].join('\n')
}

function structureText(model: PlanModel): string {
  const adapter = selectedAdapter(model)
  if (!adapter) return NO_FRAMEWORK
  return adapter.directories.map((dir) => `- ${dir}`).join('\n')
}

export function screenPlanSection(screen: SpecScreen): string {
  const lines = [`### ${screen.name}`, '', `- Screen ID: ${screen.id}`, `- Route: ${screen.route ?? 'none'}`]
  const labels = screen.visibleText.map((label) => label.text).filter(Boolean)
  if (labels.length > 0) lines.push('', '#### Visible text', ...labels.map((text) => `- ${text}`))
  lines.push('', '#### Elements')
  if (screen.frames.length === 0 && screen.fields.length === 0) lines.push(NONE)
  for (const frame of screen.frames) {
    const size = frame.bounds && frame.bounds.width > 0 ? ` ${frame.bounds.width}x${frame.bounds.height}` : ''
    lines.push(`- ${frame.role} ${frame.name} (${frame.nodeId})${size}`)
  }
  for (const field of screen.fields) {
    const required = field.required ? ' required' : ''
    const format = field.format ? ` format ${field.format}` : ''
    lines.push(`- ${field.name} (${field.nodeId})${required}${format} path ${field.path}`)
  }
  lines.push('', '#### Queries')
  if (screen.queries.length === 0) lines.push(NONE)
  for (const query of screen.queries) {
    lines.push(`- ${query.name} ${query.method} ${query.path} (${query.operationId})`)
    for (const map of query.requestMap) lines.push(`  - ${map.from} -> ${map.to}`)
  }
  lines.push('', '#### Actions')
  if (screen.actions.length === 0) lines.push(NONE)
  for (const action of screen.actions) {
    const call = action.call ? `${action.call.method} ${action.call.path}` : 'no call'
    lines.push(`- ${action.name} ${action.event ?? 'event'} ${call}`)
    for (const map of action.call?.requestMap ?? []) lines.push(`  - ${map.from} -> ${map.to}`)
  }
  return lines.join('\n')
}

function screenText(model: PlanModel): string {
  if (model.spec.screens.length === 0) return 'No screen is ready for generation.'
  return model.spec.screens.map((screen) => renderScreen(model, screen)).join('\n')
}

function renderScreen(model: PlanModel, screen: SpecScreen): string {
  const lines = [`### ${screen.name}`, '', `- Screen ID: ${screen.id}`, `- Route: ${screen.route ?? 'none'}`]
  lines.push('', '#### Elements')
  if (screen.frames.length === 0 && screen.fields.length === 0) lines.push(NONE)
  for (const frame of screen.frames) {
    const node = model.mapping.nodes.find((item) => item.nodeId === frame.nodeId)
    const size = node?.bounds ? ` ${node.bounds.width}x${node.bounds.height}` : ''
    lines.push(`- ${frame.role} ${frame.name} (${frame.nodeId})${size}`)
  }
  for (const field of screen.fields) {
    const required = field.required ? ' required' : ''
    const format = field.format ? ` format ${field.format}` : ''
    lines.push(`- ${field.name} (${field.nodeId})${required}${format} path ${field.path}`)
  }
  lines.push('', '#### Queries')
  if (screen.queries.length === 0) lines.push(NONE)
  for (const query of screen.queries) {
    lines.push(`- ${query.name} ${query.method} ${query.path} (${query.operationId})`)
    for (const map of query.requestMap) lines.push(`  - ${map.from} -> ${map.to}`)
  }
  lines.push('', '#### Actions')
  if (screen.actions.length === 0) lines.push(NONE)
  for (const action of screen.actions) {
    const call = action.call ? `${action.call.method} ${action.call.path}` : 'no call'
    lines.push(`- ${action.name} ${action.event ?? 'event'} ${call}`)
    for (const map of action.call?.requestMap ?? []) lines.push(`  - ${map.from} -> ${map.to}`)
    for (const step of action.onSuccess) lines.push(`  - success: ${step}`)
    for (const step of action.onFailure) lines.push(`  - failure: ${step}`)
  }
  const states = [...new Set(screen.frames.map((frame) => frame.role))]
  lines.push('', '#### UI states', states.length > 0 ? states.map((state) => `- ${state}`).join('\n') : NONE)
  for (const role of ['loading', 'empty', 'error', 'success'] as const) {
    const frames = screen.frames.filter((frame) => frame.role === role)
    lines.push(`- ${role}: ${frames.length > 0 ? frames.map((frame) => `${frame.name} (${frame.nodeId})`).join(', ') : 'none'}`)
  }
  const criteria = model.requirements.filter((item) => item.screenId === screen.id).flatMap((item) => item.acceptanceCriteria)
  lines.push('', '#### Acceptance criteria', criteria.length > 0 ? criteria.map((item) => `- ${item}`).join('\n') : NONE)
  return lines.join('\n')
}

function designText(model: PlanModel): string {
  const criteria = model.requirements.find((item) => item.id === 'REQ-design-tokens')?.acceptanceCriteria ?? []
  if (criteria.length > 0) return criteria.map((criterion) => `- ${criterion}`).join('\n')
  if (model.tokens.length === 0) return NONE
  return model.tokens.map((token) => `- ${token.property} ${token.value}`).join('\n')
}

function requirementText(model: PlanModel): string {
  const items = model.requirements.filter((item) => item.screenId || item.id.startsWith('REQ-doc-'))
  if (items.length === 0) return NONE
  return items.map((item) => {
    const sources = item.sources.map((source) => `${source.type} ${source.id}`).join(', ') || 'none'
    const criteria = item.acceptanceCriteria.map((criterion) => `  - ${criterion}`).join('\n')
    return `- ${item.id} ${item.title}\n  ${item.description}\n  Sources: ${sources}${criteria ? `\n${criteria}` : ''}`
  }).join('\n')
}

function apiText(model: PlanModel): string {
  if (model.apis.operations.length === 0) return NONE
  return model.apis.operations.map((operation) => {
    const lines = [`- ${operation.method} ${operation.path} (${operation.id})`]
    if (operation.parameters.length > 0) lines.push(`  Parameters: ${operation.parameters.map((item) => item.name).join(', ')}`)
    if (operation.requestFields.length > 0) lines.push(`  Request fields: ${operation.requestFields.join(', ')}`)
    if (operation.successStatuses.length > 0) lines.push(`  Success: ${operation.successStatuses.join(', ')}`)
    if (operation.errorStatuses.length > 0) lines.push(`  Error: ${operation.errorStatuses.join(', ')}`)
    if (operation.authProfileId) lines.push(`  Auth profile: ${operation.authProfileId}`)
    return lines.join('\n')
  }).join('\n')
}

function ruleText(model: PlanModel): string {
  if (model.rules.length === 0) return NONE
  return model.rules.map((rule) => `- ${rule.title}: ${rule.effect}${rule.description ? ` ${rule.description}` : ''}`).join('\n')
}

function componentText(model: PlanModel): string {
  if (model.components.components.length === 0) return NONE
  return model.components.components.map((component) => {
    const props = component.props.map((prop) => `${prop.name}: ${prop.type}`).join(', ') || 'none'
    const events = component.events.join(', ') || 'none'
    return `- ${component.name} (${component.id}) props ${props}; events ${events}`
  }).join('\n')
}

function decisionText(model: PlanModel): string {
  const lines: string[] = []
  const adapter = selectedAdapter(model)
  if (adapter) {
    lines.push(`Framework: ${adapter.label}`)
    lines.push(`Token file: ${adapter.tokenFile}`)
    lines.push(...adapter.directories.map((dir) => `Directory: ${dir}`))
  } else lines.push(NO_FRAMEWORK)
  for (const choice of model.enrichment?.decisions ?? []) {
    const accepted = model.knowledge?.some((entry) => entry.topic === choice.topic && entry.category === 'decision' && entry.approved)
    lines.push(`${accepted ? 'Accepted' : 'Proposed'}: ${choice.topic} — ${choice.choice}`)
    if (choice.reasoning) lines.push(`Reasoning: ${choice.reasoning}`)
    if (choice.alternatives.length > 0) lines.push(`Alternatives: ${choice.alternatives.join(', ')}`)
  }
  if (model.decisions.assumptions.length === 0 && (model.enrichment?.decisions.length ?? 0) === 0) lines.push(model.decisions.adapterId ? 'Assumptions: none' : '')
  for (const assumption of model.decisions.assumptions) lines.push(`Assumption ${assumption.id}: ${assumption.text}`)
  return lines.filter(Boolean).join('\n')
}

function assumptionText(model: PlanModel): string {
  const lines = [
    ...model.decisions.assumptions.map((item) => `- ${item.id}: ${item.text}`),
    ...(model.knowledge ?? []).filter((entry) => entry.category === 'assumption').map((entry) => `- ${entry.id}: ${entry.value}`)
  ]
  return lines.length > 0 ? lines.join('\n') : NONE
}

function questionText(model: PlanModel): string {
  const accepted = new Set((model.gaps ?? []).filter((gap) => gap.accepted).map((gap) => gap.id))
  if (model.unknowns.length === 0) return NONE
  return model.unknowns.map((item) => `- ${accepted.has(item.id) ? 'Accepted: ' : ''}${item.message}${item.fix ? ` ${item.fix}` : ''}`).join('\n')
}

function openUnknowns(model: PlanModel): PlanModel['unknowns'] {
  const accepted = new Set((model.gaps ?? []).filter((gap) => gap.accepted).map((gap) => gap.id))
  return model.unknowns.filter((item) => !accepted.has(item.id))
}

function criteriaText(model: PlanModel): string {
  const lines = model.requirements.filter((item) => item.screenId || item.id.startsWith('REQ-doc-')).flatMap((item) => item.acceptanceCriteria.map((criterion) => `- ${item.id}: ${criterion}`))
  return lines.length > 0 ? lines.join('\n') : NONE
}

function architectureText(model: PlanModel): string {
  const adapter = selectedAdapter(model)
  if (!adapter) return NO_FRAMEWORK
  const routes = model.spec.screens.map((screen) => `- ${screen.name}: ${screen.route ?? 'none'}`)
  const states = model.spec.screens.flatMap((screen) => screen.frames.map((frame) => `- ${screen.name} ${frame.role}`))
  return [
    `Framework: ${adapter.label}`,
    'Routing:',
    routes.join('\n') || NONE,
    'Folders:',
    adapter.directories.map((dir) => `- ${dir}`).join('\n'),
    `API calls use ${dataLabel(adapter)}.`,
    'Recorded UI states:',
    states.join('\n') || NONE,
    `Project check: ${commandText(adapter.verify)}`,
    model.rules.length > 0 ? `Validation:\n${ruleText(model)}` : 'Validation: Nothing is recorded.',
    model.enrichment?.stateManagement ? `State management: ${model.enrichment.stateManagement.text}` : 'State management: Nothing is recorded.',
    model.enrichment?.environment ? `Environment configuration: ${model.enrichment.environment.text}` : 'Environment configuration: Nothing is recorded.'
  ].join('\n')
}

function nonFunctionalText(model: PlanModel): string {
  const lines = model.enrichment?.nonFunctional.map((item) => `- ${item.text}`) ?? []
  return lines.length > 0 ? lines.join('\n') : NONE
}

function implementationPlan(model: PlanModel): string {
  if (model.cursorPlan?.trim()) return model.cursorPlan.endsWith('\n') ? model.cursorPlan : `${model.cursorPlan}\n`
  const lines = ['# Implementation plan', '']
  const identity = identityText(model)
  if (identity) lines.push(identity, '')
  model.graph.tasks.forEach((task, index) => {
    const files = task.files.length > 0 ? ` (${task.files.join(', ')})` : ''
    lines.push(`${index + 1}. ${task.id} — ${task.title}${files}`)
    for (const criterion of task.acceptanceCriteria) lines.push(`   - ${criterion}`)
  })
  lines.push('')
  return lines.join('\n')
}

export function compilerSections(model: PlanModel): { stack: string; structure: string; commands: string; checks: string } {
  const adapter = selectedAdapter(model)
  const commands = adapter
    ? [`Create: ${commandText(adapter.create)}`, `Install: ${commandText(adapter.install)}`, `Check: ${commandText(adapter.verify)}`].join('\n')
    : NO_FRAMEWORK
  return {
    stack: stackText(model),
    structure: structureText(model),
    commands,
    checks: criteriaText(model)
  }
}

export function compilerPlanning(model: PlanModel): { implementation: string; tasks: string } {
  return { implementation: implementationPlan(model), tasks: taskBreakdown(model) }
}

function taskBreakdown(model: PlanModel): string {
  const lines = ['# Task breakdown', '']
  for (const phase of ['foundation', 'screen', 'verification'] as const) {
    const tasks = model.graph.tasks.filter((task) => task.phase === phase)
    lines.push(`## ${phase}`, '')
    if (tasks.length === 0) lines.push(NONE, '')
    for (const task of tasks) {
      lines.push(`### ${task.id}`, '', task.title, '', `Depends on: ${task.dependsOn.join(', ') || 'none'}`, `Files: ${task.files.join(', ') || 'none'}`, `Requirements: ${task.requirementIds.join(', ') || 'none'}`)
      lines.push(...(task.acceptanceCriteria.length > 0 ? task.acceptanceCriteria.map((item) => `- ${item}`) : [NONE]))
      lines.push('')
    }
  }
  return lines.join('\n')
}
