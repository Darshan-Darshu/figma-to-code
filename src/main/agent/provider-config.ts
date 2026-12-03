import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../')
const envPath = path.join(projectRoot, '.env')
const DEFAULT_VERTEX_PLANNING_TIMEOUT_MS = 180_000
const MIN_VERTEX_PLANNING_TIMEOUT_MS = 10_000
const MAX_VERTEX_PLANNING_TIMEOUT_MS = 600_000

if (existsSync(envPath)) process.loadEnvFile(envPath)

export interface AIProviderConfig {
  cloudProvider: boolean
  vertexProject: string | null
  vertexLocation: string
  vertexTextModel: string
  vertexVisionModel: string
  vertexEmbeddingModel: string
  vertexPlanningTimeoutMs: number
}

export function readAIProviderConfig(env: NodeJS.ProcessEnv = process.env): AIProviderConfig {
  return {
    cloudProvider: env.CLOUD_PROVIDER?.trim().toLowerCase() === 'true',
    vertexProject: env.VERTEX_AI_PROJECT?.trim() || null,
    vertexLocation: env.VERTEX_AI_LOCATION?.trim() || 'global',
    vertexTextModel: env.VERTEX_AI_TEXT_MODEL?.trim() || 'gemini-2.5-flash',
    vertexVisionModel: env.VERTEX_AI_VISION_MODEL?.trim() || 'gemini-2.5-flash',
    vertexEmbeddingModel: env.VERTEX_AI_EMBEDDING_MODEL?.trim() || 'gemini-embedding-001',
    vertexPlanningTimeoutMs: planningTimeout(env.VERTEX_AI_PLANNING_TIMEOUT_MS)
  }
}

function planningTimeout(value: string | undefined): number {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < MIN_VERTEX_PLANNING_TIMEOUT_MS || parsed > MAX_VERTEX_PLANNING_TIMEOUT_MS) return DEFAULT_VERTEX_PLANNING_TIMEOUT_MS
  return parsed
}

export function vertexConfigurationError(config = readAIProviderConfig()): string | null {
  if (!config.cloudProvider) return null
  if (!config.vertexProject) return 'Set VERTEX_AI_PROJECT before using Vertex AI.'
  return null
}