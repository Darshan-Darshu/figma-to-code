import type { DesignFile } from '../shared/design.js'
import type {
  ApiEndpoint,
  ApiField,
  AppSpec,
  ConditionJoin,
  ConditionOp,
  ExportNodeInput,
  ExportNodeResult,
  FieldType,
  FlowStep,
  HttpMethod,
  MapDirection,
  MapTarget,
  NodeAnnotation,
  SpecSaveResult,
  ValidationPreset
} from '../shared/spec.js'
import { renderInspect, renderStyleLibrary } from './dev-context.js'
import {
  annotationFor,
  annotationIsEmpty,
  annotationProblems,
  detachedAnnotations,
  emptyAnnotation,
  isScreenNode,
  nextApiId,
  removeApi,
  screenFrames,
  upsertAnnotation,
  upsertApi
} from './spec-model.js'

export interface AnnotationElements {
  apiList: HTMLElement
  detachedList: HTMLElement
  addApi: HTMLButtonElement
  designPane: HTMLElement
  stylesPane: HTMLElement
  styleList: HTMLElement
  inspectBlock: HTMLElement
  inspectBody: HTMLElement
  behaviorBlock: HTMLElement
  behaviorForm: HTMLFormElement
  apiPane: HTMLFormElement
}

export interface AnnotationHost {
  saveSpec(spec: AppSpec): Promise<SpecSaveResult>
  exportNode(input: ExportNodeInput): Promise<ExportNodeResult>
  setStatus(message: string): void
  knownIds(): Set<string>
  file(): DesignFile | null
  onChange(): void
}

const METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
const FIELD_TYPES: FieldType[] = ['string', 'number', 'boolean', 'object', 'array']
const PRESETS: ValidationPreset[] = ['required', 'email', 'url', 'pattern', 'min', 'max', 'minLength', 'maxLength']
const OPS: ConditionOp[] = ['eq', 'neq', 'gt', 'lt', 'gte', 'lte', 'empty', 'notEmpty', 'includes']

export interface Annotations {
  setSpec(spec: AppSpec): void
  focusNode(id: string | null): void
  annotatedIds(): Set<string>
}

export function mountAnnotations(elements: AnnotationElements, host: AnnotationHost): Annotations {
  let spec: AppSpec = { fileKey: '', apis: [], annotations: [] }
  let nodeId: string | null = null
  let apiId: string | null = null
  let mode: 'styles' | 'node' | 'api' = 'styles'
  let applying = false
  let ticket = 0

  elements.addApi.addEventListener('click', () => {
    const id = nextApiId(spec)
    spec = upsertApi(spec, { id, name: 'API', method: 'GET', url: '', requestFields: [], responseFields: [] })
    apiId = id
    mode = 'api'
    paint()
    void persistSpec()
  })
  elements.behaviorForm.addEventListener('submit', (event) => event.preventDefault())
  elements.apiPane.addEventListener('submit', (event) => event.preventDefault())
  elements.behaviorForm.addEventListener('input', () => {
    if (!applying) void commitNode()
  })
  elements.apiPane.addEventListener('input', () => {
    if (!applying) void commitApi()
  })
  elements.behaviorForm.addEventListener('click', onBehaviorClick)
  elements.behaviorForm.addEventListener('change', (event) => {
    const target = event.target
    if (!(target instanceof HTMLSelectElement) || target.name !== 'step-type') return
    const row = target.closest('.spec-step')
    if (row instanceof HTMLElement) row.dataset.step = target.value
  })
  elements.apiPane.addEventListener('click', onApiClick)

  return { setSpec, focusNode, annotatedIds }

  function setSpec(next: AppSpec): void {
    spec = next
    if (apiId && !spec.apis.some((api) => api.id === apiId)) apiId = null
    paint()
  }

  function focusNode(id: string | null): void {
    nodeId = id
    apiId = null
    mode = id ? 'node' : 'styles'
    paint()
  }

  function annotatedIds(): Set<string> {
    const known = host.knownIds()
    return new Set(spec.annotations.filter((item) => known.has(item.nodeId)).map((item) => item.nodeId))
  }

  function paint(): void {
    elements.designPane.hidden = mode !== 'node'
    elements.stylesPane.hidden = mode !== 'styles'
    elements.apiPane.hidden = mode !== 'api'
    elements.behaviorBlock.hidden = mode !== 'node'
    renderSidebar()
    if (mode === 'styles') renderStyleLibrary(elements.styleList, host.file()?.styles)
    if (mode === 'node') {
      renderInspect(elements.inspectBody, nodeId ? host.file()?.nodes[nodeId] ?? null : null)
      elements.inspectBlock.hidden = elements.inspectBody.childElementCount === 0
      fillBehavior()
    }
    if (mode === 'api') fillApi()
  }

  function renderSidebar(): void {
    elements.apiList.replaceChildren()
    for (const api of spec.apis) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'api-row'
      button.classList.toggle('is-selected', api.id === apiId)
      const method = document.createElement('span')
      method.className = 'api-method'
      method.dataset.method = api.method
      method.textContent = api.method
      const name = document.createElement('span')
      name.className = 'api-name'
      name.textContent = api.name || 'Untitled API'
      button.append(method, name)
      button.addEventListener('click', () => {
        apiId = api.id
        mode = 'api'
        paint()
      })
      elements.apiList.append(button)
    }
    elements.detachedList.replaceChildren()
    const detached = detachedAnnotations(spec, host.knownIds())
    if (detached.length === 0) return
    const label = document.createElement('p')
    label.className = 'detached-label'
    label.textContent = 'Detached'
    elements.detachedList.append(label)
    for (const item of detached) {
      const row = document.createElement('p')
      row.className = 'detached-row'
      row.textContent = item.nodeId
      elements.detachedList.append(row)
    }
  }

  function onBehaviorClick(event: Event): void {
    const target = event.target
    if (!(target instanceof HTMLElement) || applying) return
    if (target.dataset.action === 'add-condition') addConditionRow(conditionRows(), '', 'eq', '')
    if (target.dataset.action === 'add-step') addStep(stepRows(), { type: 'callApi' }, apiChoices(), frameChoices())
    if (target.dataset.action === 'remove-row') target.closest('.spec-row')?.remove()
    if (target.dataset.action) void commitNode()
  }

  function onApiClick(event: Event): void {
    const target = event.target
    if (!(target instanceof HTMLElement) || applying) return
    if (target.dataset.action === 'add-request') addFieldRow(requestBox(), { name: '', type: 'string' })
    if (target.dataset.action === 'add-response') addFieldRow(responseBox(), { name: '', type: 'string' })
    if (target.dataset.action === 'remove-row') target.closest('.spec-row')?.remove()
    if (target.dataset.action === 'delete-api' && apiId) {
      spec = removeApi(spec, apiId)
      apiId = null
      mode = nodeId ? 'node' : 'styles'
      paint()
      void persistSpec()
      return
    }
    if (target.dataset.action) void commitApi()
  }

  function fillBehavior(): void {
    if (!nodeId) return
    const annotation = annotationFor(spec, nodeId) ?? emptyAnnotation(nodeId)
    const file = host.file()
    applying = true
    const form = elements.behaviorForm
    form.replaceChildren()
    form.append(labeled('API', apiSelect(annotation.apiId)))
    form.append(mappingFields(annotation))
    form.append(validationFields(annotation))
    form.append(conditionFields(annotation))
    form.append(computedFields(annotation))
    form.append(flowFields(annotation, spec.apis, file ? screenFrames(file) : []))
    form.append(statusLine())
    applying = false
  }

  function fillApi(): void {
    const api = spec.apis.find((item) => item.id === apiId)
    if (!api) return
    applying = true
    const form = elements.apiPane
    form.replaceChildren()
    const heading = document.createElement('h2')
    heading.textContent = 'API'
    form.append(heading)
    form.append(labeled('Name', textControl(api.name, 'name')))
    form.append(labeled('Method', choice('method', METHODS, api.method)))
    form.append(labeled('URL', textControl(api.url, 'url')))
    form.append(fieldEditor('Request fields', 'request', api.requestFields))
    form.append(fieldEditor('Response fields', 'response', api.responseFields))
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'danger-button'
    remove.dataset.action = 'delete-api'
    remove.textContent = 'Delete API'
    form.append(remove, statusLine())
    applying = false
  }

  async function commitNode(): Promise<void> {
    if (!nodeId) return
    const annotation = readBehavior(nodeId)
    annotation.assetWarning = annotationFor(spec, nodeId)?.assetWarning ?? null
    const problem = annotationProblems(spec, annotation)
    setStatus(elements.behaviorForm, problem)
    if (problem) return
    const current = ++ticket
    const file = host.file()
    const node = file?.nodes[nodeId]
    if (file && !annotationIsEmpty(annotation) && !isScreenNode(file, nodeId) && (!node?.imageUrl || !node.svgUrl)) {
      const exported = await host.exportNode({ fileKey: spec.fileKey, nodeId })
      if (current !== ticket) return
      if (!exported.ok) host.setStatus(exported.message)
      else {
        annotation.assetWarning = exported.warning
        if (node && exported.png) node.imageUrl = exported.png
        if (node && exported.svg) node.svgUrl = exported.svg
        if (exported.warning) host.setStatus(exported.warning)
      }
    }
    if (current !== ticket) return
    spec = upsertAnnotation(spec, annotation)
    await persistSpec(current)
  }

  async function commitApi(): Promise<void> {
    if (!apiId) return
    const api = readApi(apiId)
    const unnamed = [...api.requestFields, ...api.responseFields].some((field) => !field.name)
    if (unnamed) {
      setStatus(elements.apiPane, 'Name every API field.')
      return
    }
    const current = ++ticket
    spec = upsertApi(spec, api)
    renderSidebar()
    await persistSpec(current)
  }

  async function persistSpec(current = ++ticket): Promise<void> {
    const saved = await host.saveSpec(spec)
    if (current !== ticket) return
    if (!saved.ok) {
      host.setStatus(saved.message)
      setStatus(mode === 'api' ? elements.apiPane : elements.behaviorForm, saved.message)
      return
    }
    host.onChange()
    renderSidebar()
  }

  function readBehavior(id: string): NodeAnnotation {
    const form = elements.behaviorForm
    const fieldPath = controlValue(form, 'field')
    return {
      nodeId: id,
      apiId: controlValue(form, 'api') || null,
      mapping: fieldPath
        ? {
            direction: (controlValue(form, 'direction') || 'response') as MapDirection,
            fieldPath,
            target: (controlValue(form, 'target') || 'text') as MapTarget
          }
        : null,
      validation: readValidation(form),
      condition: readCondition(form),
      computed: readComputed(form),
      flow: readSteps(form),
      expression: controlValue(form, 'expression') || null,
      assetWarning: null
    }
  }

  function readApi(id: string): ApiEndpoint {
    const form = elements.apiPane
    return {
      id,
      name: controlValue(form, 'name'),
      method: (controlValue(form, 'method') || 'GET') as HttpMethod,
      url: controlValue(form, 'url'),
      requestFields: readFields(requestBox()),
      responseFields: readFields(responseBox())
    }
  }

  function apiSelect(selected: string | null): HTMLSelectElement {
    const select = choice('api', ['', ...spec.apis.map((api) => api.id)], selected ?? '')
    const options = [...select.options]
    for (const option of options) {
      const api = spec.apis.find((item) => item.id === option.value)
      option.textContent = api ? api.name || 'Untitled API' : 'None'
    }
    return select
  }

  function conditionRows(): HTMLElement {
    return elements.behaviorForm.querySelector<HTMLElement>('[data-role="conditions"]')!
  }

  function stepRows(): HTMLElement {
    return elements.behaviorForm.querySelector<HTMLElement>('[data-role="steps"]')!
  }

  function requestBox(): HTMLElement {
    return elements.apiPane.querySelector<HTMLElement>('[data-role="request"]')!
  }

  function responseBox(): HTMLElement {
    return elements.apiPane.querySelector<HTMLElement>('[data-role="response"]')!
  }

  function apiChoices(): { id: string; name: string }[] {
    return spec.apis.map((api) => ({ id: api.id, name: api.name || 'Untitled API' }))
  }

  function frameChoices(): { id: string; name: string }[] {
    const file = host.file()
    return file ? screenFrames(file) : []
  }
}

function mappingFields(annotation: NodeAnnotation): HTMLElement {
  const block = section('Mapping')
  block.append(labeled('Direction', choice('direction', ['response', 'request'], annotation.mapping?.direction ?? 'response')))
  block.append(labeled('Field', textControl(annotation.mapping?.fieldPath ?? '', 'field')))
  block.append(labeled('Target', choice('target', ['text', 'value', 'image', 'items'], annotation.mapping?.target ?? 'text')))
  return block
}

const PRESET_LABELS: Record<ValidationPreset, string> = {
  required: 'Required',
  email: 'Email',
  url: 'URL',
  min: 'Min',
  max: 'Max',
  minLength: 'Min length',
  maxLength: 'Max length',
  pattern: 'Pattern'
}

function validationFields(annotation: NodeAnnotation): HTMLElement {
  const block = section('Validation')
  const grid = document.createElement('div')
  grid.className = 'preset-grid'
  for (const preset of PRESETS) {
    const label = document.createElement('label')
    label.className = 'check-row'
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.name = 'preset'
    input.value = preset
    input.checked = annotation.validation?.presets.includes(preset) ?? false
    const text = document.createElement('span')
    text.textContent = PRESET_LABELS[preset]
    label.append(input, text)
    grid.append(label)
  }
  block.append(grid)
  const limits = document.createElement('div')
  limits.className = 'prop-grid'
  limits.append(labeled('Min', textControl(annotation.validation?.min?.toString() ?? '', 'min')))
  limits.append(labeled('Max', textControl(annotation.validation?.max?.toString() ?? '', 'max')))
  block.append(limits)
  block.append(labeled('Pattern', textControl(annotation.validation?.pattern ?? '', 'pattern', '^[0-9]+$')))
  block.append(expressionBox('validation-expression', annotation.validation?.expression ?? null))
  return block
}

function conditionFields(annotation: NodeAnnotation): HTMLElement {
  const block = section('Condition')
  block.append(labeled('Join', choice('join', ['and', 'or'], annotation.condition?.join ?? 'and')))
  const rows = document.createElement('div')
  rows.dataset.role = 'conditions'
  block.append(rows)
  for (const row of annotation.condition?.rows ?? []) addConditionRow(rows, row.fieldPath, row.op, row.value)
  block.append(button('add-condition', 'Add condition'))
  block.append(expressionBox('condition-expression', annotation.condition?.expression ?? null))
  return block
}

function computedFields(annotation: NodeAnnotation): HTMLElement {
  const block = section('Computed')
  block.append(labeled('Preset', choice('computed', ['', 'concat', 'sum', 'count', 'expression'], annotation.computed?.preset ?? '', { '': 'None', concat: 'Concat', sum: 'Sum', count: 'Count', expression: 'Expression' })))
  block.append(expressionBox('computed-expression', annotation.computed?.expression ?? null))
  return block
}

function flowFields(
  annotation: NodeAnnotation,
  apis: { id: string; name: string }[],
  screens: { id: string; name: string }[]
): HTMLElement {
  const block = section('Flow')
  const rows = document.createElement('div')
  rows.dataset.role = 'steps'
  block.append(rows)
  for (const step of annotation.flow) addStep(rows, step, apis, screens)
  block.append(button('add-step', 'Add step'))
  block.append(expressionBox('expression', annotation.expression))
  return block
}

function fieldEditor(title: string, role: string, fields: ApiField[]): HTMLElement {
  const block = section(title)
  const rows = document.createElement('div')
  rows.dataset.role = role
  block.append(rows)
  for (const field of fields) addFieldRow(rows, field)
  block.append(button(role === 'request' ? 'add-request' : 'add-response', 'Add field'))
  return block
}

const OP_LABELS: Record<ConditionOp, string> = {
  eq: 'is',
  neq: 'is not',
  gt: 'greater than',
  lt: 'less than',
  gte: 'at least',
  lte: 'at most',
  empty: 'is empty',
  notEmpty: 'is not empty',
  includes: 'includes'
}

function addConditionRow(rows: HTMLElement, fieldPath: string, op: string, value: string): void {
  const row = document.createElement('div')
  row.className = 'spec-row spec-card'
  const pair = document.createElement('div')
  pair.className = 'spec-inline'
  pair.append(
    labeled('Operator', choice('condition-op', OPS, op, OP_LABELS)),
    labeled('Value', textControl(value, 'condition-value'))
  )
  row.append(labeled('Field', textControl(fieldPath, 'condition-field', 'api.field')), pair, button('remove-row', 'Remove'))
  rows.append(row)
}

function addStep(
  rows: HTMLElement,
  step: FlowStep,
  apis: { id: string; name: string }[],
  screens: { id: string; name: string }[]
): void {
  const row = document.createElement('div')
  row.className = 'spec-row spec-card spec-step'
  row.dataset.step = step.type
  const head = document.createElement('div')
  head.className = 'spec-inline'
  head.append(
    labeled('Step', choice('step-type', ['callApi', 'navigate', 'setValue'], step.type, { callApi: 'Call API', navigate: 'Navigate', setValue: 'Set value' })),
    button('remove-row', 'Remove')
  )
  row.append(
    head,
    fieldFor('callApi', 'API', namedChoice('step-api', 'Choose API', apis, step.apiId ?? '')),
    fieldFor('navigate', 'Screen', namedChoice('step-screen', 'Choose screen', screens, step.screenNodeId ?? '')),
    fieldFor('setValue', 'Field', textControl(step.fieldPath ?? '', 'step-field', 'api.field')),
    fieldFor('setValue', 'Value', textControl(step.value ?? '', 'step-value'))
  )
  rows.append(row)
}

function fieldFor(step: string, text: string, control: HTMLElement): HTMLLabelElement {
  const label = labeled(text, control)
  label.dataset.for = step
  return label
}

function addFieldRow(rows: HTMLElement, field: ApiField): void {
  const row = document.createElement('div')
  row.className = 'spec-row spec-inline'
  row.append(
    labeled('Name', textControl(field.name, 'field-name')),
    labeled('Type', choice('field-type', FIELD_TYPES, field.type, { string: 'String', number: 'Number', boolean: 'Boolean', object: 'Object', array: 'Array' })),
    button('remove-row', 'Remove')
  )
  rows.append(row)
}

function readValidation(form: HTMLFormElement): NodeAnnotation['validation'] {
  const presets = [...form.querySelectorAll<HTMLInputElement>('input[name="preset"]:checked')].map((input) => input.value as ValidationPreset)
  const expression = controlValue(form, 'validation-expression') || null
  const min = numberValue(form, 'min')
  const max = numberValue(form, 'max')
  const pattern = controlValue(form, 'pattern')
  if (presets.length === 0 && !expression) return null
  return { presets, ...(min !== null ? { min } : {}), ...(max !== null ? { max } : {}), ...(pattern ? { pattern } : {}), ...(expression ? { expression } : {}) }
}

function readCondition(form: HTMLFormElement): NodeAnnotation['condition'] {
  const rows = [...form.querySelectorAll<HTMLElement>('[data-role="conditions"] .spec-row')].flatMap((row) => {
    const fieldPath = namedValue(row, 'condition-field')
    if (!fieldPath) return []
    return [{ fieldPath, op: namedValue(row, 'condition-op') as ConditionOp, value: namedValue(row, 'condition-value') }]
  })
  const expression = controlValue(form, 'condition-expression') || null
  if (rows.length === 0 && !expression) return null
  const join = (controlValue(form, 'join') || 'and') as ConditionJoin
  return expression ? { rows, join, expression } : { rows, join }
}

function readComputed(form: HTMLFormElement): NodeAnnotation['computed'] {
  const preset = controlValue(form, 'computed')
  if (preset !== 'concat' && preset !== 'sum' && preset !== 'count' && preset !== 'expression') return null
  const expression = controlValue(form, 'computed-expression') || null
  return expression ? { preset, expression } : { preset }
}

function readSteps(form: HTMLFormElement): FlowStep[] {
  return [...form.querySelectorAll<HTMLElement>('[data-role="steps"] .spec-row')].map((row) => {
    const kind = namedValue(row, 'step-type')
    const step: FlowStep = { type: kind === 'navigate' || kind === 'setValue' ? kind : 'callApi' }
    const api = namedValue(row, 'step-api')
    const screen = namedValue(row, 'step-screen')
    const field = namedValue(row, 'step-field')
    const value = namedValue(row, 'step-value')
    if (api) step.apiId = api
    if (screen) step.screenNodeId = screen
    if (field) step.fieldPath = field
    if (value) step.value = value
    return step
  })
}

function readFields(rows: HTMLElement): ApiField[] {
  return [...rows.querySelectorAll<HTMLElement>('.spec-row')].flatMap((row) => {
    const name = namedValue(row, 'field-name')
    if (!name) return []
    const type = namedValue(row, 'field-type')
    const fieldType = FIELD_TYPES.find((item) => item === type) ?? 'string'
    return [{ name, type: fieldType }]
  })
}

function section(title: string): HTMLElement {
  const block = document.createElement('fieldset')
  block.className = 'spec-block'
  const legend = document.createElement('legend')
  legend.textContent = title
  block.append(legend)
  return block
}

function labeled(text: string, control: HTMLElement): HTMLLabelElement {
  const label = document.createElement('label')
  label.append(document.createTextNode(text), control)
  return label
}

function textControl(value: string, name: string, placeholder = ''): HTMLInputElement {
  const input = document.createElement('input')
  input.type = 'text'
  input.name = name
  input.value = value
  input.placeholder = placeholder
  input.autocomplete = 'off'
  return input
}

function choice(name: string, options: readonly string[], selected: string, labels?: Record<string, string>): HTMLSelectElement {
  const select = document.createElement('select')
  select.name = name
  for (const optionValue of options) {
    const option = document.createElement('option')
    option.value = optionValue
    option.textContent = labels?.[optionValue] ?? (optionValue || 'None')
    option.selected = optionValue === selected
    select.append(option)
  }
  return select
}

function namedChoice(name: string, blank: string, options: { id: string; name: string }[], selected: string): HTMLSelectElement {
  const select = document.createElement('select')
  select.name = name
  const empty = document.createElement('option')
  empty.value = ''
  empty.textContent = blank
  empty.selected = selected === ''
  select.append(empty)
  for (const optionValue of options) {
    if (!optionValue.id) continue
    const option = document.createElement('option')
    option.value = optionValue.id
    option.textContent = optionValue.name || blank
    option.selected = optionValue.id === selected
    select.append(option)
  }
  return select
}

function button(action: string, text: string): HTMLButtonElement {
  const control = document.createElement('button')
  control.type = 'button'
  control.dataset.action = action
  control.textContent = text
  return control
}

function expressionBox(name: string, value: string | null): HTMLDetailsElement {
  const details = document.createElement('details')
  details.className = 'spec-expression'
  if (value) details.open = true
  const summary = document.createElement('summary')
  summary.textContent = 'Custom expression'
  const area = document.createElement('textarea')
  area.name = name
  area.value = value ?? ''
  area.rows = 3
  details.append(summary, area)
  return details
}

function statusLine(): HTMLParagraphElement {
  const status = document.createElement('p')
  status.className = 'spec-status'
  status.dataset.role = 'status'
  return status
}

function controlValue(form: HTMLFormElement, name: string): string {
  const field = form.elements.namedItem(name)
  if (field instanceof RadioNodeList) return ''
  return field instanceof HTMLInputElement || field instanceof HTMLSelectElement || field instanceof HTMLTextAreaElement ? field.value.trim() : ''
}

function numberValue(form: HTMLFormElement, name: string): number | null {
  const text = controlValue(form, name)
  if (!text) return null
  const value = Number(text)
  return Number.isFinite(value) ? value : null
}

function namedValue(row: ParentNode, name: string): string {
  const field = row.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)
  return field?.value.trim() ?? ''
}

function setStatus(form: HTMLFormElement, message: string | null): void {
  const status = form.querySelector<HTMLElement>('[data-role="status"]')
  if (status) status.textContent = message ?? ''
}
