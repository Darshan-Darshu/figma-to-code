import { createHash } from 'node:crypto'
import { blueprintFiles, type Blueprint } from './blueprint.js'
import { renderPlanDocuments } from './documents.js'
import { scopedInput } from './scope.js'
import { snapshotText } from './snapshot.js'
import type { CompileInput, GenerationConfig, PlanModel } from './types.js'
import { validatePlan } from './validate.js'

export interface PlanningArtifact {
  schemaVersion: 1
  id: string
  sourceFingerprint: string
  model: PlanModel
}

export function sourceFingerprint(input: CompileInput): string {
  return digest(JSON.parse(snapshotText(scopedInput(input))))
}

export function createArtifact(input: CompileInput, model: PlanModel): PlanningArtifact {
  const fingerprint = sourceFingerprint(input)
  return { schemaVersion: 1, id: digest({ fingerprint, model }), sourceFingerprint: fingerprint, model }
}

export function readArtifact(value: unknown): PlanningArtifact | null {
  if (!value || typeof value !== 'object') return null
  const artifact = value as PlanningArtifact
  if (artifact.schemaVersion !== 1 || typeof artifact.id !== 'string' || typeof artifact.sourceFingerprint !== 'string' || !artifact.model?.spec || !artifact.model.graph || !artifact.model.requirements) return null
  return digest({ fingerprint: artifact.sourceFingerprint, model: artifact.model }) === artifact.id ? artifact : null
}

export function artifactFiles(artifact: PlanningArtifact, input: CompileInput, status: GenerationConfig['status']): { bundle: Blueprint; files: Record<string, string> } {
  const model = { ...artifact.model, config: artifact.model.config ? { ...artifact.model.config, status, artifactId: artifact.id, sourceFingerprint: artifact.sourceFingerprint } : null }
  const documents = renderPlanDocuments(model)
  const validation = validatePlan(model, documents, scopedInput(input))
  if (artifact.sourceFingerprint !== sourceFingerprint(input)) { validation.ok = false; validation.message = 'Figma, selection or source context changed. Replan before approving or generating.' }
  const bundle: Blueprint = { spec: model.spec, config: model.config, graph: model.graph, model, documents, validation, markdown: documents['PROJECT_SPEC.md'] ?? '', plan: documents['planning/implementation-plan.md'] ?? '' }
  return { bundle, files: { ...blueprintFiles(bundle), 'source/compile-input.json': snapshotText(input), 'planning/artifact.json': `${JSON.stringify(artifact, null, 2)}\n` } }
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => [key, canonical(child)]))
  return value
}