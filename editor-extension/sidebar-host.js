const path = require('node:path')
const { renderBugs } = require('./bug-view')
const { acceptFile, acceptPaste, normalizeBugs, removeBugDocument, setEpic } = require('./bug-model')

const STATE_KEY = 'figmaGeneration.bugs'

function createBugsPanel(options) {
  return new BugsPanel(options)
}

class BugsPanel {
  constructor(options) {
    this.vscode = options.vscode
    this.fs = options.fs
    this.workspaceFolder = options.workspaceFolder
    this.context = options.context
    this.lastHtml = ''
    this.bugFolder = this.folderKey()
    this.bugs = this.load(this.bugFolder)
  }

  resolveWebviewView(webviewView) {
    this.view = webviewView
    webviewView.webview.options = { enableScripts: true }
    webviewView.webview.onDidReceiveMessage((message) => this.onMessage(message))
    this.paint()
  }

  onMessage(message) {
    if (!message?.command) return
    this.syncFolder()
    if (message.command === 'set-epic') this.bugs = setEpic(this.bugs, message.value)
    else if (message.command === 'add-paste') this.bugs = acceptPaste(this.bugs, message.text)
    else if (message.command === 'remove-doc') this.bugs = removeBugDocument(this.bugs, message.id)
    else if (message.command === 'add-file') {
      void this.addFile()
      return
    } else return
    this.save()
    this.paint()
  }

  async addFile() {
    const picked = await this.vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectMany: false,
      title: 'Add a bug document',
      filters: { Documents: ['md', 'txt', 'markdown'] }
    })
    if (!picked || picked.length === 0) return
    const file = picked[0].fsPath
    this.syncFolder()
    let text = ''
    try {
      text = this.fs.readFileSync(file, 'utf8')
    } catch {
      this.bugs = { ...this.bugs, error: 'That file could not be read.' }
      this.paint()
      return
    }
    this.bugs = acceptFile(this.bugs, file, text)
    this.save()
    this.paint()
  }

  paint() {
    if (!this.view) return
    this.syncFolder()
    const html = renderBugs(this.bugs)
    if (html === this.lastHtml) return
    this.lastHtml = html
    this.view.webview.html = html
  }

  syncFolder() {
    const folder = this.folderKey()
    if (folder === this.bugFolder) return
    this.bugFolder = folder
    this.bugs = this.load(folder)
  }

  folderKey() {
    const folder = this.workspaceFolder()
    return folder ? path.resolve(folder) : ''
  }

  load(folder) {
    const all = this.context?.workspaceState?.get(STATE_KEY) || {}
    return normalizeBugs(all[folder])
  }

  save() {
    if (!this.context?.workspaceState) return
    const all = { ...(this.context.workspaceState.get(STATE_KEY) || {}) }
    all[this.bugFolder] = { epic: this.bugs.epic, documents: this.bugs.documents }
    void this.context.workspaceState.update(STATE_KEY, all)
  }
}

module.exports = { STATE_KEY, createBugsPanel }
