import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { emptyProject } from '../shared/annotation/index.ts'
import type { DesignFile } from '../shared/design.ts'
import { activateProposal, annotationScreenChoices, annotationScreenForNode, chooseProposalCandidate, confirmedLayerId } from './agent-modal.ts'
import type { ProposalCard } from '../shared/annotation/agent/annotation-resolve.ts'
import type { PlanRow } from '../shared/annotation/agent/compile.ts'

describe('annotation screens', () => {
  it('lists annotation screens and finds the one that owns a layer', () => {
    const project = emptyProject('file')
    project.screens.push({
      id: 'screen-login',
      name: 'Login',
      route: '/login',
      frames: [{ nodeId: '2:1', role: 'default', featureName: 'default' }],
      state: { form: [], server: [], ui: [], computed: [], storeRefs: [] },
      queries: [],
      actions: [],
      ruleOverrides: []
    })
    assert.deepEqual(annotationScreenChoices(project), [{ id: 'screen-login', label: 'Login · /login' }])
    const file = { nodes: { '2:1': { parentId: null, childIds: ['2:2'] }, '2:2': { parentId: '2:1', childIds: [] } } } as unknown as DesignFile
    assert.equal(annotationScreenForNode(project, file, '2:2')?.id, 'screen-login')
  })

  it('focuses the first layer that was written and skips an earlier conflict', () => {
    const rows: PlanRow[] = [
      { key: 'a', label: 'Email', nodeId: '2:2', nodeName: 'Email', summary: 'kept form.username', status: 'conflict' },
      { key: 'b', label: 'Login', nodeId: '2:8', nodeName: 'Login', summary: 'calls POST /login', status: 'add' },
      { key: 'c', label: 'Password', nodeId: '2:3', nodeName: 'Password', summary: 'form.password', status: 'fill' }
    ]
    assert.equal(confirmedLayerId(rows), '2:8')
    assert.equal(confirmedLayerId([{ ...rows[0]!, nodeId: null }]), null)
  })

  it('selects a wired card and does not save it', () => {
    const selected: string[] = []
    let saved = 0
    const card = proposal({ status: 'wired', nodeId: 'email-text', included: true })
    activateProposal(card, {
      selectNode(nodeId) {
        selected.push(nodeId)
      }
    })
    assert.deepEqual(selected, ['email-text'])
    assert.equal(saved, 0)
  })

  it('wires only the candidate the user clicks', () => {
    const selected: string[] = []
    const card = proposal({
      status: 'ambiguous',
      nodeId: null,
      included: false,
      candidates: [
        { key: 'a', nodeId: 'email-text', nodeName: 'Email', reason: 'text is Email' },
        { key: 'b', nodeId: 'email-copy', nodeName: 'Email', reason: 'text is Email' }
      ]
    })
    const chosen = chooseProposalCandidate([card], card.id, 'email-copy', {
      selectNode(nodeId) {
        selected.push(nodeId)
      }
    })
    assert.deepEqual(selected, ['email-copy'])
    assert.equal(chosen[0]?.nodeId, 'email-copy')
    assert.equal(chosen[0]?.status, 'wired')
    const ignored = chooseProposalCandidate([card], card.id, 'rectangle', { selectNode() {} })
    assert.equal(ignored[0]?.status, 'ambiguous')
    assert.equal(ignored[0]?.nodeId, null)
  })
})

function proposal(overrides: Partial<ProposalCard>): ProposalCard {
  return {
    id: 'proposal-email',
    status: 'wired',
    screenId: 'screen-login',
    screenName: 'Login',
    label: 'Email',
    kind: 'note',
    category: 'Notes',
    summary: 'Required',
    nodeId: 'email-text',
    nodeName: 'Email',
    reason: 'text is Email',
    effect: 'add',
    included: true,
    candidates: [],
    data: { content: 'Required' },
    action: null,
    query: null,
    api: '',
    problem: '',
    ...overrides
  }
}
