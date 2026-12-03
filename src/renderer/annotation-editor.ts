import { ANNOTATION_CATEGORIES, annotationDiagnostics, annotationsForNode, isNodeAnnotation, removeAnnotation, upsertAnnotation } from '../shared/annotation/entries.js'
import { createId } from '../shared/annotation/project.js'
import type { AnnotationCategory, AnnotationProject, NodeAnnotation } from '../shared/annotation/types.js'

type FieldKind = 'text' | 'long' | 'strings' | 'operation' | 'query' | 'action' | 'binding' | 'bindings' | 'roles' | 'gate'
interface EntryField { key: string; label: string; kind?: FieldKind; options?: string[]; optional?: boolean }
export const ENTRY_FIELDS: Record<AnnotationCategory, EntryField[]> = {
  Swagger: [{ key: 'operationId', label: 'Operation', kind: 'operation' }, { key: 'queryId', label: 'Query', kind: 'query', optional: true }, { key: 'actionId', label: 'Action', kind: 'action', optional: true }, { key: 'mockData', label: 'Mock data', kind: 'long', optional: true }],
  Interaction: [{ key: 'trigger', label: 'Trigger', options: ['mount', 'click', 'pullToRefresh', 'change', 'scroll', 'submit', 'select'] }, { key: 'actionId', label: 'Action', kind: 'action' }, { key: 'navigationType', label: 'Presentation', options: ['push', 'modal', 'drawer', 'tabSwitch', 'pop', 'none'], optional: true }, { key: 'clarifyingNote', label: 'Note', kind: 'long', optional: true }],
  Permission: [{ key: 'requiredRoles', label: 'Required roles', kind: 'roles' }, { key: 'gateId', label: 'Gate', kind: 'gate', optional: true }],
  Accessibility: [{ key: 'accessibleName', label: 'Accessible name' }, { key: 'role', label: 'ARIA role', optional: true }],
  Content: [{ key: 'description', label: 'Content', kind: 'long' }],
  State: [{ key: 'stateType', label: 'State', options: ['loading', 'empty', 'error', 'success', 'idle'] }, { key: 'description', label: 'Description', kind: 'long' }, { key: 'operationId', label: 'Operation', kind: 'operation', optional: true }],
  API: [{ key: 'description', label: 'Data description', kind: 'long' }, { key: 'operationId', label: 'Operation', kind: 'operation', optional: true }, { key: 'bindingId', label: 'Binding', kind: 'binding', optional: true }],
  Form: [{ key: 'formId', label: 'Form ID' }, { key: 'submitActionId', label: 'Submit action', kind: 'action', optional: true }, { key: 'fieldBindingIds', label: 'Field bindings', kind: 'bindings', optional: true }, { key: 'validationMode', label: 'Validation', options: ['onBlur', 'onChange', 'onSubmit'], optional: true }],
  Asset: [{ key: 'altText', label: 'Alternative text' }, { key: 'exportName', label: 'Export name', optional: true }],
  Notes: [{ key: 'content', label: 'Notes', kind: 'long' }]
}

export function newAnnotation(category: AnnotationCategory, nodeId: string, screenId?: string): NodeAnnotation {
  const data = Object.fromEntries(ENTRY_FIELDS[category].filter((field) => !field.optional).map((field) => [field.key, field.options?.[0] ?? (['strings', 'roles', 'bindings'].includes(field.kind ?? '') ? [] : '')]))
  const entry = { id: createId('annotation'), nodeId, ...(screenId ? { screenId } : {}), category, data, customFields: [], source: 'manual', expanded: true }
  if (!isNodeAnnotation(entry)) throw new Error(`Invalid ${category} editor definition.`)
  return entry
}

export interface AnnotationDraft { data: Record<string, unknown>; customFields: { key: string; value: string }[]; screenId?: string }
export interface EntryEditorHost {
  project(): AnnotationProject
  update(project: AnnotationProject): void
  drafts: Map<string, AnnotationDraft>
}

export function renderAnnotationEntries(nodeId: string, screenId: string | undefined, host: EntryEditorHost): HTMLElement {
  const block = document.createElement('section')
  block.className = 'annotation-entries'
  block.dataset.annotationEntries = nodeId
  const heading = document.createElement('h3')
  heading.textContent = 'Annotations'
  const category = choice(ANNOTATION_CATEGORIES.map((value) => [value, value]), 'Notes')
  category.setAttribute('aria-label', 'Annotation category')
  const add = command('Add annotation', () => {
    host.update(upsertAnnotation(host.project(), newAnnotation(category.value as AnnotationCategory, nodeId, screenId)))
    refresh()
  })
  const toolbar = document.createElement('div')
  toolbar.className = 'annotation-entry-tools'
  toolbar.append(category, add)
  const list = document.createElement('div')
  block.append(heading, toolbar, list)
  block.addEventListener('change', (event) => event.stopPropagation())
  block.addEventListener('click', (event) => event.stopPropagation())
  function refresh(): void { list.replaceChildren(...annotationsForNode(host.project(), nodeId).map((entry) => entryCard(entry, host, refresh))) }
  refresh()
  return block
}

function entryCard(entry: NodeAnnotation, host: EntryEditorHost, refresh: () => void): HTMLElement {
  const draft: AnnotationDraft = host.drafts.get(entry.id) ?? { data: structuredClone(entry.data), customFields: structuredClone(entry.customFields), screenId: entry.screenId }
  const card = document.createElement('details')
  card.className = 'annotation-entry'
  card.dataset.annotationId = entry.id
  card.open = entry.expanded
  const summary = document.createElement('summary')
  summary.textContent = entry.category
  card.append(summary)
  const body = document.createElement('div')
  body.className = 'annotation-entry-body'
  const screen = choice(host.project().screens.map((item) => [item.id, item.name]), draft.screenId ?? '')
  body.append(labeled('Screen', screen))
  screen.addEventListener('change', () => { draft.screenId = screen.value || undefined; save(); refresh() })
  for (const field of ENTRY_FIELDS[entry.category]) {
    const current = draft.data[field.key]
    const choices = field.options?.map((value) => [value, value] as [string, string]) ?? referenceChoices(host.project(), field.kind, draft.screenId)
    const input = choices ? choice(choices, typeof current === 'string' ? current : '') : document.createElement(field.kind === 'long' || field.kind === 'strings' ? 'textarea' : 'input')
    input.setAttribute('name', field.key)
    if ((field.kind === 'roles' || field.kind === 'bindings') && input instanceof HTMLSelectElement) {
      input.multiple = true
      for (const option of input.options) option.selected = Array.isArray(current) && current.includes(option.value)
    }
    if (!choices) input.value = Array.isArray(current) ? current.join('\n') : typeof current === 'string' ? current : ''
    body.append(labeled(field.label, input))
    input.addEventListener('input', () => {
      const value = input instanceof HTMLSelectElement && input.multiple ? [...input.selectedOptions].map((option) => option.value).filter(Boolean) : field.kind === 'strings' ? input.value.split('\n').map((item) => item.trim()).filter(Boolean) : input.value
      if (field.optional && (value === '' || Array.isArray(value) && value.length === 0)) delete draft.data[field.key]
      else draft.data[field.key] = value
      host.drafts.set(entry.id, draft)
    })
    input.addEventListener('change', save)
  }
  if (entry.category === 'Asset') {
    const focal = document.createElement('div')
    focal.className = 'annotation-entry-tools'
    const value = draft.data.focalPoint as { x: number; y: number } | undefined
    const coordinates = ['x', 'y'].map((axis) => {
      const input = document.createElement('input')
      input.type = 'number'; input.min = '0'; input.max = '1'; input.step = '0.01'
      input.value = value ? String(value[axis as 'x' | 'y']) : ''
      input.setAttribute('name', `focal-${axis}`)
      focal.append(labeled(`Focal ${axis.toUpperCase()}`, input))
      return input
    })
    for (const input of coordinates) input.addEventListener('input', () => {
      if (coordinates.every((coordinate) => coordinate.value === '')) delete draft.data.focalPoint
      else draft.data.focalPoint = { x: coordinates[0]!.value === '' ? NaN : Number(coordinates[0]!.value), y: coordinates[1]!.value === '' ? NaN : Number(coordinates[1]!.value) }
      host.drafts.set(entry.id, draft)
    })
    for (const input of coordinates) input.addEventListener('change', save)
    body.append(focal)
    body.append(rows('Breakpoints', ['name', 'width', 'height'], draft.data.breakpoints as Record<string, unknown>[] ?? [], (values) => { draft.data.breakpoints = values; save() }, ['width', 'height']))
  }
  body.append(rows('Custom fields', ['key', 'value'], draft.customFields, (values) => { draft.customFields = values as AnnotationDraft['customFields']; save() }))
  const status = document.createElement('p')
  status.className = 'annotation-entry-status'
  status.setAttribute('role', 'status')
  status.textContent = entry.screenId ? annotationDiagnostics(host.project(), entry, entry.screenId).map((issue) => issue.message).join(' ') : 'No screen owner selected.'
  const tools = document.createElement('div')
  tools.className = 'annotation-entry-tools'
  tools.append(command('Duplicate', () => {
    if (!save()) return
    const saved = host.project().annotations.find((item) => item.id === entry.id)!
    host.update(upsertAnnotation(host.project(), { ...saved, id: createId('annotation'), source: 'manual' }))
    refresh()
  }), command('Delete', () => {
    host.drafts.delete(entry.id)
    host.update(removeAnnotation(host.project(), entry.id))
    refresh()
  }))
  body.append(status, tools)
  card.append(body)
  card.addEventListener('toggle', () => {
    const saved = host.project().annotations.find((item) => item.id === entry.id)
    if (saved && saved.expanded !== card.open) host.update(upsertAnnotation(host.project(), { ...saved, expanded: card.open }))
  })
  function save(): boolean {
    host.drafts.set(entry.id, draft)
    const candidate = { ...entry, data: draft.data, customFields: draft.customFields, source: 'manual', expanded: card.open, screenId: draft.screenId }
    if (!isNodeAnnotation(candidate)) { status.textContent = 'Invalid values. Draft retained; not saved.'; return false }
    host.update(upsertAnnotation(host.project(), candidate))
    status.textContent = candidate.screenId ? annotationDiagnostics(host.project(), candidate, candidate.screenId).map((issue) => issue.message).join(' ') : 'No screen owner selected.'
    return true
  }
  return card
}

function referenceChoices(project: AnnotationProject, kind: FieldKind | undefined, screenId: string | undefined): [string, string][] | undefined {
  const screen = project.screens.find((item) => item.id === screenId)
  if (kind === 'operation') return project.operations.map((operation) => [operation.id, `${operation.method} ${operation.path}`])
  if (kind === 'query') return (screen?.queries ?? []).map((query) => [query.id, query.name])
  if (kind === 'action') return (screen?.actions ?? []).map((action) => [action.id, action.name])
  if (kind === 'binding') return project.bindings.filter((binding) => binding.screenId === screenId).map((binding) => [binding.id, binding.nodeId])
  if (kind === 'bindings') return project.bindings.filter((binding) => binding.screenId === screenId && binding.role === 'input').map((binding) => [binding.id, binding.nodeId])
  if (kind === 'roles') return project.roles?.map((role) => [role.id, role.name]) ?? []
  if (kind === 'gate') return project.permissionGates?.filter((gate) => gate.screenId === screenId).map((gate) => [gate.id, `${gate.nodeId}: ${gate.behavior}`]) ?? []
  return undefined
}

export function rows(title: string, keys: string[], initial: Record<string, unknown>[], changed: (values: Record<string, unknown>[]) => void, numeric: string[] = []): HTMLElement {
  const block = document.createElement('div')
  block.className = 'annotation-entry-rows'
  const label = document.createElement('h4')
  label.textContent = title
  const values = structuredClone(initial)
  const list = document.createElement('div')
  const render = (): void => {
    list.replaceChildren()
    for (const [index, value] of values.entries()) {
      const row = document.createElement('div')
      row.className = 'annotation-entry-row'
      for (const key of keys) {
        const input = document.createElement('input')
        input.type = numeric.includes(key) ? 'number' : 'text'
        if (numeric.includes(key)) input.min = '1'
        input.value = String(value[key] ?? '')
        input.setAttribute('aria-label', `${title} ${key} ${index + 1}`)
        input.addEventListener('input', () => { value[key] = numeric.includes(key) ? input.value === '' ? NaN : Number(input.value) : input.value })
        input.addEventListener('change', () => changed(values))
        row.append(input)
      }
      row.append(command('Remove', () => { values.splice(index, 1); changed(values); render() }))
      list.append(row)
    }
  }
  block.append(label, list, command(`Add ${title.toLowerCase()}`, () => { values.push(Object.fromEntries(keys.map((key) => [key, numeric.includes(key) ? 1 : '']))); changed(values); render() }))
  render()
  return block
}

function choice(options: [string, string][], current: string): HTMLSelectElement {
  const select = document.createElement('select')
  const values: [string, string][] = [['', 'None'], ...options]
  if (current && !values.some(([value]) => value === current)) values.push([current, `Missing: ${current}`])
  for (const [value, label] of values) {
    const option = document.createElement('option')
    option.value = value; option.textContent = label
    select.append(option)
  }
  select.value = current
  return select
}

function labeled(title: string, input: HTMLElement): HTMLLabelElement {
  const label = document.createElement('label')
  label.className = 'spec-field'
  input.setAttribute('aria-label', title)
  const text = document.createElement('span')
  text.textContent = title
  label.append(text, input)
  return label
}

function command(title: string, action: () => void): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'; button.className = 'anno-button'; button.textContent = title
  button.addEventListener('click', action)
  return button
}