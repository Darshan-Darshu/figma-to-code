const path = require('node:path')
const { renderBugs } = require('./bug-view')
const { NO_PROJECT, PLAN_RUNNING, loadLink, normalizeBugs, selectStory, selectedStories, setFilter } = require('./bug-model')
const { UNREADABLE, attachStoryDocument, storyDocument } = require('./jira-mock')

const STATE_KEY = 'figmaGeneration.bugs'

function createBugsPanel(options) {
  return new BugsPanel(options)
}

class BugsPanel {
  constructor(options) {
    this.vscode = options.vscode
    this.fs = options.fs
    this.workspaceFolder = options.workspaceFolder
    this.blueprintDir = options.blueprintDir
    this.context = options.context
    this.isPlanning = options.isPlanning
    this.startPlan = options.startPlan
    this.focusPlan = options.focusPlan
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
    if (message.command === 'load') this.bugs = loadLink(this.bugs, message.value)
    else if (message.command === 'set-filter') this.bugs = setFilter(this.bugs, message.value)
    else if (message.command === 'select-story') this.bugs = selectStory(this.bugs, message.key)
    else if (message.command === 'plan-story') {
      this.planStory()
      return
    } else return
    this.save()
    this.paint()
  }

  planStory() {
    const stories = selectedStories(this.bugs)
    if (stories.length === 0) return
    if (this.isPlanning?.()) {
      this.fail(PLAN_RUNNING)
      return
    }
    const folder = this.workspaceFolder?.()
    const blueprint = this.blueprintDir?.()
    if (!folder || !blueprint) {
      this.fail(NO_PROJECT)
      return
    }
    const file = path.join(blueprint, 'source', 'compile-input.json')
    let snapshot
    try {
      snapshot = JSON.parse(this.fs.readFileSync(file, 'utf8'))
    } catch {
      this.fail(UNREADABLE)
      return
    }
    const attached = attachStoryDocument(snapshot, storyDocument(stories))
    if (attached.error) {
      this.fail(attached.error)
      return
    }
    try {
      this.fs.writeFileSync(file, `${JSON.stringify(attached.snapshot, null, 2)}\n`)
    } catch {
      this.fail(UNREADABLE)
      return
    }
    this.bugs = { ...this.bugs, error: '' }
    this.save()
    this.paint()
    this.startPlan?.()
    this.focusPlan?.()
  }

  fail(error) {
    this.bugs = { ...this.bugs, error }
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
    const folder = this.workspaceFolder?.()
    return folder ? path.resolve(folder) : ''
  }

  load(folder) {
    const all = this.context?.workspaceState?.get(STATE_KEY) || {}
    return normalizeBugs(all[folder])
  }

  save() {
    if (!this.context?.workspaceState) return
    const all = { ...(this.context.workspaceState.get(STATE_KEY) || {}) }
    all[this.bugFolder] = { link: this.bugs.link, resolved: this.bugs.resolved, filter: this.bugs.filter, selectedKeys: this.bugs.selectedKeys, focusedKey: this.bugs.focusedKey }
    void this.context.workspaceState.update(STATE_KEY, all)
  }
}

module.exports = { STATE_KEY, createBugsPanel }
