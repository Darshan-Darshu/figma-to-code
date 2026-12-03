import type { CompileInput } from '../annotation/compile.js'
import { emptyScreenState } from '../annotation/project.js'
import type { ActionStep, CodeScreen } from '../annotation/types.js'
import { screenCandidates } from '../screen-discovery.js'
import { effectiveDesign } from './effective-design.js'

export function scopeError(input: CompileInput): string | null {
  if (!input.design || input.design.fileKey !== input.project.fileKey) return 'Import the matching Figma design before planning.'
  if (!input.selectedRootIds?.length) return 'Select at least one Figma screen before planning.'
  if (input.design.structureComplete === false) return 'Finish importing the Figma structure before planning.'
  const candidates = new Set(screenCandidates(input.design).map((node) => node.id))
  const owned = new Set(input.project.screens.flatMap((screen) => screen.frames.map((frame) => frame.nodeId)))
  for (const id of input.selectedRootIds) {
    const node = input.design.nodes[id]
    if (!node || node.visible === false || (!candidates.has(id) && !owned.has(id)) || !node.bounds || !Object.values(node.bounds).every(Number.isFinite) || node.bounds.width <= 0 || node.bounds.height <= 0) return `Figma screen ${id} is missing or unusable. Select an imported screen frame.`
    const seen = new Set<string>()
    const pending = [id]
    while (pending.length) {
      const next = pending.pop()!
      if (seen.has(next)) continue
      seen.add(next)
      const child = input.design.nodes[next]
      if (!child) return `Figma screen ${id} has incomplete layer data. Finish importing before planning.`
      pending.push(...child.childIds)
    }
  }
  return null
}

export function scopedInput(input: CompileInput): CompileInput {
  input = { ...input, design: effectiveDesign(input.design, input.edits) }
  if (input.selectedRootIds === undefined || scopeError(input)) return input
  const selected = [...new Set(input.selectedRootIds)]
  const screens: CodeScreen[] = input.project.screens
    .filter((screen) => screen.frames.some((frame) => selected.includes(frame.nodeId)))
    .map((screen) => {
      const roots = selected.filter((id) => screen.frames.some((frame) => frame.nodeId === id))
      return roots.length === 1 ? promoteSelectedRoot(screen, roots[0]!) : screen
    })
  const owned = new Set(screens.flatMap((screen) => screen.frames.map((frame) => frame.nodeId)))
  const usedIds = new Set(input.project.screens.map((screen) => screen.id))
  for (const id of selected) {
    if (owned.has(id)) continue
    const node = input.design!.nodes[id]!
    let screenId = `figma-${Array.from(id).map((character) => character.codePointAt(0)!.toString(16)).join('-')}`
    while (usedIds.has(screenId)) screenId = `figma-${screenId}`
    usedIds.add(screenId)
    screens.push({
      id: screenId,
      name: node.name,
      route: selected.length === 1 && screens.length === 0 ? '/' : `/screen-${encodeURIComponent(id)}`,
      frames: [{ nodeId: id, role: 'default', featureName: 'default' }],
      state: emptyScreenState(), queries: [], actions: [], ruleOverrides: []
    })
  }
  const screenIds = new Set(screens.map((screen) => screen.id))
  return {
    ...input,
    project: {
      ...input.project, screens,
      bindings: input.project.bindings.filter((binding) => screenIds.has(binding.screenId)),
      annotations: input.project.annotations.filter((annotation) => !annotation.screenId || screenIds.has(annotation.screenId)),
      permissionGates: input.project.permissionGates?.filter((gate) => screenIds.has(gate.screenId))
    }
  }
}

function promoteSelectedRoot(screen: CodeScreen, nodeId: string): CodeScreen {
  const root = screen.frames.find((frame) => frame.nodeId === nodeId)
  if (!root || (root.role === 'default' && root.featureName === 'default')) return screen
  const previousFeature = root.featureName
  const featureName = (value: string) => value === previousFeature ? 'default' : value
  const step = (value: ActionStep): ActionStep => value.type === 'feature'
    ? { ...value, featureName: featureName(value.featureName) }
    : value
  return {
    ...screen,
    frames: screen.frames
      .filter((frame) => frame.nodeId === nodeId || frame.role !== 'default')
      .map((frame) => frame.nodeId === nodeId
        ? { ...frame, role: 'default', featureName: 'default' }
        : { ...frame, parentFeature: frame.parentFeature ? featureName(frame.parentFeature) : undefined }),
    actions: screen.actions.map((action) => ({
      ...action,
      steps: action.steps.map(step),
      onSuccess: action.onSuccess.map(step),
      onFailure: action.onFailure.map(step)
    })),
    queries: screen.queries.map((query) => ({
      ...query,
      loadingFeature: query.loadingFeature ? featureName(query.loadingFeature) : undefined,
      emptyFeature: query.emptyFeature ? featureName(query.emptyFeature) : undefined,
      successFeature: query.successFeature ? featureName(query.successFeature) : undefined,
      errorFeature: query.errorFeature ? featureName(query.errorFeature) : undefined
    }))
  }
}