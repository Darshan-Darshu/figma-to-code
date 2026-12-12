import type { CompileInput } from '../annotation/compile.js'
import { taskContext } from './context.js'
import { renderPlanDocuments } from './documents.js'
import { readCursorPlan, readTaskSchemaVersion } from './planning-tools.js'
import { serializedTodoContextSize, todoContextMessage, TODO_CONTEXT_CHAR_LIMIT } from './task-context.js'
import type { GenerationTask, PlanModel, PlanValidation } from './types.js'
import { generationAllowed } from './config.js'

export function validatePlan(model: PlanModel, documents: Record<string, string>, input: CompileInput): PlanValidation {
  const message = firstFailure(model, documents, input)
  return { ok: message === null, message: message ?? 'The plan is ready to approve.' }
}

function firstFailure(model: PlanModel, documents: Record<string, string>, input: CompileInput): string | null {
  if (model.spec.screens.length === 0 && !model.cursorPlan) return 'No screen is ready for generation.'
  const critical = model.gaps?.find((gap) => gap.severity === 'critical' && gap.needsUser && !gap.accepted)
  if (critical) return critical.description
  if (!model.decisions.framework) return 'Select a framework before approving the plan.'
  if (!model.decisions.adapterId) return `The ${model.decisions.framework} command list is not registered.`
  if (model.config) {
    if (model.config.framework !== model.decisions.framework || model.decisions.adapterId !== model.config.framework || input.project.plan.framework !== model.config.framework) return 'The selected framework, adapter and generation configuration must agree.'
    const contract = generationAllowed(model.spec, { ...model.config, status: 'approved' })
    if (!contract.ok) return contract.message
  }
  const requirementIds = model.requirements.map((item) => item.id)
  const duplicateRequirement = duplicate(requirementIds)
  if (duplicateRequirement) return `Requirement ${duplicateRequirement} is duplicated.`
  const taskIds = model.graph.tasks.map((task) => task.id)
  const duplicateTask = duplicate(taskIds)
  if (duplicateTask) return `Task ${duplicateTask} is duplicated.`
  const knownTasks = new Set(taskIds)
  const knownRequirements = new Set(requirementIds)
  for (const task of model.graph.tasks) {
    for (const dependency of task.dependsOn) {
      if (!knownTasks.has(dependency)) return `Task ${task.id} depends on missing task ${dependency}.`
    }
    if (task.requirementIds.length === 0) return `Task ${task.id} does not cite a requirement.`
    for (const requirementId of task.requirementIds) {
      if (!knownRequirements.has(requirementId)) return `Task ${task.id} cites a missing requirement.`
    }
    if (task.acceptanceCriteria.length === 0) return `Task ${task.id} has no acceptance criteria.`
    if (citesUnknown(task, model)) return `Task ${task.id} cites an unknown.`
  }
  if (hasCycle(model.graph.tasks)) return 'The task graph has a circular dependency.'
  if (model.cursorPlan && readTaskSchemaVersion(model.cursorPlan) === 2) {
    const todos = readCursorPlan(model.cursorPlan)
    if (!todos) return 'The version-2 implementation TODOs could not be read.'
    if (!model.config) return 'The version-2 TODO context cannot be measured until the project configuration is selected.'
    const knownScreens = new Set(model.spec.screens.map((screen) => screen.id))
    const knownComponents = new Set(model.components.components.map((component) => component.id))
    const knownOperations = new Set(model.apis.operations.map((operation) => operation.id))
    const knownRequirements = new Set(model.requirements.map((requirement) => requirement.id))
    const knownNodes = new Set(Object.keys(input.design?.nodes ?? {}))
    const taskIds = new Set(model.graph.tasks.map((task) => task.id))
    const contexts = Object.fromEntries(model.graph.tasks.map((task) => [task.id, taskContext(model, task.id) ?? undefined]))
    for (const todo of todos) {
      for (const id of todo.screenScope) if (!knownScreens.has(id)) return `Todo ${todo.id} cites unknown screen ${id}.`
      for (const id of todo.componentIds) if (!knownComponents.has(id)) return `Todo ${todo.id} cites unknown component ${id}.`
      for (const id of todo.operationIds) if (!knownOperations.has(id)) return `Todo ${todo.id} cites unknown API operation ${id}.`
      for (const id of todo.requirementIds) if (!knownRequirements.has(id)) return `Todo ${todo.id} cites unknown requirement ${id}.`
      for (const id of todo.nodeIds) if (!knownNodes.has(id)) return `Todo ${todo.id} cites unknown Figma node ${id}.`
      for (const id of todo.graphTaskIds) if (!taskIds.has(id)) return `Todo ${todo.id} cites unknown generation task ${id}.`
      const size = serializedTodoContextSize([todoContextMessage(model.config, todo, model.graph, contexts)])
      if (size > TODO_CONTEXT_CHAR_LIMIT) return `Todo ${todo.id} requires ${size} serialized context characters; the limit is ${TODO_CONTEXT_CHAR_LIMIT}. Split this TODO in Plan.`
    }
    const executable = model.graph.tasks.filter((task) => task.kind !== 'scaffold' && task.kind !== 'verify' && task.id !== 'design-tokens')
    const referencedTasks = new Set(todos.flatMap((todo) => todo.graphTaskIds))
    const coveredRequirements = new Set([
      ...todos.flatMap((todo) => todo.requirementIds),
      ...executable.filter((task) => referencedTasks.has(task.id)).flatMap((task) => task.requirementIds)
    ])
    const requiredRequirements = new Set(executable.flatMap((task) => task.requirementIds))
    const missingRequirements = [...requiredRequirements].filter((id) => !coveredRequirements.has(id))
    if (missingRequirements.length > 0) return `The implementation TODOs do not cover required work: ${missingRequirements.join(', ')}.`
    const requiredScreens = new Set(executable.flatMap((task) => task.screenId ? [task.screenId] : []))
    const implementedScreens = new Set(todos.filter((todo) => todo.category !== 'frontend-route' && todo.category !== 'api-client' && todo.category !== 'verification').flatMap((todo) => todo.screenIds))
    const missingScreens = [...requiredScreens].filter((id) => !implementedScreens.has(id))
    if (missingScreens.length > 0) return `The implementation TODOs do not implement selected screens: ${missingScreens.join(', ')}.`
    const requiredOperations = new Set(executable.flatMap((task) => task.operationIds))
    const implementedOperations = new Set(todos.filter((todo) => todo.category === 'api-client' || todo.category === 'backend-handler' || todo.category === 'integration').flatMap((todo) => todo.operationIds))
    const missingOperations = [...requiredOperations].filter((id) => !implementedOperations.has(id))
    if (missingOperations.length > 0) return `The implementation TODOs do not implement required API operations: ${missingOperations.join(', ')}.`
  }
  const nodes = input.design?.nodes ?? {}
  for (const id of citedNodes(model)) {
    if (!nodes[id]) return `Node ${id} is not in the design file.`
  }
  const operations = new Set(input.project.operations.map((operation) => operation.id))
  for (const id of citedOperations(model)) {
    if (!operations.has(id)) return `Operation ${id} is not in the API catalog.`
  }
  const again = renderPlanDocuments(model)
  const left = Object.keys(documents).sort()
  const right = Object.keys(again).sort()
  if (left.join('\n') !== right.join('\n')) return 'A rendered document does not match its contract.'
  for (const key of left) {
    if (documents[key] !== again[key]) return 'A rendered document does not match its contract.'
  }
  return null
}

function duplicate(ids: string[]): string | null {
  const seen = new Set<string>()
  for (const id of ids) {
    if (seen.has(id)) return id
    seen.add(id)
  }
  return null
}

function citesUnknown(task: GenerationTask, model: PlanModel): boolean {
  return task.acceptanceCriteria.some((criterion) => model.unknowns.some((item) => criterion.includes(item.message)))
}

function hasCycle(tasks: GenerationTask[]): boolean {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const state = new Map<string, 'visiting' | 'done'>()
  const visit = (id: string): boolean => {
    const mark = state.get(id)
    if (mark === 'visiting') return true
    if (mark === 'done') return false
    state.set(id, 'visiting')
    const task = byId.get(id)
    if (task) {
      for (const dependency of task.dependsOn) {
        if (visit(dependency)) return true
      }
    }
    state.set(id, 'done')
    return false
  }
  return tasks.some((task) => visit(task.id))
}

function citedNodes(model: PlanModel): string[] {
  const ids = new Set<string>(model.mapping.nodes.map((node) => node.nodeId))
  for (const screen of model.spec.screens) {
    for (const frame of screen.frames) ids.add(frame.nodeId)
    for (const field of screen.fields) ids.add(field.nodeId)
  }
  return [...ids]
}

function citedOperations(model: PlanModel): string[] {
  const ids = new Set<string>(model.apis.operations.map((operation) => operation.id))
  for (const screen of model.spec.screens) {
    for (const action of screen.actions) {
      if (action.call) ids.add(action.call.operationId)
    }
    for (const query of screen.queries) ids.add(query.operationId)
  }
  for (const task of model.graph.tasks) {
    for (const id of task.operationIds) ids.add(id)
  }
  return [...ids]
}
