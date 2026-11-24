import path from 'node:path'
import type { DesignFile, ImportProgress } from '../../shared/design.js'
import { downloadSvg, fileExists } from './cache.js'
import { FigmaApiError, fetchFigmaFile, renderNodeImages } from './client.js'
import { designAssetPath, designAssetUrl } from './design-url.js'
import { buildDesignFile, fallbackPaintTargetIds, paintTargetIds, type FigmaFileJson, type FigmaNodeJson } from './model.js'

export interface ImportDesignOptions {
  url: string
  token: string
  fileKey: string
  cacheDir: string
  onProgress: (progress: ImportProgress) => void
  fetchImpl?: typeof fetch
}

export async function importDesign(options: ImportDesignOptions): Promise<DesignFile> {
  const fetchImpl = options.fetchImpl ?? fetch
  const payload = await fetchFigmaFile(options.fileKey, options.token, fetchImpl)
  const fileJson = parseFileJson(payload)
  const design = buildDesignFile(fileJson, options.fileKey)
  const totalPages = design.pages.length

  if (totalPages === 0) return design

  await paintPage(design, 0, totalPages, options, fetchImpl)

  void paintRemaining(design, totalPages, options, fetchImpl).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'A later page failed to render.'
    options.onProgress({
      fileKey: design.fileKey,
      pageId: design.pages[design.pages.length - 1]?.id ?? '',
      completedPages: totalPages,
      totalPages,
      updates: [{ nodeId: '', imageUrl: null, warning: message }]
    })
  })

  return design
}

async function paintRemaining(
  design: DesignFile,
  totalPages: number,
  options: ImportDesignOptions,
  fetchImpl: typeof fetch
): Promise<void> {
  for (let index = 1; index < totalPages; index += 1) {
    await paintPage(design, index, totalPages, options, fetchImpl)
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
  let pending = paintTargetIds(design, page.id)

  while (pending.length > 0) {
    const missing: string[] = []
    for (const id of pending) {
      const imageUrl = designAssetUrl(design.fileKey, design.version, id, 'png')
      const filePath = designAssetPath(options.cacheDir, imageUrl)
      if (filePath && (await fileExists(filePath))) {
        design.nodes[id]!.imageUrl = imageUrl
        updates.push({ nodeId: id, imageUrl })
      } else {
        missing.push(id)
      }
    }

    const failed: string[] = []
    if (missing.length > 0) {
      const rendered = await renderNodeImages(design.fileKey, missing, options.token, fetchImpl)
      for (const id of missing) {
        const remote = rendered.get(id)
        const node = design.nodes[id]
        if (!node) continue
        if (!remote) {
          failed.push(id)
          continue
        }

        const imageUrl = designAssetUrl(design.fileKey, design.version, id, 'png')
        const filePath = designAssetPath(options.cacheDir, imageUrl)
        if (!filePath) {
          throw new FigmaApiError(`Could not store the render for ${node.name || id}.`, 500)
        }
        await downloadSvg(remote, filePath, fetchImpl)
        node.imageUrl = imageUrl
        updates.push({ nodeId: id, imageUrl })
      }
    }

    const fallback = fallbackPaintTargetIds(design, failed)
    const expanded = new Set(fallback.expandedIds)
    for (const id of failed) {
      if (expanded.has(id)) continue
      const node = design.nodes[id]
      if (!node) continue
      const warning = `No render for ${node.name || id}.`
      design.warnings.push(warning)
      updates.push({ nodeId: id, imageUrl: null, warning })
    }
    pending = fallback.targets
  }

  options.onProgress({
    fileKey: design.fileKey,
    pageId: page.id,
    completedPages: index + 1,
    totalPages,
    updates
  })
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
    document: value.document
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
