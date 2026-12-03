import { componentBinding, componentDiagnostics } from '../shared/annotation/components.js'
import { createId, upsertBinding } from '../shared/annotation/project.js'
import type { AnnotationProject, ComponentContract, ComponentProp, NodeBinding } from '../shared/annotation/types.js'
import type { DesignFile } from '../shared/design.js'
import { rows } from './annotation-editor.js'

export function renderComponentEditor(host: { project(): AnnotationProject; file(): DesignFile | null; nodeId: string | null; update(project: AnnotationProject): void }): HTMLElement {
  const block = document.createElement('section')
  block.className = 'anno-section'
  block.dataset.componentEditor = 'true'
  const render = (): void => {
    const openIds = new Set([...block.querySelectorAll<HTMLDetailsElement>('details[open]')].map((item) => item.dataset.componentId))
    block.replaceChildren()
    const project = host.project()
    const node = host.nodeId ? host.file()?.nodes[host.nodeId] : undefined
    const heading = document.createElement('h3'); heading.textContent = 'Components'; block.append(heading)
    if (node) {
      const identity = document.createElement('p')
      identity.textContent = `${node.name} | ${node.inspect?.component?.key ?? 'Unpublished or unavailable identity'}`
      block.append(identity)
      const binding = project.bindings.find((item) => item.nodeId === node.id)
      const owner = binding?.screenId ?? ownerScreen(project, host.file(), node.id)
      block.append(pick('Instance contract', project.components.map((item) => [item.id, item.name]), binding?.componentId ?? '', (componentId) => {
        if (!owner) { status('Assign the selected node to a screen first.'); return }
        if (!componentId) { status('Choose a contract or clear the component binding from Layer.'); return }
        const next: NodeBinding = binding ? { ...binding, role: 'component', componentId, componentProps: {}, componentSlots: {} } : { id: createId('binding'), nodeId: node.id, screenId: owner, role: 'component', componentId, selectedRuleIds: [], ruleOverrides: [] }
        host.update(upsertBinding(host.project(), next)); render()
      }))
      const resolved = binding ? componentBinding(project, binding, node) : undefined
      if (binding && resolved) {
        const write = (changes: Partial<NodeBinding>): void => { const current = host.project().bindings.find((item) => item.id === binding.id)!; host.update(upsertBinding(host.project(), { ...current, ...changes })) }
        for (const prop of resolved.contract.props) {
          block.append(json(`Instance ${prop.name}`, binding.componentProps?.[prop.name], (value, present) => {
            const props = { ...host.project().bindings.find((item) => item.id === binding.id)?.componentProps }
            if (present) props[prop.name] = value; else delete props[prop.name]
            write({ componentProps: props })
          }, status))
        }
        for (const slot of resolved.contract.slots ?? []) block.append(text(`Slot ${slot.name} node IDs`, (binding.componentSlots?.[slot.name] ?? []).join(', '), (value) => write({ componentSlots: { ...host.project().bindings.find((item) => item.id === binding.id)?.componentSlots, [slot.name]: value.split(',').map((id) => id.trim()).filter(Boolean) } })))
        const diagnostics = document.createElement('p'); diagnostics.className = 'annotation-entry-status'; diagnostics.textContent = componentDiagnostics(project, binding, node, new Set(Object.keys(host.file()?.nodes ?? {}))).map((issue) => issue.message).join(' '); block.append(diagnostics)
      }
    }
    for (const saved of project.components) {
      const body = document.createElement('details'); body.className = 'annotation-entry'; body.dataset.componentId = saved.id
      body.open = openIds.has(saved.id)
      const summary = document.createElement('summary'); summary.textContent = saved.name; body.append(summary)
      const fields = document.createElement('div'); fields.className = 'annotation-entry-body'; body.append(fields)
      const current = (): ComponentContract => host.project().components.find((item) => item.id === saved.id)!
      const write = (changes: Partial<ComponentContract>): void => host.update({ ...host.project(), components: host.project().components.map((item) => item.id === saved.id ? { ...item, ...changes } : item) })
      fields.append(text('Component name', saved.name, (name) => { write({ name }); summary.textContent = name }), text('Code component name', saved.codeName ?? '', (codeName) => write({ codeName })), text('Published library key', saved.libraryKey ?? '', (libraryKey) => write({ libraryKey })), text('Figma component name', saved.figmaName ?? '', (figmaName) => write({ figmaName })))
      for (const [index, prop] of saved.props.entries()) {
        const row = document.createElement('div'); row.className = 'annotation-entry-body'
        const change = (changes: Partial<ComponentProp>): void => write({ props: current().props.map((item, position) => position === index ? { ...item, ...changes } : item) })
        row.append(text('Prop name', prop.name, (name) => change({ name })), pick('Prop type', ['string', 'boolean', 'number', 'string[]', 'object', 'unknown'].map((type) => [type, type]), prop.type, (type) => change({ type })))
        const required = document.createElement('input'); required.type = 'checkbox'; required.checked = prop.required === true; required.addEventListener('change', () => change({ required: required.checked, requiredSource: 'manual' })); row.append(label('Required prop', required))
        row.append(pick('Required provenance', [['manual', 'Manual confirmation'], ['catalog', 'Approved catalog'], ['code', 'Code contract']], prop.requiredSource ?? '', (source) => change({ requiredSource: source as ComponentProp['requiredSource'] })))
        row.append(pick('Observed Figma property', node?.inspect?.component?.properties.map((property) => [property.name, `${property.name} (${property.type ?? 'unknown'})`]) ?? [], prop.figmaProperty ?? '', (figmaProperty) => change({ figmaProperty })))
        row.append(json('Code default JSON', prop.defaultValue, (value, present) => {
          const props = current().props.map((item, position) => {
            if (position !== index) return item
            const next = { ...item }; if (present) next.defaultValue = value; else delete next.defaultValue; return next
          }); write({ props })
        }, status))
        row.append(command('Delete prop', () => { write({ props: current().props.filter((_, position) => position !== index) }); render() }))
        fields.append(row)
      }
      fields.append(command('Add prop', () => { write({ props: [...current().props, { name: `prop${current().props.length + 1}`, type: 'string' }] }); render() }))
      fields.append(rows('Component events', ['name'], saved.events, (events) => write({ events: events as { name: string }[] })))
      for (const [index, slot] of (saved.slots ?? []).entries()) {
        const row = document.createElement('div'); row.className = 'annotation-entry-body'
        row.append(text('Slot name', slot.name, (name) => write({ slots: current().slots?.map((item, position) => position === index ? { ...item, name } : item) })))
        const required = document.createElement('input'); required.type = 'checkbox'; required.checked = slot.required; required.addEventListener('change', () => write({ slots: current().slots?.map((item, position) => position === index ? { ...item, required: required.checked } : item) })); row.append(label('Required slot', required))
        row.append(command('Delete slot', () => { write({ slots: current().slots?.filter((_, position) => position !== index) }); render() })); fields.append(row)
      }
      fields.append(command('Add slot', () => { write({ slots: [...current().slots ?? [], { name: `slot${(current().slots?.length ?? 0) + 1}`, required: false }] }); render() }))
      fields.append(command('Delete component', () => {
        if (host.project().bindings.some((binding) => binding.componentId === saved.id) || host.project().permissionGates?.some((gate) => gate.fallbackComponentId === saved.id)) { status('This component is referenced. Remove its references first.'); return }
        host.update({ ...host.project(), components: host.project().components.filter((item) => item.id !== saved.id) }); render()
      }))
      block.append(body)
    }
    block.append(command('Add component', () => { host.update({ ...host.project(), components: [...host.project().components, { id: createId('component'), name: 'New component', props: [], events: [] }] }); render(); const last = block.querySelectorAll<HTMLDetailsElement>('details'); if (last.length) last[last.length - 1]!.open = true }))
    const message = document.createElement('p'); message.dataset.componentStatus = 'true'; message.className = 'annotation-entry-status'; message.setAttribute('role', 'status'); block.append(message)
  }
  const status = (message: string): void => { const target = block.querySelector<HTMLElement>('[data-component-status]'); if (target) target.textContent = message }
  block.addEventListener('change', (event) => event.stopPropagation()); block.addEventListener('click', (event) => event.stopPropagation())
  render(); return block
}

function ownerScreen(project: AnnotationProject, file: DesignFile | null, id: string): string | undefined {
  const seen = new Set<string>(); let cursor: string | null | undefined = id
  while (cursor && !seen.has(cursor)) { seen.add(cursor); const owner = project.screens.find((screen) => screen.frames.some((frame) => frame.nodeId === cursor)); if (owner) return owner.id; cursor = file?.nodes[cursor]?.parentId }
  return undefined
}

function label(title: string, input: HTMLElement): HTMLElement { const field = document.createElement('label'); field.className = 'spec-field'; const text = document.createElement('span'); text.textContent = title; input.setAttribute('aria-label', title); field.append(text, input); return field }
function text(title: string, value: string, change: (value: string) => void): HTMLElement { const input = document.createElement('input'); input.value = value; input.addEventListener('change', () => change(input.value)); return label(title, input) }
function pick(title: string, values: [string, string][], value: string, change: (value: string) => void): HTMLElement {
  const input = document.createElement('select'); const options: [string, string][] = [['', 'None'], ...values]; if (value && !options.some(([id]) => id === value)) options.push([value, `Missing: ${value}`])
  for (const [id, name] of options) { const option = document.createElement('option'); option.value = id; option.textContent = name; input.append(option) } input.value = value; input.addEventListener('change', () => change(input.value)); return label(title, input)
}
function json(title: string, value: unknown, change: (value: unknown, present: boolean) => void, status: (message: string) => void): HTMLElement {
  return text(title, value === undefined ? '' : JSON.stringify(value), (raw) => { try { const present = raw.trim().length > 0; change(present ? JSON.parse(raw) : undefined, present); status('') } catch { status('Invalid JSON. Draft retained; no value was saved.') } })
}
function command(title: string, action: () => void): HTMLButtonElement { const button = document.createElement('button'); button.type = 'button'; button.className = 'anno-button'; button.textContent = title; button.addEventListener('click', action); return button }