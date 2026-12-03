import type { AnnotationProject, NodeAnnotation, PlanRecord } from './types.js'

export interface AnnotationVersionEntry {
  id: string
  number: number
  name: string
  createdAt: string
  parentIds: string[]
}

export type MergePick = 'left' | 'right'

export type MergeConflict =
  | { key: string; kind: 'record'; collection: string; id: string; left: unknown; right: unknown }
  | { key: string; kind: 'annotations'; nodeId: string; category: string; left: NodeAnnotation[]; right: NodeAnnotation[] }
  | { key: string; kind: 'plan'; left: PlanRecord; right: PlanRecord }
  | { key: string; kind: 'roleSource'; left: AnnotationProject['roleSource']; right: AnnotationProject['roleSource'] }

const RECORD_KEYS = ['sources', 'authProfiles', 'operations', 'tags', 'rules', 'documents', 'stores', 'screens', 'bindings', 'components', 'roles', 'permissionGates'] as const

type RecordKey = typeof RECORD_KEYS[number]

export function nextVersionNumber(entries: readonly AnnotationVersionEntry[]): number {
  return entries.reduce((highest, entry) => Math.max(highest, entry.number), 0) + 1
}

export function versionName(number: number): string {
  return `Version ${number}`
}

export function annotationMergeConflicts(left: AnnotationProject, right: AnnotationProject): MergeConflict[] | { error: string } {
  if (left.fileKey !== right.fileKey) return { error: 'Choose two versions from the same Figma file.' }
  const conflicts: MergeConflict[] = []
  for (const key of RECORD_KEYS) recordConflicts(key, records(left, key), records(right, key), conflicts)
  annotationConflicts(left.annotations, right.annotations, conflicts)
  if (stable(left.plan) !== stable(right.plan)) conflicts.push({ key: 'plan', kind: 'plan', left: left.plan, right: right.plan })
  if (stable(left.roleSource ?? null) !== stable(right.roleSource ?? null)) conflicts.push({ key: 'roleSource', kind: 'roleSource', left: left.roleSource, right: right.roleSource })
  return conflicts
}

export function applyAnnotationMerge(left: AnnotationProject, right: AnnotationProject, picks: Readonly<Record<string, MergePick>>, lower: MergePick): { project: AnnotationProject } | { error: string } {
  const found = annotationMergeConflicts(left, right)
  if ('error' in found) return found
  for (const conflict of found) {
    if (!picks[conflict.key]) return { error: 'Choose a winner for every conflict.' }
  }
  const project: AnnotationProject = {
    ...left,
    revision: 0,
    migrationWarnings: [...new Set([...left.migrationWarnings, ...right.migrationWarnings])]
  }
  for (const key of RECORD_KEYS) {
    const merged = mergeRecords(key, records(left, key), records(right, key), picks)
    assignRecords(project, key, merged)
  }
  project.annotations = mergeAnnotations(left.annotations, right.annotations, picks, lower)
  project.plan = picks.plan === 'right' ? right.plan : left.plan
  project.roleSource = picks.roleSource === 'right' ? right.roleSource : left.roleSource
  return { project }
}

function recordConflicts(collection: RecordKey, left: { id: string }[], right: { id: string }[], conflicts: MergeConflict[]): void {
  const rightById = new Map(right.map((item) => [item.id, item]))
  for (const item of left) {
    const other = rightById.get(item.id)
    if (!other || stable(item) === stable(other)) continue
    conflicts.push({ key: `record:${collection}:${item.id}`, kind: 'record', collection, id: item.id, left: item, right: other })
  }
}

function mergeRecords<T extends { id: string }>(collection: RecordKey, left: T[], right: T[], picks: Readonly<Record<string, MergePick>>): T[] {
  const rightById = new Map(right.map((item) => [item.id, item]))
  const seen = new Set<string>()
  const merged: T[] = []
  for (const item of left) {
    seen.add(item.id)
    const other = rightById.get(item.id)
    if (!other || stable(item) === stable(other) || picks[`record:${collection}:${item.id}`] !== 'right') merged.push(item)
    else merged.push(other)
  }
  for (const item of right) {
    if (!seen.has(item.id)) merged.push(item)
  }
  return merged
}

function annotationConflicts(left: NodeAnnotation[], right: NodeAnnotation[], conflicts: MergeConflict[]): void {
  const rightGroups = groupAnnotations(right)
  for (const [key, group] of groupAnnotations(left)) {
    const other = rightGroups.get(key)
    if (!other || annotationBody(group) === annotationBody(other)) continue
    const [nodeId, category] = key.split('\0')
    conflicts.push({ key: `annotations:${encodeURIComponent(nodeId!)}:${category}`, kind: 'annotations', nodeId: nodeId!, category: category!, left: group, right: other })
  }
}

function mergeAnnotations(left: NodeAnnotation[], right: NodeAnnotation[], picks: Readonly<Record<string, MergePick>>, lower: MergePick): NodeAnnotation[] {
  const rightGroups = groupAnnotations(right)
  const seen = new Set<string>()
  const merged: NodeAnnotation[] = []
  for (const [key, group] of groupAnnotations(left)) {
    seen.add(key)
    const other = rightGroups.get(key)
    const [nodeId, category] = key.split('\0')
    const pickKey = `annotations:${encodeURIComponent(nodeId!)}:${category}`
    if (!other) merged.push(...group)
    else if (annotationBody(group) === annotationBody(other)) merged.push(...(lower === 'right' ? other : group))
    else merged.push(...(picks[pickKey] === 'right' ? other : group))
  }
  for (const [key, group] of rightGroups) {
    if (!seen.has(key)) merged.push(...group)
  }
  return merged
}

function groupAnnotations(items: NodeAnnotation[]): Map<string, NodeAnnotation[]> {
  const groups = new Map<string, NodeAnnotation[]>()
  for (const item of items) {
    const key = `${item.nodeId}\0${item.category}`
    groups.set(key, [...(groups.get(key) ?? []), item])
  }
  return groups
}

function annotationBody(items: NodeAnnotation[]): string {
  return stable(items.map((item) => ({ data: item.data, customFields: item.customFields })).sort((left, right) => stable(left).localeCompare(stable(right))))
}

function records(project: AnnotationProject, key: RecordKey): { id: string }[] {
  const value = project[key]
  return Array.isArray(value) ? value : []
}

function assignRecords(project: AnnotationProject, key: RecordKey, value: { id: string }[]): void {
  if (key === 'roles' || key === 'permissionGates') {
    project[key] = value as never
    return
  }
  project[key] = value as never
}

function stable(value: unknown): string {
  return JSON.stringify(canonical(value))
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => [key, canonical(child)]))
  return value
}
