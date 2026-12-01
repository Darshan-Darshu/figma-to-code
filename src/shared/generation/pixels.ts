import pixelmatch from 'pixelmatch'
import { PNG as PngImage } from 'pngjs'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const MAX_PIXELS = 16_000_000

export function pixelDifference(left: Buffer, right: Buffer): number | null {
  const first = pngSize(left)
  const second = pngSize(right)
  if (!first || !second) return null
  if ([first, second].some((size) => size.width <= 0 || size.height <= 0 || size.width * size.height > MAX_PIXELS)) return null
  try {
    const actual = PngImage.sync.read(left)
    const expected = PngImage.sync.read(right)
    if (actual.width !== expected.width || actual.height !== expected.height) return 1
    const changed = pixelmatch(actual.data, expected.data, undefined, actual.width, actual.height, { threshold: 0.1 })
    return changed / (actual.width * actual.height)
  } catch {
    return null
  }
}

export function pngSize(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(PNG)) return null
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}
