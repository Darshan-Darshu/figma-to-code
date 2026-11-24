import { app, safeStorage } from 'electron/main'
import fs from 'node:fs/promises'
import path from 'node:path'

export async function saveFigmaToken(token: string): Promise<void> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error('Secure storage is unavailable, so the Figma token was not saved.')
  }

  const file = path.join(app.getPath('userData'), 'figma-token.bin')
  await fs.writeFile(file, await safeStorage.encryptStringAsync(token))
}
