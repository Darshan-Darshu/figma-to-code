import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { DesignFile, DesignNode } from '../../design.ts'
import { emptyProject, emptyScreenState } from '../project.ts'
import type { AnnotationProject, CatalogOperation, CodeScreen } from '../types.ts'
import { applyIncludedCards, findNodes, resolveProposal, setIncluded, wireCandidate } from './annotation-resolve.ts'
import { runAnnotationHarness } from './annotation-harness.ts'
import { executeAnnotationTool, type ToolContext } from './annotation-tools.ts'

describe('annotation node wiring', () => {
  it('drops a proposal whose node id is not the strong find_nodes candidate', () => {
    const world = loginWorld()
    const found = findNodes(world.file, world.project, 'screen-login', 'Email')
    const strong = found.filter((item) => item.strength === 'strong')
    assert.equal(strong.length, 1)
    assert.equal(strong[0]?.nodeId, 'email-text')
    const card = resolveProposal(world.project, world.file, {
      screenId: 'screen-login',
      label: 'Email',
      candidateKey: strong[0]!.key,
      nodeId: 'rectangle',
      kind: 'note',
      api: 'Required'
    }, new Map([[findKey('screen-login', 'Email'), found]]))
    if (!card) throw new Error('expected a card')
    assert.equal(card.status, 'unmatched')
    assert.equal(card.included, false)
    assert.equal(applyIncludedCards(world.project, [card]).annotations.length, 0)
  })

  it('does not wire a generic layer when that is the only match', () => {
    const world = loginWorld()
    const found = findNodes(world.file, world.project, 'screen-login', 'Rectangle 12')
    assert.equal(found.some((item) => item.strength === 'strong'), false)
    const card = resolveProposal(world.project, world.file, {
      screenId: 'screen-login',
      label: 'Rectangle 12',
      candidateKey: found[0]?.key ?? '',
      nodeId: 'rectangle',
      kind: 'note'
    }, new Map([[findKey('screen-login', 'Rectangle 12'), found]]))
    if (!card) throw new Error('expected a card')
    assert.equal(card.status, 'unmatched')
    assert.equal(applyIncludedCards(world.project, [card]).annotations.length, 0)
  })

  it('leaves two strong matches unwired until the user chooses one', () => {
    const world = loginWorld()
    world.file.nodes['email-copy'] = node({ id: 'email-copy', name: 'Hint', text: 'Email', parentId: 'frame', childIds: [] })
    world.file.nodes.frame!.childIds = ['email-text', 'email-copy', 'rectangle']
    const found = findNodes(world.file, world.project, 'screen-login', 'Email')
    assert.equal(found.filter((item) => item.strength === 'strong').length, 2)
    const card = resolveProposal(world.project, world.file, {
      screenId: 'screen-login',
      label: 'Email',
      candidateKey: found[0]!.key,
      nodeId: found[0]!.nodeId,
      kind: 'note',
      api: 'Required'
    }, new Map([[findKey('screen-login', 'Email'), found]]))
    if (!card) throw new Error('expected a card')
    assert.equal(card.status, 'ambiguous')
    assert.equal(card.nodeId, null)
    assert.equal(card.included, false)
    const chosen = wireCandidate([card], card.id, 'email-copy')
    assert.equal(chosen[0]?.status, 'wired')
    assert.equal(chosen[0]?.nodeId, 'email-copy')
    assert.equal(chosen[0]?.included, true)
    const saved = applyIncludedCards(world.project, chosen)
    assert.equal(saved.annotations.length, 1)
    assert.equal(saved.annotations[0]?.nodeId, 'email-copy')
    assert.equal(applyIncludedCards(world.project, [card]).annotations.length, 0)
  })
})

describe('annotation harness', () => {
  it('stops a phase after 12 tool steps and keeps the proposal already accepted', async () => {
    const world = loginWorld()
    let steps = 0
    const result = await runAnnotationHarness({
      brief: 'Login email is required.',
      project: world.project,
      file: world.file,
      async complete(messages, tools) {
        if (tools.some((tool) => tool.function.name === 'select_screens')) {
          return call('select_screens', { screenIds: 'screen-login' })
        }
        steps += 1
        if (steps === 1) return call('find_nodes', { screenId: 'screen-login', label: 'Email' })
        if (steps === 2) {
          const found = findNodes(world.file, world.project, 'screen-login', 'Email')
          return call('propose_annotation', {
            screenId: 'screen-login',
            label: 'Email',
            candidateKey: found.find((item) => item.strength === 'strong')!.key,
            nodeId: 'email-text',
            kind: 'note',
            api: 'Required'
          })
        }
        return call('read_screen_layers', { screenId: 'screen-login', offset: '0' })
      }
    })
    assert.equal(steps, 12)
    assert.equal(result.cards.filter((card) => card.status === 'wired').length, 1)
    assert.match(result.note, /12/)
  })

  it('annotates the chosen screen and does not ask the model to pick one', async () => {
    const world = loginWorld()
    const toolsSeen: string[] = []
    const result = await runAnnotationHarness({
      brief: 'Email is required.',
      project: world.project,
      file: world.file,
      screenId: 'screen-login',
      async complete(_messages, tools) {
        toolsSeen.push(tools.map((tool) => tool.function.name).join(','))
        if (!toolsSeen.some((names) => names.includes('find_nodes') && toolsSeen.length > 1)) return call('find_nodes', { screenId: 'screen-login', label: 'Email' })
        const found = findNodes(world.file, world.project, 'screen-login', 'Email')
        return call('propose_annotation', {
          screenId: 'screen-login',
          label: 'Email',
          candidateKey: found.find((item) => item.strength === 'strong')!.key,
          nodeId: 'email-text',
          kind: 'note',
          api: 'Required'
        })
      }
    })
    assert.equal(toolsSeen.some((names) => names.includes('select_screens')), false)
    assert.equal(result.cards[0]?.status, 'wired')
    assert.equal(result.cards[0]?.screenId, 'screen-login')
    const missing = await runAnnotationHarness({
      brief: 'Email is required.',
      project: world.project,
      file: world.file,
      screenId: 'screen-DI',
      async complete() {
        throw new Error('The model should not run for an unknown screen.')
      }
    })
    assert.equal(missing.cards.length, 0)
    assert.equal(missing.skipped[0]?.name, 'screen-DI')
  })

  it('does not pass one phase’s layer dump into the next phase', async () => {
    const world = loginWorld()
    const seen: string[] = []
    await runAnnotationHarness({
      brief: 'Annotate Login and Home.',
      project: world.project,
      file: world.file,
      async complete(messages, tools) {
        seen.push(messages.map((message) => message.content).join('\n'))
        if (tools.some((tool) => tool.function.name === 'select_screens')) {
          return call('select_screens', { screenIds: 'screen-login, screen-home' })
        }
        const screen = messages.some((message) => message.content.includes('screen-home')) ? 'screen-home' : 'screen-login'
        if (screen === 'screen-login' && !messages.some((message) => message.role === 'tool')) {
          return call('read_screen_layers', { screenId: 'screen-login', offset: '0' })
        }
        return { content: 'done', toolCalls: [] }
      }
    })
    const home = seen.filter((text) => text.includes('screen-home'))
    assert.ok(home.length > 0)
    assert.equal(home.some((text) => text.includes('SecretLayer')), false)
  })

  it('saves only included cards', () => {
    const world = loginWorld()
    const found = findNodes(world.file, world.project, 'screen-login', 'Email')
    const email = resolveProposal(world.project, world.file, {
      screenId: 'screen-login',
      label: 'Email',
      candidateKey: found.find((item) => item.nodeId === 'email-text')!.key,
      nodeId: 'email-text',
      kind: 'note',
      api: 'Required'
    }, new Map([[findKey('screen-login', 'Email'), found]]))
    if (!email) throw new Error('expected a card')
    const passwordFound = findNodes(world.file, world.project, 'screen-login', 'Password')
    const password = resolveProposal(world.project, world.file, {
      screenId: 'screen-login',
      label: 'Password',
      candidateKey: passwordFound.find((item) => item.strength === 'strong')!.key,
      nodeId: 'password-text',
      kind: 'note',
      api: 'Secret'
    }, new Map([[findKey('screen-login', 'Password'), passwordFound]]))
    if (!password) throw new Error('expected a card')
    assert.equal(email.status, 'wired')
    assert.equal(password.status, 'wired')
    const excluded = setIncluded([email, password], password.id, false)
    const saved = applyIncludedCards(world.project, excluded)
    assert.deepEqual(saved.annotations.map((item) => item.nodeId), ['email-text'])
    assert.equal(applyIncludedCards(world.project, setIncluded([email], email.id, false)).annotations.length, 0)
  })
})

describe('brief kinds', () => {
  it('compiles a click that names getPage into an interaction and a call', () => {
    const world = dashboardWorld()
    const found = findNodes(world.file, world.project, 'screen-01', 'export')
    const card = resolveProposal(world.project, world.file, {
      screenId: 'screen-01',
      label: 'export',
      candidateKey: found.find((item) => item.strength === 'strong')!.key,
      nodeId: 'export-text',
      kind: 'click',
      api: 'getPage'
    }, new Map([[findKey('screen-01', 'export'), found]]))
    if (!card) throw new Error('expected a card')
    assert.equal(card.status, 'wired')
    assert.equal(card.category, 'Interaction')
    assert.equal(card.action?.steps[0]?.type, 'call')
    assert.equal(card.action?.steps[0] && 'operationId' in card.action.steps[0] ? card.action.steps[0].operationId : '', 'op-page')
    const saved = applyIncludedCards(world.project, [card])
    assert.equal(saved.annotations[0]?.category, 'Interaction')
    assert.equal(saved.bindings.length, 0)
    assert.equal(saved.screens.find((item) => item.id === 'screen-01')?.actions.length, 1)
  })

  it('compiles a list into a binding and a screen query', () => {
    const world = dashboardWorld()
    const found = findNodes(world.file, world.project, 'screen-01', 'Dashboard')
    const card = resolveProposal(world.project, world.file, {
      screenId: 'screen-01',
      label: 'Dashboard',
      candidateKey: found.find((item) => item.strength === 'strong')!.key,
      nodeId: 'board-text',
      kind: 'list',
      api: 'getPage'
    }, new Map([[findKey('screen-01', 'Dashboard'), found]]))
    if (!card) throw new Error('expected a card')
    const saved = applyIncludedCards(world.project, [card])
    assert.equal(saved.bindings[0]?.role, 'list')
    assert.equal(saved.annotations.length, 0)
    assert.equal(saved.screens.find((item) => item.id === 'screen-01')?.queries[0]?.operationId, 'op-page')
  })

  it('rejects a raw binding and an unknown API without creating a card', () => {
    const world = dashboardWorld()
    const context = toolContext(world, 'screen-01')
    const binding = executeAnnotationTool('propose_annotation', { screenId: 'screen-01', label: 'export', kind: 'Binding', payload: '{"role":""}' }, context)
    assert.match(binding, /kind/)
    assert.equal(context.cards.length, 0)
    const missing = executeAnnotationTool('propose_annotation', { screenId: 'screen-01', label: 'export', kind: 'click', api: 'missingApi' }, context)
    assert.match(missing, /not in the API tab/)
    assert.equal(context.cards.length, 0)
    assert.equal(context.skipped.length, 1)
    assert.equal(applyIncludedCards(world.project, context.cards).annotations.length, 0)
  })

  it('collapses two proposes for the same label and kind', () => {
    const world = dashboardWorld()
    const context = toolContext(world, 'screen-01')
    executeAnnotationTool('find_nodes', { screenId: 'screen-01', label: 'export' }, context)
    const found = context.finds.get(findKey('screen-01', 'export')) ?? []
    const key = found.find((item) => item.strength === 'strong')!.key
    executeAnnotationTool('propose_annotation', { screenId: 'screen-01', label: 'export', kind: 'click', api: 'getPage', candidateKey: key }, context)
    executeAnnotationTool('propose_annotation', { screenId: 'screen-01', label: 'export', kind: 'click', api: 'POST /export', candidateKey: key }, context)
    assert.equal(context.cards.length, 1)
    assert.equal(context.cards[0]?.api, 'POST /export')
    assert.equal(context.cards[0]?.category, 'Interaction')
  })

  it('puts the API catalog in the phase prompt', async () => {
    const world = dashboardWorld()
    let prompt = ''
    await runAnnotationHarness({
      brief: 'The export is on click and calls getPage.',
      project: world.project,
      file: world.file,
      screenId: 'screen-01',
      async complete(messages) {
        prompt = messages.map((message) => message.content).join('\n')
        return { content: 'done', toolCalls: [] }
      }
    })
    assert.match(prompt, /op-page GET \/page getPage/)
    assert.match(prompt, /four boxes/)
    assert.match(prompt, /ask_user/)
  })

  it('updates one card from a review message and leaves the project unsaved', async () => {
    const world = dashboardWorld()
    const exportFound = findNodes(world.file, world.project, 'screen-01', 'export')
    const exportCard = resolveProposal(world.project, world.file, {
      screenId: 'screen-01',
      label: 'export',
      candidateKey: exportFound.find((item) => item.strength === 'strong')!.key,
      nodeId: 'export-text',
      kind: 'click',
      api: 'getPage'
    }, new Map([[findKey('screen-01', 'export'), exportFound]]))
    const boardFound = findNodes(world.file, world.project, 'screen-01', 'Dashboard')
    const boardCard = resolveProposal(world.project, world.file, {
      screenId: 'screen-01',
      label: 'Dashboard',
      candidateKey: boardFound.find((item) => item.strength === 'strong')!.key,
      nodeId: 'board-text',
      kind: 'list',
      api: 'getPage'
    }, new Map([[findKey('screen-01', 'Dashboard'), boardFound]]))
    if (!exportCard || !boardCard) throw new Error('expected cards')
    const result = await runAnnotationHarness({
      brief: 'The export is on click and calls getPage. The dashboard comes from getPage.',
      project: world.project,
      file: world.file,
      screenId: 'screen-01',
      message: 'Change export to call POST /export.',
      cards: [exportCard, boardCard],
      async complete(messages) {
        const text = messages.map((message) => message.content).join('\n')
        assert.match(text, /Change:\nChange export/)
        if (!messages.some((message) => message.role === 'tool')) {
          return call('propose_annotation', { screenId: 'screen-01', label: 'export', kind: 'click', api: 'POST /export' })
        }
        return { content: 'done', toolCalls: [] }
      }
    })
    assert.equal(result.cards.length, 2)
    assert.equal(result.cards.find((card) => card.label === 'export')?.api, 'POST /export')
    assert.equal(result.cards.find((card) => card.label === 'Dashboard')?.kind, 'list')
    assert.match(result.reply, /export now calls POST \/export/)
    assert.equal(world.project.annotations.length, 0)
    assert.equal(world.project.screens.find((item) => item.id === 'screen-01')?.actions.length, 0)
  })

  it('does not wire the screen or frame name and still wires Export', () => {
    const world = dashboardWorld()
    const context = toolContext(world, 'screen-01')
    const screen = executeAnnotationTool('find_nodes', { screenId: 'screen-01', label: 'Dashboard' }, context)
    assert.match(screen, /not a control/)
    assert.match(screen, /ask_user/)
    assert.equal(context.finds.size, 0)
    const proposed = executeAnnotationTool('propose_annotation', { screenId: 'screen-01', label: 'Dashboard', kind: 'list', api: 'getPage' }, context)
    assert.match(proposed, /ask_user/)
    assert.equal(context.cards.length, 0)
    const frame = executeAnnotationTool('find_nodes', { screenId: 'screen-01', label: 'Dashboard-1' }, context)
    assert.match(frame, /ask_user/)
    executeAnnotationTool('find_nodes', { screenId: 'screen-01', label: 'export' }, context)
    const key = (context.finds.get(findKey('screen-01', 'export')) ?? []).find((item) => item.strength === 'strong')!.key
    executeAnnotationTool('propose_annotation', { screenId: 'screen-01', label: 'export', kind: 'click', api: 'getPage', candidateKey: key }, context)
    assert.equal(context.cards.length, 1)
    assert.equal(context.cards[0]?.status, 'wired')
    assert.equal(context.cards[0]?.label, 'export')
    assert.equal(applyIncludedCards(world.project, context.cards).annotations.length, 1)
  })

  it('stops to ask which layers a phrase means and does not save', async () => {
    const world = dashboardWorld()
    let calls = 0
    const result = await runAnnotationHarness({
      brief: 'The four boxes on the dashboard should come from getPage.',
      project: world.project,
      file: world.file,
      screenId: 'screen-01',
      async complete() {
        calls += 1
        return call('ask_user', { question: 'Which four boxes should come from getPage?', choices: 'Pageviews, Monthly users, New sign ups, Subscriptions' })
      }
    })
    assert.equal(calls, 1)
    assert.equal(result.question?.question, 'Which four boxes should come from getPage?')
    assert.deepEqual(result.question?.choices, ['Pageviews', 'Monthly users', 'New sign ups', 'Subscriptions'])
    assert.equal(result.cards.length, 0)
    assert.equal(world.project.annotations.length, 0)
    assert.equal(world.project.screens[0]?.queries.length, 0)
  })

  it('turns four confirmed metric labels into text bindings and one shared query', () => {
    const world = dashboardWorld()
    const labels = ['Pageviews', 'Monthly users', 'New sign ups', 'Subscriptions'] as const
    const ids = ['views', 'users', 'signups', 'subs']
    world.file.nodes['dash-frame']!.childIds = ['export-text', 'board-text', ...ids]
    for (const [index, label] of labels.entries()) {
      const id = ids[index]!
      world.file.nodes[id] = node({ id, name: label, text: label, parentId: 'dash-frame', childIds: [] })
    }
    const context = toolContext(world, 'screen-01')
    for (const label of labels) {
      executeAnnotationTool('find_nodes', { screenId: 'screen-01', label }, context)
      const key = (context.finds.get(findKey('screen-01', label)) ?? []).find((item) => item.strength === 'strong')!.key
      executeAnnotationTool('propose_annotation', { screenId: 'screen-01', label, kind: 'value', api: 'getPage', candidateKey: key }, context)
    }
    assert.equal(context.cards.length, 4)
    assert.equal(context.cards.every((card) => card.kind === 'value' && card.status === 'wired'), true)
    assert.equal(context.cards.some((card) => card.label === 'Dashboard'), false)
    const saved = applyIncludedCards(world.project, context.cards)
    assert.deepEqual(saved.bindings.map((item) => item.role), ['text', 'text', 'text', 'text'])
    assert.equal(saved.screens.find((item) => item.id === 'screen-01')?.queries.length, 1)
    assert.equal(saved.screens.find((item) => item.id === 'screen-01')?.queries[0]?.operationId, 'op-page')
    assert.equal(saved.annotations.length, 0)
  })
})

function call(name: string, args: Record<string, string>) {
  return { content: '', toolCalls: [{ id: name, name, arguments: args }] }
}

function findKey(screenId: string, label: string): string {
  return `${screenId}\n${label.trim().toLowerCase().replace(/\s+/g, ' ')}`
}

function toolContext(world: { file: DesignFile; project: AnnotationProject }, screenId: string): ToolContext {
  return { project: world.project, file: world.file, scopeScreenId: screenId, finds: new Map(), cards: [], skipped: [], selection: null, proposalIndex: 0, question: null }
}

function dashboardWorld(): { file: DesignFile; project: AnnotationProject } {
  const frame = node({ id: 'dash-frame', name: 'Dashboard-1', parentId: null, childIds: ['export-text', 'board-text'] })
  const file: DesignFile = {
    name: 'File',
    fileKey: 'file',
    version: '1',
    pages: [{ id: 'page', name: 'Page', childIds: ['dash-frame'] }],
    nodes: {
      'dash-frame': frame,
      'export-text': node({ id: 'export-text', name: 'Export', text: 'export', parentId: 'dash-frame', childIds: [] }),
      'board-text': node({ id: 'board-text', name: 'Board', text: 'Dashboard', parentId: 'dash-frame', childIds: [] })
    },
    warnings: []
  }
  const project = emptyProject('file')
  project.screens.push(screen('screen-01', 'screen-01', 'dash-frame'))
  project.operations.push(operation('op-page', 'getPage', 'GET', '/page'), operation('op-export', 'exportFile', 'POST', '/export'))
  return { file, project }
}

function operation(id: string, name: string, method: CatalogOperation['method'], path: string): CatalogOperation {
  return { id, name, method, path, source: 'manual', parameters: [], successResponses: [], errorResponses: [], examples: [], tags: [], availability: 'active' }
}

function loginWorld(): { file: DesignFile; project: AnnotationProject } {
  const frame = node({ id: 'frame', name: 'Login', parentId: null, childIds: ['email-text', 'password-text', 'rectangle', 'secret'] })
  const home = node({ id: 'home-frame', name: 'Home', parentId: null, childIds: ['home-title'] })
  const file: DesignFile = {
    name: 'File',
    fileKey: 'file',
    version: '1',
    pages: [{ id: 'page', name: 'Page', childIds: ['frame', 'home-frame'] }],
    nodes: {
      frame,
      'email-text': node({ id: 'email-text', name: 'Label', text: 'Email', parentId: 'frame', childIds: [] }),
      'password-text': node({ id: 'password-text', name: 'Label', text: 'Password', parentId: 'frame', childIds: [] }),
      rectangle: node({ id: 'rectangle', name: 'Rectangle 12', parentId: 'frame', childIds: [] }),
      secret: node({ id: 'secret', name: 'SecretLayer', text: 'hidden', parentId: 'frame', childIds: [] }),
      'home-frame': home,
      'home-title': node({ id: 'home-title', name: 'Title', text: 'Welcome', parentId: 'home-frame', childIds: [] })
    },
    warnings: []
  }
  const project = emptyProject('file')
  project.screens.push(screen('screen-login', 'Login', 'frame'), screen('screen-home', 'Home', 'home-frame'))
  return { file, project }
}

function screen(id: string, name: string, frameId: string): CodeScreen {
  return { id, name, route: `/${name.toLowerCase()}`, frames: [{ nodeId: frameId, role: 'default', featureName: 'default' }], state: emptyScreenState(), queries: [], actions: [], ruleOverrides: [] }
}

function node(input: { id: string; name: string; parentId: string | null; childIds: string[]; text?: string }): DesignNode {
  return {
    id: input.id,
    name: input.name,
    type: 'FRAME',
    parentId: input.parentId,
    childIds: input.childIds,
    bounds: null,
    renderBounds: null,
    visible: true,
    imageUrl: null,
    imageRef: null,
    text: input.text ?? null,
    fontSize: null,
    fontWeight: null,
    fill: null,
    cornerRadius: null,
    opacity: 1
  }
}
