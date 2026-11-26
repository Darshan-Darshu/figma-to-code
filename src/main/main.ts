import { app, BrowserWindow } from 'electron/main'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerFigmaIpc } from './ipc.js'
import { registerDesignProtocol, registerDesignScheme } from './protocol.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

registerDesignScheme()

const createWindow = (): void => {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      // Sandboxed preloads cannot load ES module imports, so this file is compiled to CommonJS in a separate output folder.
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  win.loadFile(path.join(__dirname, '../renderer/index.html'))
}

app.whenReady().then(() => {
  registerDesignProtocol(path.join(app.getPath('userData'), 'figma-cache'))
  registerFigmaIpc(app.getPath('userData'))
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
