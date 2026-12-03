import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { StoredPlanMeta } from '../../shared/generation/plan-library.js'

const FILE_KEY = /^[A-Za-z0-9]+$/
const PLAN_ID = /^plan-[a-z0-9]+$/

export async function listStoredPlans(root: string, fileKey: string): Promise<StoredPlanMeta[]> {
  const index = await readIndex(root, fileKey)
  return index?.plans ?? []
}

export async function publishStoredPlan(root: string, fileKey: string, input: Omit<StoredPlanMeta, 'createdAt'>): Promise<StoredPlanMeta | null> {
  if (!FILE_KEY.test(fileKey) || !PLAN_ID.test(input.id)) return null
  const existing = await listStoredPlans(root, fileKey)
  if (existing.some((plan) => plan.id === input.id)) return null
  const plan = { ...input, createdAt: new Date().toISOString() }
  const file = indexFile(root, fileKey)
  if (!file) return null
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify({ plans: [...existing, plan] }, null, 2)}\n`)
  return plan
}

export function planBlueprint(root: string, fileKey: string, planId: string): { blueprintDir: string; targetDir: string } | null {
  if (!FILE_KEY.test(fileKey)) return null
  const base = path.resolve(root, fileKey)
  const targetDir = path.join(base, 'app')
  if (planId === 'legacy') return { blueprintDir: path.join(base, 'blueprint'), targetDir }
  if (!PLAN_ID.test(planId)) return null
  const blueprintDir = path.resolve(base, 'plans', planId)
  if (!blueprintDir.startsWith(path.resolve(base, 'plans') + path.sep)) return null
  return { blueprintDir, targetDir }
}

export function legacyPlanExists(root: string, fileKey: string): boolean {
  const dirs = planBlueprint(root, fileKey, 'legacy')
  return Boolean(dirs && existsSync(path.join(dirs.blueprintDir, 'planning', 'artifact.json')))
}

export function newPlanId(): string {
  return `plan-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

async function readIndex(root: string, fileKey: string): Promise<{ plans: StoredPlanMeta[] } | null> {
  const file = indexFile(root, fileKey)
  if (!file) return null
  try {
    const value = JSON.parse(await readFile(file, 'utf8')) as { plans?: StoredPlanMeta[] }
    return { plans: Array.isArray(value.plans) ? value.plans : [] }
  } catch {
    return { plans: [] }
  }
}

function indexFile(root: string, fileKey: string): string | null {
  if (!FILE_KEY.test(fileKey)) return null
  return path.resolve(root, fileKey, 'plans', 'index.json')
}
