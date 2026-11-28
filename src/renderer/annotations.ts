import {
  addManualOperation,
  addScreen,
  annotatedNodeIds,
  bindingFor,
  clearBinding,
  compileGenerationIr,
  createId,
  deleteOperation,
  detachedBindings,
  emptyProject,
  importOpenApi,
  importPostman,
  removeRule,
  removeDocument,
  removeScreen,
  removeStore,
  schemaFieldPaths,
  valueFieldPaths,
  projectDiagnostics,
  rulesForBinding,
  updateOperation,
  updateScreen,
  upsertBinding,
  upsertDocument,
  upsertRule,
  upsertStore,
  type ActionStep,
  type AnnotationProject,
  type CatalogOperation,
  type HttpMethod,
  type NodeBinding,
  type NodeEvent,
  type OperationParameter,
  type SchemaNode
} from '../shared/annotation/index.js'
import type { DesignFile } from '../shared/design.js'
import { NOTES_LIMIT } from '../shared/agent.js'
import type { EditDocument } from '../shared/edit.js'
import type { ExportNodeInput, ExportNodeResult, SpecSaveResult } from '../shared/spec.js'
import { renderStyleLibrary } from './dev-context.js'

export interface AnnotationElements {
  apiList: HTMLElement
  detachedList: HTMLElement
  addApi: HTMLButtonElement
  designPane: HTMLElement
  stylesPane: HTMLElement
  styleList: HTMLElement
  behaviorBlock: HTMLElement
  behaviorForm: HTMLFormElement
  apiPane: HTMLFormElement
  apiEmpty: HTMLElement
  ruleList: HTMLElement
  addRule: HTMLButtonElement
  rulePane: HTMLFormElement
  ruleEmpty: HTMLElement
  documentList: HTMLElement
  addDocument: HTMLButtonElement
  importDocument: HTMLButtonElement
  documentPane: HTMLFormElement
  documentEmpty: HTMLElement
  annotationEmpty: HTMLElement
  agentLayer: HTMLButtonElement
}

export interface AnnotationHost {
  saveSpec(spec: AnnotationProject): Promise<SpecSaveResult>
  exportNode(input: ExportNodeInput): Promise<ExportNodeResult>
  setStatus(message: string): void
  knownIds(): Set<string>
  file(): DesignFile | null
  edits(): EditDocument | null
  onChange(): void
  onSelectNode?(id: string): void
  highlightNode?(id: string): void
  openAgentAnnotation(): void
}

export interface Annotations {
  setSpec(spec: AnnotationProject): void
  focusNode(id: string | null): void
  annotatedIds(): Set<string>
  project(): AnnotationProject
  setAgentBusy(busy: boolean): void
}

type Panel = 'binding' | 'pages' | 'stores' | 'readiness'
const METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
const EVENTS: NodeEvent[] = ['click', 'change', 'submit', 'select']
const PIECES = ['mapping', 'validation', 'action', 'route', 'screen', 'repeat', 'custom'] as const
type Piece = (typeof PIECES)[number]
const CLICK_PIECES: readonly Piece[] = ['action', 'route', 'screen']
const PIECE_LABELS: Record<Piece, string> = { mapping: 'Mapping', validation: 'Validation', action: 'Action', route: 'Route', screen: 'Change screen', repeat: 'Repeat', custom: 'Customize' }

function isPiece(value: string): value is Piece {
  return (PIECES as readonly string[]).includes(value)
}
export function mountAnnotations(elements: AnnotationElements, host: AnnotationHost): Annotations {
  let spec: AnnotationProject = emptyProject('')
  let nodeId: string | null = null
  let operationId: string | null = null
  let ruleId: string | null = null
  let documentId: string | null = null
  let panel: Panel = 'binding'
  let contextScreenId: string | null = null
  let screenEditor = false
  let highlightedId: string | null = null
  const expanded = new Set<string>()
  const pickedFrames = new Map<string, string>()
  let framePick: string | null = null
  let apisOpen = true
  const pending = new Map<string, Set<Piece>>()
  let applying = false
  let ticket = 0
  let agentBusy = false
  const openApiInput = fileInput('openapi-file')
  const postmanInput = fileInput('postman-file')
  const documentInput = fileInput('document-file')
  documentInput.accept = '.txt,.md,.markdown,text/plain,text/markdown'

  elements.addRule.addEventListener('click', () => {
    const id = createId('rule')
    spec = upsertRule(spec, {
      id,
      title: 'New rule',
      description: '',
      category: 'validation',
      selector: { kind: 'tag', tag: '' },
      effect: { kind: 'validation', required: true },
      severity: 'error',
      source: 'manual'
    })
    ruleId = id
    paint()
    void persist(elements.rulePane)
  })
  elements.rulePane.addEventListener('submit', (event) => event.preventDefault())
  elements.rulePane.addEventListener('change', () => {
    if (!applying) void commitRule()
  })
  elements.rulePane.addEventListener('click', onRuleClick)
  elements.addDocument.addEventListener('click', () => {
    const id = createId('doc')
    spec = upsertDocument(spec, { id, name: 'New document', text: '' })
    documentId = id
    paint()
    void persist(elements.documentPane)
  })
  elements.importDocument.addEventListener('click', () => documentInput.click())
  documentInput.addEventListener('change', () => void importDocumentFile(documentInput))
  elements.documentPane.addEventListener('submit', (event) => event.preventDefault())
  elements.documentPane.addEventListener('change', () => {
    if (!applying) void commitDocumentRecord()
  })
  elements.documentPane.addEventListener('click', onDocumentClick)
  elements.addApi.addEventListener('click', () => {
    spec = addManualOperation(spec)
    operationId = spec.operations.at(-1)?.id ?? null
    paint()
    void persist(elements.apiPane)
  })
  document.querySelector('#import-openapi')?.addEventListener('click', () => openApiInput.click())
  document.querySelector('#import-postman')?.addEventListener('click', () => postmanInput.click())
  openApiInput.addEventListener('change', () => void importFile(openApiInput, 'openapi'))
  postmanInput.addEventListener('change', () => void importFile(postmanInput, 'postman'))
  elements.behaviorForm.addEventListener('submit', (event) => event.preventDefault())
  elements.apiPane.addEventListener('submit', (event) => event.preventDefault())
  elements.apiPane.addEventListener('change', () => {
    if (!applying) void commitOperation()
  })
  elements.apiPane.addEventListener('click', onApiClick)
  elements.behaviorForm.addEventListener('click', onBehaviorClick)
  elements.behaviorForm.addEventListener('change', (event) => {
    if (applying) return
    const target = event.target
    if (target instanceof HTMLInputElement && target.name === 'screen-api') {
      toggleScreenApi(target.value, target.checked)
      return
    }
    if (target instanceof HTMLInputElement && target.name === 'choose-rule' && !target.closest('[data-layer-node]')) {
      toggleRule(target.value, target.checked)
      return
    }
    const origin = target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement ? target.name : undefined
    if (origin === 'layer-screen' && target instanceof HTMLSelectElement) {
      if (target.value === '__new__') {
        const created = addScreen(spec, nextScreenName())
        spec = created.project
        placeOnScreen(created.screen.id)
      } else if (target.value) placeOnScreen(target.value)
      void persist(elements.behaviorForm)
      paint()
      return
    }
    if (origin === 'add-piece' && target instanceof HTMLSelectElement) {
      const card = target.closest<HTMLElement>('[data-layer-node]')
      const id = card?.dataset.layerNode
      const kind = target.value
      if (id && isPiece(kind)) {
        const chosen = pending.get(id) ?? new Set<Piece>()
        if (CLICK_PIECES.includes(kind)) {
          for (const piece of CLICK_PIECES) chosen.delete(piece)
        }
        chosen.add(kind)
        pending.set(id, chosen)
        paint()
      }
      return
    }
    void commitBehavior(origin)
    if (origin === 'outcome') paint()
  })

  elements.agentLayer.addEventListener('click', () => {
    if (!nodeId || agentBusy) return
    host.openAgentAnnotation()
  })

  return { setSpec, focusNode, annotatedIds, project, setAgentBusy }

  function project(): AnnotationProject {
    return spec
  }

  function setAgentBusy(busy: boolean): void {
    agentBusy = busy
    elements.agentLayer.disabled = busy
  }

  function setSpec(next: AnnotationProject): void {
    spec = next.schemaVersion === 2 ? next : emptyProject(next.fileKey)
    if (operationId && !spec.operations.some((operation) => operation.id === operationId)) operationId = null
    if (ruleId && !spec.rules.some((rule) => rule.id === ruleId)) ruleId = null
    if (documentId && !spec.documents.some((document) => document.id === documentId)) documentId = null
    if (contextScreenId && !spec.screens.some((screen) => screen.id === contextScreenId)) {
      contextScreenId = null
      screenEditor = false
    }
    if (spec.migrationWarnings.length > 0) host.setStatus(spec.migrationWarnings[0] ?? '')
    paint()
  }

  function focusNode(id: string | null): void {
    if (framePick && id && id !== framePick) {
      pickedFrames.set(framePick, id)
      framePick = null
      paint()
      saveBinding()
      return
    }
    if (framePick && id === framePick) framePick = null
    if (id !== nodeId) {
      expanded.clear()
      pending.clear()
      pickedFrames.clear()
    }
    nodeId = id
    highlightedId = id
    if (id) expanded.add(id)
    if (id) {
      panel = 'binding'
      const owned = screenForNode(id)
      if (owned) contextScreenId = owned
    }
    paint()
  }

  function annotatedIds(): Set<string> {
    return annotatedNodeIds(spec, host.knownIds())
  }

  function paint(): void {
    const open = spec.fileKey !== ''
    const showingNode = nodeId !== null
    elements.designPane.hidden = !showingNode
    elements.stylesPane.hidden = showingNode
    elements.apiPane.hidden = operationId === null
    elements.apiEmpty.hidden = operationId !== null
    elements.rulePane.hidden = ruleId === null
    elements.ruleEmpty.hidden = ruleId !== null
    elements.documentPane.hidden = documentId === null
    elements.documentEmpty.hidden = documentId !== null
    elements.behaviorBlock.hidden = !open
    elements.annotationEmpty.hidden = open
    elements.agentLayer.hidden = !showingNode
    elements.agentLayer.disabled = agentBusy
    renderOperations()
    renderRules()
    renderDocuments()
    if (!showingNode) renderStyleLibrary(elements.styleList, host.file()?.styles)
    if (operationId) fillOperation()
    if (ruleId) fillRule()
    if (documentId) fillDocument()
    if (open) fillBehavior()
  }

  function renderOperations(): void {
    elements.apiList.replaceChildren()
    for (const operation of spec.operations) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'api-row'
      button.classList.toggle('is-selected', operation.id === operationId)
      const method = document.createElement('span')
      method.className = 'api-method'
      method.dataset.method = operation.method
      method.textContent = operation.method
      const name = document.createElement('span')
      name.className = 'api-name'
      name.textContent = operation.availability === 'missing' ? `${operation.name} (missing)` : operation.name || operation.path
      button.append(method, name)
      button.addEventListener('click', () => {
        operationId = operation.id
        paint()
      })
      elements.apiList.append(button)
    }
    elements.detachedList.replaceChildren()
    const detached = detachedBindings(spec, host.knownIds())
    if (detached.length === 0) return
    const label = document.createElement('p')
    label.className = 'detached-label'
    label.textContent = 'Detached'
    elements.detachedList.append(label)
    for (const binding of detached) {
      const row = document.createElement('p')
      row.className = 'detached-row'
      row.textContent = binding.nodeId
      elements.detachedList.append(row)
    }
  }

  function renderRules(): void {
    elements.ruleList.replaceChildren()
    for (const rule of spec.rules) {
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'api-row'
      row.classList.toggle('is-selected', rule.id === ruleId)
      const name = document.createElement('span')
      name.className = 'api-name'
      name.textContent = rule.title || 'Untitled rule'
      row.append(name)
      row.addEventListener('click', () => {
        ruleId = rule.id
        paint()
      })
      elements.ruleList.append(row)
    }
  }

  function fillRule(): void {
    const rule = spec.rules.find((item) => item.id === ruleId)
    if (!rule) return
    applying = true
    const form = elements.rulePane
    form.replaceChildren()
    form.append(heading('Rule'))
    form.append(field('Name', textInput('rule-title', rule.title)))
    form.append(field('Field', textInput('rule-tag', rule.selector.kind === 'tag' ? rule.selector.tag : '', false, 'email')))
    const effect = rule.effect.kind === 'format' ? 'format' : rule.effect.kind === 'note' ? 'note' : 'validation'
    form.append(field('Requirement', select('rule-effect', ['validation', 'format', 'note'], effect, false, { validation: 'Required', format: 'Format', note: 'Note' })))
    form.append(field('Format', textInput('rule-format', rule.effect.kind === 'validation' ? rule.effect.format ?? '' : '', false, 'email')))
    form.append(note('Layers choose this rule from the Annotation tab.'))
    form.append(button('delete-rule', 'Delete rule', 'danger-button'))
    form.append(statusLine())
    applying = false
  }

  function commitRule(): void {
    const current = spec.rules.find((rule) => rule.id === ruleId)
    if (!current) return
    const form = elements.rulePane
    const title = valueOf(form, 'rule-title') || current.title
    const tag = valueOf(form, 'rule-tag')
    const effect = valueOf(form, 'rule-effect')
    const format = valueOf(form, 'rule-format')
    spec = upsertRule(spec, {
      ...current,
      title,
      category: effect || 'validation',
      selector: { kind: 'tag', tag },
      effect: effect === 'format' ? { kind: 'format', transform: format === 'phone' ? 'phone' : 'lowercase' } : effect === 'note' ? { kind: 'note', text: title } : { kind: 'validation', required: true, format: format || undefined },
      severity: effect === 'note' ? 'warning' : 'error'
    })
    renderRules()
    void persist(form)
  }

  function onRuleClick(event: Event): void {
    const target = event.target
    if (!(target instanceof HTMLElement) || applying || target.dataset.action !== 'delete-rule' || !ruleId) return
    spec = removeRule(spec, ruleId)
    ruleId = null
      paint()
    void persist(elements.rulePane)
  }

  function renderDocuments(): void {
    elements.documentList.replaceChildren()
    for (const item of spec.documents) {
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'api-row'
      row.classList.toggle('is-selected', item.id === documentId)
      const name = document.createElement('span')
      name.className = 'api-name'
      name.textContent = item.name || 'Untitled document'
      row.append(name)
      row.addEventListener('click', () => {
        documentId = item.id
        paint()
      })
      elements.documentList.append(row)
    }
  }

  function fillDocument(): void {
    const item = spec.documents.find((entry) => entry.id === documentId)
    if (!item) return
    applying = true
    const form = elements.documentPane
    form.replaceChildren()
    form.append(heading('Document'))
    form.append(field('Name', textInput('document-name', item.name)))
    form.append(documentBody(item.text))
    form.append(note('Choose this document in AI annotation.'))
    form.append(button('delete-document', 'Delete document', 'danger-button'))
    form.append(statusLine())
    applying = false
  }

  function commitDocumentRecord(): void {
    const current = spec.documents.find((item) => item.id === documentId)
    if (!current) return
    const form = elements.documentPane
    const text = valueOf(form, 'document-text')
    spec = upsertDocument(spec, {
      ...current,
      name: valueOf(form, 'document-name') || 'Untitled document',
      text: text.length > NOTES_LIMIT ? text.slice(0, NOTES_LIMIT) : text
    })
    if (text.length > NOTES_LIMIT) setStatus(form, 'Document was shortened to 16000 characters.')
    renderDocuments()
    void persist(form)
  }

  function onDocumentClick(event: Event): void {
    const target = event.target
    if (!(target instanceof HTMLElement) || applying || target.dataset.action !== 'delete-document' || !documentId) return
    spec = removeDocument(spec, documentId)
    documentId = null
    paint()
    void persist(elements.documentPane)
  }

  async function importDocumentFile(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    const raw = await file.text()
    const id = createId('doc')
    spec = upsertDocument(spec, {
      id,
      name: file.name || 'Document',
      text: raw.length > NOTES_LIMIT ? raw.slice(0, NOTES_LIMIT) : raw
    })
    documentId = id
    paint()
    if (raw.length > NOTES_LIMIT) host.setStatus('Document was shortened to 16000 characters.')
    void persist(elements.documentPane)
  }

  function toggleRule(id: string, chosen: boolean): void {
    if (!nodeId) return
    if (!bindingFor(spec, nodeId)) saveBinding()
    const binding = bindingFor(spec, nodeId)
    if (!binding) return
    const selected = new Set(binding.selectedRuleIds ?? [])
    let overrides = binding.ruleOverrides.filter((override) => override.ruleId !== id)
    if (chosen) selected.add(id)
    else {
      selected.delete(id)
      overrides = [...overrides, { ruleId: id, mode: 'disable' }]
    }
    spec = upsertBinding(spec, { ...binding, selectedRuleIds: [...selected], ruleOverrides: overrides })
    void persist(elements.behaviorForm)
    host.onChange()
  }

  function ruleChoices(binding: NodeBinding | null): HTMLElement {
    const block = section('Rules')
    if (spec.rules.length === 0) {
      block.append(note('Add rules in the left Rules tab, then choose them for this layer.'))
      return block
    }
    const applied = binding ? rulesForBinding(spec, binding) : []
    for (const rule of spec.rules) {
      const label = document.createElement('label')
      label.className = 'choice-row'
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.name = 'choose-rule'
      input.value = rule.id
      const match = applied.find((item) => item.rule.id === rule.id)
      input.checked = Boolean(match && match.status !== 'disable')
      const text = document.createElement('span')
      text.textContent = rule.title
      label.append(input, text)
      block.append(label)
    }
    return block
  }

  function fillOperation(): void {
    const operation = spec.operations.find((item) => item.id === operationId)
    if (!operation) return
    applying = true
    const form = elements.apiPane
    form.replaceChildren()
    const profile = spec.authProfiles.find((item) => item.id === operation.authProfileId)
    const auth = profile ? (profile.kind === 'none' || profile.kind === 'unknown' ? profile.name : `${profile.name} · ${profile.kind}`) : undefined
    form.append(heading('API'))
    form.append(field('Name', textInput('name', operation.name)))
    form.append(field('Method', select('method', METHODS, operation.method, operation.source !== 'manual')))
    form.append(field('Path', textInput('path', operation.path, operation.source !== 'manual')))
    form.append(contractFacts(operation, auth))
    form.append(requestSection(operation))
    form.append(responseSection(operation))
    if (operation.source === 'manual') form.append(button('delete-operation', 'Delete API', 'danger-button'))
    form.append(statusLine())
    applying = false
  }

  function fillBehavior(): void {
    applying = true
    const form = elements.behaviorForm
    form.replaceChildren()
    form.append(panelTabs())
    if (panel === 'binding') form.append(bindingPanel())
    if (panel === 'pages') form.append(pagesPanel())
    if (panel === 'stores') form.append(storesPanel())
    if (panel === 'readiness') form.append(readinessPanel())
    form.append(statusLine())
    applying = false
  }

  function panelTabs(): HTMLElement {
    const row = document.createElement('div')
    row.className = 'anno-tabs'
    const labels: Record<Panel, string> = { binding: 'Layer', pages: 'Screens', stores: 'State', readiness: 'Check' }
    for (const item of ['binding', 'pages', 'stores', 'readiness'] as const) {
      const tab = document.createElement('button')
      tab.type = 'button'
      tab.className = 'anno-tab'
      tab.classList.toggle('is-selected', panel === item)
      tab.dataset.panel = item
      tab.textContent = labels[item]
      row.append(tab)
    }
    return row
  }

  function pagesPanel(): HTMLElement {
    if (screenEditor) return screenEditorPanel()
    const block = section('Screens')
    block.append(note('Choose a screen to edit its name, route, and the APIs that fill it.'))
    block.append(button('add-screen', 'Add screen'))
    if (spec.screens.length === 0) block.append(note('No screens yet.'))
    for (const screen of spec.screens) {
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'screen-row'
      row.classList.toggle('is-selected', screen.id === chosenScreenId())
      row.dataset.action = 'select-screen'
      row.dataset.screenId = screen.id
      const name = document.createElement('span')
      name.textContent = screen.name || 'Screen'
      const route = document.createElement('span')
      route.textContent = screen.route || 'No route'
      row.append(name, route)
      block.append(row)
    }
    return block
  }

  function screenEditorPanel(): HTMLElement {
    const block = section('Screen')
    const screen = spec.screens.find((item) => item.id === chosenScreenId())
    block.append(button('close-screen', 'All screens'))
    if (!screen) {
      block.append(note('This screen is no longer in the project.'))
      return block
    }
    block.dataset.screenHeader = screen.id
    block.dataset.screen = screen.id
    block.append(field('Name', textInput('screen-name', screen.name)))
    block.append(field('Route', textInput('route', screen.route ?? '', false, '/login')))
    const loads = document.createElement('div')
    loads.className = 'anno-card'
    const label = document.createElement('p')
    label.className = 'inspector-note'
    label.textContent = 'Loads data from'
    loads.append(label)
    for (const query of screen.queries) {
      const operation = spec.operations.find((item) => item.id === query.operationId)
      const row = document.createElement('div')
      row.className = 'choice-row'
      const text = document.createElement('span')
      text.textContent = operation ? `${operation.method} ${operation.path}` : query.name
      const remove = button('remove-query', 'Remove', 'danger-button')
      remove.dataset.queryId = query.id
      row.append(text, remove)
      loads.append(row)
    }
    if (spec.operations.length === 0) loads.append(note('Add an API on the left, then choose it here.'))
    else {
      loads.append(field('API', select('query-operation', spec.operations.map((operation) => operation.id), spec.operations[0]?.id ?? '', false, operationLabels())))
      loads.append(button('add-query', 'Add API'))
    }
    block.append(loads)
    block.append(button('remove-screen', 'Remove screen', 'danger-button'))
    return block
  }

  function bindingPanel(): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'anno-layer'
    if (!nodeId) {
      wrap.append(note('Select a layer on the canvas. Its screen, APIs, and children are annotated here.'))
      return wrap
    }
    const node = host.file()?.nodes[nodeId]
    wrap.append(layerBranch(nodeId, screenForNode(nodeId) ?? '', node?.name || nodeId))
    return wrap
  }

  function layerCard(id: string, screenId: string): HTMLElement {
    const card = document.createElement('div')
    card.className = 'layer-card'
    card.dataset.layerNode = id
    const binding = bindingFor(spec, id)
    const pieces = shownPieces(id, binding)
    if (id !== nodeId && screenId) card.append(sharedScreenLine(screenId))
    if (!pieces.has('mapping')) {
      const status = document.createElement('p')
      status.className = 'layer-status'
      status.textContent = 'Static. Add a mapping to fill it from an API.'
      card.append(status)
    }
    if (pieces.has('mapping')) card.append(mappingPiece(id, binding, screenId))
    if (pieces.has('validation')) card.append(validationPiece(id, binding))
    if (pieces.has('action')) card.append(actionPiece(id, binding, screenId))
    if (pieces.has('route')) card.append(routePiece(id, binding, screenId))
    if (pieces.has('screen')) card.append(screenPiece(id, binding, screenId))
    if (pieces.has('repeat')) card.append(repeatPiece(id, binding, screenId))
    if (pieces.has('custom')) card.append(customPiece(id, binding))
    const clickTaken = CLICK_PIECES.some((piece) => pieces.has(piece))
    const remaining = PIECES.filter((piece) => !pieces.has(piece) && !(clickTaken && CLICK_PIECES.includes(piece)))
    if (remaining.length > 0) {
      const add = select('add-piece', ['', ...remaining], '', false, { '': 'Add', ...PIECE_LABELS })
      add.className = 'anno-add'
      card.append(add)
    }
    return card
  }

  function shownPieces(id: string, binding: NodeBinding | null): Set<Piece> {
    const pieces = new Set<Piece>(pending.get(id) ?? [])
    if (binding?.path?.startsWith('server.')) pieces.add('mapping')
    if ((binding?.selectedRuleIds?.length ?? 0) > 0) pieces.add('validation')
    const chosen = pendingClick(id)
    const saved = clickPiece(binding)
    if (chosen) pieces.add(chosen)
    else if (saved) pieces.add(saved)
    if (binding?.repeatOf) pieces.add('repeat')
    if (binding?.note) pieces.add('custom')
    return pieces
  }

  function pendingClick(id: string): Piece | null {
    const chosen = pending.get(id)
    return CLICK_PIECES.find((piece) => chosen?.has(piece)) ?? null
  }

  function clickPiece(binding: NodeBinding | null): Piece | null {
    const action = actionFor(binding)
    if (!action) return null
    const step = action.steps.length === 1 && action.onSuccess.length === 0 && action.onFailure.length === 0 ? action.steps[0] : undefined
    if (step?.type === 'navigate') return 'route'
    if (step?.type === 'feature') return 'screen'
    return 'action'
  }

  function actionFor(binding: NodeBinding | null) {
    if (!binding?.actionId) return undefined
    return spec.screens.find((screen) => screen.id === binding.screenId)?.actions.find((action) => action.id === binding.actionId)
  }

  function mappingPiece(id: string, binding: NodeBinding | null, screenId: string): HTMLElement {
    const body = document.createElement('div')
    const choices = fieldChoices(screenId)
    if (choices.length === 0) body.append(note('Choose the APIs on the selected layer, then pick a field.'))
    else {
      const mapped = fieldValue(binding?.path)
      const values = choices.map((choice) => choice.value)
      const selected = mapped && values.includes(mapped) ? mapped : ''
      body.append(field('Field', select('field', ['', ...values], selected, false, { '': 'Choose', ...Object.fromEntries(choices.map((choice) => [choice.value, choice.label])) })))
    }
    return piece('mapping', id, body)
  }

  function validationPiece(id: string, binding: NodeBinding | null): HTMLElement {
    const body = document.createElement('div')
    if (spec.rules.length === 0) body.append(note('Add rules in the left Rules tab, then choose them here.'))
    else {
      const selected = new Set(binding?.selectedRuleIds ?? [])
      for (const rule of spec.rules) {
        const label = document.createElement('label')
        label.className = 'choice-row'
        const input = document.createElement('input')
        input.type = 'checkbox'
        input.name = 'choose-rule'
        input.value = rule.id
        input.checked = selected.has(rule.id)
        const text = document.createElement('span')
        text.textContent = rule.title
        label.append(input, text)
        body.append(label)
      }
    }
    return piece('validation', id, body)
  }

  function actionPiece(id: string, binding: NodeBinding | null, screenId: string): HTMLElement {
    const body = document.createElement('div')
    body.dataset.actionPiece = 'true'
    appendActionFields(body, binding, screenId)
    return piece('action', id, body)
  }

  function routePiece(id: string, binding: NodeBinding | null, screenId: string): HTMLElement {
    const body = document.createElement('div')
    const action = actionFor(binding)
    const step = action?.steps[0]?.type === 'navigate' ? action.steps[0] : undefined
    const targets = spec.screens.map((screen) => screen.id).filter((screen) => screen !== screenId || screen === step?.screenId)
    if (targets.length === 0) body.append(note('Add another screen, then choose the route this click opens.'))
    else body.append(field('Screen', select('route-screen', ['', ...targets], step && targets.includes(step.screenId) ? step.screenId : '', false, { '': 'Choose', ...screenLabels() })))
    return piece('route', id, body)
  }

  function screenPiece(id: string, binding: NodeBinding | null, screenId: string): HTMLElement {
    const body = document.createElement('div')
    body.append(note(screenId ? 'Same route. Clicking this shows another frame.' : 'Choose a screen, then pick the frame this click shows.'))
    const targetId = pickedFrames.get(id) ?? frameNodeFor(binding, screenId)
    if (framePick === id) body.append(note('Select a frame on the canvas.'))
    else if (targetId) {
      const name = host.file()?.nodes[targetId]?.name || targetId
      body.append(note(foreignFrame(targetId, screenId) ? `${name} belongs to another screen.` : name))
    }
    const pick = button('pick-frame', targetId ? 'Change frame' : 'Pick frame')
    pick.dataset.nodeId = id
    body.append(pick)
    const block = piece('screen', id, body)
    if (targetId) block.dataset.frameNode = targetId
    return block
  }

  function frameNodeFor(binding: NodeBinding | null, screenId: string): string | null {
    const action = actionFor(binding)
    const step = action?.steps[0]?.type === 'feature' ? action.steps[0] : undefined
    if (!step) return null
    return spec.screens.find((screen) => screen.id === screenId)?.frames.find((frame) => frame.featureName === step.featureName)?.nodeId ?? null
  }

  function foreignFrame(node: string, screenId: string): boolean {
    return spec.screens.some((screen) => screen.id !== screenId && screen.frames.some((frame) => frame.nodeId === node))
  }

  function repeatPiece(id: string, binding: NodeBinding | null, screenId: string): HTMLElement {
    const body = document.createElement('div')
    const choices = fieldChoices(screenId)
    if (choices.length === 0) body.append(note('Choose the APIs on the selected layer, then pick the list.'))
    else {
      const mapped = fieldValue(binding?.repeatOf)
      const values = choices.map((choice) => choice.value)
      const selected = mapped && values.includes(mapped) ? mapped : ''
      body.append(field('List', select('repeat-field', ['', ...values], selected, false, { '': 'Choose', ...Object.fromEntries(choices.map((choice) => [choice.value, choice.label])) })))
    }
    body.append(note('This layer is drawn once for each item in that list.'))
    return piece('repeat', id, body)
  }

  function customPiece(id: string, binding: NodeBinding | null): HTMLElement {
    const body = document.createElement('div')
    const input = document.createElement('textarea')
    input.name = 'note'
    input.rows = 4
    input.placeholder = 'Write what this layer should do'
    input.value = binding?.note ?? ''
    body.append(input)
    return piece('custom', id, body)
  }

  function piece(kind: Piece, id: string, body: HTMLElement): HTMLElement {
    const block = document.createElement('div')
    block.className = 'anno-piece'
    block.dataset.piece = kind
    const row = document.createElement('div')
    row.className = 'piece-head'
    const title = document.createElement('span')
    title.textContent = PIECE_LABELS[kind]
    const remove = button('remove-piece', 'Remove', 'danger-button')
    remove.dataset.piece = kind
    remove.dataset.nodeId = id
    row.append(title, remove)
    block.append(row, body)
    return block
  }

  function screenChoice(): HTMLElement {
    const current = nodeId ? screenForNode(nodeId) ?? '' : ''
    const labels: Record<string, string> = { '': 'Choose', __new__: 'Add screen', ...screenLabels() }
    return field('Screen', select('layer-screen', ['', ...spec.screens.map((screen) => screen.id), '__new__'], current, false, labels))
  }

  function sharedScreenLine(screenId: string): HTMLElement {
    const screen = spec.screens.find((item) => item.id === screenId)
    const apis = (screen?.queries ?? []).map((query) => {
      const operation = spec.operations.find((item) => item.id === query.operationId)
      return operation ? `${operation.method} ${operation.path}` : query.name
    })
    const line = document.createElement('p')
    line.className = 'layer-shared'
    const name = screen ? (screen.route ? `${screen.name} · ${screen.route}` : screen.name) : 'Same screen'
    line.textContent = apis.length > 0 ? `${name} · ${apis.join(', ')}` : name
    return line
  }

  function directScreen(id: string): string | null {
    const binding = bindingFor(spec, id)
    if (binding && spec.screens.some((screen) => screen.id === binding.screenId)) return binding.screenId
    return spec.screens.find((screen) => screen.frames.some((frame) => frame.nodeId === id))?.id ?? null
  }

  function screenOwner(id: string): string | null {
    const file = host.file()
    let current: string | null = id
    let found: string | null = null
    const seen = new Set<string>()
    while (current && !seen.has(current)) {
      seen.add(current)
      if (directScreen(current)) found = current
      current = file?.nodes[current]?.parentId ?? null
    }
    return found
  }

  function screenForNode(id: string): string | null {
    const owner = screenOwner(id)
    return owner ? directScreen(owner) : null
  }

  function nodesUnder(id: string): string[] {
    return [id, ...directChildren(id).flatMap((child) => nodesUnder(child.id))]
  }

  function placeOnScreen(screenId: string): void {
    if (!nodeId || !spec.screens.some((screen) => screen.id === screenId)) return
    contextScreenId = screenId
    const owner = screenOwner(nodeId) ?? nodeId
    for (const screen of spec.screens) {
      if (screen.id === screenId || !screen.frames.some((frame) => frame.nodeId === owner)) continue
      spec = updateScreen(spec, { ...screen, frames: screen.frames.filter((frame) => frame.nodeId !== owner) })
    }
    const screen = spec.screens.find((item) => item.id === screenId)
    if (screen && !screen.frames.some((frame) => frame.nodeId === owner)) {
      const hasDefault = screen.frames.some((frame) => frame.role === 'default')
      spec = updateScreen(spec, {
        ...screen,
        frames: [...screen.frames, { nodeId: owner, role: hasDefault ? 'custom' : 'default', featureName: hasDefault ? `feature-${screen.frames.length + 1}` : 'default' }]
      })
    }
    const covered = new Set(nodesUnder(owner))
    for (const binding of spec.bindings) {
      if (!covered.has(binding.nodeId) || binding.screenId === screenId) continue
      const previous = spec.screens.find((item) => item.id === binding.screenId)
      const action = previous?.actions.find((item) => item.id === binding.actionId)
      if (action && previous) {
        spec = updateScreen(spec, { ...previous, actions: previous.actions.filter((item) => item.id !== action.id) })
        const target = spec.screens.find((item) => item.id === screenId)
        if (target) spec = updateScreen(spec, { ...target, actions: [...target.actions, action] })
      }
      spec = upsertBinding(spec, { ...binding, screenId })
    }
  }

  function layerSetup(screenId: string): HTMLElement {
    const setup = document.createElement('div')
    setup.className = 'layer-setup'
    setup.append(screenChoice(), apiChoices(screenId))
    return setup
  }

  function apiChoices(screenId: string): HTMLElement {
    const block = document.createElement('details')
    block.className = 'api-block'
    block.open = apisOpen
    const summary = document.createElement('summary')
    const title = document.createElement('span')
    title.textContent = 'APIs'
    summary.append(title)
    summary.title = apisOpen ? 'Minimize APIs' : 'Maximize APIs'
    block.append(summary)
    block.addEventListener('toggle', () => {
      if (applying) return
      apisOpen = block.open
      summary.title = apisOpen ? 'Minimize APIs' : 'Maximize APIs'
    })
    if (!screenId) {
      block.append(note('Choose a screen, then pick the APIs that fill it.'))
      return block
    }
    if (spec.operations.length === 0) {
      block.append(note('Add APIs on the left, then choose them here.'))
      return block
    }
    const screen = spec.screens.find((item) => item.id === screenId)
    const chosen = new Set((screen?.queries ?? []).map((query) => query.operationId))
    if (chosen.size > 0) {
      const count = document.createElement('span')
      count.className = 'api-count'
      count.textContent = String(chosen.size)
      summary.append(count)
    }
    const list = document.createElement('div')
    list.className = 'api-list'
    for (const operation of spec.operations) {
      const label = document.createElement('label')
      label.className = 'choice-row'
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.name = 'screen-api'
      input.value = operation.id
      input.checked = chosen.has(operation.id)
      const text = document.createElement('span')
      text.textContent = `${operation.method} ${operation.path}`
      label.append(input, text)
      list.append(label)
    }
    block.append(list)
    return block
  }

  function toggleScreenApi(operation: string, on: boolean): void {
    const current = spec.screens.find((item) => item.id === activeScreenId())
    if (!current || !operation) return
    const exists = current.queries.some((query) => query.operationId === operation)
    if (on && exists) return
    if (!on && !exists) return
    const catalog = spec.operations.find((item) => item.id === operation)
    const queries = on
      ? [...current.queries, { id: createId('query'), name: catalog ? `${catalog.method} ${catalog.path}` : 'Load', operationId: operation, trigger: 'enter' as const, requestMap: [], cache: 'reusable' as const }]
      : current.queries.filter((query) => query.operationId !== operation)
    spec = updateScreen(spec, { ...current, queries })
    void persist(elements.behaviorForm)
    paint()
  }

  function fieldChoices(screenId: string): { value: string; label: string }[] {
    const screen = spec.screens.find((item) => item.id === screenId)
    const choices: { value: string; label: string; api: string }[] = []
    for (const query of screen?.queries ?? []) {
      const operation = spec.operations.find((item) => item.id === query.operationId)
      const api = operation ? `${operation.method} ${operation.path}` : query.name
      for (const path of responseChoices(query.id)) choices.push({ value: `${query.id}|${path}`, label: path, api })
    }
    const counts = new Map<string, number>()
    for (const choice of choices) counts.set(choice.label, (counts.get(choice.label) ?? 0) + 1)
    return choices.map((choice) => ({ value: choice.value, label: (counts.get(choice.label) ?? 0) > 1 ? `${choice.label} · ${choice.api}` : choice.label }))
  }

  function fieldValue(path: string | undefined): string {
    const mapped = readServerPath(path)
    return mapped ? `${mapped.queryId}|${mapped.responsePath}` : ''
  }

  function directChildren(id: string) {
    const file = host.file()
    if (!file) return []
    const seen = new Set<string>()
    const ordered: DesignFile['nodes'][string][] = []
    const add = (childId: string) => {
      if (seen.has(childId) || childId === id) return
      const child = file.nodes[childId]
      if (!child) return
      seen.add(childId)
      ordered.push(child)
    }
    for (const childId of file.nodes[id]?.childIds ?? []) add(childId)
    for (const node of Object.values(file.nodes)) {
      if (node.parentId === id) add(node.id)
    }
    return ordered
  }

  function layerBranch(id: string, screenId: string, name: string): HTMLElement {
    const branch = document.createElement('details')
    branch.className = 'layer-branch'
    branch.open = expanded.has(id)
    const summary = document.createElement('summary')
    summary.classList.toggle('is-current', highlightedId === id)
    const label = document.createElement('span')
    label.className = 'layer-name'
    label.textContent = name
    summary.append(label, layerBadges(id))
    if (id === nodeId && bindingFor(spec, id)) {
      const clear = button('clear-binding', 'Clear', 'danger-button')
      clear.addEventListener('click', (event) => event.stopPropagation())
      summary.append(clear)
    }
    const body = document.createElement('div')
    body.className = 'layer-body'
    if (id === nodeId) body.append(layerSetup(screenId))
    body.append(layerCard(id, screenId))
    const children = directChildren(id)
    if (children.length > 0) {
      const list = document.createElement('div')
      list.className = 'layer-tree'
      for (const child of children) list.append(layerBranch(child.id, screenId, child.name || child.id))
      body.append(list)
    }
    branch.append(summary, body)
    branch.addEventListener('toggle', () => {
      if (applying) return
      if (branch.open) expanded.add(id)
      else expanded.delete(id)
      highlightedId = branch.open ? id : nodeId
      if (highlightedId) host.highlightNode?.(highlightedId)
    })
    return branch
  }

  function layerBadges(id: string): HTMLElement {
    const binding = bindingFor(spec, id)
    const badges = document.createElement('span')
    badges.className = 'layer-badges'
    const marks = [
      binding?.path?.startsWith('server.') ? 'Mapped' : '',
      (binding?.selectedRuleIds?.length ?? 0) > 0 ? 'Rules' : '',
      clickMark(id, binding),
      binding?.repeatOf ? 'List' : '',
      binding?.note ? 'Note' : ''
    ].filter((mark) => mark !== '')
    for (const mark of marks) {
      const badge = document.createElement('span')
      badge.className = 'layer-badge'
      badge.textContent = mark
      badges.append(badge)
    }
    return badges
  }

  function clickMark(id: string, binding: NodeBinding | null): string {
    const click = pendingClick(id) ?? clickPiece(binding)
    if (click === 'route') return 'Route'
    if (click === 'screen') return 'State'
    if (click === 'action') return 'Action'
    return ''
  }

  function appendActionFields(block: HTMLElement, binding: NodeBinding | null, screenId: string): void {
    const eventName = binding?.event ?? 'click'
    block.append(field('Action', select('event', EVENTS, eventName, false, { click: 'onClick', change: 'onChange', submit: 'onSubmit', select: 'onSelect' })))
    const screen = spec.screens.find((item) => item.id === screenId)
    const action = screen?.actions.find((item) => item.id === binding?.actionId)
    const step = action?.steps.length === 1 ? action.steps[0] : undefined
    const outcome = step?.type === 'call' || step?.type === 'navigate' || step?.type === 'setState' ? step.type : ''
    block.append(field('Result', select('outcome', ['', 'call', 'navigate', 'setState'], outcome, false, { '': 'None', call: 'Call an API', navigate: 'Go to a screen', setState: 'Set a value' })))
    if (outcome === 'call') {
      if (spec.operations.length === 0) block.append(note('Add an API on the left before this layer can call one.'))
      else block.append(field('Calls', select('call-operation', spec.operations.map((operation) => operation.id), step?.type === 'call' ? step.operationId : spec.operations[0]?.id ?? '', false, operationLabels())))
    }
    if (outcome === 'navigate') {
      const targets = spec.screens.map((item) => item.id)
      block.append(field('Screen', select('navigate-screen', targets, step?.type === 'navigate' ? step.screenId : targets[0] ?? '', false, screenLabels())))
    }
    if (outcome === 'setState') {
      const targets = stateTargets()
      if (targets.length === 0) block.append(note('Add a state value on the State tab before this layer can set one.'))
      else {
        const current = step?.type === 'setState' ? step.target : targets[0]?.value ?? ''
        block.append(field('Value', select('state-target', targets.map((item) => item.value), current, false, Object.fromEntries(targets.map((item) => [item.value, item.label])))))
        block.append(field('Becomes', textInput('state-value', step?.type === 'setState' ? step.value : '', false, 'true')))
      }
    }
  }

  function storesPanel(): HTMLElement {
    const block = section('Shared state')
    block.append(note('Name a value that every screen can read, such as cart or signed-in user.'))
    block.append(field('Store', textInput('store-name', '')))
    block.append(button('add-store', 'Add store'))
    for (const store of spec.stores) {
      const card = document.createElement('div')
      card.className = 'anno-card'
      card.dataset.store = store.id
      card.append(note(store.name))
      card.append(field('State value', textInput('state-value', '', false, 'userId')))
      card.append(button('add-state-value', 'Add value'))
      for (const stateField of store.fields) {
  const row = document.createElement('div')
        row.className = 'choice-row'
        const label = document.createElement('span')
        label.textContent = stateField.name
        const remove = button('remove-state-value', 'Remove', 'danger-button')
        remove.dataset.storeId = store.id
        remove.dataset.fieldName = stateField.name
        row.append(label, remove)
        card.append(row)
      }
      const removeStoreButton = button('remove-store', 'Remove store', 'danger-button')
      removeStoreButton.dataset.storeId = store.id
      card.append(removeStoreButton)
      block.append(card)
    }
    return block
  }

  function readinessPanel(): HTMLElement {
    const block = section('Generation readiness')
    const diagnostics = projectDiagnostics(spec, host.knownIds(), parentIndex())
    if (diagnostics.length === 0) block.append(note('No blocking gaps. Screens can be compiled for generation.'))
    const list = document.createElement('ul')
    list.className = 'anno-list'
    for (const diagnostic of diagnostics) {
      const item = document.createElement('li')
      item.textContent = `${diagnostic.severity}: ${diagnostic.message}${diagnostic.fix ? ` ${diagnostic.fix}` : ''}`
      list.append(item)
    }
    block.append(list)
    block.append(button('copy-ir', 'Copy generation context'))
    return block
  }

  function onApiClick(event: Event): void {
    const target = event.target
    if (!(target instanceof HTMLElement) || applying) return
    if (target.dataset.action === 'delete-operation' && operationId) {
      const result = deleteOperation(spec, operationId)
      if (result.error) {
        host.setStatus(result.error)
        return
      }
      spec = result.project
      operationId = null
      paint()
      void persist(elements.apiPane)
    }
  }

  function onBehaviorClick(event: Event): void {
    const target = event.target
    if (!(target instanceof HTMLElement) || applying) return
    const action = target.dataset.action
    const panelName = target.dataset.panel
    if (target.dataset.rolePick) {
      const input = elements.behaviorForm.querySelector<HTMLInputElement>('[name="role"]')
      if (input) input.value = target.dataset.rolePick
      commitBehavior('role')
      paint()
      return
    }
    if (panelName === 'binding' || panelName === 'pages' || panelName === 'stores' || panelName === 'readiness') {
      panel = panelName
      paint()
      return
    }
    if (action === 'add-screen') {
      const created = addScreen(spec, nextScreenName())
      spec = created.project
      contextScreenId = created.screen.id
      screenEditor = true
      panel = 'pages'
      void persist(elements.behaviorForm)
      paint()
      return
    }
    if (action === 'close-screen') {
      screenEditor = false
      paint()
      return
    }
    if (action === 'select-screen' && target.dataset.screenId) {
      contextScreenId = target.dataset.screenId
      screenEditor = true
      paint()
      return
    }
    if (action === 'pick-frame' && target.dataset.nodeId) {
      framePick = target.dataset.nodeId
      host.setStatus('Select the frame this click should show.')
      paint()
      return
    }
    if (action === 'remove-piece' && target.dataset.nodeId && isPiece(target.dataset.piece ?? '')) {
      const id = target.dataset.nodeId
      const kind = target.dataset.piece as Piece
      pending.get(id)?.delete(kind)
      if (kind === 'screen') pickedFrames.delete(id)
      if (framePick === id) framePick = null
      const card = target.closest<HTMLElement>('[data-layer-node]')
      target.closest<HTMLElement>('[data-piece]')?.remove()
      const savedClick = clickPiece(bindingFor(spec, id))
      const screenId = activeScreenId()
      if (card && screenId && !(CLICK_PIECES.includes(kind) && savedClick !== kind)) {
        saveLayerCard(card, screenId)
        void persist(elements.behaviorForm)
      }
      paint()
      return
    }
    if (action === 'select-child' && target.dataset.nodeId) {
      host.onSelectNode?.(target.dataset.nodeId)
      return
    }
    if (action === 'add-query') {
      const current = spec.screens.find((item) => item.id === chosenScreenId())
      const operation = valueOf(elements.behaviorForm, 'query-operation')
      if (!current || !operation || current.queries.some((query) => query.operationId === operation)) return
      const catalog = spec.operations.find((item) => item.id === operation)
      spec = updateScreen(spec, {
        ...current,
        queries: [...current.queries, { id: createId('query'), name: catalog ? `${catalog.method} ${catalog.path}` : 'Load', operationId: operation, trigger: 'enter', requestMap: [], cache: 'reusable' }]
      })
      void persist(elements.behaviorForm)
      paint()
      return
    }
    if (action === 'remove-query' && target.dataset.queryId) {
      const current = spec.screens.find((item) => item.id === chosenScreenId())
      if (!current) return
      spec = updateScreen(spec, { ...current, queries: current.queries.filter((query) => query.id !== target.dataset.queryId) })
      void persist(elements.behaviorForm)
      paint()
      return
    }
    const card = target.closest<HTMLElement>('[data-screen]')
    const screen = card ? spec.screens.find((item) => item.id === card.dataset.screen) : undefined
    if (action === 'remove-screen' && screen) {
      if (contextScreenId === screen.id) {
        contextScreenId = null
        screenEditor = false
      }
      spec = removeScreen(spec, screen.id)
      void persist(elements.behaviorForm)
      paint()
      return
    }
    if (action === 'clear-binding' && nodeId) {
      spec = clearBinding(spec, nodeId)
      void persist(elements.behaviorForm)
      paint()
      return
    }
    if (action === 'add-store') {
      const name = valueOf(elements.behaviorForm, 'store-name')
      if (!name) return
      spec = upsertStore(spec, { id: createId('store'), name, fields: [] })
      void persist(elements.behaviorForm)
      paint()
      return
    }
    if (action === 'add-state-value') {
      const card = target.closest<HTMLElement>('[data-store]')
      const store = spec.stores.find((item) => item.id === card?.dataset.store)
      const name = card ? valueOf(card, 'state-value') : ''
      if (!store || !name || store.fields.some((item) => item.name === name)) return
      spec = upsertStore(spec, { ...store, fields: [...store.fields, { name, type: 'string' }] })
      void persist(elements.behaviorForm)
      paint()
      return
    }
    if (action === 'remove-state-value' && target.dataset.storeId && target.dataset.fieldName) {
      const store = spec.stores.find((item) => item.id === target.dataset.storeId)
      if (!store) return
      spec = upsertStore(spec, { ...store, fields: store.fields.filter((item) => item.name !== target.dataset.fieldName) })
      void persist(elements.behaviorForm)
      paint()
      return
    }
    if (action === 'remove-store' && target.dataset.storeId) {
      spec = removeStore(spec, target.dataset.storeId)
      void persist(elements.behaviorForm)
      paint()
    }
    if (action === 'copy-ir') void copyIr()
  }

  function commitOperation(): void {
    if (!operationId) return
    const current = spec.operations.find((operation) => operation.id === operationId)
    if (!current) return
    const form = elements.apiPane
    const next: CatalogOperation = {
      ...current,
      name: valueOf(form, 'name') || current.name,
      method: (valueOf(form, 'method') || current.method) as HttpMethod,
      path: valueOf(form, 'path') || current.path
    }
    if (current.source !== 'manual') {
      next.method = current.method
      next.path = current.path
    }
    spec = updateOperation(spec, next)
    renderOperations()
    void persist(form)
  }

  function commitBehavior(origin?: string): void {
    commitHeader()
    const layerFields = new Set(['field', 'choose-rule', 'repeat-field', 'note', 'event', 'outcome', 'call-operation', 'navigate-screen', 'route-screen', 'state-target', 'state-value'])
    if (panel === 'binding' && origin && layerFields.has(origin) && saveBinding()) return
    void persist(elements.behaviorForm)
  }

  function commitHeader(): void {
    const header = elements.behaviorForm.querySelector<HTMLElement>('[data-screen-header]')
    const screen = spec.screens.find((item) => item.id === header?.dataset.screenHeader)
    if (!header || !screen) return
    const route = valueOf(header, 'route').trim()
    spec = updateScreen(spec, { ...screen, name: valueOf(header, 'screen-name').trim() || screen.name, route: route || null })
  }

  function saveBinding(): boolean {
    const cards = [...elements.behaviorForm.querySelectorAll<HTMLElement>('[data-layer-node]')]
    const screenId = activeScreenId()
    if (cards.length === 0 || !screenId) return false
    for (const card of cards) saveLayerCard(card, screenId)
    void persist(elements.behaviorForm)
    host.onChange()
    return true
  }

  function saveLayerCard(card: HTMLElement, screenId: string): void {
    const id = card.dataset.layerNode
    if (!id) return
    const existing = bindingFor(spec, id)
    const mapping = card.querySelector<HTMLElement>('[data-piece="mapping"]')
    const path = mapping ? serverField(valueOf(mapping, 'field')) : undefined
    const validation = card.querySelector<HTMLElement>('[data-piece="validation"]')
    const selectedRuleIds = validation ? [...validation.querySelectorAll<HTMLInputElement>('input[name="choose-rule"]:checked')].map((input) => input.value) : []
    const action = card.querySelector<HTMLElement>('[data-piece="action"]')
    const route = card.querySelector<HTMLElement>('[data-piece="route"]')
    const state = card.querySelector<HTMLElement>('[data-piece="screen"]')
    const outcome = action ? valueOf(action, 'outcome') : ''
    const eventName = action ? valueOf(action, 'event') : ''
    const event = EVENTS.includes(eventName as NodeEvent) ? (eventName as NodeEvent) : 'click'
    const previousAction = existing?.actionId
    const previousFeature = featureNameOf(screenId, previousAction)
    const savedClick = clickPiece(existing)
    let actionId: string | undefined
    if (action && outcome) actionId = writeButtonAction(action, screenId, previousAction, event, id)
    else if (route) actionId = keepOrWriteRoute(route, screenId, previousAction, id, savedClick)
    else if (state) actionId = keepOrWriteState(state, screenId, previousAction, id, savedClick)
    else retireAction(screenId, previousAction, id)
    const nextFeature = featureNameOf(screenId, actionId)
    if (previousFeature && previousFeature !== nextFeature) dropUnusedFrame(screenId, previousFeature)
    const repeat = card.querySelector<HTMLElement>('[data-piece="repeat"]')
    const repeatOf = repeat ? serverField(valueOf(repeat, 'repeat-field')) : undefined
    const custom = card.querySelector<HTMLElement>('[data-piece="custom"]')
    const note = custom ? valueOf(custom, 'note').trim() || undefined : undefined
    if (!path && !actionId && selectedRuleIds.length === 0 && !repeatOf && !note) {
      if (existing) spec = clearBinding(spec, id)
      return
    }
    spec = upsertBinding(spec, {
      id: existing?.id ?? createId('bind'),
      nodeId: id,
      screenId,
      role: 'container',
      path,
      actionId,
      event: actionId ? event : undefined,
      repeatOf,
      note,
      tag: existing?.tag,
      selectedRuleIds,
      ruleOverrides: existing?.ruleOverrides ?? []
    })
  }

  function serverField(value: string): string | undefined {
    const split = value.indexOf('|')
    if (split <= 0 || split === value.length - 1) return undefined
    return `server.${value.slice(0, split)}.${value.slice(split + 1)}`
  }

  function writeButtonAction(card: HTMLElement, screenId: string, previousAction: string | undefined, eventName: NodeEvent, ownerId: string): string | undefined {
    const outcome = valueOf(card, 'outcome')
    const screen = spec.screens.find((item) => item.id === screenId)
    if (!screen) return undefined
    let step: ActionStep | null = null
    if (outcome === 'call') {
      const operationId = valueOf(card, 'call-operation') || spec.operations[0]?.id || ''
      if (operationId) step = { type: 'call', operationId, requestMap: [] }
    } else if (outcome === 'navigate') {
      const target = valueOf(card, 'navigate-screen') || spec.screens.find((item) => item.id !== screenId)?.id || spec.screens[0]?.id || ''
      if (target) step = { type: 'navigate', screenId: target }
    } else if (outcome === 'setState') {
      const target = valueOf(card, 'state-target') || stateTargets()[0]?.value || ''
      if (target) step = { type: 'setState', target, value: valueOf(card, 'state-value') }
    }
    if (!step) {
      retireAction(screenId, previousAction, ownerId)
      return undefined
    }
    const id = previousAction && screen.actions.some((action) => action.id === previousAction) ? previousAction : createId('action')
    const next = { id, name: eventName, steps: [step], onSuccess: [], onFailure: [] }
    const actions = screen.actions.some((action) => action.id === id) ? screen.actions.map((action) => (action.id === id ? next : action)) : [...screen.actions, next]
    spec = updateScreen(spec, { ...spec.screens.find((item) => item.id === screenId)!, actions })
    return id
  }

  function keepOrWriteRoute(card: HTMLElement, screenId: string, previousAction: string | undefined, ownerId: string, savedClick: Piece | null): string | undefined {
    if (valueOf(card, 'route-screen')) return writeRouteAction(card, screenId, previousAction, ownerId)
    if (savedClick === 'route') {
      retireAction(screenId, previousAction, ownerId)
      return undefined
    }
    return previousAction
  }

  function keepOrWriteState(card: HTMLElement, screenId: string, previousAction: string | undefined, ownerId: string, savedClick: Piece | null): string | undefined {
    if (card.dataset.frameNode) return writeStateAction(card, screenId, previousAction, ownerId)
    if (savedClick === 'screen') {
      retireAction(screenId, previousAction, ownerId)
      return undefined
    }
    return previousAction
  }

  function writeRouteAction(card: HTMLElement, screenId: string, previousAction: string | undefined, ownerId: string): string | undefined {
    const target = valueOf(card, 'route-screen')
    if (!target || !spec.screens.some((screen) => screen.id === target)) {
      retireAction(screenId, previousAction, ownerId)
      return undefined
    }
    return storeClick(screenId, previousAction, { type: 'navigate', screenId: target })
  }

  function writeStateAction(card: HTMLElement, screenId: string, previousAction: string | undefined, ownerId: string): string | undefined {
    const node = card.dataset.frameNode
    const screen = spec.screens.find((item) => item.id === screenId)
    if (!node || !screen || foreignFrame(node, screenId)) {
      retireAction(screenId, previousAction, ownerId)
      return undefined
    }
    const featureName = ensureStateFrame(screenId, node)
    return storeClick(screenId, previousAction, { type: 'feature', featureName })
  }

  function ensureStateFrame(screenId: string, nodeId: string): string {
    const current = spec.screens.find((item) => item.id === screenId)
    if (!current) return slug(host.file()?.nodes[nodeId]?.name || 'state')
    const existing = current.frames.find((frame) => frame.nodeId === nodeId)
    if (existing) return existing.featureName
    const used = new Set(current.frames.map((frame) => frame.featureName))
    const base = slug(host.file()?.nodes[nodeId]?.name || 'state')
    let featureName = base
    let index = 2
    while (used.has(featureName)) {
      featureName = `${base}-${index}`
      index += 1
    }
    spec = updateScreen(spec, { ...current, frames: [...current.frames, { nodeId, role: 'custom', featureName }] })
    return featureName
  }

  function storeClick(screenId: string, previousAction: string | undefined, step: ActionStep): string | undefined {
    const screen = spec.screens.find((item) => item.id === screenId)
    if (!screen) return undefined
    const id = previousAction && screen.actions.some((action) => action.id === previousAction) ? previousAction : createId('action')
    const next = { id, name: 'click', steps: [step], onSuccess: [], onFailure: [] }
    const actions = screen.actions.some((action) => action.id === id) ? screen.actions.map((action) => (action.id === id ? next : action)) : [...screen.actions, next]
    spec = updateScreen(spec, { ...spec.screens.find((item) => item.id === screenId)!, actions })
    return id
  }

  function featureNameOf(screenId: string, actionId: string | undefined): string | null {
    if (!actionId) return null
    const action = spec.screens.find((screen) => screen.id === screenId)?.actions.find((item) => item.id === actionId)
    const step = action?.steps.length === 1 && action.onSuccess.length === 0 && action.onFailure.length === 0 ? action.steps[0] : undefined
    return step?.type === 'feature' ? step.featureName : null
  }

  function dropUnusedFrame(screenId: string, featureName: string): void {
    const screen = spec.screens.find((item) => item.id === screenId)
    const frame = screen?.frames.find((item) => item.featureName === featureName)
    if (!screen || !frame || frame.role !== 'custom' || /^feature-\d+$/.test(featureName)) return
    const used = spec.screens.some((item) => item.actions.some((action) => [...action.steps, ...action.onSuccess, ...action.onFailure].some((step) => step.type === 'feature' && step.featureName === featureName)))
    if (used) return
    spec = updateScreen(spec, { ...screen, frames: screen.frames.filter((item) => item.featureName !== featureName || item.nodeId !== frame.nodeId) })
  }

  function retireAction(screenId: string, actionId: string | undefined, ownerId: string): void {
    if (!actionId) return
    const used = spec.bindings.some((binding) => binding.actionId === actionId && binding.nodeId !== ownerId)
    if (used) return
    const screen = spec.screens.find((item) => item.id === screenId)
    if (!screen) return
    spec = updateScreen(spec, { ...screen, actions: screen.actions.filter((action) => action.id !== actionId) })
  }

  async function importFile(input: HTMLInputElement, kind: 'openapi' | 'postman'): Promise<void> {
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    try {
      const document = JSON.parse(await file.text()) as unknown
      const imported = kind === 'openapi' ? importOpenApi(spec, document) : importPostman(spec, document)
      spec = imported.project
      const counts = imported.report.changes.reduce<Record<string, number>>((total, change) => {
        total[change.status] = (total[change.status] ?? 0) + 1
        return total
      }, {})
      host.setStatus(`${kind === 'openapi' ? 'OpenAPI' : 'Postman'} import: ${Object.entries(counts).map(([status, count]) => `${count} ${status}`).join(', ') || 'no requests'}.`)
      paint()
      await persist(elements.apiPane)
    } catch (error) {
      host.setStatus(error instanceof Error ? error.message : 'The API file could not be imported.')
    }
  }

  async function copyIr(): Promise<void> {
    const ir = compileGenerationIr({ project: spec, design: host.file(), edits: host.edits(), knownIds: host.knownIds() })
    const ready = ir.screens.filter((screen) => screen.ready).length
    try {
      await navigator.clipboard.writeText(JSON.stringify(ir, null, 2))
      host.setStatus(`${ready} of ${ir.screens.length} screens are ready. Generation context copied.`)
    } catch {
      host.setStatus(`${ready} of ${ir.screens.length} screens are ready.`)
    }
  }

  async function persist(form: HTMLFormElement): Promise<void> {
    const current = ++ticket
    const saved = await host.saveSpec(spec)
    if (current !== ticket) return
    if (!saved.ok) {
      host.setStatus(saved.message)
      setStatus(form, saved.message)
      return
    }
    spec = { ...spec, revision: saved.revision }
    host.onChange()
    renderOperations()
  }

  function chosenScreenId(): string | null {
    if (contextScreenId && spec.screens.some((screen) => screen.id === contextScreenId)) return contextScreenId
    return spec.screens[0]?.id ?? null
  }

  function activeScreenId(): string | null {
    if (nodeId) return screenForNode(nodeId)
    return chosenScreenId()
  }

  function nextScreenName(): string {
    const names = new Set(spec.screens.map((screen) => screen.name))
    if (!names.has('Screen')) return 'Screen'
    let index = 2
    while (names.has(`Screen ${index}`)) index += 1
    return `Screen ${index}`
  }

  function parentIndex(): Map<string, string | null> {
    const file = host.file()
    return new Map(Object.values(file?.nodes ?? {}).map((node) => [node.id, node.parentId]))
  }

  function stateTargets(): { value: string; label: string }[] {
    return spec.stores.flatMap((store) => store.fields.map((field) => ({ value: `store.${store.id}.${field.name}`, label: `${store.name}.${field.name}` })))
  }

  function responseChoices(queryId: string): string[] {
    const screen = spec.screens.find((item) => item.id === activeScreenId())
    const query = screen?.queries.find((item) => item.id === queryId)
    const operation = spec.operations.find((item) => item.id === query?.operationId)
    if (!operation) return []
    const schema = operation.successResponses.find((response) => response.schema)?.schema
    const fromSchema = schemaFieldPaths(schema)
    if (fromSchema.length > 0) return fromSchema
    const example = operation.examples.find((item) => item.responseBody !== undefined)?.responseBody
    return valueFieldPaths(example)
  }

  function readServerPath(path: string | undefined): { queryId: string; responsePath: string } | null {
    if (!path?.startsWith('server.')) return null
    const rest = path.slice('server.'.length)
    const dot = rest.indexOf('.')
    if (dot <= 0 || dot === rest.length - 1) return null
    return { queryId: rest.slice(0, dot), responsePath: rest.slice(dot + 1) }
  }

  function slug(value: string): string {
    return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'state'
  }

  function screenLabels(): Record<string, string> {
    return Object.fromEntries(spec.screens.map((screen) => [screen.id, screen.route ? `${screen.name} · ${screen.route}` : screen.name]))
  }

  function operationLabels(): Record<string, string> {
    return Object.fromEntries(spec.operations.map((operation) => [operation.id, `${operation.method} ${operation.name}`]))
  }

}

function contractFacts(operation: CatalogOperation, authName: string | undefined): HTMLElement {
  const list = document.createElement('div')
  list.className = 'api-facts'
  const facts: [string, string][] = [
    ['Source', operation.source === 'openapi' ? 'OpenAPI' : operation.source === 'postman' ? 'Postman' : 'Manual'],
    ['Auth', authName ?? 'None']
  ]
  if (operation.operationId && operation.operationId !== operation.name) facts.push(['Id', operation.operationId])
  if (operation.tags.length > 0) facts.push(['Tags', operation.tags.join(', ')])
  if (operation.summary) facts.push(['Summary', operation.summary])
  if (operation.availability === 'missing') facts.push(['Status', 'Missing from the latest import'])
  for (const [label, value] of facts) list.append(factRow(label, value))
  return list
}

function factRow(label: string, value: string): HTMLElement {
  const row = document.createElement('div')
  row.className = 'api-fact'
  const span = document.createElement('span')
  span.textContent = label
  const strong = document.createElement('strong')
  strong.textContent = value
  row.append(span, strong)
  return row
}

function requestSection(operation: CatalogOperation): HTMLElement {
  const block = apiSection('Request')
  block.append(apiSubhead('Parameters'))
  block.append(operation.parameters.length === 0 ? apiEmptyLine('No parameters.') : parameterTable(operation.parameters))
  block.append(apiSubhead('Body'))
  block.append(operation.requestBody ? schemaTable(operation.requestBody) : apiEmptyLine('No request body.'))
  const examples = operation.examples.filter((example) => example.requestBody !== undefined || Object.keys(example.headers ?? {}).length > 0)
  if (examples.length > 0) {
    block.append(apiSubhead('Examples'))
    for (const example of examples) {
      if (example.headers && Object.keys(example.headers).length > 0) block.append(exampleBlock(`${example.name} headers`, example.headers))
      if (example.requestBody !== undefined) block.append(exampleBlock(`${example.name} body`, example.requestBody))
    }
  }
  return block
}

function responseSection(operation: CatalogOperation): HTMLElement {
  const block = apiSection('Response')
  const responses = [...operation.successResponses, ...operation.errorResponses]
  if (responses.length === 0) block.append(apiEmptyLine('No response schema.'))
  for (const response of responses) {
    const head = document.createElement('div')
    head.className = 'response-head'
    const code = Number(response.status)
    const badge = document.createElement('span')
    badge.className = 'status-badge'
    badge.dataset.kind = Number.isFinite(code) && code >= 400 ? 'error' : 'ok'
    badge.textContent = response.status
    const caption = document.createElement('span')
    caption.textContent = response.schema ? schemaTypeLabel(response.schema) : 'No body'
    head.append(badge, caption)
    block.append(head)
    if (response.schema) block.append(schemaTable(response.schema))
  }
  const examples = operation.examples.filter((example) => example.responseBody !== undefined)
  if (examples.length > 0) {
    block.append(apiSubhead('Examples'))
    for (const example of examples) {
      const status = example.status !== undefined ? `${example.status} ` : ''
      block.append(exampleBlock(`${status}${example.name}`, example.responseBody))
    }
  }
  return block
}

function apiSection(title: string): HTMLElement {
  const block = document.createElement('section')
  block.className = 'api-block'
  const titleEl = document.createElement('h3')
  titleEl.textContent = title
  block.append(titleEl)
  return block
}

function apiSubhead(text: string): HTMLElement {
  const label = document.createElement('p')
  label.className = 'api-subhead'
  label.textContent = text
  return label
}

function apiEmptyLine(text: string): HTMLElement {
  const line = document.createElement('p')
  line.className = 'api-empty-line'
  line.textContent = text
  return line
}

function parameterTable(parameters: OperationParameter[]): HTMLElement {
  const table = schemaFrame()
  for (const parameter of parameters) {
    const detail = [parameter.in, parameter.required ? 'required' : 'optional', schemaDetail(parameter.schema, false)].filter(Boolean).join(' · ')
    table.append(schemaLine({ name: parameter.name, type: schemaTypeLabel(parameter.schema), detail, depth: 0 }))
  }
  return table
}

function schemaTable(schema: SchemaNode): HTMLElement {
  const table = schemaFrame()
  const rows = flattenSchema(schema)
  if (rows.length === 0) {
    table.append(schemaMessage('No fields.'))
    return table
  }
  for (const row of rows) table.append(schemaLine(row))
  return table
}

function schemaFrame(): HTMLElement {
  const table = document.createElement('div')
  table.className = 'schema-table'
  const head = document.createElement('div')
  head.className = 'schema-row schema-head'
  for (const label of ['Name', 'Type', 'Details']) {
    const cell = document.createElement('span')
    cell.textContent = label
    head.append(cell)
  }
  table.append(head)
  return table
}

interface FlatField {
  name: string
  type: string
  detail: string
  depth: number
}

function flattenSchema(schema: SchemaNode, name = '', depth = 0, required = false, root = true): FlatField[] {
  const rows: FlatField[] = []
  const showSelf = !root || schema.type !== 'object' || !schema.properties
  if (showSelf) {
    rows.push({ name: name || 'body', type: schemaTypeLabel(schema), detail: schemaDetail(schema, required), depth: name ? depth : 0 })
  }
  const objectNode = schema.type === 'array' ? schema.items : schema
  if (objectNode?.type === 'object' && objectNode.properties) {
    const requiredNames = new Set(objectNode.required ?? [])
    const childDepth = showSelf ? depth + 1 : depth
    for (const [key, child] of Object.entries(objectNode.properties)) {
      rows.push(...flattenSchema(child, key, childDepth, requiredNames.has(key), false))
    }
  }
  return rows
}

function schemaTypeLabel(schema: SchemaNode): string {
  if (schema.type === 'array') return `array<${schema.items?.type ?? 'unknown'}>`
  return schema.type
}

function schemaDetail(schema: SchemaNode, required: boolean): string {
  const parts: string[] = []
  if (required) parts.push('required')
  if (schema.format) parts.push(schema.format)
  if (schema.enumValues && schema.enumValues.length > 0) parts.push(schema.enumValues.join(', '))
  if (schema.pattern) parts.push(`pattern ${schema.pattern}`)
  if (schema.minLength !== undefined || schema.maxLength !== undefined) parts.push(`length ${schema.minLength ?? 0}–${schema.maxLength ?? '∞'}`)
  if (schema.minimum !== undefined || schema.maximum !== undefined) parts.push(`${schema.minimum ?? '…'}–${schema.maximum ?? '…'}`)
  if (schema.description) parts.push(schema.description)
  return parts.join(' · ')
}

function schemaLine(row: FlatField): HTMLElement {
  const line = document.createElement('div')
  line.className = 'schema-row'
  const name = document.createElement('span')
  name.className = 'schema-name'
  name.style.paddingLeft = `${row.depth * 12}px`
  name.textContent = row.name
  const type = document.createElement('span')
  type.className = 'schema-type'
  type.textContent = row.type
  const detail = document.createElement('span')
  detail.className = 'schema-detail'
  detail.textContent = row.detail
  line.append(name, type, detail)
  return line
}

function schemaMessage(text: string): HTMLElement {
  const line = document.createElement('p')
  line.className = 'schema-message'
  line.textContent = text
  return line
}

function exampleBlock(title: string, value: unknown): HTMLElement {
  const wrap = document.createElement('div')
  wrap.className = 'example-block'
  wrap.append(apiSubhead(title))
  const pre = document.createElement('pre')
  pre.className = 'json-block'
  pre.textContent = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  wrap.append(pre)
  return wrap
}

function fileInput(id: string): HTMLInputElement {
  const existing = document.querySelector<HTMLInputElement>(`#${id}`)
  if (existing) return existing
  const input = document.createElement('input')
  input.id = id
  input.type = 'file'
  input.accept = 'application/json,.json'
  input.hidden = true
  document.body.append(input)
  return input
}

function documentBody(value: string): HTMLElement {
  const label = document.createElement('label')
  label.className = 'document-body'
  const span = document.createElement('span')
  span.textContent = 'Content'
  const area = document.createElement('textarea')
  area.name = 'document-text'
  area.rows = 8
  area.value = value
  label.append(span, area)
  return label
}

function heading(text: string): HTMLElement {
  const title = document.createElement('h2')
  title.textContent = text
  return title
}

function section(text: string): HTMLElement {
  const block = document.createElement('section')
  block.className = 'anno-section'
  const title = document.createElement('h3')
  title.textContent = text
  block.append(title)
  return block
}

function note(text: string): HTMLElement {
  const paragraph = document.createElement('p')
  paragraph.className = 'inspector-note'
  paragraph.textContent = text
  return paragraph
}

function field(labelText: string, control: HTMLElement): HTMLElement {
  const label = document.createElement('label')
  label.className = 'spec-field'
  const span = document.createElement('span')
  span.textContent = labelText
  label.append(span, control)
  return label
}

function textInput(name: string, value: string, disabled = false, placeholder = ''): HTMLInputElement {
  const input = document.createElement('input')
  input.name = name
  input.value = value
  input.disabled = disabled
  input.placeholder = placeholder
  input.autocomplete = 'off'
  return input
}

function select(name: string, values: string[], selected: string, disabled = false, labels: Record<string, string> = {}): HTMLSelectElement {
  const element = document.createElement('select')
  element.name = name
  element.disabled = disabled
  for (const value of values) {
    const option = document.createElement('option')
    option.value = value
    option.textContent = labels[value] ?? (value || 'None')
    option.selected = value === selected
    element.append(option)
  }
  return element
}

function button(action: string, text: string, className = ''): HTMLButtonElement {
  const element = document.createElement('button')
  element.type = 'button'
  element.dataset.action = action
  element.className = className ? `anno-button ${className}` : 'anno-button'
  element.textContent = text
  return element
}

function statusLine(): HTMLElement {
  const line = document.createElement('p')
  line.className = 'spec-status'
  line.dataset.role = 'status'
  return line
}

function setStatus(form: HTMLFormElement, message: string): void {
  const line = form.querySelector<HTMLElement>('[data-role="status"]')
  if (line) line.textContent = message
}

function valueOf(root: ParentNode, name: string): string {
  const control = root.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`[name="${name}"]`)
  return control?.value ?? ''
}
