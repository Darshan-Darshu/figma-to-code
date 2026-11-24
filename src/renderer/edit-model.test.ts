import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  commitEdit,
  createNode,
  deleteEdit,
  effectiveBounds,
  emptyEditDocument,
  hitTestScene,
  historyOf,
  moveBy,
  parentForNewNode,
  parseEditDocument,
  reconcileEdits,
  redoEdit,
  resizeBounds,
  setEditProperty,
  setImportedBounds,
  setImportedName,
  undoEdit
} from './edit-model.ts'

const pageId = '0:1'

describe('edit model', () => {
  it('uses an override when a layer has been moved', () => {
    const original = { x: 10, y: 20, width: 30, height: 40 }
    const override = { x: 1, y: 2, width: 30, height: 40 }
    assert.deepEqual(effectiveBounds(original, override), override)
    assert.deepEqual(effectiveBounds(original, undefined), original)
    assert.equal(effectiveBounds(null, undefined), null)
  })

  it('adds a rectangle to the page and a shape drawn inside a frame to that frame', () => {
    let document = emptyEditDocument('FileKey')
    document = createNode(document, {
      pageId,
      kind: 'frame',
      bounds: { x: 0, y: 0, width: 200, height: 100 }
    })
    const frameId = document.roots[pageId]![0]!
    document = createNode(document, {
      pageId,
      kind: 'rectangle',
      bounds: { x: 10, y: 10, width: 40, height: 20 }
    })
    const rectangleId = document.nodes[frameId]!.kind === 'frame' ? document.nodes[frameId].childIds[0]! : ''

    assert.equal(document.nodes[frameId]?.kind, 'frame')
    assert.equal(document.nodes[rectangleId]?.parentId, frameId)
    assert.deepEqual(document.roots[pageId], [frameId])
    assert.equal(parentForNewNode(document, pageId, 12, 12), frameId)
    assert.equal(parentForNewNode(document, pageId, 400, 400), pageId)
  })

  it('moves an edit node with its children and stores an override for an imported layer', () => {
    let document = createNode(emptyEditDocument('FileKey'), {
      pageId,
      kind: 'frame',
      bounds: { x: 0, y: 0, width: 100, height: 80 }
    })
    const frameId = document.roots[pageId]![0]!
    document = createNode(document, {
      pageId,
      kind: 'text',
      bounds: { x: 8, y: 8, width: 40, height: 16 }
    })
    const textId = document.nodes[frameId]!.kind === 'frame' ? document.nodes[frameId].childIds[0]! : ''
    document = moveBy(document, frameId, 5, 6)

    assert.equal(document.nodes[frameId]?.bounds.x, 5)
    assert.equal(document.nodes[textId]?.bounds.x, 13)
    assert.equal(document.nodes[textId]?.bounds.y, 14)

    const moved = moveBy(document, '1:2', 4, 0, { x: 10, y: 10, width: 20, height: 20 })
    assert.deepEqual(moved.overrides['1:2'], { x: 14, y: 10, width: 20, height: 20 })
    const again = moveBy(moved, '1:2', 1, 2)
    assert.deepEqual(again.overrides['1:2'], { x: 15, y: 12, width: 20, height: 20 })
  })

  it('keeps resized bounds at least 1px', () => {
    const shrunk = resizeBounds({ x: 10, y: 10, width: 8, height: 8 }, 'se', -40, -40)
    assert.deepEqual(shrunk, { x: 10, y: 10, width: 1, height: 1 })

    const west = resizeBounds({ x: 10, y: 10, width: 20, height: 10 }, 'w', 5, 0)
    assert.deepEqual(west, { x: 15, y: 10, width: 15, height: 10 })
  })

  it('deletes a new object and refuses to delete an imported layer', () => {
    let document = createNode(emptyEditDocument('FileKey'), {
      pageId,
      kind: 'rectangle',
      bounds: { x: 0, y: 0, width: 10, height: 10 }
    })
    const id = document.roots[pageId]![0]!
    const removed = deleteEdit(document, id)
    assert.deepEqual(removed.nodes, {})
    assert.deepEqual(removed.roots[pageId], [])
    assert.equal(deleteEdit(document, '1:2'), null)
  })

  it('hits a new object before an imported layer underneath it', () => {
    const document = createNode(emptyEditDocument('FileKey'), {
      pageId,
      kind: 'rectangle',
      bounds: { x: 0, y: 0, width: 50, height: 50 }
    })
    const created = document.roots[pageId]![0]!
    const imported = {
      nodes: {
        '1:2': { childIds: [], bounds: { x: 0, y: 0, width: 80, height: 80 } }
      },
      rootChildIds: ['1:2']
    }

    assert.equal(hitTestScene(document, pageId, imported, 10, 10), created)
    assert.equal(hitTestScene(document, pageId, imported, 70, 70), '1:2')
  })

  it('drops overrides for layers that are gone after re-import', () => {
    const document = {
      ...emptyEditDocument('FileKey'),
      overrides: {
        '1:2': { x: 1, y: 1, width: 2, height: 2 },
        '9:9': { x: 3, y: 3, width: 4, height: 4 }
      },
      names: { '9:9': 'Gone' }
    }
    const next = reconcileEdits(document, new Set(['1:2']))
    assert.deepEqual(next.overrides, { '1:2': { x: 1, y: 1, width: 2, height: 2 } })
    assert.deepEqual(next.names, {})
  })

  it('turns a corrupt save into an empty overlay', () => {
    const parsed = parseEditDocument({ fileKey: 'Other', nodes: {} }, 'FileKey')
    assert.equal(parsed.corrupt, true)
    assert.equal(parsed.document.fileKey, 'FileKey')
    assert.deepEqual(parsed.document.nodes, {})
  })

  it('reads a document it created', () => {
    const document = createNode(emptyEditDocument('FileKey'), {
      pageId,
      kind: 'rectangle',
      bounds: { x: 1, y: 2, width: 3, height: 4 }
    })
    const parsed = parseEditDocument(document, 'FileKey')
    assert.equal(parsed.corrupt, false)
    assert.deepEqual(parsed.document, document)
  })

  it('updates fill and text, and reverts nothing for a property the node does not have', () => {
    let document = createNode(emptyEditDocument('FileKey'), {
      pageId,
      kind: 'text',
      bounds: { x: 0, y: 0, width: 80, height: 24 }
    })
    const id = document.roots[pageId]![0]!
    document = setEditProperty(document, id, 'content', 'Hello')
    document = setEditProperty(document, id, 'fontSize', 18)
    document = setEditProperty(document, id, 'fill', '#ff00aa')
    const node = document.nodes[id]
    assert.equal(node?.kind, 'text')
    if (node?.kind === 'text') {
      assert.equal(node.content, 'Hello')
      assert.equal(node.fontSize, 18)
      assert.equal(node.fill, '#ff00aa')
    }
  })

  it('writes imported position and name without creating an edit node', () => {
    const origin = { x: 4, y: 6, width: 10, height: 12 }
    let document = setImportedBounds(emptyEditDocument('FileKey'), '1:2', origin, { x: 9 })
    document = setImportedName(document, '1:2', 'Hero')
    assert.deepEqual(document.overrides['1:2'], { x: 9, y: 6, width: 10, height: 12 })
    assert.equal(document.names['1:2'], 'Hero')
    assert.equal(document.nodes['1:2'], undefined)
  })

  it('undoes and redoes one committed change', () => {
    const start = emptyEditDocument('FileKey')
    const created = createNode(start, {
      pageId,
      kind: 'rectangle',
      bounds: { x: 0, y: 0, width: 10, height: 10 }
    })
    const history = commitEdit(historyOf(start), created)
    const undone = undoEdit(history)
    assert.deepEqual(undone.present.nodes, {})
    const redone = redoEdit(undone)
    assert.equal(Object.keys(redone.present.nodes).length, 1)
  })
})
