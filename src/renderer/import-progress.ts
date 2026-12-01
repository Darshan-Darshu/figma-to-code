import type { ImportProgress } from '../shared/design.js'

export function mergeImportProgress(previous: ImportProgress | undefined, next: ImportProgress): ImportProgress {
  if (!previous || previous.jobId !== next.jobId || previous.version !== next.version) return next
  const updates = new Map(previous.updates.map((update) => [update.nodeId || update.warning || '', update]))
  for (const update of next.updates) updates.set(update.nodeId || update.warning || '', update)
  return { ...previous, ...next, updates: [...updates.values()] }
}