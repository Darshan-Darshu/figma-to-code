import { createId } from '../shared/annotation/project.js'
import { permissionDecision, permissionDiagnostics } from '../shared/annotation/permissions.js'
import type { AnnotationProject, PermissionGate, RoleDefinition } from '../shared/annotation/types.js'
import { rows } from './annotation-editor.js'

export function renderPermissionSettings(host: { project(): AnnotationProject; update(project: AnnotationProject): void; nodeId: string | null }): HTMLElement {
  const block = document.createElement('section')
  block.className = 'anno-section'
  block.dataset.permissionSettings = 'true'
  const heading = document.createElement('h3')
  heading.textContent = 'Settings'
  const content = document.createElement('div')
  const render = (): void => {
    content.replaceChildren()
    const project = host.project()
    const roles = section('Roles')
    for (const role of project.roles ?? []) {
      const body = document.createElement('div')
      body.className = 'annotation-entry-body'
      body.dataset.roleId = role.id
      const change = (key: keyof RoleDefinition, value: string): void => {
        host.update({ ...host.project(), roles: host.project().roles?.map((item) => item.id === role.id ? { ...item, [key]: value } : item) })
      }
      body.append(input('Role name', role.name, (value) => change('name', value)), input('Exact runtime claim', role.idmClaim, (value) => change('idmClaim', value)), input('Role description', role.description, (value) => change('description', value)))
      const status = statusLine()
      body.append(status, command('Delete role', () => {
        const project = host.project()
        if (project.permissionGates?.some((gate) => gate.requiredRoleIds.includes(role.id)) || project.annotations.some((entry) => entry.category === 'Permission' && entry.data.requiredRoles.includes(role.id))) { status.textContent = 'This role is referenced. Remove its references first.'; return }
        host.update({ ...project, roles: project.roles?.filter((item) => item.id !== role.id) }); render()
      }))
      roles.append(body)
    }
    roles.append(command('Add role', () => { host.update({ ...host.project(), roles: [...host.project().roles ?? [], { id: createId('role'), name: 'New role', description: '', idmClaim: '' }] }); render() }))
    content.append(roles)
    const stores = section('Stores')
    for (const store of project.stores) {
      const body = document.createElement('div')
      body.className = 'annotation-entry-body'
      body.append(input('Store name', store.name, (name) => host.update({ ...host.project(), stores: host.project().stores.map((item) => item.id === store.id ? { ...item, name } : item) })))
      body.append(rows('Store fields', ['name', 'type'], store.fields as unknown as Record<string, unknown>[], (fields) => host.update({ ...host.project(), stores: host.project().stores.map((item) => item.id === store.id ? { ...item, fields: fields as unknown as typeof store.fields } : item) })))
      stores.append(body)
    }
    stores.append(command('Add store', () => { host.update({ ...host.project(), stores: [...host.project().stores, { id: createId('store'), name: 'New store', fields: [] }] }); render() }))
    content.append(stores)
    const source = section('Authenticated role source')
    const storeOptions: [string, string][] = project.stores.map((store) => [store.id, store.name])
    source.append(pick('Role store', storeOptions, project.roleSource?.storeId ?? '', (storeId) => {
      host.update({ ...host.project(), roleSource: storeId ? { storeId, field: '' } : undefined }); render()
    }))
    const fieldOptions: [string, string][] = project.stores.find((store) => store.id === project.roleSource?.storeId)?.fields.filter((field) => field.type === 'string[]').map((field) => [field.name, field.name]) ?? []
    source.append(pick('Role field', fieldOptions, project.roleSource?.field ?? '', (field) => { if (host.project().roleSource) host.update({ ...host.project(), roleSource: { ...host.project().roleSource!, field } }); render() }))
    content.append(source)
    const gates = section('Permission gates')
    for (const saved of project.permissionGates ?? []) {
      const body = document.createElement('div')
      body.className = 'annotation-entry-body'
      body.dataset.gateId = saved.id
      const gate = () => host.project().permissionGates!.find((item) => item.id === saved.id)!
      const write = (changes: Partial<PermissionGate>, redraw = false): void => {
        host.update({ ...host.project(), permissionGates: host.project().permissionGates?.map((item) => item.id === saved.id ? { ...item, ...changes } : item) })
        if (redraw) render()
      }
      body.append(input('Target node ID', saved.nodeId, (nodeId) => write({ nodeId })))
      body.append(pick('Owning screen', project.screens.map((screen) => [screen.id, screen.name]), saved.screenId, (screenId) => write({ screenId }, true)))
      body.append(pick('Gate scope', [['screen', 'Screen'], ['component', 'Component']], saved.scope, (scope) => write({ scope: scope as PermissionGate['scope'] }, true)))
      body.append(pick('Denied behavior', ['hide', 'disable', 'redirect', 'fallback'].map((value) => [value, value]), saved.behavior, (behavior) => write({ behavior: behavior as PermissionGate['behavior'] }, true)))
      const roleSelect = select(project.roles?.map((role) => [role.id, role.name]) ?? [], '')
      roleSelect.multiple = true
      for (const option of roleSelect.options) option.selected = saved.requiredRoleIds.includes(option.value)
      roleSelect.addEventListener('change', () => { write({ requiredRoleIds: [...roleSelect.selectedOptions].map((option) => option.value).filter(Boolean) }); render() })
      body.append(label('Required roles', roleSelect))
      if (saved.behavior === 'redirect') body.append(pick('Denied destination', project.screens.map((screen) => [screen.id, screen.name]), saved.redirectScreenId ?? '', (redirectScreenId) => write({ redirectScreenId }, true)))
      if (saved.behavior === 'fallback') body.append(pick('Fallback component', project.components.map((component) => [component.id, component.name]), saved.fallbackComponentId ?? '', (fallbackComponentId) => write({ fallbackComponentId }, true)))
      const status = statusLine()
      status.textContent = permissionDiagnostics(project, gate()).map((issue) => issue.message).join(' ')
      body.append(status, command('Delete gate', () => {
        if (host.project().annotations.some((entry) => entry.category === 'Permission' && entry.data.gateId === saved.id)) { status.textContent = 'This gate is referenced. Remove its annotation references first.'; return }
        host.update({ ...host.project(), permissionGates: host.project().permissionGates?.filter((item) => item.id !== saved.id) }); render()
      }))
      gates.append(body)
    }
    gates.append(command('Add gate', () => {
      const project = host.project()
      const screen = project.screens.find((screen) => screen.frames.some((frame) => frame.nodeId === host.nodeId)) ?? project.screens[0]
      const canonical = screen?.frames.find((frame) => frame.role === 'default')?.nodeId ?? ''
      const nodeId = host.nodeId ?? canonical
      const gate: PermissionGate = { id: createId('gate'), nodeId, screenId: screen?.id ?? '', scope: canonical === nodeId ? 'screen' : 'component', requiredRoleIds: [], behavior: 'hide' }
      host.update({ ...project, permissionGates: [...project.permissionGates ?? [], gate] }); render()
    }))
    content.append(gates)
    const matrix = section('Permission matrix')
    const scroll = document.createElement('div')
    scroll.className = 'permission-matrix'
    const table = document.createElement('table')
    const header = document.createElement('tr')
    for (const name of ['Node', ...project.roles?.map((role) => role.name) ?? []]) { const cell = document.createElement('th'); cell.textContent = name; header.append(cell) }
    table.append(header)
    for (const gate of project.permissionGates ?? []) {
      const row = document.createElement('tr')
      const node = document.createElement('th')
      node.textContent = gate.nodeId
      row.append(node)
      for (const role of project.roles ?? []) { const cell = document.createElement('td'); cell.textContent = permissionDecision(project, gate, [role.idmClaim]).behavior; row.append(cell) }
      table.append(row)
    }
    scroll.append(table); matrix.append(scroll); content.append(matrix)
  }
  block.append(heading, content)
  block.addEventListener('click', (event) => event.stopPropagation())
  block.addEventListener('change', (event) => event.stopPropagation())
  render()
  return block
}

function select(values: [string, string][], current: string): HTMLSelectElement {
  const input = document.createElement('select')
  const options: [string, string][] = [['', 'None'], ...values]
  if (current && !options.some(([value]) => value === current)) options.push([current, `Missing: ${current}`])
  for (const [value, text] of options) { const option = document.createElement('option'); option.value = value; option.textContent = text; input.append(option) }
  input.value = current
  return input
}

function pick(title: string, values: [string, string][], current: string, change: (value: string) => void): HTMLElement {
  const control = select(values, current)
  control.addEventListener('change', () => change(control.value))
  return label(title, control)
}

function input(title: string, value: string, change: (value: string) => void): HTMLElement {
  const control = document.createElement('input')
  control.value = value
  control.addEventListener('change', () => change(control.value))
  return label(title, control)
}

function label(title: string, control: HTMLElement): HTMLElement {
  const label = document.createElement('label')
  label.className = 'spec-field'
  control.setAttribute('aria-label', title)
  const text = document.createElement('span')
  text.textContent = title
  label.append(text, control)
  return label
}

function section(title: string): HTMLElement {
  const section = document.createElement('section')
  section.className = 'annotation-entry-body settings-section'
  const heading = document.createElement('h4')
  heading.textContent = title
  section.append(heading)
  return section
}

function statusLine(): HTMLElement { const status = document.createElement('p'); status.className = 'annotation-entry-status'; status.setAttribute('role', 'status'); return status }

function command(title: string, action: () => void): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'; button.className = 'anno-button'; button.textContent = title
  button.addEventListener('click', action)
  return button
}