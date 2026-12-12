import { createId, loadProject, updateScreen } from '../annotation/index.js'
import { normalizeFramework } from './adapter.js'
import type { AnnotationProject } from '../annotation/types.js'
import type { DesignFile } from '../design.js'
import type { EditDocument } from '../edit.js'
import { blueprintFiles, compileBlueprint, type Blueprint } from './blueprint.js'
import type { AnnotationPlanIdentity, CompileInput, GenerationConfig } from './types.js'

export interface CompileSnapshot {
  project: unknown
  design: unknown
  edits: unknown
  knownIds: string[]
  selectedRootIds?: string[]
}

export type PlanUpdate =
  | { kind: 'framework'; value: string }
  | { kind: 'route'; screenId: string; value: string }
  | { kind: 'assumption'; value: string }
  | { kind: 'remove-assumption'; value: string }
  | { kind: 'criterion'; requirementId: string; value: string }
  | { kind: 'link'; requirementId: string; screenRequirementId: string }

export function snapshotText(input: CompileInput): string {
  return `${JSON.stringify({
    project: input.project,
    design: input.design ?? null,
    edits: input.edits ?? null,
    knownIds: [...(input.knownIds ?? [])],
    selectedRootIds: input.selectedRootIds,
    ...(input.annotationVersionId ? { annotationVersionId: input.annotationVersionId } : {}),
    ...(input.screenSourceHash ? { screenSourceHash: input.screenSourceHash } : {}),
    ...(input.planIdentity ? { planIdentity: input.planIdentity } : {})
  }, null, 2)}\n`
}

export function readSnapshot(value: unknown): CompileInput | null {
  if (!isRecord(value)) return null
  if (value.selectedRootIds !== undefined && (!Array.isArray(value.selectedRootIds) || !value.selectedRootIds.every((id) => typeof id === 'string' && id.length > 0))) return null
  const fileKey = isRecord(value.project) && typeof value.project.fileKey === 'string' ? value.project.fileKey : ''
  if (!fileKey) return null
  const loaded = loadProject(value.project, fileKey)
  if (loaded.corrupt) return null
  return {
    project: loaded.project,
    design: asDesign(value.design),
    edits: asEdits(value.edits),
    selectedRootIds: value.selectedRootIds as string[] | undefined,
    knownIds: new Set(Array.isArray(value.knownIds) ? value.knownIds.filter((item): item is string => typeof item === 'string') : []),
    annotationVersionId: typeof value.annotationVersionId === 'string' ? value.annotationVersionId : undefined,
    screenSourceHash: typeof value.screenSourceHash === 'string' ? value.screenSourceHash : undefined,
    planIdentity: isPlanIdentity(value.planIdentity) ? value.planIdentity : undefined
  }
}

export function planFiles(input: CompileInput, status: GenerationConfig['status']): { bundle: Blueprint; files: Record<string, string> } {
  const bundle = compileBlueprint(input, status)
  return { bundle, files: { ...blueprintFiles(bundle), 'source/compile-input.json': snapshotText(input) } }
}

export function keepFramework(project: AnnotationProject, framework: string | null | undefined): AnnotationProject {
  if (project.plan.framework || !framework) return project
  return { ...project, plan: { ...project.plan, framework } }
}

export function applyPlanUpdate(project: AnnotationProject, update: PlanUpdate): { project: AnnotationProject } | { error: string } {
  if (update.kind === 'framework') {
    const framework = normalizeFramework(update.value)
    if (update.value.trim() && !framework) return { error: 'Select React, Vue 3, Next.js App Router, or standalone Angular. AngularJS is not supported.' }
    return { project: { ...project, plan: { ...project.plan, framework: framework || null } } }
  }
  if (update.kind === 'route') {
    const screen = project.screens.find((item) => item.id === update.screenId)
    if (!screen) return { error: 'That screen is not in the plan.' }
    if (!update.value.trim()) return { error: 'Enter a route.' }
    return { project: updateScreen(project, { ...screen, route: update.value.trim() }) }
  }
  if (update.kind === 'assumption') {
    const text = update.value.trim()
    if (!text) return { error: 'Enter an assumption.' }
    return { project: { ...project, plan: { ...project.plan, assumptions: [...project.plan.assumptions, { id: createId('assume'), text }] } } }
  }
  if (update.kind === 'remove-assumption') {
    return { project: { ...project, plan: { ...project.plan, assumptions: project.plan.assumptions.filter((item) => item.id !== update.value) } } }
  }
  if (update.kind === 'criterion') {
    const text = update.value.trim()
    if (!update.requirementId || !text) return { error: 'Choose a requirement and enter a criterion.' }
    const current = project.plan.extraCriteria.find((item) => item.requirementId === update.requirementId)
    const extraCriteria = current
      ? project.plan.extraCriteria.map((item) => item.requirementId === update.requirementId ? { ...item, criteria: [...item.criteria, text] } : item)
      : [...project.plan.extraCriteria, { requirementId: update.requirementId, criteria: [text] }]
    return { project: { ...project, plan: { ...project.plan, extraCriteria } } }
  }
  if (project.plan.links.some((link) => link.requirementId === update.requirementId && link.screenRequirementId === update.screenRequirementId)) {
    return { project }
  }
  if (!update.requirementId || !update.screenRequirementId) return { error: 'Choose both requirements.' }
  return { project: { ...project, plan: { ...project.plan, links: [...project.plan.links, { requirementId: update.requirementId, screenRequirementId: update.screenRequirementId }] } } }
}

function asDesign(value: unknown): DesignFile | null {
  if (!isRecord(value) || typeof value.fileKey !== 'string' || !isRecord(value.nodes)) return null
  return value as unknown as DesignFile
}

function asEdits(value: unknown): EditDocument | null {
  if (!isRecord(value) || typeof value.fileKey !== 'string') return null
  return value as unknown as EditDocument
}

function isPlanIdentity(value: unknown): value is AnnotationPlanIdentity {
  if (!isRecord(value)) return false
  return typeof value.label === 'string' && typeof value.versionId === 'string' && typeof value.versionNumber === 'number' && typeof value.versionName === 'string' && Array.isArray(value.screenNames) && value.screenNames.every((name) => typeof name === 'string')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
