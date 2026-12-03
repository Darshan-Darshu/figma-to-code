import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { ImportProgress } from '../shared/design.ts'
import { mergeImportProgress } from './import-progress.ts'

const base: ImportProgress = {
  fileKey: 'FileKey', jobId: 'job', version: '42', pageId: '1:1', completedPages: 0, totalPages: 1,
  phase: 'rendering', updates: [{ nodeId: '2:1', imageUrl: null }]
}

describe('import progress coalescing', () => {
  it('retains the latest image per node and final state without replaying every event', () => {
    const next = mergeImportProgress(base, { ...base, updates: [{ nodeId: '2:1', imageUrl: 'design://image' }, { nodeId: '2:2', imageUrl: 'design://other' }] })
    const final = mergeImportProgress(next, { ...base, phase: 'complete', completedPages: 1, updates: [] })
    assert.equal(final.updates.length, 2)
    assert.equal(final.updates[0]?.imageUrl, 'design://image')
    assert.equal(final.phase, 'complete')
    assert.equal(final.completedPages, 1)
  })

  it('never merges different jobs or versions', () => {
    const next = { ...base, jobId: 'next-job', version: '43', updates: [] }
    assert.deepEqual(mergeImportProgress(base, next), next)
  })

  it('keeps distinct page-level warnings', () => {
    const first = { ...base, updates: [{ nodeId: '', imageUrl: null, warning: 'First error' }] }
    const next = mergeImportProgress(first, { ...base, updates: [{ nodeId: '', imageUrl: null, warning: 'Second error' }] })
    assert.deepEqual(next.updates.map((update) => update.warning), ['First error', 'Second error'])
  })

  it('retains node detail patches through coalesced image and completion events', () => {
    const first = mergeImportProgress(base, { ...base, nodeDetails: { nodes: {}, pendingNodeIds: ['frame'], complete: false } })
    const second = mergeImportProgress(first, { ...base, nodeDetails: { nodes: {}, pendingNodeIds: [], complete: true } })
    const final = mergeImportProgress(second, { ...base, phase: 'complete', updates: [] })
    assert.equal(final.nodeDetails?.complete, true)
    assert.deepEqual(final.nodeDetails?.pendingNodeIds, [])
    assert.equal(final.phase, 'complete')
  })
})