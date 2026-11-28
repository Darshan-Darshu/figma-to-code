import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { decide, parseVisionPicks } from './decide.ts'
import type { GroundHit, VisionOffer } from './ground.ts'

const offer: VisionOffer = {
  key: 'control:login:0',
  label: 'Login',
  candidates: [
    { nodeId: '2:8', nodeName: 'Login', bounds: null },
    { nodeId: '3:8', nodeName: 'Dashboard · Login', bounds: null }
  ]
}

describe('decide', () => {
  it('keeps a text winner that the image names too', () => {
    const hits = decide([ready('2:8', 'Login')], [offer], [{ key: offer.key, nodeId: '2:8' }])
    assert.equal(hits[0]?.status, 'ready')
    if (hits[0]?.status === 'ready') assert.equal(hits[0].nodeId, '2:8')
  })

  it('asks when the image names a different candidate', () => {
    const hits = decide([ready('2:8', 'Login')], [offer], [{ key: offer.key, nodeId: '3:8' }])
    assert.equal(hits[0]?.status, 'ambiguous')
    if (hits[0]?.status === 'ambiguous') assert.deepEqual(hits[0].candidates.map((item) => item.nodeId), ['2:8', '3:8'])
  })

  it('leaves the text result when vision is skipped', () => {
    const original = [ready('2:8', 'Login')]
    assert.deepEqual(decide(original, [offer], null), original)
  })

  it('recovers an unresolved control when the image picks a candidate', () => {
    const unresolved: GroundHit = { key: offer.key, mention: { kind: 'control', label: 'Login', event: 'click' }, status: 'unresolved' }
    const hits = decide([unresolved], [offer], [{ key: offer.key, nodeId: '3:8' }])
    assert.equal(hits[0]?.status, 'ready')
    if (hits[0]?.status === 'ready') assert.equal(hits[0].nodeId, '3:8')
  })
})

describe('parseVisionPicks', () => {
  it('drops an id that was not offered', () => {
    const picks = parseVisionPicks({ picks: [{ key: offer.key, nodeId: '9:9' }, { key: offer.key, nodeId: '2:8' }] }, [offer])
    assert.deepEqual(picks, [{ key: offer.key, nodeId: '2:8' }])
  })
})

function ready(nodeId: string, nodeName: string): GroundHit {
  return { key: offer.key, mention: { kind: 'control', label: 'Login', event: 'click' }, status: 'ready', nodeId, nodeName }
}
