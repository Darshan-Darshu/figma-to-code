import type { Bounds } from '../shared/design.js'

export interface ViewState {
  panX: number
  panY: number
  zoom: number
}

export function worldPoint(view: ViewState, cursorX: number, cursorY: number): { x: number; y: number } {
  return {
    x: (cursorX - view.panX) / view.zoom,
    y: (cursorY - view.panY) / view.zoom
  }
}

const MIN_ZOOM = 0.02
const MAX_ZOOM = 32

export function zoomAt(view: ViewState, cursorX: number, cursorY: number, deltaY: number, deltaMode = 0): ViewState {
  const pixels = wheelPixels(deltaY, deltaMode, 800)
  const zoom = clamp(view.zoom * Math.exp(-pixels * 0.0015), MIN_ZOOM, MAX_ZOOM)
  const before = worldPoint(view, cursorX, cursorY)
  return {
    zoom,
    panX: cursorX - before.x * zoom,
    panY: cursorY - before.y * zoom
  }
}

export function panBy(view: ViewState, deltaX: number, deltaY: number): ViewState {
  return { ...view, panX: view.panX - deltaX, panY: view.panY - deltaY }
}

export interface WheelInput {
  cursorX: number
  cursorY: number
  deltaX: number
  deltaY: number
  deltaMode?: number
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  viewportWidth?: number
  viewportHeight?: number
}

export function applyWheel(view: ViewState, input: WheelInput): ViewState {
  if (input.ctrlKey || input.metaKey) {
    return zoomAt(view, input.cursorX, input.cursorY, input.deltaY, input.deltaMode ?? 0)
  }
  const width = input.viewportWidth ?? 800
  const height = input.viewportHeight ?? 600
  let deltaX = wheelPixels(input.deltaX, input.deltaMode ?? 0, width)
  let deltaY = wheelPixels(input.deltaY, input.deltaMode ?? 0, height)
  if (input.shiftKey && deltaX === 0) {
    deltaX = deltaY
    deltaY = 0
  }
  return panBy(view, deltaX, deltaY)
}

function wheelPixels(delta: number, deltaMode: number, pageSize: number): number {
  if (deltaMode === 1) return delta * 40
  if (deltaMode === 2) return delta * pageSize
  return delta
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function fitView(bounds: Bounds, width: number, height: number, maxZoom = MAX_ZOOM): ViewState {
  const padding = 48
  const availableWidth = Math.max(width - padding * 2, 1)
  const availableHeight = Math.max(height - padding * 2, 1)
  const zoom = clamp(Math.min(availableWidth / bounds.width, availableHeight / bounds.height), MIN_ZOOM, maxZoom)
  return {
    zoom,
    panX: (width - bounds.width * zoom) / 2 - bounds.x * zoom,
    panY: (height - bounds.height * zoom) / 2 - bounds.y * zoom
  }
}

const READABLE_ZOOM = 0.22

export function openingView(page: Bounds, screens: Bounds[], width: number, height: number): ViewState {
  const fitted = fitView(page, width, height)
  const screen = screens[0]
  if (!screen || fitted.zoom >= READABLE_ZOOM) return fitted
  return fitView(screen, width, height)
}

export function unionBounds(bounds: Bounds[]): Bounds | null {
  if (bounds.length === 0) return null
  const minX = Math.min(...bounds.map((item) => item.x))
  const minY = Math.min(...bounds.map((item) => item.y))
  const maxX = Math.max(...bounds.map((item) => item.x + item.width))
  const maxY = Math.max(...bounds.map((item) => item.y + item.height))
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}
