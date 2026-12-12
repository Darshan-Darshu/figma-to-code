import type { AnnotationProgress } from '../shared/annotation/agent/annotation-harness.js'
import { applyIncludedCards, setIncluded, wireCandidate, type ProposalCard } from '../shared/annotation/agent/annotation-resolve.js'
import type { PlanRow } from '../shared/annotation/agent/compile.js'
import type { AnnotationProject } from '../shared/annotation/index.js'
import type { DesignFile } from '../shared/design.js'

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
  selectNode(nodeId: string): void
}

export interface AgentModal {
  open(request: AgentRequest): void
}

export interface ReviewHost {
  selectNode(nodeId: string): void
}

export function confirmedLayerId(rows: PlanRow[]): string | null {
  const row = rows.find((item) => (item.status === 'add' || item.status === 'fill' || item.status === 'unmapped') && item.nodeId)
  return row?.nodeId ?? null
}

export function annotationScreenChoices(project: AnnotationProject, file?: DesignFile | null): ScreenChoice[] {
  return project.screens.map((screen) => {
    const base = screen.route ? `${screen.name} · ${screen.route}` : screen.name
    if (!file) return { id: screen.id, label: base }
    const frames = screen.frames.map((frame) => file.nodes[frame.nodeId]?.name).filter((name): name is string => Boolean(name))
    return { id: screen.id, label: frames.length > 0 ? `${base} · ${frames.join(', ')}` : `${base} · no frame` }
  })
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

export function activateProposal(card: ProposalCard, host: ReviewHost): void {
  if (card.status === 'wired' && card.nodeId) host.selectNode(card.nodeId)
}

export function chooseProposalCandidate(cards: ProposalCard[], cardId: string, nodeId: string, host: ReviewHost): ProposalCard[] {
  const card = cards.find((item) => item.id === cardId)
  if (!card || card.status !== 'ambiguous' || !card.candidates.some((item) => item.nodeId === nodeId)) return cards
  host.selectNode(nodeId)
  return wireCandidate(cards, cardId, nodeId)
}

function directAnnotationScreen(project: AnnotationProject, nodeId: string): string | null {
  const binding = project.bindings.find((item) => item.nodeId === nodeId)
  if (binding && project.screens.some((screen) => screen.id === binding.screenId)) return binding.screenId
  return project.screens.find((screen) => screen.frames.some((frame) => frame.nodeId === nodeId))?.id ?? null
}

export function mountAgentModal(root: HTMLElement, host: AgentModalHost): AgentModal {
  const form = required<HTMLFormElement>('#agent-form', root)
  const brief = required<HTMLTextAreaElement>('#agent-brief', root)
  const screenChoice = required<HTMLSelectElement>('#agent-screen-choice', root)
  const pageName = required<HTMLElement>('#agent-page', root)
  const result = required<HTMLElement>('#agent-result', root)
  const activity = required<HTMLElement>('#agent-activity', root)
  const status = required<HTMLElement>('#agent-status', root)
  const preview = required<HTMLElement>('#agent-preview', root)
  const run = required<HTMLButtonElement>('#agent-run', root)
  const confirm = required<HTMLButtonElement>('#agent-confirm', root)
  const backdrop = required<HTMLButtonElement>('#agent-backdrop', root)
  const cancel = required<HTMLButtonElement>('#agent-cancel', root)
  const drag = required<HTMLElement>('#agent-drag', root)
  const minimize = required<HTMLButtonElement>('#agent-minimize', root)
  const resize = required<HTMLButtonElement>('#agent-resize', root)
  const reviewEmpty = required<HTMLElement>('#agent-review-empty', root)
  const questions = required<HTMLElement>('#agent-questions', root)
  const chat = required<HTMLElement>('#agent-chat', root)
  const threadEl = required<HTMLElement>('#agent-thread', root)
  const message = required<HTMLTextAreaElement>('#agent-message', root)
  const send = required<HTMLButtonElement>('#agent-send', root)
  let busy = false
  let cards: ProposalCard[] = []
  let skipped: { name: string; reason: string }[] = []
  let stages: AnnotationProgress[] = []
  let thread: { role: 'user' | 'assistant'; text: string }[] = []
  let question: { question: string; choices: string[] } | null = null
  let lastNode: string | null = null
  let restoreWidth = 0
  let restoreHeight = 0

  brief.placeholder = BRIEF_PLACEHOLDER
  confirm.disabled = true
  confirm.textContent = 'Apply'
  window.api.onAnnotationProgress((progress) => {
    stages = [...stages.filter((item) => item.line !== progress.line), progress]
    renderActivity()
  })
  backdrop.addEventListener('click', () => {
    void requestClose()
  })
  cancel.addEventListener('click', () => {
    void requestClose()
  })
  confirm.addEventListener('click', () => {
    void confirmPlan()
  })
  form.addEventListener('input', () => {
    refreshRun()
  })
  form.addEventListener('change', () => {
    refreshRun()
  })
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    void annotate()
  })
  send.addEventListener('click', () => {
    void revise()
  })
  drag.addEventListener('pointerdown', startDrag)
  minimize.addEventListener('click', toggleMinimize)
  resize.addEventListener('pointerdown', startResize)

  return { open }

  function startDrag(event: PointerEvent): void {
    if (event.button !== 0) return
    if (event.target instanceof Element && event.target.closest('button')) return
    const rect = placeDialog()
    const origin = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, width: rect.width, height: rect.height }
    const move = (next: PointerEvent) => {
      const left = clamp(origin.left + next.clientX - origin.x, 8, Math.max(8, window.innerWidth - origin.width - 8))
      const top = clamp(origin.top + next.clientY - origin.y, 8, Math.max(8, window.innerHeight - origin.height - 8))
      form.style.left = `${left}px`
      form.style.top = `${top}px`
    }
    const stop = () => {
      drag.removeEventListener('pointermove', move)
      drag.removeEventListener('pointerup', stop)
      drag.removeEventListener('pointercancel', stop)
    }
    drag.setPointerCapture(event.pointerId)
    drag.addEventListener('pointermove', move)
    drag.addEventListener('pointerup', stop)
    drag.addEventListener('pointercancel', stop)
  }

  function startResize(event: PointerEvent): void {
    if (event.button !== 0 || form.classList.contains('is-minimized')) return
    event.preventDefault()
    const rect = placeDialog()
    const origin = { x: event.clientX, y: event.clientY, width: rect.width, height: rect.height, left: rect.left, top: rect.top }
    const move = (next: PointerEvent) => {
      const width = clamp(origin.width + next.clientX - origin.x, 480, Math.max(480, window.innerWidth - origin.left - 8))
      const height = clamp(origin.height + next.clientY - origin.y, 320, Math.max(320, window.innerHeight - origin.top - 8))
      form.style.width = `${width}px`
      form.style.height = `${height}px`
    }
    const stop = () => {
      resize.removeEventListener('pointermove', move)
      resize.removeEventListener('pointerup', stop)
      resize.removeEventListener('pointercancel', stop)
    }
    resize.setPointerCapture(event.pointerId)
    resize.addEventListener('pointermove', move)
    resize.addEventListener('pointerup', stop)
    resize.addEventListener('pointercancel', stop)
  }

  function toggleMinimize(): void {
    if (form.classList.contains('is-minimized')) {
      form.classList.remove('is-minimized')
      form.style.width = `${restoreWidth}px`
      form.style.height = `${restoreHeight}px`
      minimize.textContent = 'Minimize'
      return
    }
    const rect = placeDialog()
    restoreWidth = rect.width
    restoreHeight = rect.height
    form.classList.add('is-minimized')
    form.style.width = '280px'
    form.style.height = 'auto'
    minimize.textContent = 'Restore'
  }

  function placeDialog(): DOMRect {
    const rect = form.getBoundingClientRect()
    form.classList.add('is-placed')
    form.style.left = `${rect.left}px`
    form.style.top = `${rect.top}px`
    if (!form.classList.contains('is-minimized')) {
      form.style.width = `${rect.width}px`
      form.style.height = `${rect.height}px`
    }
    return rect
  }

  function open(request: AgentRequest): void {
    const file = host.file()
    const name = file?.pages.find((item) => item.id === request.pageId)?.name ?? 'this file'
    pageName.textContent = `Opened from ${name}`
    form.classList.remove('is-placed', 'is-minimized')
    form.style.left = ''
    form.style.top = ''
    form.style.width = ''
    form.style.height = ''
    minimize.textContent = 'Minimize'
    brief.value = ''
    renderScreenChoices(request.nodeId)
    clearPlan()
    const choices = annotationScreenChoices(host.project(), file)
    setStatus(file?.pendingNodeIds?.length ? 'Node details are still loading. Wait for content loading to complete before AI annotation.' : choices.length === 0 ? 'Add a screen on the frame in Annotation, then choose it here.' : 'Nothing is saved until you apply.')
    refreshRun()
    root.hidden = false
    brief.focus()
  }

  async function requestClose(): Promise<void> {
    if (busy) {
      await window.api.cancelAnnotationAgent()
      return
    }
    root.hidden = true
  }

  async function annotate(): Promise<void> {
    const file = host.file()
    if (file?.pendingNodeIds?.length) {
      setStatus('Node details are still loading. Wait for content loading to complete before AI annotation.', true)
      return
    }
    const text = brief.value.trim()
    const screenId = selectedScreenId()
    if (!text || !file || !screenId) {
      setStatus(!file ? 'Open a design file first.' : !screenId ? 'Choose an annotation screen.' : 'Add a brief.', true)
      return
    }
    busy = true
    host.onBusy(true)
    clearPlan()
    brief.disabled = true
    screenChoice.disabled = true
    refreshRun()
    setStatus('')
    try {
      const outcome = await window.api.runAnnotationAgent({ brief: text, project: host.project(), file, screenId })
      cards = outcome.cards
      skipped = outcome.skipped
      question = outcome.question
      renderPreview()
      setStatus(outcome.ok ? (cards.length > 0 || skipped.length > 0 || question ? 'Nothing is saved until you apply.' : outcome.message || 'No annotations were proposed.') : outcome.message, !outcome.ok)
      renderThread()
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'AI annotation failed.', true)
    } finally {
      busy = false
      brief.disabled = false
      screenChoice.disabled = false
      host.onBusy(false)
      refreshRun()
    }
  }

  async function revise(answer?: string): Promise<void> {
    const file = host.file()
    const text = (answer ?? message.value).trim()
    const screenId = selectedScreenId()
    if (busy || !text || !file || !screenId || !hasReview()) return
    thread = [...thread, { role: 'user', text }]
    message.value = ''
    renderThread()
    busy = true
    host.onBusy(true)
    refreshRun()
    try {
      const outcome = await window.api.runAnnotationAgent({ brief: brief.value.trim(), project: host.project(), file, screenId, message: text, cards })
      if (!outcome.ok) {
        thread = [...thread, { role: 'assistant', text: outcome.message }]
        setStatus(outcome.message, true)
      } else {
        cards = outcome.cards
        skipped = outcome.skipped
        question = outcome.question
        thread = [...thread, { role: 'assistant', text: outcome.reply || 'No changes.' }]
        renderPreview()
        setStatus('Nothing is saved until you apply.')
      }
    } catch (error) {
      const line = error instanceof Error ? error.message : 'AI annotation failed.'
      thread = [...thread, { role: 'assistant', text: line }]
      setStatus(line, true)
    } finally {
      busy = false
      host.onBusy(false)
      renderThread()
      refreshRun()
    }
  }

  async function confirmPlan(): Promise<void> {
    if (busy || !cards.some((card) => card.included && card.status === 'wired')) return
    busy = true
    host.onBusy(true)
    refreshRun()
    let saved = false
    try {
      const message = await host.applyProject(applyIncludedCards(host.project(), cards), lastNode)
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
    if (saved) root.hidden = true
  }

  function renderActivity(): void {
    result.hidden = false
    activity.hidden = stages.length === 0
    reviewEmpty.hidden = stages.length > 0 || !preview.hidden
    activity.replaceChildren()
    for (const stage of stages) {
      const line = document.createElement('p')
      line.className = 'agent-note'
      line.textContent = stage.line
      activity.append(line)
    }
  }

  function renderPreview(): void {
    preview.replaceChildren()
    for (const item of skipped) preview.append(note(`${item.name}: ${item.reason}`))
    const groups = new Map<string, ProposalCard[]>()
    for (const card of cards) {
      const group = groups.get(card.screenId) ?? []
      group.push(card)
      groups.set(card.screenId, group)
    }
    for (const group of groups.values()) {
      const section = document.createElement('section')
      section.className = 'agent-screen-group'
      const heading = document.createElement('h4')
      heading.textContent = group[0]?.screenName ?? 'Screen'
      section.append(heading)
      for (const card of group) section.append(cardView(card))
      preview.append(section)
    }
    preview.hidden = preview.childElementCount === 0
    result.hidden = false
    reviewEmpty.hidden = !preview.hidden || !activity.hidden || question !== null
    renderQuestion()
    renderThread()
  }

  function renderQuestion(): void {
    questions.replaceChildren()
    if (!question) {
      questions.hidden = true
      return
    }
    questions.hidden = false
    const caption = document.createElement('p')
    caption.className = 'agent-caption'
    caption.textContent = question.question
    const actions = document.createElement('div')
    actions.className = 'agent-question-actions'
    for (const choice of question.choices) {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = choice
      button.addEventListener('click', () => {
        void revise(`Use ${choice}.`)
      })
      actions.append(button)
    }
    questions.append(caption, actions)
  }

  function hasReview(): boolean {
    return cards.length > 0 || skipped.length > 0 || question !== null
  }

  function cardView(card: ProposalCard): HTMLElement {
    const article = document.createElement('article')
    article.className = `agent-card is-${card.status}`
    const header = document.createElement('div')
    header.className = 'agent-card-title'
    if (card.status === 'wired') {
      const label = document.createElement('label')
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.checked = card.included
      input.addEventListener('click', (event) => {
        event.stopPropagation()
      })
      input.addEventListener('change', () => {
        cards = setIncluded(cards, card.id, input.checked)
        refreshRun()
      })
      const name = document.createElement('button')
      name.type = 'button'
      name.className = 'agent-card-name'
      name.textContent = card.nodeName || card.label
      label.append(input)
      header.append(label, name)
    } else {
      const title = document.createElement('p')
      title.textContent = card.label
      header.append(title)
    }
    const reason = document.createElement('p')
    reason.className = 'agent-match'
    reason.textContent = card.reason
    const summary = document.createElement('p')
    summary.className = 'agent-note'
    summary.textContent = card.summary
    article.append(header, reason, summary)
    if (card.status === 'wired' && card.nodeId) {
      article.dataset.nodeId = card.nodeId
      article.classList.toggle('is-current', card.nodeId === lastNode)
      article.addEventListener('click', () => {
        activateProposal(card, host)
        lastNode = card.nodeId
        for (const item of preview.querySelectorAll<HTMLElement>('.agent-card')) {
          item.classList.toggle('is-current', item.dataset.nodeId === card.nodeId)
        }
      })
    }
    if (card.status === 'ambiguous') {
      const choices = document.createElement('div')
      choices.className = 'agent-candidates'
      for (const candidate of card.candidates) {
        const button = document.createElement('button')
        button.type = 'button'
        button.textContent = `${candidate.nodeName} · ${candidate.reason}`
        button.addEventListener('click', () => {
          cards = chooseProposalCandidate(cards, card.id, candidate.nodeId, host)
          lastNode = candidate.nodeId
          renderPreview()
          refreshRun()
        })
        choices.append(button)
      }
      article.append(choices)
    }
    return article
  }

  function renderThread(): void {
    threadEl.replaceChildren()
    for (const item of thread) {
      const line = document.createElement('p')
      line.className = item.role === 'user' ? 'agent-chat-user' : 'agent-note'
      line.textContent = item.role === 'user' ? `You: ${item.text}` : item.text
      threadEl.append(line)
    }
    chat.hidden = !hasReview()
  }

  function clearPlan(): void {
    cards = []
    skipped = []
    stages = []
    thread = []
    question = null
    questions.hidden = true
    questions.replaceChildren()
    message.value = ''
    lastNode = null
    result.hidden = false
    activity.hidden = true
    activity.replaceChildren()
    preview.hidden = true
    preview.replaceChildren()
    reviewEmpty.hidden = false
    chat.hidden = true
    threadEl.replaceChildren()
  }

  function renderScreenChoices(nodeId: string | null): void {
    const project = host.project()
    const file = host.file()
    const choices = annotationScreenChoices(project, file)
    const preferred = nodeId ? annotationScreenForNode(project, file, nodeId)?.id : undefined
    screenChoice.replaceChildren()
    const empty = document.createElement('option')
    empty.value = ''
    empty.textContent = choices.length > 0 ? 'Choose a screen' : 'Add a screen on the frame first'
    screenChoice.append(empty)
    for (const choice of choices) {
      const option = document.createElement('option')
      option.value = choice.id
      option.textContent = choice.label
      if (choice.id === preferred) option.selected = true
      screenChoice.append(option)
    }
    if (!preferred && choices.length === 1) screenChoice.value = choices[0]!.id
  }

  function selectedScreenId(): string | null {
    const id = screenChoice.value
    return annotationScreenChoices(host.project()).some((choice) => choice.id === id) ? id : null
  }

  function refreshRun(): void {
    run.disabled = busy || brief.value.trim().length === 0 || selectedScreenId() === null
    confirm.disabled = busy || !cards.some((card) => card.included && card.status === 'wired')
    send.disabled = busy || message.value.trim().length === 0 || selectedScreenId() === null || !hasReview()
    message.disabled = busy || !hasReview()
  }

  function setStatus(message: string, error = false): void {
    status.textContent = message
    status.classList.toggle('is-error', error && message.length > 0)
  }
}

function note(text: string): HTMLElement {
  const item = document.createElement('p')
  item.className = 'agent-note'
  item.textContent = text
  return item
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function required<T extends Element>(selector: string, root: ParentNode): T {
  const element = root.querySelector<T>(selector)
  if (!element) throw new Error('The AI annotation dialog is missing a required element.')
  return element
}
