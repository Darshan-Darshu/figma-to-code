import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { PLANNING_FACT_LIMIT, planningPartLine, splitPlanningFacts, type PlanningPart } from './planning-batches.ts'

describe('planning batches', () => {
  it('partitions a large Figma frame under the planning limit without dropping rows', () => {
    const tokens = { colors: ['#abcdef'], type: [], space: [], radii: [], shadows: [] }
    const rows = Array.from({ length: 32 }, (_, index) => [
      `layer-${index}`,
      index === 0 ? null : 'layer-0',
      [],
      `Layer ${index}`,
      'text',
      [0, index, 10, 10],
      'x'.repeat(20_000),
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      false,
      null,
      []
    ])
    const facts = {
      schemaVersion: 2,
      design: [{
        source: 'screen:large',
        frames: [{
          source: 'node:root',
          role: 'default',
          contract: {
            screenId: 'large',
            frame: { nodeId: 'root', width: 1440, height: 900, fill: '#fff' },
            tokens,
            nodes: rows
          },
          referenceAvailable: false
        }]
      }]
    }
    assert.ok(JSON.stringify(facts).length >= 614_000)
    const split = splitPlanningFacts(facts, '')
    assert.equal(split.ok, true)
    if (!split.ok) return
    assert.ok(split.parts.length >= 2)
    const recovered: unknown[] = []
    for (const part of split.parts) {
      assert.ok(part.text.length <= PLANNING_FACT_LIMIT, `Part ${part.index} used ${part.text.length} characters.`)
      assert.ok(part.text.startsWith(`${planningPartLine(part.index, part.count)}\n\n`))
      const frame = partFacts(part).design?.[0]?.frames?.[0]
      assert.deepEqual(frame?.contract?.tokens, tokens)
      recovered.push(...(frame?.contract?.nodes ?? []))
    }
    assert.equal(JSON.stringify(recovered), JSON.stringify(rows))
  })

  it('splits requirement text and API operations into exact parts', () => {
    const text = `Alpha paragraph.\n\nBeta paragraph.\n\n${'C'.repeat(800)}`
    const operations = Array.from({ length: 20 }, (_, index) => ({ source: `operation:${index}`, contract: { note: 'N'.repeat(80) } }))
    const split = splitPlanningFacts({
      documents: [{ source: 'document:req', name: 'requirements.md', text }],
      apiCatalog: operations,
      design: [{ frames: [{ contract: { tokens: { colors: ['#fff'] }, nodes: [['row-a', 'A'], ['row-b', 'B']] } }] }]
    }, '', 700)
    assert.equal(split.ok, true)
    if (!split.ok) return
    assert.ok(split.parts.length >= 2)
    const documents: string[] = []
    const ids: unknown[] = []
    const catalog: { source?: string }[] = []
    for (const part of split.parts) {
      assert.ok(part.text.length <= 700)
      const facts = partFacts(part)
      documents.push(facts.documents?.find((document) => document.name === 'requirements.md')?.text ?? '')
      for (const screen of facts.design ?? []) {
        for (const frame of screen.frames ?? []) ids.push(...(frame.contract?.nodes ?? []).map((row) => row[0]))
      }
      catalog.push(...(facts.apiCatalog ?? []))
    }
    assert.equal(documents.join(''), text)
    assert.deepEqual(ids, ['row-a', 'row-b'])
    assert.deepEqual(catalog.map((operation) => operation.source), operations.map((operation) => operation.source))
  })

  it('rejects one design row that is larger than the limit', () => {
    const split = splitPlanningFacts({
      design: [{ frames: [{ contract: { tokens: { colors: ['#fff'] }, nodes: [['only', 'Z'.repeat(500)]] } }] }]
    }, '', 200)
    assert.equal(split.ok, false)
  })
})

function partFacts(part: PlanningPart): {
  documents?: { name?: string; text?: string }[]
  design?: { frames?: { contract?: { tokens?: unknown; nodes?: unknown[][] } }[] }[]
  apiCatalog?: { source?: string }[]
} {
  let text = part.text
  if (part.count > 1) text = text.slice(planningPartLine(part.index, part.count).length + 2)
  return JSON.parse(text) as ReturnType<typeof partFacts>
}
