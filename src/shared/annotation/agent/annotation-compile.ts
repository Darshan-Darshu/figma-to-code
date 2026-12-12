import type { AnnotationProject, CatalogOperation, CodeScreen, ScreenAction, ScreenQuery } from '../types.js'

function normalizeLabel(label: string): string {
  return label.trim().toLowerCase().replace(/\s+/g, ' ')
}

export const PROPOSAL_KINDS = ['click', 'field', 'list', 'value', 'navigate', 'note'] as const
export type ProposalKind = (typeof PROPOSAL_KINDS)[number]

export interface CompiledProposal {
  kind: ProposalKind
  category: string
  data: Record<string, unknown>
  action: ScreenAction | null
  query: ScreenQuery | null
  api: string
}

export function compileProposalKind(project: AnnotationProject, request: { screenId: string; label: string; kind: string; api?: string }): { ok: true; proposal: CompiledProposal } | { ok: false; problem: string } {
  const kind = request.kind.trim().toLowerCase()
  const label = request.label.trim()
  const api = request.api?.trim() ?? ''
  if (!PROPOSAL_KINDS.includes(kind as ProposalKind)) {
    return { ok: false, problem: `${request.kind.trim() || 'That'} is not a kind. Use click, field, list, value, navigate, or note.` }
  }
  if (kind === 'note') {
    const content = api || label || 'Note'
    return { ok: true, proposal: { kind, category: 'Notes', data: { content }, action: null, query: null, api: '' } }
  }
  if (kind === 'field') {
    if (api) {
      const operation = matchOperation(project, api)
      if (!operation.ok) return operation
    }
    return { ok: true, proposal: { kind, category: 'Binding', data: { role: 'input' }, action: null, query: null, api: '' } }
  }
  if (kind === 'navigate') {
    const screen = matchScreen(project, api)
    if (!screen.ok) return screen
    const action = actionFor(request.screenId, label, 'navigate', [{ type: 'navigate', screenId: screen.screen.id }])
    const detail = `navigates to ${screen.screen.name}`
    return {
      ok: true,
      proposal: {
        kind,
        category: 'Interaction',
        data: { trigger: 'click', actionId: action.id, navigationType: 'push', clarifyingNote: detail },
        action,
        query: null,
        api: screen.screen.name
      }
    }
  }
  const operation = matchOperation(project, api)
  if (!operation.ok) return operation
  const shown = `${operation.operation.method} ${operation.operation.path}`
  if (kind === 'list' || kind === 'value') {
    const query: ScreenQuery = {
      id: `ai-query-${request.screenId}-${operation.operation.id}`,
      name: operation.operation.name || shown,
      operationId: operation.operation.id,
      trigger: 'enter',
      requestMap: [],
      cache: 'reusable'
    }
    return {
      ok: true,
      proposal: {
        kind,
        category: 'Binding',
        data: { role: kind === 'value' ? 'text' : 'list', note: shown },
        action: null,
        query,
        api: shown
      }
    }
  }
  const action = actionFor(request.screenId, label, 'click', [{ type: 'call', operationId: operation.operation.id, requestMap: [] }])
  const detail = `calls ${shown}`
  return {
    ok: true,
    proposal: {
      kind: 'click',
      category: 'Interaction',
      data: { trigger: 'click', actionId: action.id, clarifyingNote: detail },
      action,
      query: null,
      api: shown
    }
  }
}

export function matchOperation(project: AnnotationProject, api: string): { ok: true; operation: CatalogOperation } | { ok: false; problem: string } {
  const raw = api.trim()
  if (!raw) return { ok: false, problem: 'Name the API from the brief. Call list_operations.' }
  const methodPath = raw.match(/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\S+)$/i)
  const hits = project.operations.filter((operation) => {
    if (methodPath) return operation.method.toLowerCase() === methodPath[1]!.toLowerCase() && normalizeLabel(operation.path) === normalizeLabel(methodPath[2]!)
    const text = normalizeLabel(raw)
    return normalizeLabel(operation.name) === text || normalizeLabel(operation.operationId ?? '') === text || normalizeLabel(operation.path) === text
  })
  if (hits.length === 1) return { ok: true, operation: hits[0]! }
  if (hits.length === 0) return { ok: false, problem: `${raw} is not in the API tab. Call list_operations.` }
  return { ok: false, problem: `${raw} matches more than one API. Use the path.` }
}

function matchScreen(project: AnnotationProject, api: string): { ok: true; screen: CodeScreen } | { ok: false; problem: string } {
  const raw = api.trim()
  if (!raw) return { ok: false, problem: 'Name the screen to open.' }
  const text = normalizeLabel(raw)
  const hits = project.screens.filter((screen) => normalizeLabel(screen.name) === text || normalizeLabel(screen.route ?? '') === text)
  if (hits.length === 1) return { ok: true, screen: hits[0]! }
  if (hits.length === 0) return { ok: false, problem: `${raw} is not a screen in the project.` }
  return { ok: false, problem: `${raw} matches more than one screen.` }
}

function actionFor(screenId: string, label: string, kind: string, steps: ScreenAction['steps']): ScreenAction {
  return {
    id: `ai-action-${screenId}-${normalizeLabel(label)}-${kind}`,
    name: label || kind,
    steps,
    onSuccess: [],
    onFailure: []
  }
}
