import path from 'node:path'
import type { DesignFile, ImageUpdate, ImportProgress } from '../../shared/design.js'
import { downloadSvg, fileExists } from './cache.js'
import { FigmaApiError, fetchFigmaFile, fetchNodeDocuments, isImportStop, renderNodeImages } from './client.js'
import { designAssetPath, designAssetUrl } from './design-url.js'
import { buildDesignFile, fallbackPaintTargetIds, fileStylesFromSources, paintTargetIds, type FigmaFileJson, type FigmaNodeJson } from './model.js'
import { isScreenNode } from '../../renderer/spec-model.js'

export interface ImportDesignOptions {
  url: string
  token: string
  fileKey: string
  cacheDir: string
  onProgress: (progress: ImportProgress) => void
  persist?: (file: DesignFile) => Promise<void>
  fetchImpl?: typeof fetch
}

export async function importDesign(options: ImportDesignOptions): Promise<DesignFile> {
  const fetchImpl = options.fetchImpl ?? fetch
  const payload = await fetchFigmaFile(options.fileKey, options.token, fetchImpl)
  const fileJson = parseFileJson(payload)
  const design = buildDesignFile(fileJson, options.fileKey)
  const totalPages = design.pages.length

  if (totalPages === 0) return design

  for (let index = 0; index < totalPages; index += 1) {
    try {
      await paintPage(design, index, totalPages, options, fetchImpl)
    } catch (error) {
      if (isImportStop(error)) throw error
      const page = design.pages[index]
      const message = error instanceof Error ? error.message : 'A page failed to render.'
      options.onProgress({
        fileKey: design.fileKey,
        pageId: page?.id ?? '',
        completedPages: index + 1,
        totalPages,
        updates: [{ nodeId: '', imageUrl: null, warning: message }]
      })
    }
  }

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
    return { png: node.imageUrl, svg: node.svgUrl ?? null, warning: null }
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
    const rendered = await renderNodeImages(design.fileKey, [nodeId], options.token, fetchImpl, 'png')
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
  for (const page of design.pages) {
    for (const id of paintTargetIds(design, page.id)) {
      const node = design.nodes[id]
      if (!node || node.imageUrl) continue
      const imageUrl = designAssetUrl(design.fileKey, design.version, id, 'png')
      const filePath = designAssetPath(cacheDir, imageUrl)
      if (!filePath || !(await fileExists(filePath))) continue
      node.imageUrl = imageUrl
      changed = true
    }
  }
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
  return paintTargetIds(design, pageId).some((id) => !design.nodes[id]?.imageUrl)
}

export async function paintMissingPages(
  design: DesignFile,
  options: ImportDesignOptions,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  const totalPages = design.pages.length
  for (let index = 0; index < totalPages; index += 1) {
    const page = design.pages[index]
    if (!page || !pageNeedsPaint(design, page.id)) continue
    try {
      await paintPage(design, index, totalPages, options, fetchImpl)
    } catch (error) {
      if (isImportStop(error)) throw error
      const message = error instanceof Error ? error.message : 'A later page failed to render.'
      options.onProgress({
        fileKey: design.fileKey,
        pageId: page.id,
        completedPages: index + 1,
        totalPages,
        updates: [{ nodeId: '', imageUrl: null, warning: message }]
      })
    }
  }
}

async function paintPage(
  design: DesignFile,
  index: number,
  totalPages: number,
  options: ImportDesignOptions,
  fetchImpl: typeof fetch
): Promise<void> {
  const page = design.pages[index]
  if (!page) return

  const updates: ImportProgress['updates'] = []
  const seen = new Set<string>()
  let pending = paintTargetIds(design, page.id)
  while (pending.length > 0) {
    const failed: string[] = []
    for (const id of pending) {
      if (seen.has(id)) continue
      seen.add(id)
      const rendered = await renderFrame(design, id, index, totalPages, options, fetchImpl, updates)
      if (!rendered) failed.push(id)
    }
    pending = fallbackPaintTargetIds(design, failed).targets.filter((id) => !seen.has(id))
  }

  if (updates.length === 0) return
  await publish(design, page.id, index, totalPages, options, updates)
}

async function renderFrame(
  design: DesignFile,
  id: string,
  index: number,
  totalPages: number,
  options: ImportDesignOptions,
  fetchImpl: typeof fetch,
  updates: ImportProgress['updates']
): Promise<boolean> {
  const node = design.nodes[id]
  const page = design.pages[index]
  if (!node || !page || node.imageUrl) return true
  const imageUrl = designAssetUrl(design.fileKey, design.version, id, 'png')
  const filePath = designAssetPath(options.cacheDir, imageUrl)
  if (filePath && (await fileExists(filePath))) {
    node.imageUrl = imageUrl
    updates.push({ nodeId: id, imageUrl })
    await publish(design, page.id, index, totalPages, options, [{ nodeId: id, imageUrl }])
    return true
  }
  const rendered = await renderNodeImages(design.fileKey, [id], options.token, fetchImpl, 'png', renderScale(node))
  const remote = rendered.get(id)
  if (!remote || !filePath) {
    const warning = `No render for ${node.name || id}.`
    design.warnings.push(warning)
    updates.push({ nodeId: id, imageUrl: null, warning })
    return false
  }
  await downloadSvg(remote, filePath, fetchImpl)
  node.imageUrl = imageUrl
  updates.push({ nodeId: id, imageUrl })
  await publish(design, page.id, index, totalPages, options, [{ nodeId: id, imageUrl }])
  return true
}

function renderScale(node: { renderBounds: { width: number; height: number } | null; bounds: { width: number; height: number } | null }): number {
  const bounds = node.renderBounds ?? node.bounds
  if (!bounds) return 2
  return bounds.width * bounds.height > 1_500_000 ? 1 : 2
}

async function publish(
  design: DesignFile,
  pageId: string,
  index: number,
  totalPages: number,
  options: ImportDesignOptions,
  updates: ImportProgress['updates']
): Promise<void> {
  if (options.persist) await options.persist(design).catch(() => undefined)
  options.onProgress({
    fileKey: design.fileKey,
    pageId,
    completedPages: index + 1,
    totalPages,
    updates
  })
}

function asStyleNode(value: unknown): FigmaNodeJson | null {
  if (!isRecord(value)) return null
  if (typeof value.id !== 'string' || typeof value.name !== 'string' || typeof value.type !== 'string') return null
  return value as unknown as FigmaNodeJson
}

function parseFileJson(value: unknown): FigmaFileJson {
  const version = isRecord(value) && (typeof value.version === 'string' || typeof value.version === 'number')
    ? String(value.version)
    : null
  if (!isRecord(value) || typeof value.name !== 'string' || !version) {
    throw new FigmaApiError('Figma returned a file in an unexpected shape.', 502)
  }
  if (!isNode(value.document) || value.document.type !== 'DOCUMENT') {
    throw new FigmaApiError('Figma returned a file without a document.', 502)
  }
  return {
    name: value.name,
    version,
    document: value.document,
    styles: isRecord(value.styles) ? value.styles : {}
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
