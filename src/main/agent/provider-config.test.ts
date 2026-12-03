import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { readAIProviderConfig, vertexConfigurationError } from './provider-config.ts'

describe('readAIProviderConfig', () => {
  it('keeps Ollama selected when cloud mode is unset or false', () => {
    assert.equal(readAIProviderConfig({}).cloudProvider, false)
    assert.equal(readAIProviderConfig({}).vertexPlanningTimeoutMs, 180_000)
    assert.equal(readAIProviderConfig({ CLOUD_PROVIDER: 'false' }).cloudProvider, false)
  })

  it('selects Vertex only for an explicit true value and reads its settings', () => {
    const config = readAIProviderConfig({
      CLOUD_PROVIDER: ' TRUE ',
      VERTEX_AI_PROJECT: ' project-id ',
      VERTEX_AI_LOCATION: ' global ',
      VERTEX_AI_TEXT_MODEL: 'gemini-custom',
      VERTEX_AI_VISION_MODEL: 'gemini-vision',
      VERTEX_AI_EMBEDDING_MODEL: 'embedding-custom',
      VERTEX_AI_PLANNING_TIMEOUT_MS: '240000'
    })

    assert.deepEqual(config, {
      cloudProvider: true,
      vertexProject: 'project-id',
      vertexLocation: 'global',
      vertexTextModel: 'gemini-custom',
      vertexVisionModel: 'gemini-vision',
      vertexEmbeddingModel: 'embedding-custom',
      vertexPlanningTimeoutMs: 240_000
    })
    assert.equal(vertexConfigurationError(config), null)
  })

  it('uses the default for invalid planning timeout overrides', () => {
    assert.equal(readAIProviderConfig({ VERTEX_AI_PLANNING_TIMEOUT_MS: 'invalid' }).vertexPlanningTimeoutMs, 180_000)
    assert.equal(readAIProviderConfig({ VERTEX_AI_PLANNING_TIMEOUT_MS: '600001' }).vertexPlanningTimeoutMs, 180_000)
  })

  it('requires a project only when cloud mode is enabled', () => {
    assert.equal(vertexConfigurationError(readAIProviderConfig({ CLOUD_PROVIDER: 'true' })), 'Set VERTEX_AI_PROJECT before using Vertex AI.')
    assert.equal(vertexConfigurationError(readAIProviderConfig({})), null)
  })
})