import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { IntentOperation } from '../../agent.ts'
import { applyDocumentEvidence, passagesToSend, selectScreenPassages } from './evidence.ts'
import type { Intent } from './intent.ts'

const page: IntentOperation = { id: 'op-page', method: 'GET', path: '/page', name: 'getPage' }

describe('applyDocumentEvidence', () => {
  it('marks a field required only when the passage contains that label', () => {
    const intent: Intent = {
      mentions: [
        { kind: 'field', label: 'Email' },
        { kind: 'field', label: 'Password' }
      ]
    }
    const marked = applyDocumentEvidence(intent, [{ text: 'Email is required.' }], [page])
    assert.equal(marked.mentions[0]?.kind === 'field' && marked.mentions[0].required, true)
    assert.equal(marked.mentions[1]?.kind === 'field' && marked.mentions[1].required, undefined)

    const other = applyDocumentEvidence(intent, [{ text: 'Password is required.' }], [page])
    assert.equal(other.mentions[0]?.kind === 'field' && other.mentions[0].required, undefined)
  })

  it('does not add a call for an API that was not checked', () => {
    const intent: Intent = { mentions: [{ kind: 'control', label: 'Login', event: 'click' }] }
    const next = applyDocumentEvidence(intent, [{ text: 'On Login call GET /secret.' }], [page])
    assert.equal(next.mentions.some((mention) => mention.kind === 'call'), false)
  })

  it('adds a checked call when the passage names the control and the API', () => {
    const intent: Intent = { mentions: [{ kind: 'control', label: 'Get template', event: 'click' }] }
    const next = applyDocumentEvidence(intent, [{ text: 'Get template calls GET /page.' }], [page])
    assert.deepEqual(
      next.mentions.find((mention) => mention.kind === 'call'),
      { kind: 'call', method: 'GET', path: '/page', controlLabel: 'Get template' }
    )
  })
})

const screen = { name: 'screen-01', route: '/route-01' }

describe('selectScreenPassages', () => {
  it('keeps the selected API section and drops another API', () => {
    const documents = [{
      name: 'mapping.md',
      text: 'The dashboard loads with get /page.\n\nCreate report opens a modal.\n\nAnother screen posts with POST /other.'
    }]
    assert.deepEqual(selectScreenPassages(documents, screen, [page]), [
      { documentName: 'mapping.md', text: 'The dashboard loads with get /page.' }
    ])
  })

  it('keeps a section that names the screen route', () => {
    const documents = [{
      name: 'mapping.md',
      text: 'Route /route-01 shows the welcome heading.\n\nBilling uses POST /other.'
    }]
    assert.deepEqual(selectScreenPassages(documents, screen, [page]), [
      { documentName: 'mapping.md', text: 'Route /route-01 shows the welcome heading.' }
    ])
  })

  it('keeps a section that names the screen and ignores a method word alone', () => {
    const documents = [{
      name: 'mapping.md',
      text: 'GET the latest template from the menu.\n\nOn screen-01 the heading is static.'
    }]
    assert.deepEqual(selectScreenPassages(documents, screen, [page]), [
      { documentName: 'mapping.md', text: 'On screen-01 the heading is static.' }
    ])
  })

  it('splits a long section and keeps only the slice that names the API', () => {
    const padding = 'x'.repeat(800)
    const documents = [{
      name: 'mapping.md',
      text: `${padding} GET /page stays.\n\nPOST /other is elsewhere.`
    }]
    const passages = selectScreenPassages(documents, screen, [page])
    assert.equal(passages.length, 1)
    assert.match(passages[0]?.text ?? '', /GET \/page stays/)
    assert.equal(passages[0]?.text.includes(padding), false)
    assert.equal(passages.some((passage) => passage.text.includes('POST /other')), false)
  })
})

describe('passagesToSend', () => {
  it('sends every match when there are four or fewer', () => {
    const filtered = [{ documentName: 'mapping.md', text: 'GET /page' }]
    assert.deepEqual(passagesToSend(filtered, null), filtered)
  })

  it('sends the ranked passages when more than four match', () => {
    const filtered = ['one', 'two', 'three', 'four', 'five'].map((text) => ({ documentName: 'mapping.md', text }))
    const ranked = filtered.slice(0, 4)
    assert.deepEqual(passagesToSend(filtered, ranked), ranked)
  })

  it('sends the filtered passages in order when ranking is unavailable', () => {
    const filtered = ['one', 'two', 'three', 'four', 'five'].map((text) => ({ documentName: 'mapping.md', text }))
    assert.deepEqual(passagesToSend(filtered, null), filtered)
    assert.deepEqual(passagesToSend(filtered, []), filtered)
  })
})
