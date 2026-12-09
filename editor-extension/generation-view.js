function emptyView() {
  return { mode: 'idle', label: 'Idle', feed: [] }
}

function applyGenerationEvent(state, event) {
  const next = { ...state, feed: state.feed.map((item) => ({ ...item })) }
  if (!event || typeof event !== 'object') return next
  if (event.kind === 'status') {
    next.mode = event.mode || next.mode
    next.label = event.label || next.label
    next.budgetExhausted = event.budgetExhausted === true
    next.pendingOperation = next.mode === 'running' && event.operation ? { taskId: event.taskId, operation: event.operation, id: event.id, elapsedMs: event.elapsedMs, limitMs: event.limitMs } : null
    return next
  }
  if (event.kind === 'feed' || event.kind === 'trace') {
    const item = {
      tone: event.tone || 'note',
      line: event.line || '',
      path: event.path || '',
      added: Number(event.added) || 0,
      removed: Number(event.removed) || 0
    }
    if (item.tone === 'thinking') next.feed = next.feed.filter((entry) => entry.tone !== 'thinking')
    next.feed.push(item)
  }
  return next
}

function renderGeneration(state) {
  return layout(`
    <header class="header">
      <div class="title-row">
        <h1>Generate</h1>
        <span class="grow"></span>
        <span class="meta">${escapeHtml(state.label || 'Idle')}</span>
      </div>
    </header>
    <div class="body">${feedOf(state.feed)}</div>
    <footer class="footer">${footer(state)}</footer>
    ${clientScript(state.runId)}
  `)
}

function feedOf(feed) {
  if (!feed || feed.length === 0) return '<p class="meta">Waiting.</p>'
  return feed.map((item) => {
    if (item.tone === 'edit' && item.path) {
      return `<button type="button" class="row" data-file="${escapeHtml(item.path)}">${escapeHtml(item.path)} <span class="meta">+${item.added} −${item.removed}</span></button>`
    }
    if (item.tone === 'screenshot' && item.path) {
      return `<button type="button" class="row" data-file="${escapeHtml(item.path)}">Screenshot</button>`
    }
    const klass = item.tone === 'measure' || item.tone === 'command' || item.tone === 'check' ? 'check' : 'meta'
    return `<p class="${klass}">${escapeHtml(item.line)}</p>`
  }).join('')
}

function footer(state) {
  if (state.mode === 'running') return primary('Stop', 'stop')
  if (state.mode === 'blocked' || state.mode === 'stuck') return primary('Retry', 'retry') + (state.budgetExhausted ? '<button type="button" class="row" data-action="restart" id="restart">Restart generation</button>' : '')
  if (state.mode === 'verified') return primary('Open app', 'open-app')
  return primary('Generate', 'generate')
}

function primary(label, action) {
  return `<button type="button" class="primary" id="primary" data-action="${escapeHtml(action)}">${escapeHtml(label)}</button>`
}

function clientScript(runId) {
  return `<script>
    const vscode = acquireVsCodeApi()
    const send = (command, extra = {}) => vscode.postMessage({ command, runId: ${Number(runId) || 0}, ...extra })
    const body = document.querySelector('.body')
    if (body) body.scrollTop = body.scrollHeight
    document.getElementById('primary')?.addEventListener('click', () => {
      const action = document.getElementById('primary').dataset.action
      send(action)
    })
    document.querySelectorAll('[data-file]').forEach((button) => button.addEventListener('click', () => send('open-file', { file: button.dataset.file })))
    document.getElementById('restart')?.addEventListener('click', () => send('restart'))
  </script>`
}

function layout(body) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src vscode-resource: data:; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<style>
  html, body { height: 100%; margin: 0; }
  body { display: flex; flex-direction: column; background: var(--vscode-sideBar-background); color: var(--vscode-foreground); font: 13px/1.45 var(--vscode-font-family, sans-serif); }
  button, textarea { font: inherit; color: inherit; }
  button:focus, textarea:focus { outline: 1px solid var(--vscode-focusBorder); }
  h1 { margin: 0; font-size: 13px; font-weight: 650; }
  h2 { margin: 0 0 6px; font-size: 12px; font-weight: 650; color: var(--vscode-descriptionForeground); }
  p { margin: 0 0 8px; }
  .header, .footer { padding: 10px 12px; }
  .footer { border-top: 1px solid var(--vscode-widget-border); }
  .body { flex: 1; min-height: 0; overflow: auto; padding: 4px 12px 12px; overflow-wrap: anywhere; }
  .title-row .meta { max-width: 75%; overflow-wrap: anywhere; }
  .row { overflow-wrap: anywhere; min-width: 0; }
  .title-row, .row { display: flex; align-items: center; gap: 8px; }
  .grow { flex: 1; }
  .meta { color: var(--vscode-descriptionForeground); font-size: 11px; }
  .tasks { list-style: none; margin: 0 0 8px; padding: 0; }
  .row { width: 100%; border: 0; border-bottom: 1px solid var(--vscode-widget-border); background: transparent; text-align: left; padding: 6px 2px; cursor: pointer; }
  .row:hover, .selected { background: var(--vscode-list-hoverBackground); }
  .mark { width: 8px; height: 8px; border-radius: 99px; background: var(--vscode-descriptionForeground); display: inline-block; }
  .mark.written { background: var(--vscode-editorInfo-foreground, #3794ff); }
  .mark.verified { background: var(--vscode-testing-iconPassed, #3d7eff); }
  .mark.active, .mark.repairing { background: var(--vscode-focusBorder); }
  .mark.blocked { background: var(--vscode-editorError-foreground); }
  .card { border: 1px solid var(--vscode-widget-border); border-radius: 6px; padding: 10px; margin-top: 8px; }
  textarea { width: 100%; box-sizing: border-box; margin-top: 6px; padding: 6px; background: var(--vscode-input-background); border: 1px solid var(--vscode-widget-border); border-radius: 4px; }
  .primary { width: 100%; background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: 0; border-radius: 4px; padding: 6px 10px; cursor: pointer; }
</style>
</head>
<body>${body}</body>
</html>`
}

function escapeHtml(value) {
  return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

module.exports = { emptyView, applyGenerationEvent, renderGeneration }
