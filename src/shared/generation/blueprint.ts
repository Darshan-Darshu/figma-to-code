import { taskContext } from './context.js'
import { renderPlanDocuments } from './documents.js'
import { compilePlanModel } from './model.js'
import type { CompileInput, GenerationConfig, PlanModel, PlanValidation, ProjectSpec, TaskGraph } from './types.js'
import { validatePlan } from './validate.js'

export interface Blueprint {
  spec: ProjectSpec
  markdown: string
  config: GenerationConfig | null
  graph: TaskGraph
  plan: string
  model: PlanModel
  documents: Record<string, string>
  validation: PlanValidation
}

export function compileBlueprint(input: CompileInput, status: GenerationConfig['status'] = 'draft'): Blueprint {
  const model = compilePlanModel(input, status)
  const documents = renderPlanDocuments(model)
  return {
    spec: model.spec,
    markdown: documents['PROJECT_SPEC.md'] ?? '',
    config: model.config,
    graph: model.graph,
    plan: documents['planning/implementation-plan.md'] ?? '',
    model,
    documents,
    validation: validatePlan(model, documents, input)
  }
}

export function blueprintFiles(bundle: Blueprint): Record<string, string> {
  const files: Record<string, string> = { ...bundle.documents }
  files['contracts/project-spec.json'] = json(bundle.spec)
  files['contracts/design-mapping.json'] = json(bundle.model.mapping)
  files['contracts/api-contracts.json'] = json(bundle.model.apis)
  files['contracts/component-registry.json'] = json(bundle.model.components)
  files['contracts/requirements.json'] = json(bundle.model.requirements)
  files['contracts/decisions.json'] = json(bundle.model.decisions)
  files['planning/task-graph.json'] = json(bundle.graph)
  for (const task of bundle.graph.tasks) {
    const context = taskContext(bundle.model, task.id)
    if (context) files[`planning/contexts/${task.id}.json`] = json(context)
  }
  if (bundle.config) files['generation/generation-config.json'] = json(bundle.config)
  return files
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}
