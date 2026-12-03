function renderBugs(state) {
  const epic = escapeHtml(state.epic || '')
  const error = state.error ? `<p class="err">${escapeHtml(state.error)}</p>` : ''
  const documents = state.documents || []
  const empty = documents.length === 0 ? '<p class="meta">Add a Jira epic link and the documents that describe the bugs.</p>' : ''
  const rows = documents.map((item) => `<div class="doc-row"><span>${escapeHtml(item.name)}</span><span class="meta">${escapeHtml(preview(item.text))}</span><button type="button" data-remove="${escapeHtml(item.id)}">Remove</button></div>`).join('')
  return layout(`
    <header class="header">
      <div class="title-row"><h1>Bugs</h1></div>
    </header>
    <div class="body">
      <label class="stack">Jira epic
        <input id="bug-epic" type="text" value="${epic}" placeholder="https://example.atlassian.net/browse/EPIC-1" autocomplete="off">
      </label>
      <section>
        <h2>Documents</h2>
        ${empty}
        ${error}
        ${rows}
        <textarea id="bug-paste" rows="4" placeholder="Paste markdown"></textarea>
        <div class="actions">
          <button type="button" id="bug-add-paste">Add</button>
          <button type="button" id="bug-add-file">Add file</button>
        </div>
      </section>
      <p class="meta">Analysis and fixes are not part of this view yet.</p>
    </div>
    ${clientScript()}
  `)
}

function preview(text) {
  const line = String(text || '').split('\n').map((item) => item.trim()).find(Boolean) || ''
  return line.length > 80 ? `${line.slice(0, 79)}…` : line
}

function clientScript() {
  return `<script>
    const vscode = acquireVsCodeApi()
    const send = (command, extra = {}) => vscode.postMessage({ command, ...extra })
    document.getElementById('bug-epic')?.addEventListener('change', (event) => send('set-epic', { value: event.target.value }))
    document.getElementById('bug-add-paste')?.addEventListener('click', () => {
      send('add-paste', { text: document.getElementById('bug-paste')?.value || '' })
    })
    document.getElementById('bug-add-file')?.addEventListener('click', () => send('add-file'))
    document.querySelectorAll('[data-remove]').forEach((button) => button.addEventListener('click', () => send('remove-doc', { id: button.dataset.remove })))
  </script>`
}

function layout(body) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<style>
  html, body { height: 100%; margin: 0; }
  body { display: flex; flex-direction: column; background: var(--vscode-sideBar-background); color: var(--vscode-foreground); font: 13px/1.45 var(--vscode-font-family, sans-serif); }
  button, input, textarea { font: inherit; color: inherit; }
  button:focus, input:focus, textarea:focus { outline: 1px solid var(--vscode-focusBorder); }
  h1 { margin: 0; font-size: 13px; font-weight: 650; }
  h2 { margin: 12px 0 6px; font-size: 12px; font-weight: 650; color: var(--vscode-descriptionForeground); }
  p { margin: 0 0 8px; }
  .header { padding: 10px 12px 0; }
  .body { flex: 1; overflow: auto; padding: 4px 12px 12px; }
  .title-row { display: flex; align-items: center; gap: 8px; }
  .meta { color: var(--vscode-descriptionForeground); font-size: 11px; }
  .err { color: var(--vscode-editorError-foreground); }
  .stack { display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
  input, textarea { width: 100%; box-sizing: border-box; padding: 6px; background: var(--vscode-input-background); color: var(--vscode-input-foreground, var(--vscode-foreground)); border: 1px solid var(--vscode-widget-border); border-radius: 4px; }
  textarea { margin-top: 8px; }
  .actions { display: flex; gap: 8px; margin: 8px 0; }
  .actions button, .doc-row button { background: var(--vscode-button-secondaryBackground, transparent); color: var(--vscode-button-secondaryForeground, var(--vscode-foreground)); border: 1px solid var(--vscode-widget-border); border-radius: 4px; padding: 4px 8px; cursor: pointer; }
  .doc-row { display: flex; align-items: center; gap: 8px; padding: 6px 0; border-bottom: 1px solid var(--vscode-widget-border); }
  .doc-row span:first-child { flex: 1; min-width: 0; overflow-wrap: anywhere; }
</style>
</head>
<body>${body}</body>
</html>`
}

function escapeHtml(value) {
  return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

module.exports = { renderBugs }
