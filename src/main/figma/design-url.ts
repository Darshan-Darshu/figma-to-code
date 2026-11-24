import path from 'node:path'

const FILE_KEY = /^[A-Za-z0-9]+$/
const VERSION = /^[A-Za-z0-9._-]+$/

export function designAssetUrl(fileKey: string, version: string, nodeId: string, extension: 'svg' | 'png' = 'svg'): string {
  return `design://asset/${encodeURIComponent(fileKey)}/${encodeURIComponent(version)}/${encodeURIComponent(nodeId)}.${extension}`
}

export function designAssetPath(cacheDir: string, assetUrl: string): string | null {
  let url: URL
  try {
    url = new URL(assetUrl)
  } catch {
    return null
  }

  if (url.protocol !== 'design:' || url.hostname !== 'asset') return null

  const parts = url.pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part))
  if (parts.length !== 3) return null

  const [fileKey, version, fileName] = parts
  if (!fileKey || !version || !fileName) return null
  if (!FILE_KEY.test(fileKey) || !VERSION.test(version)) return null
  const extension = fileName.endsWith('.png') ? '.png' : fileName.endsWith('.svg') ? '.svg' : null
  if (!extension) return null

  const nodeId = fileName.slice(0, -extension.length)
  if (!nodeId) return null

  const root = path.resolve(cacheDir) + path.sep
  const filePath = path.resolve(cacheDir, fileKey, version, 'images', `${encodeURIComponent(nodeId)}${extension}`)
  if (!filePath.startsWith(root)) return null
  return filePath
}
