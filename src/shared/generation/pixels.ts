const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export function pixelDifference(left: Buffer, right: Buffer): number | null {
  if (left.length === 0 || right.length === 0) return null
  if (left.equals(right)) return 0
  const first = pngSize(left)
  const second = pngSize(right)
  if (!first || !second || first.width !== second.width || first.height !== second.height) return null
  return 1
}

export function pngSize(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(PNG)) return null
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}
