import { createHash } from 'node:crypto'
import type { NodeAnnotation } from '../annotation/types.js'
import type { GenerationTask, SpecScreen, TaskGraph } from './types.js'

export interface SourceFile {
  path: string
  text: string | null
}

export interface DeltaItem {
  screenId: string
  kind: 'action' | 'query' | 'annotation' | 'binding' | 'permission'
  id: string
  label: string
  status: 'present' | 'missing' | 'unreadable'
  file?: string
}

export interface ScreenComparison {
  items: DeltaItem[]
  matched: Record<string, string[]>
}

interface Behavior extends Omit<DeltaItem, 'status' | 'file'> {
  markers: string[]
}

export function screenSourceHash(files: readonly SourceFile[]): string {
  const body = files.map((file) => `${file.path}\n${file.text ?? 'unreadable'}`).sort().join('\n---\n')
  return createHash('sha256').update(body).digest('hex')
}

export function compareScreenSources(screens: readonly SpecScreen[], files: readonly SourceFile[]): ScreenComparison {
  const items: DeltaItem[] = []
  const matched: Record<string, string[]> = {}
  for (const screen of screens) {
    const attributeHits = files.filter((file) => attributeMatch(searchable(file), screen))
    const hits = attributeHits.length > 0 ? attributeHits : files.filter((file) => routeMatch(searchable(file), screen))
    matched[screen.id] = hits.map((file) => file.path)
    if (hits.length === 0) continue
    const behaviors = behaviorsFor(screen)
    if (hits.some((file) => file.text === null)) {
      const file = hits.find((item) => item.text === null)?.path
      items.push(...behaviors.map((item) => ({ screenId: item.screenId, kind: item.kind, id: item.id, label: item.label, status: 'unreadable' as const, file })))
      continue
    }
    for (const behavior of behaviors) {
      const found = hits.find((file) => behavior.markers.some((marker) => file.text?.includes(marker)))
      items.push({ screenId: behavior.screenId, kind: behavior.kind, id: behavior.id, label: behavior.label, status: found ? 'present' : 'missing', file: found?.path })
    }
  }
  return { items, matched }
}

export function applyScreenDelta(graph: TaskGraph, screens: readonly SpecScreen[], comparison: ScreenComparison): { graph: TaskGraph; omitted: string[]; planned: string[] } {
  const omitted: string[] = []
  const planned: string[] = []
  const drop = new Set<string>()
  const notes = new Map<string, string[]>()
  for (const screen of screens) {
    const paths = comparison.matched[screen.id] ?? []
    const items = comparison.items.filter((item) => item.screenId === screen.id)
    if (paths.length === 0) {
      planned.push(`${screen.name}: create the screen`)
      continue
    }
    if (items.some((item) => item.status === 'unreadable')) {
      notes.set(screen.id, ['A matched file could not be read. Treat this screen as not implemented.'])
      planned.push(`${screen.name}: the matched file could not be read`)
      continue
    }
    const missing = items.filter((item) => item.status === 'missing')
    for (const item of items.filter((entry) => entry.status === 'present')) omitted.push(`${screen.name}: ${item.kind} ${item.label} is already in ${item.file}`)
    if (missing.length === 0) {
      drop.add(screen.id)
      if (items.length === 0) omitted.push(`${screen.name}: the screen is already implemented`)
      continue
    }
    notes.set(screen.id, missing.map((item) => `Add ${item.kind} ${item.label}`))
    planned.push(...missing.map((item) => `${screen.name}: add ${item.kind} ${item.label}`))
  }
  const tasks = graph.tasks.flatMap((task) => retarget(task, drop, notes, comparison.matched))
  return { graph: { ...graph, tasks }, omitted, planned }
}

function retarget(task: GenerationTask, drop: ReadonlySet<string>, notes: ReadonlyMap<string, string[]>, matched: Record<string, string[]>): GenerationTask[] {
  if (task.screenId && drop.has(task.screenId)) return []
  const extra = task.screenId ? notes.get(task.screenId) : undefined
  if (!extra || !task.screenId) return [task]
  const files = matched[task.screenId] ?? []
  return [{
    ...task,
    title: `Add missing behavior: ${task.title}`,
    files: files.length > 0 ? files : task.files,
    acceptanceCriteria: [...task.acceptanceCriteria, ...extra]
  }]
}

function searchable(file: SourceFile): string {
  return file.text ?? file.path
}

function attributeMatch(text: string, screen: SpecScreen): boolean {
  return text.includes(`data-screen="${screen.id}"`) || text.includes(`data-screen='${screen.id}'`)
}

function routeMatch(text: string, screen: SpecScreen): boolean {
  if (!screen.route) return false
  return text.includes(`"${screen.route}"`) || text.includes(`'${screen.route}'`)
}

function behaviorsFor(screen: SpecScreen): Behavior[] {
  return [
    ...screen.actions.map((action) => behavior(screen.id, 'action', action.id, action.name, [action.id, action.name])),
    ...screen.queries.map((query) => behavior(screen.id, 'query', query.operationId, query.name, [query.operationId, query.name, query.path])),
    ...(screen.annotations ?? []).map((annotation) => behavior(screen.id, 'annotation', annotation.id, annotationLabel(annotation), annotationMarkers(annotation))),
    ...(screen.bindings ?? []).map((entry) => behavior(screen.id, 'binding', entry.binding.id, entry.binding.path || entry.binding.role, [entry.binding.id, entry.binding.path ?? ''])),
    ...(screen.permissions?.gates ?? []).map((gate) => behavior(screen.id, 'permission', gate.id, gate.id, [gate.id]))
  ]
}

function behavior(screenId: string, kind: DeltaItem['kind'], id: string, label: string, values: string[]): Behavior {
  return { screenId, kind, id, label, markers: values.filter((marker) => marker.trim().length >= 3) }
}

function annotationMarkers(annotation: NodeAnnotation): string[] {
  const values = Object.values(annotation.data).filter((value): value is string => typeof value === 'string')
  return [annotation.id, ...values]
}

function annotationLabel(annotation: NodeAnnotation): string {
  const text = Object.values(annotation.data).find((value): value is string => typeof value === 'string' && value.trim().length > 0)
  return text ?? annotation.category
}
