import { copyFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { DesignFile } from '../../shared/design.js'
import type { ProjectSpec } from '../../shared/generation/types.js'
import { designAssetPath } from '../figma/design-url.js'

const SCREEN_ID = /^[A-Za-z0-9_-]+$/

export async function copyScreenFrames(input: {
  blueprintDir: string
  cacheDir: string
  spec: ProjectSpec
  design: DesignFile | null
}): Promise<string[]> {
  if (!input.design) return []
  const copied: string[] = []
  for (const screen of input.spec.screens) {
    if (!SCREEN_ID.test(screen.id)) continue
    const frame = screen.frames.find((item) => item.role === 'default') ?? screen.frames[0]
    if (!frame) continue
    const node = input.design.nodes[frame.nodeId]
    if (!node?.imageUrl) continue
    const from = designAssetPath(input.cacheDir, node.imageUrl)
    if (!from || !existsSync(from)) continue
    const destination = path.join(input.blueprintDir, 'design', 'frames', `${screen.id}.png`)
    await mkdir(path.dirname(destination), { recursive: true })
    await copyFile(from, destination)
    copied.push(screen.id)
  }
  return copied
}
