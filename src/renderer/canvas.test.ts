import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { hitTest } from './hit-test.ts'
import { applyWheel, fitView, openingView, worldPoint, zoomAt } from './view.ts'

describe('canvas geometry', () => {
  it('selects the nested front layer', () => {
    const nodes = {
      '2:1': {
        childIds: ['2:2', '2:4'],
        bounds: { x: 0, y: 0, width: 200, height: 100 }
      },
      '2:2': { childIds: [], bounds: { x: 10, y: 10, width: 40, height: 20 } },
      '2:4': { childIds: [], bounds: { x: 10, y: 10, width: 30, height: 20 } }
    }

    assert.equal(hitTest(nodes, ['2:1'], 15, 15), '2:4')
    assert.equal(hitTest(nodes, ['2:1'], 80, 80), '2:1')
  })

  it('zooms toward the cursor', () => {
    const next = zoomAt({ panX: 0, panY: 0, zoom: 1 }, 100, 50, -1)
    const point = worldPoint(next, 100, 50)
    assert.ok(Math.abs(point.x - 100) < 0.001)
    assert.ok(Math.abs(point.y - 50) < 0.001)
    assert.ok(next.zoom > 1)
  })

  it('pans on scroll and zooms on pinch', () => {
    const start = { panX: 20, panY: 30, zoom: 1 }
    const panned = applyWheel(start, { cursorX: 10, cursorY: 10, deltaX: 12, deltaY: 40 })
    assert.equal(panned.zoom, 1)
    assert.equal(panned.panX, 8)
    assert.equal(panned.panY, -10)

    const zoomed = applyWheel(start, { cursorX: 100, cursorY: 50, deltaX: 0, deltaY: -80, ctrlKey: true })
    const point = worldPoint(zoomed, 100, 50)
    assert.ok(zoomed.zoom > 1)
    assert.ok(zoomed.zoom < 1.2)
    assert.ok(Math.abs(point.x - 80) < 0.001)
    assert.ok(Math.abs(point.y - 20) < 0.001)
  })

  it('fits the whole frame in the canvas and centers it', () => {
    const next = fitView({ x: 100, y: 40, width: 2000, height: 1000 }, 1000, 800)
    assert.ok(next.zoom < 1)
    assert.ok(Math.abs(worldPoint(next, 500, 400).x - 1100) < 0.001)
    assert.ok(Math.abs(worldPoint(next, 500, 400).y - 540) < 0.001)
    const left = next.panX + 100 * next.zoom
    const top = next.panY + 40 * next.zoom
    assert.ok(left >= 48)
    assert.ok(top >= 48)
    assert.ok(left + 2000 * next.zoom <= 952)
    assert.ok(top + 1000 * next.zoom <= 752)
  })

  it('opens a huge page on the first screen instead of shrinking every frame', () => {
    const page = { x: 0, y: 0, width: 8768, height: 8650 }
    const screen = { x: 620, y: 40, width: 1440, height: 1851 }
    const shrunk = fitView(page, 900, 700)
    assert.ok(shrunk.zoom < 0.22)
    const opened = openingView(page, [screen], 900, 700)
    assert.ok(opened.zoom > shrunk.zoom)
    const center = worldPoint(opened, 450, 350)
    assert.ok(center.x > screen.x && center.x < screen.x + screen.width)
    assert.ok(center.y > screen.y && center.y < screen.y + screen.height)
  })

  it('turns shift-scroll into horizontal pan', () => {
    const next = applyWheel({ panX: 0, panY: 0, zoom: 1 }, { cursorX: 0, cursorY: 0, deltaX: 0, deltaY: 25, shiftKey: true })
    assert.equal(next.panX, -25)
    assert.equal(next.panY, 0)
  })
})
