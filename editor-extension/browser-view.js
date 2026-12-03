const crypto = require('node:crypto')

function createBrowserView(vscode) {
  let panel = null
  let lastStatus = ''
  let lastFrame = ''

  function column() {
    return vscode.ViewColumn?.Beside ?? -2
  }

  function flush() {
    if (!panel) return
    if (lastStatus) void panel.webview.postMessage({ type: 'status', text: lastStatus })
    if (lastFrame) void panel.webview.postMessage({ type: 'frame', data: lastFrame })
  }

  function reveal(statusText) {
    if (statusText) lastStatus = statusText
    if (!panel) {
      panel = vscode.window.createWebviewPanel(
        'figmaGeneration.browser',
        'Browser',
        { viewColumn: column(), preserveFocus: true },
        { enableScripts: true, retainContextWhenHidden: true }
      )
      panel.webview.html = markup()
      panel.webview.onDidReceiveMessage((message) => {
        if (message && message.type === 'ready') flush()
      })
      panel.onDidDispose(() => { panel = null })
    } else {
      panel.reveal(column(), true)
    }
    if (lastStatus) void panel.webview.postMessage({ type: 'status', text: lastStatus })
    return true
  }

  return {
    show(statusText) { return reveal(statusText) },
    frame(data) {
      if (!data) return false
      lastFrame = String(data)
      if (!panel) return false
      void panel.webview.postMessage({ type: 'frame', data: lastFrame })
      return true
    },
    status(text) {
      lastStatus = text || ''
      if (!panel || !lastStatus) return false
      void panel.webview.postMessage({ type: 'status', text: lastStatus })
      return true
    },
    isOpen() { return panel != null }
  }
}

function markup() {
  const nonce = crypto.randomBytes(16).toString('hex')
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">
  body { margin: 0; height: 100vh; display: flex; flex-direction: column; background: #1e1e1e; color: #cccccc; font: 12px/1.4 sans-serif; }
  .status { padding: 6px 10px; border-bottom: 1px solid #333333; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .stage { flex: 1; display: flex; align-items: center; justify-content: center; overflow: auto; }
  img { max-width: 100%; max-height: 100%; }
</style>
</head>
<body>
  <div class="status" id="status"></div>
  <div class="stage"><img id="frame" alt=""></div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi()
    const status = document.getElementById('status')
    const frame = document.getElementById('frame')
    window.addEventListener('message', (event) => {
      const message = event.data || {}
      if (message.type === 'status') status.textContent = message.text || ''
      if (message.type === 'frame' && message.data) frame.src = 'data:image/jpeg;base64,' + message.data
    })
    vscode.postMessage({ type: 'ready' })
  </script>
</body>
</html>`
}

let current = null
let bound = null

function browserView(vscode) {
  if (!current || bound !== vscode) {
    current = createBrowserView(vscode)
    bound = vscode
  }
  return current
}

module.exports = { browserView, createBrowserView }
