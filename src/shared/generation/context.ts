import { frameworkAdapter } from './adapter.js'
import type { PlanModel, TaskContext } from './types.js'

export function taskContext(model: PlanModel, taskId: string): TaskContext | null {
  const task = model.graph.tasks.find((item) => item.id === taskId)
  if (!task) return null
  const requirements = model.requirements.filter((item) => task.requirementIds.includes(item.id))
  const screens = model.spec.screens.filter((item) => item.id === task.screenId)
  const operationIds = new Set<string>(task.operationIds)
  for (const screen of screens) {
    for (const action of screen.actions) {
      if (action.call) operationIds.add(action.call.operationId)
    }
    for (const query of screen.queries) operationIds.add(query.operationId)
  }
  const screenIds = new Set(screens.map((screen) => screen.id))
  const dependencies = model.graph.tasks.filter((item) => task.dependsOn.includes(item.id))
  return {
    projectRules: model.rules.map((rule) => `${rule.title}: ${rule.effect}`),
    task,
    requirements,
    screenSpecifications: screens,
    designReferences: [...new Set(screens.flatMap((screen) => [...screen.frames.map((frame) => frame.nodeId), ...screen.fields.map((field) => field.nodeId)]))],
    apiContracts: model.apis.operations.filter((operation) => operationIds.has(operation.id)),
    relevantComponents: model.components.components.filter((component) => component.screenIds.some((id) => screenIds.has(id))),
    existingFiles: dependencies.flatMap((item) => item.files),
    dependencyOutputs: dependencies.map((item) => item.id),
    acceptanceCriteria: task.acceptanceCriteria,
    adapterRules: frameworkAdapter(model.decisions.framework)?.rules ?? []
  }
}
