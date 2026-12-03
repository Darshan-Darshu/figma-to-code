import type { IntentOperation } from '../shared/agent.js'
import { briefLine, imageDisagreed, imageLine, layerLines, NO_SCREEN_PASSAGE, pageLine, passageLine } from '../shared/annotation/agent/activity.js'
import { compilePlan, type PlanRow, type PlanStatus } from '../shared/annotation/agent/compile.js'
import { decide } from '../shared/annotation/agent/decide.js'
import { applyDocumentEvidence, PASSAGE_SEND_LIMIT, passagesToSend, screenPassageQuery, selectScreenPassages } from '../shared/annotation/agent/evidence.js'
import { chooseGrounding, framesOnPage, groundMentions, skipGrounding, visionOffers, type GroundHit } from '../shared/annotation/agent/ground.js'
import type { Intent, Mention } from '../shared/annotation/agent/intent.js'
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
  applyProject(project: AnnotationProject, nodeId: string | null): Promise<string | null>
}

export interface AgentModal {
  open(request: AgentRequest): void
}

export function confirmedLayerId(rows: PlanRow[]): string | null {
  const row = rows.find((item) => (item.status === 'add' || item.status === 'fill' || item.status === 'unmapped') && item.nodeId)
  return row?.nodeId ?? null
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
  const documents = required<HTMLFieldSetElement>('#agent-documents', root)
  const brief = required<HTMLTextAreaElement>('#agent-brief', root)
  const pageName = required<HTMLElement>('#agent-page', root)
  const result = required<HTMLElement>('#agent-result', root)
  const activity = required<HTMLElement>('#agent-activity', root)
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
  let intent: Intent | null = null
  let hits: GroundHit[] = []
  let rows: PlanRow[] = []
  let draft: AnnotationProject | null = null
  let warnings: string[] = []
  let plannedScreenId: string | null = null
  let stages: { label: string; lines: string[] }[] = []

  brief.placeholder = BRIEF_PLACEHOLDER
  confirm.disabled = true
  backdrop.addEventListener('click', close)
  cancel.addEventListener('click', close)
  confirm.addEventListener('click', () => {
    void confirmPlan()
  })
  form.addEventListener('input', invalidate)
  form.addEventListener('change', invalidate)
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    void annotate()
  })

  return { open }

  function open(next: AgentRequest): void {
    request = next
    lockedScreen = next.mode === 'selection' && next.nodeId ? annotationScreenForNode(host.project(), host.file(), next.nodeId) : null
    brief.value = ''
    clearPlan()
    setStatus(host.file()?.pendingNodeIds?.length ? 'Node details are still loading. Wait for content loading to complete before AI annotation.' : '')
    renderPage()
    renderScreen()
    renderApis()
    renderDocuments()
    refreshRun()
    root.hidden = false
  }

  function close(): void {
    if (busy) return
    root.hidden = true
  }

  function renderPage(): void {
    const file = host.file()
    const name = file?.pages.find((item) => item.id === request?.pageId)?.name ?? 'this page'
    pageName.textContent = `Page · ${name}`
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

  function renderDocuments(): void {
    const legend = documents.querySelector('legend')
    documents.replaceChildren(legend ?? caption('Documents'))
    const items = host.project().documents
    if (items.length === 0) {
      const note = document.createElement('p')
      note.className = 'agent-note'
      note.textContent = 'Add a document on the left, then choose it here.'
      documents.append(note)
      return
    }
    const list = document.createElement('div')
    list.className = 'agent-api'
    for (const item of items) {
      const label = document.createElement('label')
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.name = 'document'
      input.value = item.id
      label.append(input, document.createTextNode(item.name || 'Untitled document'))
      list.append(label)
    }
    documents.append(list)
  }

  async function annotate(): Promise<void> {
    if (host.file()?.pendingNodeIds?.length) {
      setStatus('Node details are still loading. Wait for content loading to complete before AI annotation.', true)
      return
    }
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
    const record = host.project().screens.find((item) => item.id === chosen.id)
    if (!record || record.frames.length === 0) {
      clearPlan()
      setStatus('Place this screen on a frame first.', true)
      return
    }
    const file = host.file()
    if (!file || !request) {
      clearPlan()
      setStatus('Open a design file first.', true)
      return
    }
    const pageId = request.pageId
    if (framesOnPage(file, pageId, record.frames).length === 0) {
      clearPlan()
      setStatus('This screen is not on the current page.', true)
      return
    }
    const currentPage = file.pages.find((item) => item.id === pageId)?.name ?? 'this page'
    busy = true
    host.onBusy(true)
    refreshRun()
    clearPlan()
    setStage('Brief', ['Reading the brief…'])
    setStage('Page', [pageLine(currentPage)])
    setStatus('')
    try {
      const chosenDocuments = selectedDocuments()
      const screen = { name: record.name, route: record.route }
      let passages = chosenDocuments.length === 0 ? [] : selectScreenPassages(chosenDocuments, screen, operations)
      if (passages.length > PASSAGE_SEND_LIMIT) {
        setStage('Documents', ['Reading the selected document…'])
        const retrieved = await window.api.retrieveAnnotationDocuments({
          ...screenPassageQuery(screen, operations),
          documents: passages.map((passage) => ({ name: passage.documentName, text: passage.text }))
        })
        const ranked = retrieved.ok && !retrieved.note ? retrieved.passages : null
        passages = passagesToSend(passages, ranked)
      }
      if (chosenDocuments.length === 0) setStage('Documents', ['No document selected.'])
      else if (passages.length === 0) setStage('Documents', [NO_SCREEN_PASSAGE])
      else setStage('Documents', [passageLine(passages, null)])
      const result = await window.api.parseAnnotationIntent({
        brief: text,
        screenName: chosen.label,
        operations,
        notes: passages.map((passage) => `${passage.documentName}\n${passage.text}`).join('\n\n')
      })
      if (!result.ok) {
        setStage('Brief', [result.message])
        setStatus(result.message, true)
        return
      }
      setStage('Brief', [briefLine(result.intent.mentions.length)])
      warnings = result.warnings
      plannedScreenId = record.id
      intent = applyDocumentEvidence(result.intent, passages, operations)
      setStage('Layers', ['Matching layers…'])
      const groundInput = {
        file,
        pageId,
        screenFrames: record.frames,
        selectionId: request.mode === 'selection' ? request.nodeId : null,
        mentions: intent.mentions
      }
      const textHits = groundMentions(groundInput)
      setStage('Layers', layerLines(textHits).length > 0 ? layerLines(textHits) : ['No mentions to match.'])
      const batch = visionOffers(groundInput)
      const imageUrl = batch ? file.nodes[batch.frameId]?.imageUrl : null
      setStage('Image', ['Reading the frame image…'])
      let imageNote: string | null = null
      hits = textHits
      if (batch && !imageUrl) imageNote = 'Image matching skipped. This frame has no rendered image.'
      if (batch && imageUrl) {
        const vision = await window.api.matchAnnotationVision({ imageUrl, offers: batch.offers })
        if (!vision.ok) imageNote = vision.message
        else {
          imageNote = vision.note
          hits = decide(textHits, batch.offers, vision.picks)
        }
      }
      setStage('Image', [imageLine(imageNote, imageDisagreed(textHits, hits))])
      setStage('Decision', ['Choosing the annotation…'])
      publish()
    } finally {
      busy = false
      host.onBusy(false)
      refreshRun()
    }
  }

  async function confirmPlan(): Promise<void> {
    if (!draft || !applicable(rows) || busy) return
    busy = true
    host.onBusy(true)
    refreshRun()
    let saved = false
    try {
      const message = await host.applyProject(draft, confirmedLayerId(rows))
      if (message) {
        setStatus(message, true)
        return
      }
      saved = true
      clearPlan()
      setStatus('Annotations saved.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Annotations could not be saved.', true)
    } finally {
      busy = false
      host.onBusy(false)
      refreshRun()
    }
    if (saved) close()
  }

  function publish(): void {
    if (!intent || !plannedScreenId) return
    const compiled = compilePlan({
      project: host.project(),
      screenId: plannedScreenId,
      scopeRootId: scopeRootId(),
      intent,
      hits
    })
    draft = compiled.project
    rows = compiled.rows
    renderQuestions()
    renderPreview()
    const outcome = hits.some((hit) => hit.status === 'ambiguous')
      ? 'Choose a layer, or skip it.'
      : applicable(rows)
        ? 'Review the preview, then confirm.'
        : 'Nothing new to apply.'
    setStage('Decision', [outcome])
    setStatus(outcome)
    refreshRun()
  }

  function renderQuestions(): void {
    questions.replaceChildren(caption('Questions'))
    const ambiguous = hits.filter((hit): hit is Extract<GroundHit, { status: 'ambiguous' }> => hit.status === 'ambiguous')
    for (const hit of ambiguous) {
      const block = document.createElement('div')
      block.className = 'agent-question'
      const title = document.createElement('p')
      title.className = 'agent-note'
      title.textContent = questionText(hit)
      const actions = document.createElement('div')
      actions.className = 'agent-question-actions'
      for (const candidate of hit.candidates) {
        const button = document.createElement('button')
        button.type = 'button'
        button.textContent = candidate.nodeName
        button.addEventListener('click', () => {
          hits = chooseGrounding(hits, hit.key, candidate.nodeId)
          publish()
        })
        actions.append(button)
      }
      const skip = document.createElement('button')
      buttonTypeSkip(skip)
      skip.addEventListener('click', () => {
        hits = skipGrounding(hits, hit.key)
        publish()
      })
      actions.append(skip)
      block.append(title, actions)
      questions.append(block)
    }
    questions.hidden = ambiguous.length === 0
  }

  function renderPreview(): void {
    preview.replaceChildren()
    for (const warning of warnings) preview.append(note(warning))
    for (const hit of hits) {
      if (hit.status === 'unresolved') preview.append(note(`No layer matched ${mentionLabel(hit.mention)}.`))
    }
    if (intent && intent.mentions.length === 0 && warnings.length === 0) preview.append(note('No annotations were found in the brief.'))
    if (rows.length > 0) preview.append(caption('Plan'))
    const list = document.createElement('ul')
    list.id = 'agent-mention-list'
    for (const row of rows) list.append(planRow(row))
    if (list.childElementCount > 0) preview.append(list)
    preview.hidden = preview.childElementCount === 0
  }

  function invalidate(event: Event): void {
    const target = event.target
    if (target instanceof Element && questions.contains(target)) return
    if (draft || hits.length > 0 || stages.length > 0) {
      clearPlan()
      setStatus('')
    }
    refreshRun()
  }

  function clearPlan(): void {
    intent = null
    hits = []
    rows = []
    draft = null
    warnings = []
    plannedScreenId = null
    stages = []
    result.hidden = true
    activity.hidden = true
    activity.replaceChildren()
    questions.hidden = true
    questions.replaceChildren(caption('Questions'))
    preview.hidden = true
    preview.replaceChildren()
  }

  function refreshRun(): void {
    const ready = !busy && selectedScreen() !== null && brief.value.trim().length > 0 && selectedOperations().length > 0
    run.disabled = !ready
    confirm.disabled = busy || !draft || !applicable(rows)
  }

  function scopeRootId(): string | null {
    const screen = host.project().screens.find((item) => item.id === plannedScreenId)
    return screen?.frames.find((frame) => frame.role === 'default')?.nodeId ?? screen?.frames[0]?.nodeId ?? null
  }

  function selectedScreen(): ScreenChoice | null {
    const select = screen.querySelector<HTMLSelectElement>('#agent-screen-choice')
    return annotationScreenChoices(host.project()).find((item) => item.id === select?.value) ?? null
  }

  function selectedDocuments(): { name: string; text: string }[] {
    const ids = new Set([...documents.querySelectorAll<HTMLInputElement>('input[name="document"]:checked')].map((input) => input.value))
    return host.project().documents.filter((item) => ids.has(item.id)).map((item) => ({ name: item.name, text: item.text }))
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

  function setStage(label: string, lines: string[]): void {
    const index = stages.findIndex((stage) => stage.label === label)
    if (index >= 0) stages[index] = { label, lines }
    else stages.push({ label, lines })
    result.hidden = false
    activity.hidden = false
    const title = result.querySelector('h3')
    if (title) title.textContent = stages.some((stage) => stageRunning(stage.lines)) ? 'Annotating' : 'Result'
    activity.replaceChildren()
    for (const stage of stages) {
      const block = document.createElement('div')
      block.className = 'agent-stage'
      if (stageRunning(stage.lines)) block.classList.add('is-running')
      if (stage.lines.some((line) => STAGE_WARN.test(line))) block.classList.add('is-warn')
      const marker = document.createElement('span')
      marker.className = 'agent-step'
      marker.setAttribute('aria-hidden', 'true')
      const body = document.createElement('div')
      body.className = 'agent-stage-body'
      const lines = document.createElement('div')
      lines.className = 'agent-stage-lines'
      for (const line of stage.lines) lines.append(note(line))
      body.append(caption(stage.label), lines)
      block.append(marker, body)
      activity.append(block)
    }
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

function applicable(rows: PlanRow[]): boolean {
  return rows.some((row) => row.status === 'add' || row.status === 'fill' || row.status === 'unmapped')
}

function statusLabel(status: PlanStatus): string {
  if (status === 'fill') return 'fill missing'
  return status
}

function questionText(hit: Extract<GroundHit, { status: 'ambiguous' }>): string {
  return `Which layer is ${mentionLabel(hit.mention)}?`
}

function mentionLabel(mention: Mention): string {
  if (mention.kind === 'feature') return mention.role
  if (mention.kind === 'call') return `${mention.method} ${mention.path}`
  return mention.label
}

const STAGE_WARN = /needs a choice|no layer matched|skipped|too long|not running|could not/i

function stageRunning(lines: string[]): boolean {
  return lines.some((line) => /…|\.\.\.|\b(Reading|Matching|Choosing)\b/.test(line))
}

function note(text: string): HTMLElement {
  const item = document.createElement('p')
  item.className = 'agent-note'
  if (STAGE_WARN.test(text)) item.classList.add('is-warn')
  item.textContent = text
  return item
}

function planRow(row: PlanRow): HTMLElement {
  const item = document.createElement('li')
  item.className = 'agent-plan'
  const name = document.createElement('p')
  name.className = 'agent-plan-name'
  name.textContent = row.nodeName || row.label
  const summary = document.createElement('p')
  summary.className = 'agent-plan-summary'
  summary.textContent = row.summary
  const state = document.createElement('p')
  state.className = `agent-plan-status is-${row.status}`
  state.textContent = statusLabel(row.status)
  item.append(name, summary, state)
  return item
}

function buttonTypeSkip(button: HTMLButtonElement): void {
  button.type = 'button'
  button.textContent = 'Skip'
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
