import { isRecord } from './schema.js'
import type { AnnotationProject, Diagnostic, PermissionGate, RoleDefinition } from './types.js'

export function permissionDiagnostics(project: AnnotationProject, gate: PermissionGate): Diagnostic[] {
  const issues: Diagnostic[] = []
  const add = (key: string, message: string): void => { issues.push({ id: `gate-${gate.id}-${key}`, scope: 'screen', objectId: gate.screenId, severity: 'error', message, fix: `Review permission gate ${gate.id}.` }) }
  const screen = project.screens.find((screen) => screen.id === gate.screenId)
  if (!screen) add('screen', 'Permission gate has no owning screen.')
  if (gate.scope === 'screen' && !screen?.frames.some((frame) => frame.nodeId === gate.nodeId && frame.role === 'default')) add('node', 'A screen gate must target its canonical page frame.')
  if (gate.requiredRoleIds.length === 0 || new Set(gate.requiredRoleIds).size !== gate.requiredRoleIds.length || gate.requiredRoleIds.some((id) => !project.roles?.some((role) => role.id === id && role.idmClaim.trim()))) add('roles', 'Permission gates require known roles with exact runtime claims.')
  const source = project.roleSource
  if (!source || !project.stores.some((store) => store.id === source.storeId && store.fields.some((field) => field.name === source.field && field.type === 'string[]'))) add('source', 'Choose a string[] store field as the authenticated runtime role source.')
  if (gate.behavior === 'redirect') {
    if (gate.scope !== 'screen' || !project.screens.some((screen) => screen.id === gate.redirectScreenId && screen.route?.startsWith('/'))) add('redirect', 'Redirect gates require a valid routed screen destination.')
    const visited = new Set([gate.screenId])
    let destination = gate.redirectScreenId
    while (destination) {
      if (visited.has(destination)) { add('cycle', 'Permission redirects contain a cycle.'); break }
      visited.add(destination)
      destination = project.permissionGates?.find((item) => item.screenId === destination && item.scope === 'screen' && item.behavior === 'redirect')?.redirectScreenId
    }
  }
  if (gate.behavior === 'fallback' && !project.components.some((component) => component.id === gate.fallbackComponentId)) add('fallback', 'Choose a component contract for the denied-access fallback.')
  if (project.permissionGates?.some((item) => item.id !== gate.id && item.nodeId === gate.nodeId)) add('duplicate', 'A node cannot have competing permission gates.')
  return issues
}

export function permissionDecision(project: AnnotationProject, gate: PermissionGate, claims: unknown): { allowed: boolean; behavior: PermissionGate['behavior'] | 'allow' } {
  const valid = permissionDiagnostics(project, gate).length === 0
  const actual = new Set(Array.isArray(claims) ? claims.filter((claim): claim is string => typeof claim === 'string') : [])
  const allowed = valid && gate.requiredRoleIds.some((id) => {
    const role = project.roles?.find((item) => item.id === id)
    return Boolean(role && actual.has(role.idmClaim))
  })
  return { allowed, behavior: allowed ? 'allow' : valid ? gate.behavior : 'hide' }
}

export function readPermissionConfig(value: Record<string, unknown>): { roles: RoleDefinition[]; gates: PermissionGate[]; roleSource?: AnnotationProject['roleSource']; errors: string[] } {
  const errors: string[] = []
  const roles: RoleDefinition[] = []
  const gates: PermissionGate[] = []
  if (value.roles !== undefined && !Array.isArray(value.roles)) errors.push('Roles must be an array.')
  for (const role of Array.isArray(value.roles) ? value.roles : []) {
    if (!isRecord(role) || !['id', 'name', 'description', 'idmClaim'].every((key) => typeof role[key] === 'string') || roles.some((item) => item.id === role.id)) errors.push('A role is invalid or duplicated.')
    else roles.push(role as unknown as RoleDefinition)
  }
  if (value.permissionGates !== undefined && !Array.isArray(value.permissionGates)) errors.push('Permission gates must be an array.')
  for (const gate of Array.isArray(value.permissionGates) ? value.permissionGates : []) {
    if (!isRecord(gate) || !['id', 'nodeId', 'screenId'].every((key) => typeof gate[key] === 'string') || !['screen', 'component'].includes(String(gate.scope)) || !['hide', 'disable', 'redirect', 'fallback'].includes(String(gate.behavior)) || !Array.isArray(gate.requiredRoleIds) || gate.requiredRoleIds.some((id) => typeof id !== 'string') || ['redirectScreenId', 'fallbackComponentId'].some((key) => gate[key] !== undefined && typeof gate[key] !== 'string') || gates.some((item) => item.id === gate.id)) errors.push('A permission gate is invalid or duplicated.')
    else gates.push(gate as unknown as PermissionGate)
  }
  let roleSource: AnnotationProject['roleSource']
  if (value.roleSource !== undefined) {
    if (!isRecord(value.roleSource) || typeof value.roleSource.storeId !== 'string' || typeof value.roleSource.field !== 'string') errors.push('The runtime role source is invalid.')
    else roleSource = { storeId: value.roleSource.storeId, field: value.roleSource.field }
  }
  return { roles, gates, roleSource, errors }
}