export interface StoredPlanMeta {
  id: string
  label: string
  versionId: string
  versionNumber: number
  versionName: string
  screenIds: string[]
  screenNames: string[]
  sourcePaths: string[]
  createdAt: string
}

export function planLabel(index: number): string {
  let current = index
  let letters = ''
  do {
    letters = String.fromCharCode(65 + (current % 26)) + letters
    current = Math.floor(current / 26) - 1
  } while (current >= 0)
  return `Plan ${letters}`
}

export function nextStoredPlan(existing: readonly StoredPlanMeta[], input: Omit<StoredPlanMeta, 'id' | 'label' | 'createdAt'> & { id: string }): StoredPlanMeta {
  return {
    ...input,
    label: planLabel(existing.length),
    createdAt: new Date().toISOString()
  }
}
