import type { DesignFile, DesignNode } from '../../design.js'
import type { AnnotationProject } from '../types.js'
import { compileProposalKind } from './annotation-compile.js'
import { findMapKey, findNodes, isScreenLabel, normalizeLabel, resolveProposal, screenLabelProblem, type NodeCandidate, type ProposalCard } from './annotation-resolve.js'

export const PAGE_SIZE = 8

export interface AnnotationTool {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: {
      type: 'object'
      properties: Record<string, { type: 'string'; description: string }>
      required: string[]
    }
  }
}

export interface ToolContext {
  project: AnnotationProject
  file: DesignFile
  scopeScreenId: string | null
  finds: Map<string, NodeCandidate[]>
  cards: ProposalCard[]
  skipped: { name: string; reason: string }[]
  selection: string[] | null
  proposalIndex: number
  question: { question: string; choices: string[] } | null
}

const stringParam = (description: string) => ({ type: 'string' as const, description })

function tool(name: string, description: string, properties: Record<string, { type: 'string'; description: string }>, required: string[]): AnnotationTool {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } }
}

export const LEAD_TOOLS: AnnotationTool[] = [
  tool('list_screens', 'List every screen id, name, and route. This does not include layers.', {}, []),
  tool('select_screens', 'Choose the existing screen ids this brief should annotate. Use ids from list_screens, separated by commas.', {
    screenIds: stringParam('Screen ids separated by commas.')
  }, ['screenIds'])
]

export const PHASE_TOOLS: AnnotationTool[] = [
  tool('read_screen_layers', 'Read one page of layers on this screen. Ids here are evidence. They do not wire an annotation.', {
    screenId: stringParam('Screen id for this phase.'),
    offset: stringParam('Page offset. Use 0 for the first page, then the returned next offset.')
  }, ['screenId']),
  tool('find_nodes', 'Find layers whose visible text, layer name, or component name matches a label from the brief. This is the only tool that can supply a node for an annotation.', {
    screenId: stringParam('Screen id for this phase.'),
    label: stringParam('The field, button, or frame label copied from the brief.'),
    offset: stringParam('Page offset. Use 0 when omitted.')
  }, ['screenId', 'label']),
  tool('list_operations', 'List API operations in the project.', {
    offset: stringParam('Page offset.')
  }, []),
  tool('read_operation', 'Read one API operation by id.', {
    operationId: stringParam('Operation id from list_operations.')
  }, ['operationId']),
  tool('list_documents', 'List project documents.', {}, []),
  tool('read_document', 'Read one page of a document. Pass the next offset to continue.', {
    documentId: stringParam('Document id from list_documents.'),
    offset: stringParam('Character offset. Use 0 for the start.')
  }, ['documentId']),
  tool('list_rules', 'List business rules, roles, and permission gates.', {}, []),
  tool('read_existing', 'Read annotations and bindings already stored on this screen.', {
    screenId: stringParam('Screen id for this phase.')
  }, ['screenId']),
  tool('read_frame_image', 'Report whether a screen frame has a rendered image. This does not identify a node.', {
    screenId: stringParam('Screen id for this phase.')
  }, ['screenId']),
  tool('propose_annotation', 'Propose one annotation from a brief kind. Call find_nodes for the same label first. This does not save the project.', {
    screenId: stringParam('Screen id for this phase.'),
    label: stringParam('The same label passed to find_nodes.'),
    candidateKey: stringParam('The candidate key returned by find_nodes for that label. Leave empty to keep the layer already wired for this label.'),
    nodeId: stringParam('Leave empty. A node id is accepted only when it is the one strong find_nodes candidate.'),
    kind: stringParam('click, field, list, value, navigate, or note. value is one metric filled by an API. Do not send Binding or a role.'),
    api: stringParam('API name or path for click, list, and value. Screen name for navigate. Note text for note. Empty for a field.')
  }, ['screenId', 'label', 'kind']),
  tool('ask_user', 'Ask which layers a phrase means. Use this for a count or description, or when the only match is the screen. Do not guess a similar layer. This does not save.', {
    question: stringParam('The question in plain words.'),
    choices: stringParam('Visible layer texts separated by commas.')
  }, ['question']),
  tool('drop_annotation', 'Remove a proposal already in review. This does not save the project.', {
    screenId: stringParam('Screen id for this phase.'),
    label: stringParam('The label of the card to remove.'),
    kind: stringParam('Optional kind. Leave empty to remove every card with that label.')
  }, ['screenId', 'label'])
]

export function executeAnnotationTool(name: string, args: Record<string, string>, context: ToolContext): string {
  if (context.scopeScreenId === null && name !== 'list_screens' && name !== 'select_screens') return 'The lead phase can only list screens and select them.'
  if (context.scopeScreenId !== null && (name === 'list_screens' || name === 'select_screens')) return 'Screen selection is already finished.'
  const scoped = scopedScreen(name, args.screenId ?? '', context)
  if (scoped) return scoped
  if (name === 'list_screens') return pageLines(context.project.screens.map((screen) => `${screen.id} ${screen.name} ${screen.route ?? ''}`.trim()), numberArg(args.offset))
  if (name === 'select_screens') {
    context.selection = (args.screenIds ?? '').split(/[\s,]+/).map((item) => item.trim()).filter(Boolean)
    return `Selected ${context.selection.join(', ') || 'nothing'}.`
  }
  if (name === 'read_screen_layers') return pageLines(layers(context).map(layerLine), numberArg(args.offset))
  if (name === 'find_nodes') {
    const label = args.label ?? ''
    const screenId = context.scopeScreenId ?? args.screenId ?? ''
    if (isScreenLabel(context.project, context.file, screenId, label)) return screenLabelProblem(label)
    const found = findNodes(context.file, context.project, screenId, label)
    context.finds.set(findMapKey(screenId, label), found)
    return pageLines(found.map((item) => `${item.key} ${item.strength} ${item.nodeId} ${item.nodeName} ${item.reason}`), numberArg(args.offset))
  }
  if (name === 'list_operations') return pageLines(context.project.operations.map((item) => `${item.id} ${item.method} ${item.path} ${item.name}`), numberArg(args.offset))
  if (name === 'read_operation') {
    const operation = context.project.operations.find((item) => item.id === args.operationId)
    if (!operation) return 'That API is not in the project.'
    return `${operation.id} ${operation.method} ${operation.path} ${operation.name}\nparameters: ${operation.parameters.map((item) => item.name).join(', ') || 'none'}`
  }
  if (name === 'list_documents') return context.project.documents.map((item) => `${item.id} ${item.name}`).join('\n') || 'No documents.'
  if (name === 'read_document') {
    const document = context.project.documents.find((item) => item.id === args.documentId)
    if (!document) return 'That document is not in the project.'
    const offset = numberArg(args.offset)
    const slice = document.text.slice(offset, offset + 800)
    const next = offset + slice.length < document.text.length ? offset + slice.length : null
    return `${slice}\nnext offset: ${next === null ? 'null' : String(next)}`
  }
  if (name === 'list_rules') {
    const rules = context.project.rules.map((item) => `rule ${item.id} ${item.title}`)
    const roles = (context.project.roles ?? []).map((item) => `role ${item.id} ${item.name}`)
    const gates = (context.project.permissionGates ?? []).map((item) => `gate ${item.id} ${item.nodeId}`)
    return [...rules, ...roles, ...gates].join('\n') || 'No rules.'
  }
  if (name === 'read_existing') {
    const screenId = context.scopeScreenId ?? args.screenId
    const notes = context.project.annotations.filter((item) => item.screenId === screenId).map((item) => `${item.category} ${item.nodeId}`)
    const bindings = context.project.bindings.filter((item) => item.screenId === screenId).map((item) => `binding ${item.role} ${item.nodeId}`)
    return [...notes, ...bindings].join('\n') || 'Nothing is annotated on this screen.'
  }
  if (name === 'read_frame_image') {
    const screenId = context.scopeScreenId ?? args.screenId
    const screen = context.project.screens.find((item) => item.id === screenId)
    const frames = (screen?.frames ?? []).map((frame) => context.file.nodes[frame.nodeId]).filter((node): node is DesignNode => Boolean(node))
    if (frames.length === 0) return 'This screen has no frame.'
    return frames.map((node) => node.imageUrl ? `${node.name} has a rendered image. This does not identify a node.` : `${node.name} has no rendered image.`).join('\n')
  }
  if (name === 'drop_annotation') return dropAnnotation(args, context)
  if (name === 'ask_user') return askUser(args, context)
  if (name === 'propose_annotation') return proposeAnnotation(args, context)
  return `Unknown tool ${name}.`
}

function askUser(args: Record<string, string>, context: ToolContext): string {
  const question = (args.question ?? '').trim()
  if (!question) return 'Ask a question.'
  const choices = (args.choices ?? '').split(',').map((item) => item.trim()).filter(Boolean)
  context.question = { question, choices }
  return `Asked the user. Wait for the answer. ${question}`
}

function proposeAnnotation(args: Record<string, string>, context: ToolContext): string {
  const screenId = context.scopeScreenId ?? args.screenId ?? ''
  const label = args.label ?? ''
  if (isScreenLabel(context.project, context.file, screenId, label)) return rememberSkip(context, label, screenLabelProblem(label))
  const compiled = compileProposalKind(context.project, { screenId, label, kind: args.kind ?? '', api: args.api })
  if (!compiled.ok) return rememberSkip(context, label || args.kind || 'proposal', compiled.problem)
  rememberFind(context, screenId, label)
  const card = resolveProposal(context.project, context.file, {
    screenId,
    label,
    candidateKey: args.candidateKey ?? '',
    nodeId: args.nodeId ?? '',
    kind: args.kind ?? '',
    api: args.api
  }, context.finds)
  if (!card) return rememberSkip(context, label || args.kind || 'proposal', 'The annotation could not be compiled.')
  context.proposalIndex += 1
  context.skipped = context.skipped.filter((item) => normalizeLabel(item.name) !== normalizeLabel(label))
  const previous = context.cards.findIndex((item) => item.screenId === card.screenId && normalizeLabel(item.label) === normalizeLabel(card.label) && item.kind === card.kind)
  if (previous >= 0) {
    const prior = context.cards[previous]!
    const included = card.status !== 'wired' ? false : prior.status === 'wired' ? prior.included : true
    context.cards[previous] = { ...card, id: prior.id, included }
  } else context.cards.push(card)
  return `${card.status}. ${card.problem || card.summary || card.reason}`
}

function rememberFind(context: ToolContext, screenId: string, label: string): void {
  const key = findMapKey(screenId, label)
  if ((context.finds.get(key) ?? []).some((item) => item.strength === 'strong')) return
  const previous = context.cards.find((card) => card.screenId === screenId && normalizeLabel(card.label) === normalizeLabel(label) && card.status === 'wired' && card.nodeId)
  if (!previous?.nodeId) return
  const wanted = normalizeLabel(label)
  context.finds.set(key, [{ key: `find:${screenId}:${wanted}:${previous.nodeId}`, nodeId: previous.nodeId, nodeName: previous.nodeName, strength: 'strong', reason: previous.reason }])
}

function rememberSkip(context: ToolContext, name: string, reason: string): string {
  const label = name.trim() || 'proposal'
  const existing = context.skipped.findIndex((item) => normalizeLabel(item.name) === normalizeLabel(label))
  const entry = { name: label, reason }
  if (existing >= 0) context.skipped[existing] = entry
  else context.skipped.push(entry)
  return reason
}

function dropAnnotation(args: Record<string, string>, context: ToolContext): string {
  const screenId = context.scopeScreenId ?? args.screenId ?? ''
  const label = normalizeLabel(args.label ?? '')
  const kind = (args.kind ?? '').trim().toLowerCase()
  const before = context.cards.length
  context.cards = context.cards.filter((card) => {
    if (card.screenId !== screenId) return true
    if (normalizeLabel(card.label) !== label) return true
    if (kind && card.kind !== kind) return true
    return false
  })
  if (context.cards.length === before) return 'No card uses that label.'
  return `Removed ${args.label?.trim() || label}.`
}

function scopedScreen(name: string, requested: string, context: ToolContext): string | null {
  if (!context.scopeScreenId || !requested || requested === context.scopeScreenId) return null
  if (['read_screen_layers', 'find_nodes', 'read_existing', 'read_frame_image', 'propose_annotation', 'drop_annotation'].includes(name)) return `This phase can only read ${context.scopeScreenId}.`
  return null
}

function layers(context: ToolContext): DesignNode[] {
  const screen = context.project.screens.find((item) => item.id === (context.scopeScreenId ?? ''))
  const seen = new Set<string>()
  const nodes: DesignNode[] = []
  for (const frame of screen?.frames ?? []) collect(context.file, frame.nodeId, seen, nodes)
  return nodes
}

function collect(file: DesignFile, id: string, seen: Set<string>, nodes: DesignNode[]): void {
  if (seen.has(id)) return
  const node = file.nodes[id]
  if (!node) return
  seen.add(id)
  nodes.push(node)
  for (const child of node.childIds) collect(file, child, seen, nodes)
}

function layerLine(node: DesignNode): string {
  return `${node.id} ${node.name} ${node.type} ${node.text ?? ''} ${node.inspect?.componentName ?? ''} ${node.parentId ?? ''}`.trim()
}

function pageLines(lines: string[], offset: number): string {
  const page = lines.slice(offset, offset + PAGE_SIZE)
  const next = offset + PAGE_SIZE < lines.length ? offset + PAGE_SIZE : null
  return `${page.join('\n')}\nnext offset: ${next === null ? 'null' : String(next)}`
}

function numberArg(value: string | undefined): number {
  const parsed = Number(value ?? '0')
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0
}
