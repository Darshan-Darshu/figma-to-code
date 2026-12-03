import { createId, updateScreen } from '../shared/annotation/project.js'
import type { ActionStep, AnnotationProject, FieldMap, ScreenAction } from '../shared/annotation/types.js'
import { rows } from './annotation-editor.js'

export function renderScreenActions(screenId: string, host: { project(): AnnotationProject; update(project: AnnotationProject): void }): HTMLElement {
  const block = document.createElement('section')
  block.className = 'anno-section'
  block.dataset.screenActions = screenId
  const title = document.createElement('h3')
  title.textContent = 'Actions'
  const list = document.createElement('div')
  const screen = () => host.project().screens.find((item) => item.id === screenId)!
  const write = (action: ScreenAction): void => {
    host.update(updateScreen(host.project(), { ...screen(), actions: screen().actions.map((item) => item.id === action.id ? action : item) }))
  }
  const render = (): void => {
    list.replaceChildren()
    for (const saved of screen().actions) {
      const action = () => screen().actions.find((item) => item.id === saved.id)!
      const card = document.createElement('details')
      card.className = 'annotation-entry'
      card.dataset.actionEdit = saved.id
      const summary = document.createElement('summary')
      summary.textContent = saved.name || saved.id
      const body = document.createElement('div')
      body.className = 'annotation-entry-body'
      body.append(textField('Action name', saved.name, (value) => { write({ ...action(), name: value }); summary.textContent = value || saved.id }))
      body.append(textField('Precondition', saved.precondition ?? '', (value) => write({ ...action(), precondition: value || undefined })))
      for (const [branch, label] of [['steps', 'Steps'], ['onSuccess', 'On success'], ['onFailure', 'On failure']] as const) {
        const part = document.createElement('div')
        const heading = document.createElement('h4')
        heading.textContent = label
        part.append(heading)
        for (const [index, step] of saved[branch].entries()) {
          const row = document.createElement('div')
          row.className = 'annotation-entry-body action-step'
          row.dataset.actionBranch = branch
          row.dataset.stepIndex = String(index)
          const change = (next: ActionStep): void => write({ ...action(), [branch]: action()[branch].map((item, position) => position === index ? next : item) })
          const current = (): ActionStep => action()[branch][index]!
          row.append(options('Step type', ['call', 'setState', 'feature', 'navigate'].map((type) => [type, type]), step.type, (type) => {
            const project = host.project()
            const target = project.screens.find((item) => item.id !== screenId)?.id ?? screenId
            const initial: Record<ActionStep['type'], ActionStep> = {
              call: { type: 'call', operationId: project.operations[0]?.id ?? '', requestMap: [] },
              setState: { type: 'setState', target: statePaths(project, screenId)[0] ?? '', value: '' },
              feature: { type: 'feature', featureName: screen().frames[0]?.featureName ?? '' },
              navigate: { type: 'navigate', screenId: target }
            }
            change(initial[type as ActionStep['type']]); render()
            list.querySelector<HTMLDetailsElement>(`[data-action-edit="${saved.id}"]`)!.open = true
          }))
          if (step.type === 'call') {
            row.append(options('Operation', host.project().operations.map((operation) => [operation.id, `${operation.method} ${operation.path}`]), step.operationId, (value) => change({ ...(current() as typeof step), operationId: value })))
            row.append(rows('Request mappings', ['from', 'to'], step.requestMap as unknown as Record<string, unknown>[], (values) => change({ ...(current() as typeof step), requestMap: values as unknown as FieldMap[] })))
          }
          if (step.type === 'feature') row.append(options('Feature', screen().frames.map((frame) => [frame.featureName, frame.featureName]), step.featureName, (value) => change({ type: 'feature', featureName: value })))
          if (step.type === 'navigate') row.append(options('Destination', host.project().screens.map((target) => [target.id, target.name]), step.screenId, (value) => change({ type: 'navigate', screenId: value })))
          if (step.type === 'setState') {
            row.append(options('State target', statePaths(host.project(), screenId).map((path) => [path, path]), step.target, (value) => change({ ...(current() as typeof step), target: value })))
            row.append(textField('State value', step.value, (value) => change({ ...(current() as typeof step), value })))
          }
          const tools = document.createElement('div')
          tools.className = 'annotation-entry-tools'
          for (const [offset, title] of [[-1, 'Move step up'], [1, 'Move step down']] as const) {
            const move = command(title, () => {
              const steps = [...action()[branch]]
              const destination = index + Number(offset)
              const moving = steps[index]!
              steps[index] = steps[destination]!
              steps[destination] = moving
              write({ ...action(), [branch]: steps }); render()
              list.querySelector<HTMLDetailsElement>(`[data-action-edit="${saved.id}"]`)!.open = true
            })
            move.textContent = Number(offset) < 0 ? '\u2191' : '\u2193'
            move.setAttribute('aria-label', String(title)); move.title = String(title)
            move.disabled = index + Number(offset) < 0 || index + Number(offset) >= saved[branch].length
            tools.append(move)
          }
          tools.append(command('Remove step', () => { write({ ...action(), [branch]: action()[branch].filter((_, position) => position !== index) }); render(); list.querySelector<HTMLDetailsElement>(`[data-action-edit="${saved.id}"]`)!.open = true }))
          row.append(tools)
          part.append(row)
        }
        part.append(command(`Add ${label.toLowerCase()} step`, () => { write({ ...action(), [branch]: [...action()[branch], { type: 'feature', featureName: screen().frames[0]?.featureName ?? '' }] }); render(); list.querySelector<HTMLDetailsElement>(`[data-action-edit="${saved.id}"]`)!.open = true }))
        body.append(part)
      }
      const status = document.createElement('p')
      status.className = 'annotation-entry-status'
      status.setAttribute('role', 'status')
      body.append(status, command('Delete action', () => {
        const project = host.project()
        const used = project.bindings.some((binding) => binding.actionId === saved.id) || project.annotations.some((entry) => 'actionId' in entry.data && entry.data.actionId === saved.id || entry.category === 'Form' && entry.data.submitActionId === saved.id)
        if (used) { status.textContent = 'This action is referenced. Remove its references first.'; return }
        host.update(updateScreen(project, { ...screen(), actions: screen().actions.filter((item) => item.id !== saved.id) }))
        render()
      }))
      card.append(summary, body)
      list.append(card)
    }
  }
  block.append(title, list, command('Add action', () => {
    const id = createId('action')
    host.update(updateScreen(host.project(), { ...screen(), actions: [...screen().actions, { id, name: 'New action', steps: [], onSuccess: [], onFailure: [] }] }))
    render(); list.querySelector<HTMLDetailsElement>(`[data-action-edit="${id}"]`)!.open = true
  }))
  block.addEventListener('click', (event) => event.stopPropagation())
  block.addEventListener('change', (event) => event.stopPropagation())
  render()
  return block
}

function statePaths(project: AnnotationProject, screenId: string): string[] {
  const screen = project.screens.find((item) => item.id === screenId)
  return [...(['form', 'server', 'ui'] as const).flatMap((scope) => screen?.state[scope].map((field) => `${scope}.${field.name}`) ?? []), ...project.stores.flatMap((store) => store.fields.map((field) => `store.${store.id}.${field.name}`))]
}

function textField(title: string, value: string, changed: (value: string) => void): HTMLElement {
  const input = document.createElement('input')
  input.value = value
  input.addEventListener('change', () => changed(input.value))
  return label(title, input)
}

function options(title: string, values: [string, string][], current: string, changed: (value: string) => void): HTMLElement {
  const input = document.createElement('select')
  const options: [string, string][] = [['', 'None'], ...values]
  if (current && !options.some(([value]) => value === current)) options.push([current, `Missing: ${current}`])
  for (const [value, text] of options) { const option = document.createElement('option'); option.value = value; option.textContent = text; input.append(option) }
  input.value = current
  input.addEventListener('change', () => changed(input.value))
  return label(title, input)
}

function label(title: string, input: HTMLElement): HTMLElement {
  const label = document.createElement('label')
  label.className = 'spec-field'
  const text = document.createElement('span')
  text.textContent = title
  input.setAttribute('aria-label', title)
  label.append(text, input)
  return label
}

function command(title: string, clicked: () => void): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'; button.className = 'anno-button'; button.textContent = title
  button.addEventListener('click', clicked)
  return button
}