import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { DesignFile } from '../shared/design.ts'
import {
  annotationFor,
  annotationProblems,
  detachedAnnotations,
  emptyAnnotation,
  emptySpec,
  isScreenNode,
  parseSpec,
  upsertAnnotation
} from './spec-model.ts'

const fileKey = 'AbCdEf123456'

describe('parseSpec', () => {
  it('returns an empty spec when the file is missing or corrupt', () => {
    assert.deepEqual(parseSpec(null, fileKey), { spec: emptySpec(fileKey), corrupt: true })
    assert.deepEqual(parseSpec({ fileKey, apis: [], annotations: [{ nodeId: '' }] }, fileKey), {
      spec: emptySpec(fileKey),
      corrupt: true
    })
  })

  it('keeps a valid catalog and one annotation per node', () => {
    const parsed = parseSpec(
      {
        fileKey,
        apis: [
          {
            id: 'api-1',
            name: 'Profile',
            method: 'GET',
            url: 'https://example.com/profile',
            requestFields: [],
            responseFields: [{ name: 'email', type: 'string' }]
          }
        ],
        annotations: [
          {
            nodeId: '2:2',
            apiId: 'api-1',
            mapping: { direction: 'response', fieldPath: 'email', target: 'text' },
            validation: null,
            condition: null,
            computed: null,
            flow: [],
            expression: null,
            assetWarning: null
          }
        ]
      },
      fileKey
    )
    assert.equal(parsed.corrupt, false)
    assert.equal(parsed.spec.apis[0]?.name, 'Profile')
    assert.equal(annotationFor(parsed.spec, '2:2')?.mapping?.fieldPath, 'email')
  })

  it('rejects an empty custom expression', () => {
    const parsed = parseSpec(
      {
        fileKey,
        apis: [],
        annotations: [{ ...emptyAnnotation('2:2'), expression: '   ' }]
      },
      fileKey
    )
    assert.equal(parsed.corrupt, true)
  })
})

describe('annotationProblems', () => {
  it('accepts an api field that exists and rejects one that does not', () => {
    const spec = emptySpec(fileKey)
    spec.apis.push({
      id: 'api-1',
      name: 'Profile',
      method: 'GET',
      url: 'https://example.com/profile',
      requestFields: [],
      responseFields: [{ name: 'email', type: 'string' }]
    })
    const ok = { ...emptyAnnotation('2:2'), apiId: 'api-1', expression: 'api.email' }
    const missing = { ...emptyAnnotation('2:2'), apiId: 'api-1', expression: 'api.phone' }
    assert.equal(annotationProblems(spec, ok), null)
    assert.equal(annotationProblems(spec, missing), 'The expression uses api.phone, which is not on the selected API.')
  })

  it('replaces the previous annotation on the same node and keeps detached ones', () => {
    const first = upsertAnnotation(emptySpec(fileKey), { ...emptyAnnotation('2:2'), apiId: 'api-1' })
    const second = upsertAnnotation(first, {
      ...emptyAnnotation('2:2'),
      mapping: { direction: 'response', fieldPath: 'email', target: 'text' }
    })
    const kept = upsertAnnotation(second, { ...emptyAnnotation('9:9'), expression: 'api.email' })
    assert.equal(kept.annotations.length, 2)
    assert.equal(annotationFor(kept, '2:2')?.apiId, null)
    assert.deepEqual(
      detachedAnnotations(kept, new Set(['2:2'])).map((item) => item.nodeId),
      ['9:9']
    )
  })
})

describe('isScreenNode', () => {
  it('is true only for a top-level frame', () => {
    const file = {
      name: 'Demo',
      fileKey,
      version: '1',
      pages: [{ id: '1:1', name: 'Cover', childIds: ['2:1'] }],
      nodes: {},
      warnings: []
    } satisfies DesignFile
    assert.equal(isScreenNode(file, '2:1'), true)
    assert.equal(isScreenNode(file, '2:2'), false)
  })
})
