import { net, protocol } from 'electron/main'
import fs from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { designAssetPath } from './figma/design-url.js'

export function registerDesignScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'design',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true
      }
    }
  ])
}

export function registerDesignProtocol(cacheDir: string): void {
  protocol.handle('design', async (request) => {
    const filePath = designAssetPath(cacheDir, request.url)
    if (!filePath) return new Response('Not found', { status: 404 })

    try {
      await fs.access(filePath)
    } catch {
      return new Response('Not found', { status: 404 })
    }

    return net.fetch(pathToFileURL(filePath).href)
  })
}
