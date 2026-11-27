import type { IntentOperation } from '../shared/agent.js'
import type { Mention } from '../shared/annotation/agent/intent.js'
import type { AnnotationProject } from '../shared/annotation/index.js'
import type { DesignFile, DesignNode } from '../shared/design.js'

const BRIEF_PLACEHOLDER =
  'Create a login page. Email and password are required. Validate email format. On clicking Login, call POST /api/auth/login. If successful, navigate to Dashboard. If credentials are invalid, show an error.'

export interface AgentRequest {
  mode: 'page' | 'selection'
  pageId: string
  nodeId: string | null
}

export interface ScreenChoice {
  id: string
  label: string
}

export interface AgentModalHost {
  file(): DesignFile | null
  project(): AnnotationProject
  onBusy(busy: boolean): void
}

export interface AgentModal {
  open(request: AgentRequest): void
}

export function annotationScreenChoices(project: AnnotationProject): ScreenChoice[] {
  return project.screens.map((screen) => ({
    id: screen.id,
    label: screen.route ? `${screen.name} · ${screen.route}` : screen.name
  }))
}

export function annotationScreenForNode(project: AnnotationProject, file: DesignFile | null, nodeId: string): ScreenChoice | null {
  let current: string | null = nodeId
  let owner: string | null = null
  const seen = new Set<string>()
  while (current && !seen.has(current)) {
    seen.add(current)
    if (directAnnotationScreen(project, current)) owner = current
    current = file?.nodes[current]?.parentId ?? null
  }
  const screenId = owner ? directAnnotationScreen(project, owner) : null
  return annotationScreenChoices(project).find((choice) => choice.id === screenId) ?? null
}

function directAnnotationScreen(project: AnnotationProject, nodeId: string): string | null {
  const binding = project.bindings.find((item) => item.nodeId === nodeId)
  if (binding && project.screens.some((screen) => screen.id === binding.screenId)) return binding.screenId
  return project.screens.find((screen) => screen.frames.some((frame) => frame.nodeId === nodeId))?.id ?? null
}

export function mountAgentModal(root: HTMLElement, host: AgentModalHost): AgentModal {
  const form = required<HTMLFormElement>('#agent-form', root)
  const screen = required<HTMLElement>('#agent-screen', root)
  const apis = required<HTMLFieldSetElement>('#agent-apis', root)
  const brief = required<HTMLTextAreaElement>('#agent-brief', root)
  const status = required<HTMLElement>('#agent-status', root)
  const questions = required<HTMLElement>('#agent-questions', root)
  const preview = required<HTMLElement>('#agent-preview', root)
  const run = required<HTMLButtonElement>('#agent-run', root)
  const confirm = required<HTMLButtonElement>('#agent-confirm', root)
  const backdrop = required<HTMLButtonElement>('#agent-backdrop', root)
  const cancel = required<HTMLButtonElement>('#agent-cancel', root)
  let request: AgentRequest | null = null
  let lockedScreen: ScreenChoice | null = null
  let busy = false

  brief.placeholder = BRIEF_PLACEHOLDER
  confirm.disabled = true
  backdrop.addEventListener('click', close)
  cancel.addEventListener('click', close)
  form.addEventListener('input', refreshRun)
  form.addEventListener('change', refreshRun)
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    void annotate()
  })

  return { open }

  function open(next: AgentRequest): void {
    request = next
    lockedScreen = next.mode === 'selection' && next.nodeId ? annotationScreenForNode(host.project(), host.file(), next.nodeId) : null
    brief.value = ''
    setStatus('')
    questions.hidden = true
    questions.replaceChildren(caption('Questions'))
    preview.hidden = true
    preview.replaceChildren()
    renderScreen()
    renderApis()
    refreshRun()
    root.hidden = false
  }

  function close(): void {
    if (busy) return
    root.hidden = true
  }

  function renderScreen(): void {
    screen.replaceChildren()
    const choices = annotationScreenChoices(host.project())
    const label = document.createElement('label')
    label.textContent = 'Screen'
    const select = document.createElement('select')
    select.id = 'agent-screen-choice'
    const empty = document.createElement('option')
    empty.value = ''
    empty.textContent = choices.length > 0 ? 'Choose a screen' : 'Add a screen in Annotation'
    select.append(empty)
    for (const choice of choices) {
      const option = document.createElement('option')
      option.value = choice.id
      option.textContent = choice.label
      if (choice.id === lockedScreen?.id) option.selected = true
      select.append(option)
    }
    label.append(select)
    screen.append(label)
    if (request?.mode !== 'selection') return
    const scope = document.createElement('ul')
    scope.className = 'agent-scope'
    for (const node of scopeNodes()) {
      const item = document.createElement('li')
      item.textContent = node.text ? `${node.name} — ${node.text}` : node.name
      scope.append(item)
    }
    if (scope.childElementCount > 0) screen.append(caption('Layers considered'), scope)
  }

  function renderApis(): void {
    const legend = apis.querySelector('legend')
    apis.replaceChildren(legend ?? caption('APIs'))
    const operations = host.project().operations
    if (operations.length === 0) {
      const note = document.createElement('p')
      note.className = 'agent-note'
      note.textContent = 'Add APIs on the left, then choose them here.'
      apis.append(note)
      return
    }
    const list = document.createElement('div')
    list.className = 'agent-api'
    for (const operation of operations) {
      const label = document.createElement('label')
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.name = 'operation'
      input.value = operation.id
      label.append(input, document.createTextNode(`${operation.method} ${operation.path} · ${operation.name}`))
      list.append(label)
    }
    apis.append(list)
  }

  async function annotate(): Promise<void> {
    const chosen = selectedScreen()
    const operations = selectedOperations()
    const text = brief.value.trim()
    if (!chosen) {
      setStatus('Choose a screen.', true)
      return
    }
    if (operations.length === 0) {
      setStatus('Choose an API.', true)
      return
    }
    if (!text) {
      setStatus('Add a brief.', true)
      return
    }
    busy = true
    host.onBusy(true)
    refreshRun()
    setStatus('Reading the brief…')
    try {
      const result = await window.api.parseAnnotationIntent({ brief: text, screenName: chosen.label, operations })
      if (!result.ok) {
        preview.hidden = true
        preview.replaceChildren()
        setStatus(result.message, true)
        return
      }
      renderPreview(result.intent.mentions, result.warnings)
      setStatus('Annotations are not applied yet.')
    } finally {
      busy = false
      host.onBusy(false)
      refreshRun()
    }
  }

  function renderPreview(mentions: Mention[], warnings: string[]): void {
    preview.replaceChildren()
    for (const warning of warnings) {
      const item = document.createElement('p')
      item.className = 'agent-note'
      item.textContent = warning
      preview.append(item)
    }
    if (mentions.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'agent-note'
      empty.textContent = 'No annotations were found in the brief.'
      preview.append(empty)
    }
    const list = document.createElement('ul')
    list.id = 'agent-mention-list'
    for (const mention of mentions) {
      const item = document.createElement('li')
      item.textContent = mentionLine(mention)
      list.append(item)
    }
    if (list.childElementCount > 0) preview.append(list)
    preview.hidden = false
    questions.hidden = true
  }

  function refreshRun(): void {
    const ready = !busy && selectedScreen() !== null && brief.value.trim().length > 0 && selectedOperations().length > 0
    run.disabled = !ready
    confirm.disabled = true
  }

  function selectedScreen(): ScreenChoice | null {
    const select = screen.querySelector<HTMLSelectElement>('#agent-screen-choice')
    return annotationScreenChoices(host.project()).find((item) => item.id === select?.value) ?? null
  }

  function selectedOperations(): IntentOperation[] {
    const ids = new Set([...apis.querySelectorAll<HTMLInputElement>('input[name="operation"]:checked')].map((input) => input.value))
    return host.project().operations.filter((operation) => ids.has(operation.id)).map((operation) => ({
      id: operation.id,
      method: operation.method,
      path: operation.path,
      name: operation.name
    }))
  }

  function scopeNodes(): DesignNode[] {
    const file = host.file()
    if (!file || !request?.nodeId) return []
    return walk(file, request.nodeId)
  }

  function setStatus(message: string, error = false): void {
    status.textContent = message
    status.classList.toggle('is-error', error && message.length > 0)
  }
}

function walk(file: DesignFile, id: string): DesignNode[] {
  const node = file.nodes[id]
  if (!node) return []
  return [node, ...node.childIds.flatMap((child) => walk(file, child))]
}

function mentionLine(mention: Mention): string {
  if (mention.kind === 'field') {
    const details = [mention.required ? 'required' : '', mention.format ?? ''].filter(Boolean).join(', ')
    return details ? `${mention.label} · field · ${details}` : `${mention.label} · field`
  }
  if (mention.kind === 'control') return `${mention.label} · control · ${mention.event}`
  if (mention.kind === 'call') return `${mention.method} ${mention.path} · call · ${mention.controlLabel}`
  if (mention.kind === 'navigate') return `${mention.label} · navigate · ${mention.when}`
  return `${mention.role} · feature · ${mention.when}`
}

function caption(text: string): HTMLElement {
  const element = document.createElement('p')
  element.className = 'agent-caption'
  element.textContent = text
  return element
}

function required<T extends Element>(selector: string, root: ParentNode): T {
  const element = root.querySelector<T>(selector)
  if (!element) throw new Error('The AI annotation dialog is missing a required element.')
  return element
}
