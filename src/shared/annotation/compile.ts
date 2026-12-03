import type { DesignFile } from '../design.js'
import type { EditDocument } from '../edit.js'
import { projectDiagnostics, screenDiagnostics, screenIsReady } from './readiness.js'
import { rulesForBinding } from './rules.js'
import { annotationsForScreen } from './entries.js'
import { componentBinding } from './components.js'
import type { AnnotationProject, GenerationIr, IrNode } from './types.js'

export interface AnnotationPlanIdentity {
  label: string
  versionId: string
  versionNumber: number
  versionName: string
  screenNames: string[]
}

export interface CompileInput {
  project: AnnotationProject
  design?: DesignFile | null
  edits?: EditDocument | null
  knownIds?: ReadonlySet<string>
  selectedRootIds?: string[]
  annotationVersionId?: string
  screenSources?: { path: string; text: string | null }[]
  screenSourceHash?: string
  planIdentity?: AnnotationPlanIdentity
}

export function compileGenerationIr(input: CompileInput): GenerationIr {
  const known = input.knownIds ?? new Set(input.design ? Object.keys(input.design.nodes) : [])
  const ids = known.size > 0 ? known : undefined
  const parents = input.design ? new Map(Object.values(input.design.nodes).map((node) => [node.id, node.parentId])) : undefined
  const diagnostics = projectDiagnostics(input.project, ids, parents, input.design?.nodes)
  return {
    schemaVersion: 1,
    fileKey: input.project.fileKey,
    projectRevision: input.project.revision,
    diagnostics,
    screens: input.project.screens.map((screen) => ({
      id: screen.id,
      name: screen.name,
      route: screen.route,
      ready: screenIsReady(input.project, screen.id, ids, parents, input.design?.nodes),
      features: screen.frames,
      state: screen.state,
      queries: screen.queries,
      actions: screen.actions,
      annotations: annotationsForScreen(input.project, screen.id, parents),
      bindings: input.project.bindings
        .filter((binding) => binding.screenId === screen.id)
        .map((binding) => ({
          binding,
          rules: rulesForBinding(input.project, binding),
          component: componentBinding(input.project, binding, input.design?.nodes[binding.nodeId]),
          node: nodeFact(input.design, input.edits, binding.nodeId)
        })),
      diagnostics: screenDiagnostics(input.project, screen.id, ids, parents, input.design?.nodes)
    }))
  }
}

function nodeFact(design: DesignFile | null | undefined, edits: EditDocument | null | undefined, nodeId: string): IrNode | null {
  const node = design?.nodes[nodeId]
  const edited = edits?.nodes[nodeId]
  if (!node && !edited) return null
  return {
    id: nodeId,
    name: edits?.names[nodeId] ?? edited?.name ?? node?.name ?? nodeId,
    type: edited?.kind ?? node?.type ?? 'unknown',
    text: edits?.content[nodeId] ?? node?.text ?? null,
    componentName: node?.inspect?.componentName ?? null,
    ...(node?.inspect?.component ? { component: node.inspect.component } : {})
  }
}
