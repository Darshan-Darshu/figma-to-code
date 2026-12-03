import type { DesignNode } from '../design.js'
import type { AnnotationProject, ComponentContract, ComponentProp, Diagnostic, IrBinding, NodeBinding } from './types.js'

export function componentBinding(project: AnnotationProject, binding: NodeBinding, node?: DesignNode): IrBinding['component'] {
  const contract = project.components.find((item) => item.id === binding.componentId)
  if (!contract) return undefined
  const props: Record<string, unknown> = {}
  for (const prop of contract.props) {
    const observed = prop.figmaProperty ? node?.inspect?.component?.properties.find((property) => property.name === prop.figmaProperty) : undefined
    if (Object.hasOwn(binding.componentProps ?? {}, prop.name)) props[prop.name] = binding.componentProps![prop.name]
    else if (observed?.value !== undefined) props[prop.name] = observed.value
    else if (prop.defaultValue !== undefined) props[prop.name] = prop.defaultValue
  }
  return { contract, props, slots: binding.componentSlots ?? {} }
}

function propMatches(prop: ComponentProp, value: unknown): boolean {
  if (prop.type === 'string') return typeof value === 'string'
  if (prop.type === 'boolean') return typeof value === 'boolean'
  if (prop.type === 'number') return typeof value === 'number' && Number.isFinite(value)
  if (prop.type === 'string[]') return Array.isArray(value) && value.every((item) => typeof item === 'string')
  if (prop.type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value)
  return true
}

export function componentDiagnostics(project: AnnotationProject, binding: NodeBinding, node?: DesignNode, knownIds?: ReadonlySet<string>): Diagnostic[] {
  if (binding.role !== 'component') return []
  const resolved = componentBinding(project, binding, node)
  const issues: Diagnostic[] = []
  const add = (key: string, message: string): void => { issues.push({ id: `component-${binding.id}-${key}`, scope: 'binding', objectId: binding.id, severity: 'error', message, fix: 'Review the component contract and instance mapping.' }) }
  if (!resolved) { add('contract', 'Choose a confirmed component contract.'); return issues }
  const { contract, props } = resolved
  if (new Set(contract.props.map((prop) => prop.name)).size !== contract.props.length || contract.props.some((prop) => !prop.name.trim())) add('prop-names', 'Component prop names must be non-empty and unique.')
  for (const prop of contract.props) {
    if (prop.required && !prop.requiredSource) add(`provenance-${prop.name}`, `Required prop ${prop.name} needs confirmed requirement provenance.`)
    if (prop.required && !Object.hasOwn(props, prop.name)) add(`required-${prop.name}`, `Required prop ${prop.name} has no value, observed mapping or code default.`)
    if (Object.hasOwn(props, prop.name) && !propMatches(prop, props[prop.name])) add(`type-${prop.name}`, `Prop ${prop.name} does not match its confirmed ${prop.type} type.`)
  }
  if (Object.keys(binding.componentProps ?? {}).some((name) => !contract.props.some((prop) => prop.name === name))) add('unknown-prop', 'The instance maps a prop outside the component contract.')
  for (const slot of contract.slots ?? []) {
    const children = resolved.slots[slot.name] ?? []
    if (slot.required && children.length === 0) add(`slot-${slot.name}`, `Required slot ${slot.name} is empty.`)
    if (knownIds && children.some((id) => !knownIds.has(id))) add(`slot-node-${slot.name}`, `Slot ${slot.name} references a missing node.`)
  }
  if (Object.keys(resolved.slots).some((name) => !contract.slots?.some((slot) => slot.name === name))) add('unknown-slot', 'The instance maps an undeclared component slot.')
  return issues
}

export function componentContractDiagnostics(contract: ComponentContract): string[] {
  const errors: string[] = []
  if (!contract.name.trim()) errors.push('Component name is required.')
  if (contract.props.some((prop) => prop.required && !prop.requiredSource)) errors.push('Required props need confirmed provenance.')
  return errors
}