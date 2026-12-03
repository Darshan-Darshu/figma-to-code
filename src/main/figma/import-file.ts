import path from 'node:path'
import type { DesignFile, ImageUpdate, ImportProgress } from '../../shared/design.js'
import { downloadSvg, fileExists } from './cache.js'
import { DESIGN_METADATA_VERSION } from './model.js'
import { FigmaApiError, RENDER_BATCH_SIZE, fetchFigmaFile, fetchFigmaNodes, fetchFigmaPage, fetchNodeDocuments, isImportStop, renderNodeImages, withFigmaRequestSignal } from './client.js'
import { designAssetPath, designAssetUrl } from './design-url.js'
import { buildDesignFile, fallbackPaintTargetIds, fileStylesFromSources, paintTargetIds, type FigmaFileJson, type FigmaNodeJson } from './model.js'
import { isScreenNode } from '../../renderer/spec-model.js'
import { mapConcurrent } from './work-queue.js'

export interface ImportDesignOptions {
  url: string
  token: string
  fileKey: string
  cacheDir: string
  onProgress: (progress: ImportProgress) => void
  persist?: (file: DesignFile) => Promise<void>
  flush?: () => Promise<void>
  fetchImpl?: typeof fetch
  cachedDesign?: DesignFile | null
  priorityPage?: () => string | null
  runBatch?: (task: () => Promise<IteratorResult<void>>) => Promise<IteratorResult<void>>
  onTiming?: (phase: string, elapsedMs: number) => void
}

export async function loadDesignStructure(options: ImportDesignOptions): Promise<DesignFile> {
  const fetchImpl = options.fetchImpl ?? fetch
  const started = performance.now()
  const payload = await fetchFigmaFile(options.fileKey, options.token, fetchImpl, 1)
  const fileJson = parseFileJson(payload)
  options.onTiming?.('metadata', performance.now() - started)
  const cached = options.cachedDesign
  if (cached?.structureComplete && cached.metadataVersion === DESIGN_METADATA_VERSION && cached.fileKey === options.fileKey && cached.version === fileJson.version) {
    await attachCachedImages(cached, options.cacheDir)
    options.onTiming?.('structure-ready', performance.now() - started)
    return cached
  }
  const metadataPages = fileJson.document.children ?? []
  const completedPageIndices = new Set<number>()
  let completedStructurePages = 0
  const abort = new AbortController()
  const results = await withFigmaRequestSignal(abort.signal, () => mapConcurrent(metadataPages, 2, async (page, index) => {
    options.onProgress({
      fileKey: options.fileKey,
      pageId: page.id,
      completedPages: completedStructurePages,
      totalPages: metadataPages.length,
      currentPage: index + 1,
      pageName: page.name,
      phase: 'loading',
      version: fileJson.version,
      message: `Loading structure for ${page.name}...`,
      updates: []
    })
    try {
      const result = await fetchFigmaPage(options.fileKey, page.id, fileJson.version, options.token, fetchImpl, page.name)
      if (!isNode(result.document) || result.document.id !== page.id || result.document.type !== 'CANVAS') {
        throw new FigmaApiError(`Figma returned an invalid page (${page.id}). Import stopped to avoid missing content.`, 502)
      }
      const hydrated = await hydratePageTree(result.document, options.fileKey, fileJson.version, options.token, fetchImpl, page.name)
      const position = index + 1
      completedPageIndices.add(index)
      while (completedPageIndices.has(completedStructurePages)) completedStructurePages += 1
      options.onProgress({
        fileKey: options.fileKey,
        pageId: page.id,
        completedPages: completedStructurePages,
        totalPages: metadataPages.length,
        currentPage: position,
        pageName: page.name,
        phase: 'loading',
        version: fileJson.version,
        message: `Loaded structure for ${page.name}.`,
        updates: []
      })
      return { ...hydrated, styles: { ...result.styles, ...hydrated.styles }, components: { ...result.components, ...hydrated.components }, componentSets: { ...result.componentSets, ...hydrated.componentSets } }
    } catch (error) {
      abort.abort(error)
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new FigmaApiError(`Loading the structure of page "${page.name}" timed out. The page may be unusually large; retry the import or check the network connection.`, 504)
      }
      throw error
    }
  }))
  for (const result of results) {
    fileJson.styles = { ...fileJson.styles, ...result.styles }
    fileJson.components = { ...fileJson.components, ...result.components }
    fileJson.componentSets = { ...fileJson.componentSets, ...result.componentSets }
  }
  fileJson.document = { ...fileJson.document, children: results.map((result) => result.document) }
  const design = buildDesignFile(fileJson, options.fileKey)
  design.structureComplete = true
  await attachCachedImages(design, options.cacheDir)
  options.onTiming?.('structure-ready', performance.now() - started)
  return design
}

const PAGE_TREE_DEPTH = 6
const CONTAINER_TYPES = new Set(['BOOLEAN_OPERATION', 'CANVAS', 'COMPONENT', 'COMPONENT_SET', 'DOCUMENT', 'FRAME', 'GROUP', 'INSTANCE', 'SECTION'])

async function hydratePageTree(
  root: FigmaNodeJson,
  fileKey: string,
  version: string,
  token: string,
  fetchImpl: typeof fetch,
  pageName: string
): Promise<{ document: FigmaNodeJson; styles: Record<string, unknown>; components: Record<string, unknown>; componentSets: Record<string, unknown> }> {
  const replacements = new Map<string, FigmaNodeJson>()
  const styles: Record<string, unknown> = {}
  const components: Record<string, unknown> = {}
  const componentSets: Record<string, unknown> = {}
  const expanded = new Set<string>()
  let frontier = boundaryContainers(root, PAGE_TREE_DEPTH - 1)
  while (frontier.length > 0) {
    const batches: string[][] = []
    for (let index = 0; index < frontier.length; index += 20) {
      const batch = frontier.slice(index, index + 20).filter((id) => !expanded.has(id))
      if (batch.length > 0) {
        batch.forEach((id) => expanded.add(id))
        batches.push(batch)
      }
    }
    if (batches.length === 0) break
    const results = await mapConcurrent(batches, 2, async (batch) => {
      const result = await fetchFigmaNodes(fileKey, batch, version, token, fetchImpl, PAGE_TREE_DEPTH, `page "${pageName}" structure`)
      if (result.size !== batch.length) {
        const missing = batch.find((id) => !result.has(id))
        throw new FigmaApiError(`Figma did not return node ${missing ?? 'from the requested batch'} while loading page "${pageName}". Import stopped to avoid missing content.`, 502)
      }
      return result
    })
    const next = new Set<string>()
    for (const result of results) {
      for (const [id, entry] of result) {
        if (!isNode(entry.document)) throw new FigmaApiError(`Figma returned invalid node ${id} while expanding page structure.`, 502)
        replacements.set(id, entry.document)
        Object.assign(styles, entry.styles)
        Object.assign(components, entry.components)
        Object.assign(componentSets, entry.componentSets)
        for (const candidate of boundaryContainers(entry.document, PAGE_TREE_DEPTH - 1)) {
          if (!expanded.has(candidate)) next.add(candidate)
        }
      }
    }
    frontier = [...next]
  }
  return { document: mergeHydratedNode(root, replacements), styles, components, componentSets }
}

function boundaryContainers(root: FigmaNodeJson, depth: number): string[] {
  const ids: string[] = []
  const visit = (node: FigmaNodeJson, level: number): void => {
    if (level === depth) {
      if (CONTAINER_TYPES.has(node.type)) ids.push(node.id)
      return
    }
    for (const child of node.children ?? []) visit(child, level + 1)
  }
  visit(root, 0)
  return ids
}

function mergeHydratedNode(node: FigmaNodeJson, replacements: Map<string, FigmaNodeJson>): FigmaNodeJson {
  const source = replacements.get(node.id) ?? node
  return {
    ...source,
    ...(source.children ? { children: source.children.map((child) => mergeHydratedNode(child, replacements)) } : {})
  }
}

export async function importDesign(options: ImportDesignOptions): Promise<DesignFile> {
  const fetchImpl = options.fetchImpl ?? fetch
  const design = await loadDesignStructure(options)
  await paintMissingPages(design, options, fetchImpl)
  return design
}

export async function exportNodeAssets(options: {
  design: DesignFile
  nodeId: string
  token: string
  cacheDir: string
  fetchImpl?: typeof fetch
}): Promise<{ png: string | null; svg: string | null; warning: string | null }> {
  const fetchImpl = options.fetchImpl ?? fetch
  const node = options.design.nodes[options.nodeId]
  if (node && isScreenNode(options.design, options.nodeId)) {
    const png = node.imageUrl ?? await storePng(options.design, options.nodeId, options, fetchImpl)
    return { png, svg: node.svgUrl ?? null, warning: png ? null : `No render for ${node.name || options.nodeId}.` }
  }
  const before = options.design.warnings.length
  const stored = await storeSvg(options.design, [options.nodeId], { ...options, url: '', fileKey: options.design.fileKey, onProgress() {} }, fetchImpl)
  const png = await storePng(options.design, options.nodeId, options, fetchImpl)
  const svg = stored.get(options.nodeId) ?? null
  const warning = png && svg ? null : options.design.warnings.slice(before).at(-1) ?? `No render for ${node?.name || options.nodeId}.`
  return { png, svg, warning }
}

async function storePng(
  design: DesignFile,
  nodeId: string,
  options: { token: string; cacheDir: string },
  fetchImpl: typeof fetch
): Promise<string | null> {
  const node = design.nodes[nodeId]
  const imageUrl = designAssetUrl(design.fileKey, design.version, nodeId, 'png')
  const filePath = designAssetPath(options.cacheDir, imageUrl)
  if (!filePath) return null
  if (await fileExists(filePath)) {
    if (node) node.imageUrl = imageUrl
    return imageUrl
  }
  try {
    const rendered = await renderNodeImages(design.fileKey, [nodeId], options.token, fetchImpl, 'png', node ? renderScale(node) : 2)
    const remote = rendered.get(nodeId)
    if (!remote) return null
    await downloadSvg(remote, filePath, fetchImpl)
    if (node) node.imageUrl = imageUrl
    return imageUrl
  } catch (error) {
    const message = error instanceof Error ? error.message : `No render for ${nodeId}.`
    design.warnings.push(message)
    return null
  }
}

export async function renderCachedPngs(
  design: DesignFile,
  nodeIds: string[],
  options: { token: string; cacheDir: string; fetchImpl?: typeof fetch }
): Promise<ImageUpdate[]> {
  const fetchImpl = options.fetchImpl ?? fetch
  const updates: ImageUpdate[] = []
  const missingByScale = new Map<number, string[]>()
  for (const id of nodeIds) {
    const node = design.nodes[id]
    if (!node) {
      updates.push({ nodeId: id, imageUrl: null, warning: `No render for ${id}.` })
      continue
    }
    if (node.imageUrl) {
      updates.push({ nodeId: id, imageUrl: node.imageUrl })
      continue
    }
    const imageUrl = designAssetUrl(design.fileKey, design.version, id, 'png')
    const filePath = designAssetPath(options.cacheDir, imageUrl)
    if (filePath && (await fileExists(filePath))) {
      node.imageUrl = imageUrl
      updates.push({ nodeId: id, imageUrl })
      continue
    }
    const scale = renderScale(node)
    const group = missingByScale.get(scale) ?? []
    group.push(id)
    missingByScale.set(scale, group)
  }

  for (const [scale, ids] of missingByScale) {
    let rendered: Map<string, string | null>
    try {
      rendered = await renderNodeImages(design.fileKey, ids, options.token, fetchImpl, 'png', scale)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'A render failed.'
      design.warnings.push(message)
      for (const id of ids) updates.push({ nodeId: id, imageUrl: null, warning: message })
      continue
    }
    for (const id of ids) {
      const node = design.nodes[id]
      const remote = rendered.get(id)
      const imageUrl = designAssetUrl(design.fileKey, design.version, id, 'png')
      const filePath = designAssetPath(options.cacheDir, imageUrl)
      if (!remote || !filePath || !node) {
        const warning = `No render for ${node?.name || id}.`
        design.warnings.push(warning)
        updates.push({ nodeId: id, imageUrl: null, warning })
        continue
      }
      try {
        await downloadSvg(remote, filePath, fetchImpl)
        node.imageUrl = imageUrl
        updates.push({ nodeId: id, imageUrl })
      } catch (error) {
        const message = error instanceof Error ? error.message : `No render for ${id}.`
        design.warnings.push(message)
        updates.push({ nodeId: id, imageUrl: null, warning: message })
      }
    }
  }
  return updates
}

async function storeSvg(
  design: DesignFile,
  ids: string[],
  options: ImportDesignOptions,
  fetchImpl: typeof fetch
): Promise<Map<string, string | null>> {
  const stored = new Map<string, string | null>()
  const missing: string[] = []
  for (const id of ids) {
    const assetUrl = designAssetUrl(design.fileKey, design.version, id, 'svg')
    const filePath = designAssetPath(options.cacheDir, assetUrl)
    if (filePath && (await fileExists(filePath))) {
      const node = design.nodes[id]
      if (node) node.svgUrl = assetUrl
      stored.set(id, assetUrl)
    } else {
      missing.push(id)
    }
  }
  if (missing.length === 0) return stored
  let rendered: Map<string, string | null>
  try {
    rendered = await renderNodeImages(design.fileKey, missing, options.token, fetchImpl, 'svg')
  } catch (error) {
    const message = error instanceof Error ? error.message : 'An SVG render failed.'
    design.warnings.push(message)
    for (const id of missing) stored.set(id, null)
    return stored
  }
  for (const id of missing) {
    const remote = rendered.get(id)
    const node = design.nodes[id]
    const assetUrl = designAssetUrl(design.fileKey, design.version, id, 'svg')
    const filePath = designAssetPath(options.cacheDir, assetUrl)
    if (!remote || !filePath) {
      const warning = `No SVG for ${node?.name || id}.`
      design.warnings.push(warning)
      stored.set(id, null)
      continue
    }
    try {
      await downloadSvg(remote, filePath, fetchImpl)
      if (node) node.svgUrl = assetUrl
      stored.set(id, assetUrl)
    } catch (error) {
      const message = error instanceof Error ? error.message : `No SVG for ${id}.`
      design.warnings.push(message)
      stored.set(id, null)
    }
  }
  return stored
}

export async function attachCachedImages(design: DesignFile, cacheDir: string): Promise<boolean> {
  let changed = false
  await mapConcurrent(Object.values(design.nodes), 4, async (node) => {
    const imageUrl = designAssetUrl(design.fileKey, design.version, node.id, 'png')
    const filePath = designAssetPath(cacheDir, imageUrl)
    const exists = filePath ? await fileExists(filePath) : false
    const next = exists ? imageUrl : null
    if (node.imageUrl !== next) {
      node.imageUrl = next
      changed = true
    }
    if (node.svgUrl) {
      const svgPath = designAssetPath(cacheDir, node.svgUrl)
      if (!svgPath || !(await fileExists(svgPath))) {
        node.svgUrl = null
        changed = true
      }
    }
  })
  return changed
}

export async function loadFileStyles(fileKey: string, token: string, fetchImpl: typeof fetch = fetch): Promise<DesignFile['styles']> {
  const payload = await fetchFigmaFile(fileKey, token, fetchImpl, 1)
  const styles = isRecord(payload) && isRecord(payload.styles) ? payload.styles : {}
  const documents = await fetchNodeDocuments(fileKey, Object.keys(styles), token, fetchImpl)
  const nodes = documents.flatMap((document) => {
    const node = asStyleNode(document)
    return node ? [node] : []
  })
  return fileStylesFromSources(styles, nodes)
}

export function pageNeedsPaint(design: DesignFile, pageId: string): boolean {
  const painted = (id: string, seen: Set<string>): boolean => {
    if (design.nodes[id]?.imageUrl) return true
    if (seen.has(id)) return false
    seen.add(id)
    const fallback = fallbackPaintTargetIds(design, [id]).targets
    return fallback.length > 0 && fallback.every((child) => painted(child, new Set(seen)))
  }
  return paintTargetIds(design, pageId).some((id) => !painted(id, new Set()))
}

export async function paintMissingPages(
  design: DesignFile,
  options: ImportDesignOptions,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  const totalPages = design.pages.length
  const completed = new Set<string>()
  const pending = new Map<string, AsyncGenerator<void>>()
  for (const [index, page] of design.pages.entries()) {
    if (!pageNeedsPaint(design, page.id)) {
      completed.add(page.id)
      continue
    }
    pending.set(page.id, paintPage(design, index, totalPages, {
      ...options,
      onProgress: (progress) => options.onProgress({ ...progress, completedPages: completed.size + progress.completedPages })
    }, fetchImpl))
  }
  while (pending.size > 0) {
    const priority = options.priorityPage?.()
    const pageId = priority && pending.has(priority) ? priority : pending.keys().next().value!
    const iterator = pending.get(pageId)!
    try {
      const step = options.runBatch ? await options.runBatch(() => iterator.next()) : await iterator.next()
      if (step.done) {
        completed.add(pageId)
        pending.delete(pageId)
      }
    } catch (error) {
      if (isImportStop(error)) throw error
      const message = error instanceof Error ? error.message : 'A later page failed to render.'
      design.warnings.push(message)
      completed.add(pageId)
      pending.delete(pageId)
      options.onProgress({
        fileKey: design.fileKey,
        pageId,
        completedPages: completed.size,
        totalPages,
        updates: [{ nodeId: '', imageUrl: null, warning: message }]
      })
    }
  }
}

async function* paintPage(
  design: DesignFile,
  index: number,
  totalPages: number,
  options: ImportDesignOptions,
  fetchImpl: typeof fetch
): AsyncGenerator<void> {
  const page = design.pages[index]
  if (!page) return

  const seen = new Set<string>()
  let pending = paintTargetIds(design, page.id)
  let totalFrames = pending.length
  let completedFrames = 0
  const report = (updates: ImportProgress['updates'], finished = false): void => options.onProgress({
    fileKey: design.fileKey,
    pageId: page.id,
    completedPages: finished ? 1 : 0,
    totalPages,
    currentPage: index + 1,
    pageName: page.name,
    completedFrames,
    totalFrames,
    updates
  })
  report([])
  while (pending.length > 0) {
    const failed: string[] = []
    for (let offset = 0; offset < pending.length; offset += RENDER_BATCH_SIZE) {
      const groups = new Map<number, string[]>()
      for (const id of pending.slice(offset, offset + RENDER_BATCH_SIZE)) {
        if (seen.has(id)) continue
        seen.add(id)
        const node = design.nodes[id]
        if (!node) continue
        const imageUrl = designAssetUrl(design.fileKey, design.version, id, 'png')
        const filePath = designAssetPath(options.cacheDir, imageUrl)
        if (node.imageUrl || (filePath && await fileExists(filePath))) {
          node.imageUrl ??= imageUrl
          completedFrames += 1
          report([{ nodeId: id, imageUrl: node.imageUrl }])
          continue
        }
        const scale = renderScale(node)
        const group = groups.get(scale) ?? []
        group.push(id)
        groups.set(scale, group)
      }
      for (const [scale, ids] of groups) {
        const rendered = await renderNodeImages(design.fileKey, ids, options.token, fetchImpl, 'png', scale)
        await mapConcurrent(ids, 4, async (id) => {
          const node = design.nodes[id]!
          const imageUrl = designAssetUrl(design.fileKey, design.version, id, 'png')
          const filePath = designAssetPath(options.cacheDir, imageUrl)
          const remote = rendered.get(id)
          if (remote && filePath) {
            await downloadSvg(remote, filePath, fetchImpl)
            node.imageUrl = imageUrl
            completedFrames += 1
            report([{ nodeId: id, imageUrl }])
          } else {
            const warning = `No render for ${node.name || id}.`
            design.warnings.push(warning)
            failed.push(id)
            completedFrames += 1
            report([{ nodeId: id, imageUrl: null, warning }])
          }
        })
      }
      if (options.persist) await options.persist(design).catch(() => undefined)
      yield
    }
    pending = fallbackPaintTargetIds(design, failed).targets.filter((id) => !seen.has(id))
    totalFrames += pending.length
  }
  report([], true)
  await options.flush?.()
}

function renderScale(node: { renderBounds: { width: number; height: number } | null; bounds: { width: number; height: number } | null }): number {
  const bounds = node.renderBounds ?? node.bounds
  if (!bounds) return 2
  return bounds.width * bounds.height > 1_500_000 ? 1 : 2
}

function asStyleNode(value: unknown): FigmaNodeJson | null {
  if (!isRecord(value)) return null
  if (typeof value.id !== 'string' || typeof value.name !== 'string' || typeof value.type !== 'string') return null
  return value as unknown as FigmaNodeJson
}

function parseFileJson(value: unknown): FigmaFileJson {
  if (!isRecord(value)) {
    throw new FigmaApiError('Figma returned an invalid file response; expected a JSON object.', 502)
  }
  const name = typeof value.name === 'string' ? value.name : null
  const version = typeof value.version === 'string' || typeof value.version === 'number'
    ? String(value.version)
    : null
  if (name === null || version === null || version.length === 0) {
    const missing = [
      ...(name === null ? ['name'] : []),
      ...(version === null || version.length === 0 ? ['version'] : [])
    ]
    const fields = Object.keys(value).slice(0, 8)
    throw new FigmaApiError(
      `Figma returned a file response missing ${missing.join(' and ')}. Received fields: ${fields.join(', ') || '(none)'}.`,
      502
    )
  }
  if (!isNode(value.document) || value.document.type !== 'DOCUMENT') {
    throw new FigmaApiError('Figma returned a file without a document.', 502)
  }
  return {
    name,
    version,
    document: value.document,
    styles: isRecord(value.styles) ? value.styles : {},
    components: isRecord(value.components) ? value.components : {},
    componentSets: isRecord(value.componentSets) ? value.componentSets : {}
  }
}

function isNode(value: unknown): value is FigmaNodeJson {
  if (!isRecord(value)) return false
  if (typeof value.id !== 'string' || typeof value.name !== 'string' || typeof value.type !== 'string') {
    return false
  }
  if (value.children !== undefined) {
    if (!Array.isArray(value.children) || !value.children.every((child) => isNode(child))) return false
  }
  return true
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function cacheDirectory(userData: string): string {
  return path.join(userData, 'figma-cache')
}
