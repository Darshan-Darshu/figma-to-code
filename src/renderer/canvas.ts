import type { Bounds, DesignEffect, DesignFile, DesignNode, ImportProgress, RenderNodesInput, RenderNodesResult } from '../shared/design.js'
import type { EditNode, LineFlow } from '../shared/edit.js'
import type { EditDocument, EditSaveResult } from '../shared/edit.js'
import { emptyProject } from '../shared/annotation/index.js'
import type { AppSpec, ExportNodeInput, ExportNodeResult, SpecSaveResult } from '../shared/spec.js'
import { mountAgentModal } from './agent-modal.js'
import { mountAnnotations, type Annotations } from './annotations.js'
import { renderInspectView } from './dev-context.js'
import {
  boundsFromDrag,
  commitEdit,
  createNode,
  deleteEdit,
  effectiveBounds,
  emptyEditDocument,
  historyOf,
  hitTestScene,
  isPathKind,
  lineEndpoints,
  lineFlow,
  alignedPosition,
  moveWithDescendants,
  shiftedBounds,
  reconcileEdits,
  redoEdit,
  resizeEdit,
  resizeImported,
  scaleNode,
  setEditProperty,
  setImportedBounds,
  setImportedContent,
  setImportedFill,
  setImportedFontSize,
  setImportedName,
  undoEdit,
  type AlignEdge,
  type EditHistory,
  type ResizeHandle
} from './edit-model.js'
import { mountInspector, type InspectorPaint, type InspectorProperty, type InspectorTarget } from './inspector.js'
import { expandLayerAncestors, markSelected, renderLayerTree, resetLayerState } from './layers.js'
import { detachedTextIds, plateLayerIds, textIsDetached } from './plate.js'
import { mountToolbar, toolFromShortcut, type ToolName } from './toolbar.js'
import { applyWheel, openingView, unionBounds, worldPoint, type ViewState } from './view.js'

export interface ViewerElements {
  pageSelect: HTMLSelectElement
  pageList: HTMLElement
  pageSearch: HTMLInputElement
  fileName: HTMLElement
  layers: HTMLElement
  toolbar: HTMLElement
  inspector: HTMLElement
  viewport: HTMLElement
  world: HTMLElement
  apiList: HTMLElement
  detachedList: HTMLElement
  addApi: HTMLButtonElement
  designPane: HTMLElement
  stylesPane: HTMLElement
  styleList: HTMLElement
  behaviorBlock: HTMLElement
  behaviorForm: HTMLFormElement
  apiPane: HTMLFormElement
  apiEmpty: HTMLElement
  ruleList: HTMLElement
  addRule: HTMLButtonElement
  rulePane: HTMLFormElement
  ruleEmpty: HTMLElement
  documentList: HTMLElement
  addDocument: HTMLButtonElement
  importDocument: HTMLButtonElement
  documentPane: HTMLFormElement
  documentEmpty: HTMLElement
  annotationEmpty: HTMLElement
  agentLayer: HTMLButtonElement
  agentModal: HTMLElement
  inspectHost: HTMLElement
  openEditor: HTMLButtonElement
  selectProject: HTMLButtonElement
  projectFolder: HTMLElement
}

export interface ViewerHost {
  saveEdits(document: EditDocument): Promise<EditSaveResult>
  saveSpec(spec: AppSpec): Promise<SpecSaveResult>
  exportNode(input: ExportNodeInput): Promise<ExportNodeResult>
  renderNodes(input: RenderNodesInput): Promise<RenderNodesResult>
  setStatus(message: string): void
  prioritizePage?(pageId: string): void
}

export interface Viewer {
  setFile(file: DesignFile, edits: EditDocument, spec: AppSpec): void
  applyProgress(progress: ImportProgress): void
}

type DrawTool = 'frame' | 'section' | 'slice' | 'rectangle' | 'line' | 'arrow' | 'ellipse' | 'polygon' | 'star'

interface GestureBase {
  pointerId: number
  startX: number
  startY: number
  origin: EditDocument
  past: EditDocument[]
}

interface PanGesture {
  kind: 'pan'
  pointerId: number
  startX: number
  startY: number
  panX: number
  panY: number
}

interface MoveGesture extends GestureBase {
  kind: 'move'
  id: string
  startWorldX: number
  startWorldY: number
  imported?: Bounds
  moved: boolean
}

interface ResizeGesture extends GestureBase {
  kind: 'resize'
  id: string
  handle: ResizeHandle
  startWorldX: number
  startWorldY: number
  imported?: Bounds
}

interface CreateGesture extends GestureBase {
  kind: 'create'
  shape: DrawTool
  startWorldX: number
  startWorldY: number
}

interface ScaleGesture extends GestureBase {
  kind: 'scale'
  id: string
  centerX: number
  centerY: number
  startDist: number
  imported?: Bounds
}

type Gesture = PanGesture | MoveGesture | ResizeGesture | CreateGesture | ScaleGesture

const HANDLES: ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

export function mountViewer(elements: ViewerElements, host: ViewerHost): Viewer {
  const { pageSelect, pageList, pageSearch, fileName, layers, toolbar, inspector: inspectorRoot, viewport, world, inspectHost } = elements
  const tools = mountToolbar(toolbar, (next) => {
    setTool(next)
  })
  const selection = document.createElement('div')
  selection.className = 'selection'
  selection.hidden = true
  for (const handle of HANDLES) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'handle'
    button.dataset.handle = handle
    button.setAttribute('aria-label', `Resize ${handle}`)
    selection.append(button)
  }
  const sizeLabel = document.createElement('span')
  sizeLabel.className = 'selection-size'
  selection.append(sizeLabel)
  const draft = document.createElement('div')
  draft.className = 'draft'
  draft.hidden = true
  const textEditor = document.createElement('div')
  textEditor.className = 'text-editor'
  textEditor.contentEditable = 'true'
  textEditor.hidden = true
  textEditor.spellcheck = false
  textEditor.setAttribute('role', 'textbox')
  textEditor.setAttribute('aria-label', 'Text')
  const hover = document.createElement('div')
  hover.className = 'hover-outline'
  hover.hidden = true
  world.append(draft, hover, selection, textEditor)

  renderInspectView(inspectHost, null)

  const inspector = mountInspector(
    inspectorRoot,
    (property, value) => {
      applyInspector(property, value)
    },
    (edge) => {
      alignSelection(edge)
    }
  )

  let file: DesignFile | null = null
  let pageId: string | null = null
  let selectedId: string | null = null
  let agentBusy = false
  let hoveredId: string | null = null
  let annotations: Annotations
  let history: EditHistory = historyOf(emptyEditDocument(''))
  let view: ViewState = { panX: 0, panY: 0, zoom: 1 }
  let tool: ToolName = 'move'
  let space = false
  let gesture: Gesture | null = null
  let stickToFit = true
  const plateInflight = new Set<string>()

  const applyTransform = (): void => {
    world.style.transform = `translate(${view.panX}px, ${view.panY}px) scale(${view.zoom})`
    placeSelection()
  }

  const paint = (): void => {
    for (const image of world.querySelectorAll('.figma-node, .edit-node')) image.remove()
    if (!file || !pageId) {
      placeSelection()
      return
    }
    const page = file.pages.find((item) => item.id === pageId)
    if (!page) return
    const fragment = document.createDocumentFragment()
    for (const id of page.childIds) paintFigmaNode(id, fragment)
    world.append(fragment)
    for (const id of history.present.roots[pageId] ?? []) paintEdit(id)
    world.append(draft, hover, selection, textEditor)
    placeSelection()
  }

  const paintFigmaNode = (id: string, parent: ParentNode): void => {
    if (!file) return
    const node = file.nodes[id]
    if (!node || node.visible === false) return
    if (node.type === 'TEXT' && textIsDetached(file, history.present.overrides, id)) {
      paintImportedText(node, parent)
      return
    }
    const bounds = node.bounds ? shiftedBounds(node.renderBounds ?? node.bounds, node.bounds, history.present.overrides[id]) : node.renderBounds
    if (node.imageUrl && bounds && !plateReady(id)) {
      const element = document.createElement('div')
      element.className = 'figma-node'
      element.dataset.nodeId = id
      const holes: Bounds[] = []
      const parts: HTMLElement[] = []
      liftMovedNodes(id, parent, parts, holes)
      if (holes.length > 0) element.style.clipPath = holeClip(bounds.width, bounds.height, holes)
      place(element, bounds)
      const image = document.createElement('img')
      image.alt = ''
      image.src = node.imageUrl
      element.append(image)
      parent.append(element, ...parts)
      for (const textId of detachedTextIds(file, history.present.overrides, id)) {
        const text = file.nodes[textId]
        if (text) paintImportedText(text, parent)
      }
      return
    }
    for (const child of node.childIds) paintFigmaNode(child, parent)
  }

  const plateReady = (hostId: string): boolean => {
    const design = file
    if (!design) return false
    const texts = detachedTextIds(design, history.present.overrides, hostId)
    if (texts.length === 0) return false
    return texts.every((textId) => plateLayerIds(design, textId).every((layerId) => Boolean(design.nodes[layerId]?.imageUrl)))
  }

  const liftMovedNodes = (hostId: string, parent: ParentNode, parts: HTMLElement[], holes: Bounds[]): void => {
    if (!file) return
    const host = file.nodes[hostId]
    if (!host) return
    const visit = (id: string): void => {
      const node = file?.nodes[id]
      if (!node || node.visible === false || !file) return
      if (node.type === 'TEXT') {
        if (node.imageUrl && !textIsDetached(file, history.present.overrides, id)) paintFigmaNode(id, parent)
        return
      }
      if (node.imageUrl) {
        paintFigmaNode(id, parent)
        return
      }
      if (movedApart(node)) {
        const hole = localRect(host, node)
        if (hole) holes.push(hole)
        const part = paintPart(host, node)
        if (part) parts.push(part)
        return
      }
      for (const child of node.childIds) visit(child)
    }
    for (const child of host.childIds) visit(child)
  }

  const movedApart = (node: DesignNode): boolean => {
    const own = moveDelta(node)
    if (!own || !file) return false
    const parent = node.parentId ? file.nodes[node.parentId] : null
    const parentDelta = parent ? moveDelta(parent) : null
    return own.resized || Math.abs(own.x - (parentDelta?.x ?? 0)) > 0.01 || Math.abs(own.y - (parentDelta?.y ?? 0)) > 0.01
  }

  const moveDelta = (node: DesignNode): { x: number; y: number; resized: boolean } | null => {
    const override = history.present.overrides[node.id]
    if (!override || !node.bounds) return null
    return {
      x: override.x - node.bounds.x,
      y: override.y - node.bounds.y,
      resized: override.width !== node.bounds.width || override.height !== node.bounds.height
    }
  }

  const paintPart = (host: DesignNode, node: DesignNode): HTMLElement | null => {
    const hostVisual = host.renderBounds ?? host.bounds
    const nodeVisual = node.renderBounds ?? node.bounds
    const current = node.bounds ? shiftedBounds(nodeVisual ?? node.bounds, node.bounds, history.present.overrides[node.id]) : null
    if (!host.imageUrl || !hostVisual || !nodeVisual || !current || !node.bounds) return null
    const scaleX = node.bounds.width === 0 ? 1 : current.width / node.bounds.width
    const scaleY = node.bounds.height === 0 ? 1 : current.height / node.bounds.height
    const part = document.createElement('div')
    part.className = 'figma-node'
    part.dataset.nodeId = node.id
    part.style.backgroundImage = `url("${host.imageUrl}")`
    part.style.backgroundRepeat = 'no-repeat'
    part.style.backgroundSize = `${hostVisual.width * scaleX}px ${hostVisual.height * scaleY}px`
    part.style.backgroundPosition = `${-(nodeVisual.x - hostVisual.x) * scaleX}px ${-(nodeVisual.y - hostVisual.y) * scaleY}px`
    place(part, current)
    return part
  }

  const localRect = (host: DesignNode, node: DesignNode): Bounds | null => {
    const hostVisual = host.renderBounds ?? host.bounds
    const nodeVisual = node.renderBounds ?? node.bounds
    if (!hostVisual || !nodeVisual) return null
    return {
      x: nodeVisual.x - hostVisual.x,
      y: nodeVisual.y - hostVisual.y,
      width: nodeVisual.width,
      height: nodeVisual.height
    }
  }

  const paintImportedText = (node: DesignNode, parent: ParentNode): void => {
    const bounds = effectiveBounds(node.bounds, history.present.overrides[node.id])
    if (!bounds) return
    const element = document.createElement('div')
    element.className = 'figma-node imported-text'
    element.dataset.nodeId = node.id
    element.textContent = history.present.content[node.id] ?? node.text ?? ''
    element.style.color = history.present.fills[node.id] || node.fill || '#000000'
    element.style.fontSize = `${history.present.fontSizes[node.id] ?? node.fontSize ?? 16}px`
    if (node.fontWeight) element.style.fontWeight = String(node.fontWeight)
    if (node.inspect?.fontFamily) element.style.fontFamily = node.inspect.fontFamily
    if (node.inspect?.lineHeight) element.style.lineHeight = `${node.inspect.lineHeight}px`
    if (node.inspect?.letterSpacing) element.style.letterSpacing = `${node.inspect.letterSpacing}px`
    const align = cssTextAlign(node.inspect?.textAlign)
    if (align) element.style.textAlign = align
    if (node.opacity < 1) element.style.opacity = String(node.opacity)
    place(element, bounds)
    parent.append(element)
  }

  const paintEdit = (id: string): void => {
    const node = history.present.nodes[id]
    if (!node) return
    const element = document.createElement('div')
    element.className = `edit-node edit-${node.kind}`
    element.dataset.nodeId = id
    const path = node.kind === 'text' && node.pathId ? history.present.nodes[node.pathId] : null
    place(element, path && path.kind !== 'text' ? path.bounds : node.bounds)
    if (node.kind === 'text') {
      if (path && isPathKind(path.kind)) {
        element.append(textPathSvg(node.content, node.fill, node.fontSize, path))
      } else {
        element.textContent = node.content
        element.style.color = node.fill
        element.style.fontSize = `${node.fontSize}px`
      }
      world.append(element)
      return
    }
    if (node.kind === 'image' || node.kind === 'video') {
      const media = document.createElement(node.kind === 'image' ? 'img' : 'video')
      media.src = node.src
      if (media instanceof HTMLVideoElement) media.controls = true
      element.append(media)
      world.append(element)
      return
    }
    if (node.kind === 'line' || node.kind === 'arrow') {
      element.append(strokeSvg(node.bounds.width, node.bounds.height, node.flow ?? 'se', node.fill, node.kind === 'arrow', 2 / view.zoom))
      world.append(element)
      return
    }
    if (node.kind === 'ellipse') {
      element.style.background = node.fill
      element.style.borderRadius = '50%'
      world.append(element)
      return
    }
    if (node.kind === 'polygon' || node.kind === 'star') {
      element.append(filledShapeSvg(node.kind, node.bounds.width, node.bounds.height, node.fill))
      world.append(element)
      return
    }
    if (node.kind === 'section') {
      const label = document.createElement('span')
      label.className = 'section-label'
      label.textContent = node.name
      label.style.fontSize = `${12 / view.zoom}px`
      label.style.top = `${-16 / view.zoom}px`
      element.append(label)
      world.append(element)
      for (const child of node.childIds) paintEdit(child)
      return
    }
    if (node.kind !== 'slice') element.style.background = node.fill
    world.append(element)
    for (const child of node.childIds) paintEdit(child)
  }

  const placeSelection = (): void => {
    const bounds = selectionBounds()
    if (!bounds) {
      selection.hidden = true
      return
    }
    selection.hidden = false
    place(selection, bounds)
    selection.style.outlineWidth = `${1.5 / view.zoom}px`
    selection.classList.toggle('is-annotated', Boolean(selectedId && annotations.annotatedIds().has(selectedId)))
    sizeLabel.textContent = `${Math.round(bounds.width)} × ${Math.round(bounds.height)}`
    sizeLabel.style.fontSize = `${11 / view.zoom}px`
    sizeLabel.style.marginTop = `${6 / view.zoom}px`
    const size = 8 / view.zoom
    const border = 1 / view.zoom
    for (const handle of selection.querySelectorAll<HTMLElement>('.handle')) {
      handle.style.width = `${size}px`
      handle.style.height = `${size}px`
      handle.style.borderWidth = `${border}px`
    }
    placeHover()
  }

  const placeHover = (): void => {
    const bounds = hoveredId && hoveredId !== selectedId ? boundsFor(hoveredId) : null
    if (!bounds) {
      hover.hidden = true
      return
    }
    hover.hidden = false
    place(hover, bounds)
    hover.style.outlineWidth = `${1.5 / view.zoom}px`
  }

  const setHover = (id: string | null): void => {
    if (hoveredId === id) return
    hoveredId = id
    placeHover()
  }

  const renderLayers = (): void => {
    if (!file || !pageId) return
    renderLayerTree(layers, file, pageId, selectedId, select, history.present, annotations.annotatedIds())
    refreshInspector()
  }

  const select = (id: string | null): void => {
    selectedId = id
    if (id && file && pageId && expandLayerAncestors(file.nodes, id)) renderLayers()
    else markSelected(layers, id)
    placeSelection()
    refreshInspector()
    annotations.focusNode(id)
    if (id && file?.nodes[id]?.type === 'TEXT') ensurePlate(id)
  }

  const highlightNode = (id: string): void => {
    selectedId = id
    markSelected(layers, id)
    revealNode(id)
    placeSelection()
    refreshInspector()
  }

  const revealNode = (id: string): void => {
    const bounds = boundsFor(id)
    if (!bounds) return
    const rect = viewport.getBoundingClientRect()
    const area = clearCanvasArea(rect)
    const left = view.panX + bounds.x * view.zoom
    const top = view.panY + bounds.y * view.zoom
    const right = left + bounds.width * view.zoom
    const bottom = top + bounds.height * view.zoom
    const margin = 24
    if (left >= area.x + margin && top >= area.y + margin && right <= area.x + area.w - margin && bottom <= area.y + area.h - margin) return
    view = {
      ...view,
      panX: area.x + area.w / 2 - (bounds.x + bounds.width / 2) * view.zoom,
      panY: area.y + area.h / 2 - (bounds.y + bounds.height / 2) * view.zoom
    }
    stickToFit = false
    applyTransform()
  }

  const showPage = (nextPageId: string, refit: boolean): void => {
    if (!file) return
    pageId = nextPageId
    host.prioritizePage?.(nextPageId)
    pageSelect.value = nextPageId
    selectedId = null
    closeTextEditor(false)
    annotations.focusNode(null)
    renderPages()
    paint()
    renderLayers()
    if (!refit) return
    stickToFit = true
    fitCurrent()
    requestAnimationFrame(fitCurrent)
  }

  const fitCurrent = (): void => {
    if (!stickToFit || !file || !pageId) return
    const rect = viewport.getBoundingClientRect()
    if (rect.width < 2 || rect.height < 2) return
    const bounds = pageBounds(pageId)
    view = bounds ? openingView(bounds, screenBounds(pageId), rect.width, rect.height) : { panX: 48, panY: 48, zoom: 1 }
    applyTransform()
  }

  new ResizeObserver(() => {
    fitCurrent()
  }).observe(viewport)

  const renderPages = (): void => {
    pageList.replaceChildren()
    if (!file) return
    const query = pageSearch.value.trim().toLowerCase()
    for (const page of file.pages) {
      if (query && !page.name.toLowerCase().includes(query)) continue
      const row = document.createElement('div')
      row.className = 'page-row'
      row.classList.toggle('is-selected', page.id === pageId)
      const name = document.createElement('button')
      name.type = 'button'
      name.className = 'page-name'
      name.textContent = page.name
      name.addEventListener('click', () => {
        showPage(page.id, true)
      })
      row.append(name)
      if (page.id === pageId) {
        const ai = document.createElement('button')
        ai.type = 'button'
        ai.className = 'page-ai'
        ai.textContent = 'AI'
        ai.setAttribute('aria-label', 'AI annotation')
        ai.disabled = agentBusy
        ai.addEventListener('click', () => {
          if (!pageId) return
          agent.open({ mode: 'page', pageId, nodeId: null })
        })
        row.append(ai)
      }
      pageList.append(row)
    }
  }

  const setTool = (next: ToolName): void => {
    tool = next
    tools.setActive(next)
    viewport.classList.remove(
      'tool-move',
      'tool-hand',
      'tool-scale',
      'tool-frame',
      'tool-section',
      'tool-slice',
      'tool-rectangle',
      'tool-line',
      'tool-arrow',
      'tool-ellipse',
      'tool-polygon',
      'tool-star',
      'tool-image',
      'tool-text',
      'tool-text-path'
    )
    viewport.classList.add(`tool-${tool}`)
    if (next === 'image') chooseMedia()
  }

  pageSearch.addEventListener('input', () => {
    renderPages()
  })
  pageSelect.addEventListener('change', () => {
    showPage(pageSelect.value, true)
  })
  layers.addEventListener('mousemove', (event) => {
    const target = event.target
    const row = target instanceof Element ? target.closest('.layer-row') : null
    setHover(row instanceof HTMLElement ? (row.dataset.nodeId ?? null) : null)
  })
  layers.addEventListener('mouseleave', () => {
    setHover(null)
  })
  setTool('move')

  viewport.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault()
      stickToFit = false
      const rect = viewport.getBoundingClientRect()
      view = applyWheel(view, {
        cursorX: event.clientX - rect.left,
        cursorY: event.clientY - rect.top,
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        viewportWidth: rect.width,
        viewportHeight: rect.height
      })
      applyTransform()
    },
    { passive: false }
  )

  viewport.addEventListener('pointerdown', (event) => {
    if (event.button === 1 || (event.button === 0 && (space || tool === 'hand'))) {
      beginPan(event)
      return
    }
    if (event.button !== 0 || !file || !pageId) return
    const target = event.target
    if (target instanceof HTMLVideoElement) {
      const hostNode = target.closest<HTMLElement>('.edit-node')
      if (hostNode?.dataset.nodeId) select(hostNode.dataset.nodeId)
      return
    }
    if (target instanceof Element && target.closest('.text-editor')) return
    closeTextEditor(true)
    const handle = target instanceof Element ? target.closest<HTMLElement>('[data-handle]') : null
    if (handle && selectedId && isHandle(handle.dataset.handle)) {
      beginResize(event, handle.dataset.handle)
      return
    }
    const point = pointerWorld(event)
    if (tool === 'scale') {
      if (!selectedId || !boundsFor(selectedId)) {
        host.setStatus('Select a layer to scale')
        return
      }
      beginScale(event, selectedId)
      return
    }
    if (tool === 'move') {
      const hit = hitAt(point)
      if (event.detail === 2 && hit && (history.present.nodes[hit]?.kind === 'text' || file.nodes[hit]?.type === 'TEXT')) {
        select(hit)
        openTextEditor()
        return
      }
      select(hit)
      if (hit) beginMove(event, hit, point)
      return
    }
    if (tool === 'text') {
      placeText(point)
      return
    }
    if (tool === 'text-path') {
      placeTextOnPath(point)
      return
    }
    if (isDrawTool(tool)) beginCreate(event, point, tool)
  })

  viewport.addEventListener('pointermove', (event) => {
    if (!gesture || gesture.pointerId !== event.pointerId) return
    if (gesture.kind === 'pan') {
      view = { ...view, panX: gesture.panX + event.clientX - gesture.startX, panY: gesture.panY + event.clientY - gesture.startY }
      applyTransform()
      return
    }
    const point = pointerWorld(event)
    if (gesture.kind === 'scale') {
      const dist = Math.hypot(event.clientX - gesture.centerX, event.clientY - gesture.centerY)
      const factor = gesture.startDist < 12 ? 1 + (gesture.startY - event.clientY) / 160 : dist / gesture.startDist
      preview(scaleNode(gesture.origin, gesture.id, Math.max(0.05, factor), gesture.imported))
      return
    }
    const dx = point.x - gesture.startWorldX
    const dy = point.y - gesture.startWorldY
    if (gesture.kind === 'move') {
      if (Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) <= 4) return
      gesture.moved = true
      preview(shiftSelection(gesture.origin, gesture.id, dx, dy))
      return
    }
    if (gesture.kind === 'resize') {
      const next = gesture.imported
        ? resizeImported(gesture.origin, gesture.id, gesture.imported, gesture.handle, dx, dy)
        : resizeEdit(gesture.origin, gesture.id, gesture.handle, dx, dy)
      preview(next)
      return
    }
    const bounds = boundsFromDrag(gesture.startWorldX, gesture.startWorldY, point.x, point.y)
    draft.hidden = false
    place(draft, bounds)
  })

  viewport.addEventListener('pointerup', (event) => {
    finishGesture(event, true)
  })
  viewport.addEventListener('pointercancel', (event) => {
    finishGesture(event, false)
  })
  textEditor.addEventListener('blur', () => {
    closeTextEditor(true)
  })
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', (event) => {
    if (event.code === 'Space') space = false
  })
  window.addEventListener('blur', () => {
    space = false
  })

  const pageForNode = (design: DesignFile | null, nodeId: string): string | null => {
    if (!design) return null
    let current: string | null = nodeId
    const seen = new Set<string>()
    while (current && !seen.has(current)) {
      const id: string = current
      seen.add(id)
      const page = design.pages.find((item) => item.childIds.includes(id))
      if (page) return page.id
      current = design.nodes[id]?.parentId ?? null
    }
    return null
  }

  const agent = mountAgentModal(elements.agentModal, {
    file: () => file,
    project: () => annotations.project(),
    onBusy(busy) {
      agentBusy = busy
      renderPages()
      annotations.setAgentBusy(busy)
    },
    selectNode(nodeId) {
      const page = pageForNode(file, nodeId)
      if (page && page !== pageId) showPage(page, false)
      select(nodeId)
      revealNode(nodeId)
      document.querySelector<HTMLButtonElement>('#inspector-tab-annotation')?.click()
    },
    async applyProject(next, nodeId) {
      const saved = await host.saveSpec(next)
      if (!saved.ok) return saved.message
      annotations.setSpec({ ...next, revision: saved.revision })
      if (nodeId) {
        select(nodeId)
        document.querySelector<HTMLButtonElement>('#inspector-tab-annotation')?.click()
      }
      return null
    }
  })

  annotations = mountAnnotations(
    {
      apiList: elements.apiList,
      detachedList: elements.detachedList,
      addApi: elements.addApi,
      designPane: elements.designPane,
      stylesPane: elements.stylesPane,
      styleList: elements.styleList,
      behaviorBlock: elements.behaviorBlock,
      behaviorForm: elements.behaviorForm,
      apiPane: elements.apiPane,
      apiEmpty: elements.apiEmpty,
      ruleList: elements.ruleList,
      addRule: elements.addRule,
      rulePane: elements.rulePane,
      ruleEmpty: elements.ruleEmpty,
      documentList: elements.documentList,
      addDocument: elements.addDocument,
      importDocument: elements.importDocument,
      documentPane: elements.documentPane,
      documentEmpty: elements.documentEmpty,
      annotationEmpty: elements.annotationEmpty,
      agentLayer: elements.agentLayer,
      openEditor: elements.openEditor,
      selectProject: elements.selectProject,
      projectFolder: elements.projectFolder
    },
    {
      saveSpec: host.saveSpec,
      exportNode: host.exportNode,
      setStatus: host.setStatus,
      onSelectNode: select,
      highlightNode,
      knownIds() {
        const ids = new Set<string>(file ? Object.keys(file.nodes) : [])
        for (const id of Object.keys(history.present.nodes)) ids.add(id)
        return ids
      },
      file: () => file,
      edits: () => history.present,
      onChange() {
        renderLayers()
        placeSelection()
      },
      openAgentAnnotation() {
        if (!pageId || !selectedId) return
        agent.open({ mode: 'selection', pageId, nodeId: selectedId })
      },
      async prepareGeneration(action, selectedRootIds, options) {
        if (file?.pendingNodeIds?.length) {
          host.setStatus('Node details are still loading. Wait for content loading to complete before generating code.')
          return
        }
        const ids = new Set<string>(file ? Object.keys(file.nodes) : [])
        for (const id of Object.keys(history.present.nodes)) ids.add(id)
        const result = await window.api.prepareGeneration({
          action,
          project: annotations.project(),
          design: file,
          edits: history.present,
          knownIds: [...ids],
          selectedRootIds,
          annotationVersionId: options?.annotationVersionId,
          planId: options?.planId
        })
        host.setStatus(result.message)
      }
    }
  )

  return {
    setFile(next, edits, spec) {
      file = next
      plateInflight.clear()
      resetLayerState()
      const incoming = edits.fileKey === next.fileKey ? edits : emptyEditDocument(next.fileKey)
      const reconciled = next.scopedImport ? incoming : reconcileEdits(incoming, new Set(Object.keys(next.nodes)))
      history = historyOf(reconciled)
      selectedId = null
      hoveredId = null
      hover.hidden = true
      closeTextEditor(false)
      annotations.focusNode(null)
      annotations.setSpec(spec.fileKey === next.fileKey ? spec : emptyProject(next.fileKey))
      fileName.textContent = next.name || 'Untitled'
      fileName.title = next.name
      pageSelect.replaceChildren()
      for (const page of next.pages) {
        const option = document.createElement('option')
        option.value = page.id
        option.textContent = page.name
        pageSelect.append(option)
      }
      pageSelect.disabled = next.pages.length === 0
      const first = next.pages[0]
      if (!first) {
        layers.replaceChildren()
        renderPages()
        paint()
        refreshInspector()
        annotations.focusNode(null)
        return
      }
      showPage(first.id, true)
      if (JSON.stringify(reconciled) !== JSON.stringify(edits)) void persist()
    },
    applyProgress(progress) {
      if (!file || file.fileKey !== progress.fileKey) return
      if (progress.nodeDetails) {
        for (const [id, node] of Object.entries(progress.nodeDetails.nodes)) {
          file.nodes[id] = { ...node, imageUrl: file.nodes[id]?.imageUrl ?? node.imageUrl, svgUrl: file.nodes[id]?.svgUrl ?? node.svgUrl }
        }
        file.pendingNodeIds = progress.nodeDetails.pendingNodeIds
        file.structureComplete = progress.nodeDetails.complete
        renderLayers()
        placeSelection()
      }
      if (progress.styles && progress.styles.length > 0) {
        file.styles = progress.styles
        if (!selectedId) annotations.focusNode(null)
      }
      let painted = Boolean(progress.nodeDetails)
      for (const update of progress.updates) {
        const node = file.nodes[update.nodeId]
        if (!node) continue
        node.imageUrl = update.imageUrl
        if (update.svgUrl !== undefined) node.svgUrl = update.svgUrl
        if (update.warning) file.warnings.push(update.warning)
        painted = true
      }
      if (painted && (progress.pageId === pageId || progress.nodeDetails)) paint()
    }
  }

  function screenBounds(id: string): Bounds[] {
    if (!file) return []
    const page = file.pages.find((item) => item.id === id)
    const screens: Bounds[] = []
    const visit = (nodeId: string): void => {
      const node = file?.nodes[nodeId]
      if (!node?.visible) return
      const box = node.renderBounds ?? node.bounds
      if (box && box.width >= 900 && box.width <= 2200 && box.height >= 500 && box.height <= 2400) {
        screens.push(box)
        return
      }
      for (const child of node.childIds) visit(child)
    }
    for (const nodeId of page?.childIds ?? []) visit(nodeId)
    return screens
  }

  function pageBounds(id: string): Bounds | null {
    if (!file) return null
    const page = file.pages.find((item) => item.id === id)
    const painted = (page?.childIds ?? []).flatMap((nodeId) => {
      const node = file?.nodes[nodeId]
      if (!node?.visible) return []
      const box = node.bounds
        ? shiftedBounds(node.renderBounds ?? node.bounds, node.bounds, history.present.overrides[nodeId])
        : node.renderBounds
      return box ? [box] : []
    })
    const created = (history.present.roots[id] ?? []).flatMap((nodeId) => {
      const node = history.present.nodes[nodeId]
      return node ? [node.bounds] : []
    })
    return unionBounds([...painted, ...created])
  }

  function beginPan(event: PointerEvent): void {
    stickToFit = false
    gesture = { kind: 'pan', pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, panX: view.panX, panY: view.panY }
    viewport.classList.add('is-panning')
    viewport.setPointerCapture(event.pointerId)
  }

  function ensurePlate(textId: string): void {
    if (!file || file.nodes[textId]?.type !== 'TEXT') return
    const missing = plateLayerIds(file, textId).filter((id) => {
      const node = file?.nodes[id]
      return Boolean(node && !node.imageUrl && !plateInflight.has(id))
    })
    if (missing.length === 0) return
    for (const id of missing) plateInflight.add(id)
    const fileKey = file.fileKey
    void host
      .renderNodes({ fileKey, nodeIds: missing })
      .then((result) => {
        for (const id of missing) plateInflight.delete(id)
        if (!file || file.fileKey !== fileKey) return
        if (!result.ok) {
          host.setStatus(result.message)
          return
        }
        let warning: string | null = null
        let changed = false
        for (const update of result.updates) {
          if (update.warning) warning = update.warning
          const node = update.nodeId ? file.nodes[update.nodeId] : undefined
          if (!node || !update.imageUrl) continue
          node.imageUrl = update.imageUrl
          changed = true
        }
        if (changed) paint()
        if (warning) host.setStatus(warning)
      })
      .catch(() => {
        for (const id of missing) plateInflight.delete(id)
      })
  }

  function beginMove(event: PointerEvent, id: string, point: { x: number; y: number }): void {
    gesture = {
      kind: 'move',
      pointerId: event.pointerId,
      id,
      startX: event.clientX,
      startY: event.clientY,
      startWorldX: point.x,
      startWorldY: point.y,
      origin: history.present,
      past: history.past,
      imported: importedBounds(id),
      moved: false
    }
    viewport.setPointerCapture(event.pointerId)
    if (file?.nodes[id]?.type === 'TEXT') ensurePlate(id)
  }

  function beginResize(event: PointerEvent, handle: ResizeHandle): void {
    if (!selectedId) return
    const id = resizeTarget(selectedId)
    const point = pointerWorld(event)
    gesture = {
      kind: 'resize',
      pointerId: event.pointerId,
      id,
      handle,
      startX: event.clientX,
      startY: event.clientY,
      startWorldX: point.x,
      startWorldY: point.y,
      origin: history.present,
      past: history.past,
      imported: importedBounds(id)
    }
    viewport.setPointerCapture(event.pointerId)
  }

  function beginScale(event: PointerEvent, id: string): void {
    const target = resizeTarget(id)
    const bounds = target === id ? boundsFor(id) : boundsFor(target)
    if (!bounds) return
    const rect = viewport.getBoundingClientRect()
    const centerX = rect.left + view.panX + (bounds.x + bounds.width / 2) * view.zoom
    const centerY = rect.top + view.panY + (bounds.y + bounds.height / 2) * view.zoom
    gesture = {
      kind: 'scale',
      pointerId: event.pointerId,
      id: target,
      centerX,
      centerY,
      startDist: Math.hypot(event.clientX - centerX, event.clientY - centerY),
      startX: event.clientX,
      startY: event.clientY,
      origin: history.present,
      past: history.past,
      imported: importedBounds(target)
    }
    viewport.setPointerCapture(event.pointerId)
  }

  function beginCreate(event: PointerEvent, point: { x: number; y: number }, shape: DrawTool): void {
    gesture = {
      kind: 'create',
      pointerId: event.pointerId,
      shape,
      startX: event.clientX,
      startY: event.clientY,
      startWorldX: point.x,
      startWorldY: point.y,
      origin: history.present,
      past: history.past
    }
    viewport.setPointerCapture(event.pointerId)
  }

  function finishGesture(event: PointerEvent, keep: boolean): void {
    if (!gesture || gesture.pointerId !== event.pointerId) return
    const current = gesture
    gesture = null
    viewport.classList.remove('is-panning')
    if (current.kind === 'pan') return
    if (!keep) {
      history = { past: current.past, present: current.origin, future: [] }
      draft.hidden = true
      paint()
      renderLayers()
      return
    }
    if (current.kind === 'create') {
      draft.hidden = true
      const distance = Math.hypot(event.clientX - current.startX, event.clientY - current.startY)
      if (distance <= 4 || !pageId) {
        paint()
        return
      }
      const point = pointerWorld(event)
      const bounds = boundsFromDrag(current.startWorldX, current.startWorldY, point.x, point.y)
      const flow = current.shape === 'line' || current.shape === 'arrow'
        ? lineFlow(current.startWorldX, current.startWorldY, point.x, point.y)
        : undefined
      const next = createNode(current.origin, { pageId, kind: current.shape, bounds, flow })
      const created = Object.keys(next.nodes).find((id) => !current.origin.nodes[id]) ?? null
      commitFrom(current, next)
      if (created) select(created)
      return
    }
    if (current.kind === 'move' && !current.moved) return
    commitFrom(current, history.present)
  }

  function preview(next: EditDocument): void {
    if (!gesture || gesture.kind === 'pan') return
    history = { past: gesture.past, present: next, future: [] }
    paint()
  }

  function commitFrom(current: GestureBase, next: EditDocument): void {
    history = commitEdit({ past: current.past, present: current.origin, future: [] }, next)
    paint()
    renderLayers()
    void persist()
  }

  function commitDocument(next: EditDocument): void {
    const updated = commitEdit(history, next)
    if (updated === history) {
      refreshInspector()
      return
    }
    history = updated
    paint()
    renderLayers()
    void persist()
  }

  function placeText(point: { x: number; y: number }): void {
    if (!pageId) return
    const next = createNode(history.present, {
      pageId,
      kind: 'text',
      bounds: { x: point.x, y: point.y, width: 120, height: 24 }
    })
    const created = Object.keys(next.nodes).find((id) => !history.present.nodes[id]) ?? null
    commitDocument(next)
    if (created) select(created)
  }

  function placeTextOnPath(point: { x: number; y: number }): void {
    if (!pageId) return
    const hit = hitAt(point)
    const hitNode = hit ? history.present.nodes[hit] : null
    let document = history.present
    let pathId = hitNode && isPathKind(hitNode.kind) ? hitNode.id : null
    if (!pathId) {
      document = createNode(document, {
        pageId,
        kind: 'line',
        bounds: { x: point.x, y: point.y - 12, width: 180, height: 24 },
        flow: 'se'
      })
      pathId = Object.keys(document.nodes).find((id) => !history.present.nodes[id]) ?? null
    }
    const path = pathId ? document.nodes[pathId] : null
    if (!pathId || !path) return
    const next = createNode(document, { pageId, kind: 'text', bounds: path.bounds, pathId })
    const created = Object.keys(next.nodes).find((id) => !document.nodes[id] && next.nodes[id]?.kind === 'text') ?? null
    commitDocument(next)
    if (created) {
      select(created)
      openTextEditor()
    }
  }

  function chooseMedia(): void {
    if (!pageId) {
      host.setStatus('Open a file before placing media')
      return
    }
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/*,video/*'
    input.addEventListener('change', () => {
      const picked = input.files?.[0]
      if (!picked) return
      const reader = new FileReader()
      reader.addEventListener('load', () => {
        const src = typeof reader.result === 'string' ? reader.result : ''
        const kind = picked.type.startsWith('video/') ? 'video' : 'image'
        const prefix = kind === 'video' ? 'data:video/' : 'data:image/'
        if (!src.startsWith(prefix)) {
          host.setStatus('Choose an image or video file')
          return
        }
        placeMedia(kind, src)
      })
      reader.readAsDataURL(picked)
    })
    input.click()
  }

  function placeMedia(kind: 'image' | 'video', src: string): void {
    const finish = (width: number, height: number): void => {
      if (!pageId || width < 1 || height < 1) return
      const rect = viewport.getBoundingClientRect()
      const maxWidth = Math.max((rect.width / view.zoom) * 0.6, 1)
      const maxHeight = Math.max((rect.height / view.zoom) * 0.6, 1)
      const fit = Math.min(1, maxWidth / width, maxHeight / height)
      const fittedWidth = Math.max(1, width * fit)
      const fittedHeight = Math.max(1, height * fit)
      const center = worldPoint(view, rect.width / 2, rect.height / 2)
      const next = createNode(history.present, {
        pageId,
        kind,
        src,
        bounds: {
          x: center.x - fittedWidth / 2,
          y: center.y - fittedHeight / 2,
          width: fittedWidth,
          height: fittedHeight
        }
      })
      const created = Object.keys(next.nodes).find((id) => !history.present.nodes[id]) ?? null
      commitDocument(next)
      if (created) select(created)
    }
    if (kind === 'image') {
      const image = new Image()
      image.addEventListener('load', () => {
        finish(image.naturalWidth, image.naturalHeight)
      })
      image.src = src
      return
    }
    const video = document.createElement('video')
    video.addEventListener('loadedmetadata', () => {
      finish(video.videoWidth, video.videoHeight)
    })
    video.src = src
  }

  function hitAt(point: { x: number; y: number }): string | null {
    if (!file || !pageId) return null
    const page = file.pages.find((item) => item.id === pageId)
    return hitTestScene(
      history.present,
      pageId,
      { nodes: file.nodes, rootChildIds: page?.childIds ?? [] },
      point.x,
      point.y
    )
  }

  function importedBounds(id: string): Bounds | undefined {
    if (history.present.nodes[id] || !file?.nodes[id]) return undefined
    return effectiveBounds(file.nodes[id].bounds, history.present.overrides[id]) ?? undefined
  }

  function shiftSelection(origin: EditDocument, id: string, dx: number, dy: number): EditDocument {
    return moveWithDescendants(
      origin,
      id,
      dx,
      dy,
      (nodeId) => {
        const edit = origin.nodes[nodeId]
        if (edit) return edit.bounds
        const node = file?.nodes[nodeId]
        return node ? effectiveBounds(node.bounds, origin.overrides[nodeId]) : null
      },
      (nodeId) => file?.nodes[nodeId]?.childIds ?? []
    )
  }

  function boundsFor(id: string): Bounds | null {
    const edit = history.present.nodes[id]
    if (edit?.kind === 'text' && edit.pathId) {
      const path = history.present.nodes[edit.pathId]
      if (path && path.kind !== 'text') return path.bounds
    }
    if (edit) return edit.bounds
    const node = file?.nodes[id]
    if (!node) return null
    return effectiveBounds(node.bounds, history.present.overrides[id])
  }

  function resizeTarget(id: string): string {
    const node = history.present.nodes[id]
    if (node?.kind === 'text' && node.pathId && history.present.nodes[node.pathId]) return node.pathId
    return id
  }

  function selectionBounds(): Bounds | null {
    if (!selectedId) return null
    return boundsFor(selectedId)
  }

  function refreshInspector(): void {
    inspector.show(currentInspection())
    renderInspectView(inspectHost, inspectNode())
  }

  function inspectNode(): DesignNode | null {
    if (!selectedId) return null
    const edit = history.present.nodes[selectedId]
    if (edit) return nodeFromEdit(edit)
    const node = file?.nodes[selectedId]
    if (!node) return null
    const bounds = effectiveBounds(node.bounds, history.present.overrides[selectedId])
    const name = history.present.names[selectedId] || node.name
    const fillOverride = history.present.fills[selectedId]
    const fill = fillOverride || node.fill
    const text = node.type === 'TEXT' ? history.present.content[selectedId] ?? node.text : node.text
    const fontSize = node.type === 'TEXT' ? history.present.fontSizes[selectedId] ?? node.fontSize : node.fontSize
    if (bounds === node.bounds && !fillOverride && name === node.name && text === node.text && fontSize === node.fontSize) return node
    const inspect = node.inspect && fillOverride ? { ...node.inspect, fills: [{ type: 'solid' as const, color: fillOverride }] } : node.inspect
    return { ...node, bounds, name, fill, text, fontSize, inspect }
  }

  function nodeFromEdit(edit: EditNode): DesignNode {
    const text = edit.kind === 'text'
    return {
      id: edit.id,
      name: edit.name,
      type: text ? 'TEXT' : edit.kind.toUpperCase(),
      parentId: edit.parentId,
      childIds: text ? [] : edit.childIds,
      bounds: edit.bounds,
      renderBounds: null,
      visible: true,
      imageUrl: edit.kind === 'image' || edit.kind === 'video' ? edit.src : null,
      imageRef: null,
      text: text ? edit.content : null,
      fontSize: text ? edit.fontSize : null,
      fontWeight: null,
      fill: edit.fill || null,
      cornerRadius: null,
      opacity: 1
    }
  }

  function currentInspection(): InspectorTarget | null {
    if (!selectedId) return null
    const edit = history.present.nodes[selectedId]
    if (edit) {
      return {
        name: edit.name,
        x: edit.bounds.x,
        y: edit.bounds.y,
        width: edit.bounds.width,
        height: edit.bounds.height,
        fill: edit.fill,
        paints: edit.fill ? [{ label: edit.fill.toUpperCase(), color: edit.fill }] : [],
        content: edit.kind === 'text' ? edit.content : null,
        fontSize: edit.kind === 'text' ? edit.fontSize : null,
        opacity: '100%',
        cornerRadius: '0',
        layout: null,
        stroke: null,
        effects: [],
        canAlign: alignParent(selectedId) !== null
      }
    }
    const node = file?.nodes[selectedId]
    const bounds = node ? effectiveBounds(node.bounds, history.present.overrides[selectedId]) : null
    if (!node || !bounds) return null
    const text = node.type === 'TEXT'
    const fill = history.present.fills[selectedId] || node.fill
    const editableFill = text ? fill || '#000000' : fill
    return {
      name: history.present.names[selectedId] || node.name,
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      fill: editableFill,
      paints: paintsFor(node, editableFill),
      content: text ? history.present.content[selectedId] ?? node.text ?? '' : null,
      fontSize: text ? history.present.fontSizes[selectedId] ?? node.fontSize ?? 16 : null,
      opacity: `${Math.round(node.opacity * 100)}%`,
      cornerRadius: radiusLabel(node),
      layout: layoutLabel(node),
      stroke: node.inspect?.stroke ?? null,
      effects: (node.inspect?.effects ?? []).map(effectLabel),
      canAlign: alignParent(selectedId) !== null
    }
  }

  function alignSelection(edge: AlignEdge): void {
    if (!selectedId) return
    const bounds = boundsFor(selectedId)
    const parent = alignParent(selectedId)
    if (!bounds || !parent) return
    const next = alignedPosition(bounds, parent, edge)
    commitDocument(shiftSelection(history.present, selectedId, next.x - bounds.x, next.y - bounds.y))
  }

  function alignParent(id: string): Bounds | null {
    const edit = history.present.nodes[id]
    if (edit) {
      const parentEdit = history.present.nodes[edit.parentId]
      if (parentEdit && (parentEdit.kind === 'frame' || parentEdit.kind === 'section')) return parentEdit.bounds
      return importedParentBounds(edit.parentId) ?? viewBounds()
    }
    const node = file?.nodes[id]
    if (!node) return null
    return (node.parentId ? importedParentBounds(node.parentId) : null) ?? viewBounds()
  }

  function viewBounds(): Bounds | null {
    const rect = viewport.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1 || view.zoom === 0) return null
    return {
      x: -view.panX / view.zoom,
      y: -view.panY / view.zoom,
      width: rect.width / view.zoom,
      height: rect.height / view.zoom
    }
  }

  function importedParentBounds(id: string): Bounds | null {
    const parent = file?.nodes[id]
    if (!parent || parent.type === 'CANVAS' || parent.type === 'DOCUMENT') return null
    return effectiveBounds(parent.bounds, history.present.overrides[id])
  }

  function applyInspector(property: InspectorProperty, raw: string): void {
    if (!selectedId) return
    const present = history.present
    if (present.nodes[selectedId]) {
      if (property === 'name' || property === 'fill' || property === 'content') {
        commitDocument(setEditProperty(present, selectedId, property, raw))
        return
      }
      const number = Number(raw)
      if (!Number.isFinite(number)) {
        refreshInspector()
        return
      }
      commitDocument(setEditProperty(present, selectedId, property, number))
      return
    }
    const node = file?.nodes[selectedId]
    const bounds = node ? effectiveBounds(node.bounds, present.overrides[selectedId]) : null
    if (!node || !bounds) return
    if (property === 'name') {
      commitDocument(setImportedName(present, selectedId, raw))
      return
    }
    if (property === 'content') {
      commitDocument(setImportedContent(present, selectedId, raw))
      return
    }
    if (property === 'fill') {
      commitDocument(setImportedFill(present, selectedId, raw))
      return
    }
    const number = Number(raw)
    if (!Number.isFinite(number)) {
      refreshInspector()
      return
    }
    if (property === 'fontSize') {
      commitDocument(setImportedFontSize(present, selectedId, number))
      return
    }
    if (property !== 'x' && property !== 'y' && property !== 'width' && property !== 'height') {
      refreshInspector()
      return
    }
    if (property === 'x' || property === 'y') {
      commitDocument(
        shiftSelection(present, selectedId, property === 'x' ? number - bounds.x : 0, property === 'y' ? number - bounds.y : 0)
      )
      return
    }
    commitDocument(setImportedBounds(present, selectedId, bounds, { [property]: number }))
  }

  function openTextEditor(): void {
    const edit = selectedId ? history.present.nodes[selectedId] : null
    if (edit?.kind === 'text') {
      showTextEditor(edit.content, edit.bounds, edit.fill, edit.fontSize)
      return
    }
    const node = selectedId && file ? file.nodes[selectedId] : null
    const bounds = node ? effectiveBounds(node.bounds, history.present.overrides[node.id]) : null
    if (node?.type !== 'TEXT' || !bounds) return
    showTextEditor(
      history.present.content[node.id] ?? node.text ?? '',
      bounds,
      history.present.fills[node.id] || node.fill || '#000000',
      history.present.fontSizes[node.id] ?? node.fontSize ?? 16
    )
  }

  function showTextEditor(content: string, bounds: Bounds, color: string, fontSize: number): void {
    textEditor.hidden = false
    textEditor.textContent = content
    place(textEditor, bounds)
    textEditor.style.color = color
    textEditor.style.fontSize = `${fontSize}px`
    textEditor.focus()
  }

  function closeTextEditor(save: boolean): void {
    if (textEditor.hidden) return
    const id = selectedId
    const value = textEditor.textContent ?? ''
    textEditor.hidden = true
    if (!save || !id) return
    if (history.present.nodes[id]?.kind === 'text') {
      commitDocument(setEditProperty(history.present, id, 'content', value))
      return
    }
    if (file?.nodes[id]?.type === 'TEXT') commitDocument(setImportedContent(history.present, id, value))
  }

  function onKeyDown(event: KeyboardEvent): void {
    const typing = isTyping(event.target)
    if (event.code === 'Space' && !typing) {
      space = true
      event.preventDefault()
      return
    }
    if (typing) {
      if (event.key === 'Escape') closeTextEditor(true)
      return
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      if (gesture) return
      const next = event.shiftKey ? redoEdit(history) : undoEdit(history)
      if (next === history) return
      history = next
      if (selectedId && !history.present.nodes[selectedId] && !file?.nodes[selectedId]) selectedId = null
      paint()
      renderLayers()
      void persist()
      return
    }
    if (event.metaKey || event.ctrlKey || event.altKey) {
      const mediaTool = toolFromShortcut({
        key: event.key,
        shiftKey: event.shiftKey,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey
      })
      if (mediaTool) {
        event.preventDefault()
        setTool(mediaTool)
      }
      return
    }
    if (event.key === 'Escape') {
      if (tools.isOpen()) {
        tools.close()
        return
      }
      setTool('move')
      return
    }
    const nextTool = toolFromShortcut({ key: event.key, shiftKey: event.shiftKey })
    if (nextTool) {
      event.preventDefault()
      setTool(nextTool)
      return
    }
    if ((event.key === 'Backspace' || event.key === 'Delete') && selectedId) {
      const removed = deleteEdit(history.present, selectedId)
      if (!removed) return
      event.preventDefault()
      selectedId = null
      commitDocument(removed)
      return
    }
    const direction = nudge(event.key)
    if (!direction || !selectedId) return
    event.preventDefault()
    const step = event.shiftKey ? 10 : 1
    commitDocument(shiftSelection(history.present, selectedId, direction[0] * step, direction[1] * step))
  }

  function pointerWorld(event: PointerEvent): { x: number; y: number } {
    const rect = viewport.getBoundingClientRect()
    return worldPoint(view, event.clientX - rect.left, event.clientY - rect.top)
  }

  let saveQueue: Promise<void> = Promise.resolve()
  let saveGeneration = 0

  function persist(): void {
    const generation = ++saveGeneration
    const document = history.present
    saveQueue = saveQueue.then(async () => {
      const result = await host.saveEdits(document)
      if (!result.ok && generation === saveGeneration) host.setStatus(result.message)
    })
  }
}

function clearCanvasArea(viewportRect: DOMRect): { x: number; y: number; w: number; h: number } {
  const full = { x: 0, y: 0, w: viewportRect.width, h: viewportRect.height }
  const modal = document.querySelector<HTMLElement>('#agent-modal')
  const dialog = document.querySelector<HTMLElement>('#agent-form')
  if (!modal || modal.hidden || !dialog) return full
  const box = dialog.getBoundingClientRect()
  const left = box.left - viewportRect.left
  const top = box.top - viewportRect.top
  const right = box.right - viewportRect.left
  const bottom = box.bottom - viewportRect.top
  const regions = [
    { x: 0, y: 0, w: left, h: viewportRect.height },
    { x: right, y: 0, w: viewportRect.width - right, h: viewportRect.height },
    { x: 0, y: 0, w: viewportRect.width, h: top },
    { x: 0, y: bottom, w: viewportRect.width, h: viewportRect.height - bottom }
  ].filter((region) => region.w > 120 && region.h > 120)
  return regions.sort((a, b) => b.w * b.h - a.w * a.h)[0] ?? full
}

function place(element: HTMLElement, bounds: Bounds): void {
  element.style.left = `${bounds.x}px`
  element.style.top = `${bounds.y}px`
  element.style.width = `${bounds.width}px`
  element.style.height = `${bounds.height}px`
}

function isHandle(value: string | undefined): value is ResizeHandle {
  return value === 'n' || value === 'ne' || value === 'e' || value === 'se' || value === 's' || value === 'sw' || value === 'w' || value === 'nw'
}

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, .text-editor') !== null)
}

function nudge(key: string): [number, number] | null {
  if (key === 'ArrowLeft') return [-1, 0]
  if (key === 'ArrowRight') return [1, 0]
  if (key === 'ArrowUp') return [0, -1]
  if (key === 'ArrowDown') return [0, 1]
  return null
}

function isDrawTool(tool: ToolName): tool is DrawTool {
  return (
    tool === 'frame' ||
    tool === 'section' ||
    tool === 'slice' ||
    tool === 'rectangle' ||
    tool === 'line' ||
    tool === 'arrow' ||
    tool === 'ellipse' ||
    tool === 'polygon' ||
    tool === 'star'
  )
}

function textPathSvg(content: string, fill: string, fontSize: number, node: EditNode): SVGSVGElement {
  const svg = svgNode(node.bounds.width, node.bounds.height)
  const data = shapePath(node)
  const id = `path-${node.id.replace(/[^A-Za-z0-9_-]/g, '')}`
  const defs = svgPart('defs')
  const outline = svgPart('path')
  outline.setAttribute('id', id)
  outline.setAttribute('d', data)
  defs.append(outline)
  const text = svgPart('text')
  text.setAttribute('fill', fill)
  text.setAttribute('font-size', String(fontSize))
  const along = svgPart('textPath')
  along.setAttribute('href', `#${id}`)
  along.textContent = content
  text.append(along)
  svg.append(defs, text)
  return svg
}

function strokeSvg(width: number, height: number, flow: LineFlow, color: string, arrow: boolean, stroke: number): SVGSVGElement {
  const svg = svgNode(width, height)
  const ends = lineEndpoints(width, height, flow)
  const line = svgPart('line')
  line.setAttribute('x1', String(ends.x1))
  line.setAttribute('y1', String(ends.y1))
  line.setAttribute('x2', String(ends.x2))
  line.setAttribute('y2', String(ends.y2))
  line.setAttribute('stroke', color)
  line.setAttribute('stroke-width', String(stroke))
  line.setAttribute('stroke-linecap', 'round')
  if (arrow) {
    const id = `arrow-${Math.random().toString(36).slice(2)}`
    const marker = svgPart('marker')
    marker.setAttribute('id', id)
    marker.setAttribute('markerWidth', String(Math.max(stroke * 4, 8)))
    marker.setAttribute('markerHeight', String(Math.max(stroke * 4, 8)))
    marker.setAttribute('refX', '6')
    marker.setAttribute('refY', '3')
    marker.setAttribute('orient', 'auto')
    const head = svgPart('path')
    head.setAttribute('d', 'M0 0 L6 3 L0 6 Z')
    head.setAttribute('fill', color)
    marker.append(head)
    const defs = svgPart('defs')
    defs.append(marker)
    svg.append(defs)
    line.setAttribute('marker-end', `url(#${id})`)
  }
  svg.append(line)
  return svg
}

function filledShapeSvg(kind: 'polygon' | 'star', width: number, height: number, fill: string): SVGSVGElement {
  const svg = svgNode(width, height)
  const polygon = svgPart('polygon')
  const points = kind === 'star' ? starPoints(width, height) : polygonPoints(width, height)
  polygon.setAttribute('points', points.map((point) => `${point.x},${point.y}`).join(' '))
  polygon.setAttribute('fill', fill)
  svg.append(polygon)
  return svg
}

function shapePath(node: EditNode): string {
  const width = node.bounds.width
  const height = node.bounds.height
  if (node.kind === 'line' || node.kind === 'arrow') {
    const ends = lineEndpoints(width, height, node.flow ?? 'se')
    return `M ${ends.x1} ${ends.y1} L ${ends.x2} ${ends.y2}`
  }
  if (node.kind === 'ellipse') {
    const radiusX = Math.max(width / 2 - 1, 1)
    const radiusY = Math.max(height / 2 - 1, 1)
    const center = width / 2
    const top = height / 2 - radiusY
    const bottom = height / 2 + radiusY
    return `M ${center} ${top} A ${radiusX} ${radiusY} 0 1 1 ${center} ${bottom} A ${radiusX} ${radiusY} 0 1 1 ${center} ${top}`
  }
  const points = node.kind === 'star' ? starPoints(width, height) : polygonPoints(width, height)
  return `M ${points.map((point) => `${point.x} ${point.y}`).join(' L ')} Z`
}

function polygonPoints(width: number, height: number): { x: number; y: number }[] {
  return [
    { x: width / 2, y: 1 },
    { x: Math.max(width - 1, 1), y: Math.max(height - 1, 1) },
    { x: 1, y: Math.max(height - 1, 1) }
  ]
}

function starPoints(width: number, height: number): { x: number; y: number }[] {
  const points: { x: number; y: number }[] = []
  const radiusX = Math.max(width / 2 - 1, 1)
  const radiusY = Math.max(height / 2 - 1, 1)
  for (let index = 0; index < 10; index += 1) {
    const ring = index % 2 === 0 ? 1 : 0.42
    const angle = -Math.PI / 2 + index * (Math.PI / 5)
    points.push({
      x: width / 2 + Math.cos(angle) * radiusX * ring,
      y: height / 2 + Math.sin(angle) * radiusY * ring
    })
  }
  return points
}

function cssTextAlign(value: string | null | undefined): string | null {
  if (!value) return null
  const align = value.toLowerCase()
  if (align === 'justified') return 'justify'
  if (align === 'left' || align === 'center' || align === 'right' || align === 'justify') return align
  return null
}

function holeClip(width: number, height: number, holes: Bounds[]): string {
  const outer = `0 0, ${width}px 0, ${width}px ${height}px, 0 ${height}px, 0 0`
  const inner = holes
    .map((hole) => `${hole.x}px ${hole.y}px, ${hole.x + hole.width}px ${hole.y}px, ${hole.x + hole.width}px ${hole.y + hole.height}px, ${hole.x}px ${hole.y + hole.height}px`)
    .join(', ')
  return `polygon(evenodd, ${outer}, ${inner})`
}

function svgNode(width: number, height: number): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', `0 0 ${Math.max(width, 1)} ${Math.max(height, 1)}`)
  svg.setAttribute('width', '100%')
  svg.setAttribute('height', '100%')
  svg.setAttribute('aria-hidden', 'true')
  return svg
}

function svgPart(name: 'defs' | 'path' | 'text' | 'textPath' | 'line' | 'marker' | 'polygon'): SVGElement {
  return document.createElementNS('http://www.w3.org/2000/svg', name)
}

function paintsFor(node: DesignNode, fill: string | null): InspectorPaint[] {
  const paints = node.inspect?.fills ?? []
  if (paints.length === 0) return fill ? [{ label: fill.toUpperCase(), color: fill }] : []
  return paints.map((paint, index) => {
    if (paint.type === 'solid') {
      const color = index === 0 && fill ? fill : paint.color
      return { label: color.toUpperCase(), color }
    }
    if (paint.type === 'image') return { label: 'Image', color: null }
    return { label: paint.stops.map((stop) => stop.color).join(' → '), color: null }
  })
}

function radiusLabel(node: DesignNode): string {
  const corners = node.inspect?.corners
  if (corners) return corners.every((value) => value === corners[0]) ? String(corners[0]) : 'Mixed'
  return node.cornerRadius === null ? '0' : String(node.cornerRadius)
}

function layoutLabel(node: DesignNode): string | null {
  const layout = node.inspect?.layout
  if (!layout) return null
  return `Horizontal ${layout.horizontal ?? 'fixed'} · Vertical ${layout.vertical ?? 'fixed'}`
}

function effectLabel(effect: DesignEffect): string {
  if (effect.type === 'blur') return `Blur ${effect.blur}`
  return `Shadow ${effect.offsetX}, ${effect.offsetY} blur ${effect.blur}`
}
