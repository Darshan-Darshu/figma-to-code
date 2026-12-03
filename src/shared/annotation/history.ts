import type { AnnotationProject } from './types.js'

export interface AnnotationHistory {
  past: AnnotationProject[]
  present: AnnotationProject
  future: AnnotationProject[]
}

export function annotationHistory(project: AnnotationProject): AnnotationHistory {
  return { past: [], present: structuredClone(project), future: [] }
}

export function recordAnnotationChange(history: AnnotationHistory, project: AnnotationProject): AnnotationHistory {
  if (history.present.fileKey !== project.fileKey) return annotationHistory(project)
  const content = (value: AnnotationProject): string => { const { revision, ...rest } = value; return JSON.stringify(rest) }
  if (content(history.present) === content(project)) return { ...history, present: structuredClone(project) }
  return { past: [...history.past, structuredClone(history.present)].slice(-50), present: structuredClone(project), future: [] }
}

export function undoAnnotationChange(history: AnnotationHistory, revision = history.present.revision): AnnotationHistory {
  const previous = history.past.at(-1)
  if (!previous) return history
  return { past: history.past.slice(0, -1), present: { ...structuredClone(previous), revision }, future: [structuredClone(history.present), ...history.future] }
}

export function redoAnnotationChange(history: AnnotationHistory, revision = history.present.revision): AnnotationHistory {
  const next = history.future[0]
  if (!next) return history
  return { past: [...history.past, structuredClone(history.present)].slice(-50), present: { ...structuredClone(next), revision }, future: history.future.slice(1) }
}