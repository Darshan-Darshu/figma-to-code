const { FILTERS } = require('./jira-mock')
const { visibleBugs } = require('./bug-model')

function renderBugs(state) {
  const view = visibleBugs(state)
  const link = escapeHtml(state.link || '')
  const error = view.error ? `<p class="flag">${escapeHtml(view.error)}</p>` : ''
  return layout(`
    <div class="body">
      <label class="search">Jira link
        <span class="search-row">
          <input id="bug-link" type="text" value="${link}" placeholder="https://example.atlassian.net/browse/EPIC-1" autocomplete="off">
          <button type="button" id="bug-load">Load</button>
        </span>
      </label>
      ${error}
      ${issues(view)}
    </div>
    ${clientScript()}
  `)
}

function issues(view) {
  if (view.kind === 'empty') return '<p class="hint">Enter a Jira link.</p>'
  if (view.kind === 'story') return detail(view.story)
  const filters = FILTERS.map((status) => `<button type="button" data-filter="${escapeHtml(status)}" aria-pressed="${view.filter === status ? 'true' : 'false'}">${escapeHtml(status)}</button>`).join('')
  const rows = view.stories.length === 0
    ? '<p class="hint">No stories in this status.</p>'
    : view.stories.map((story) => {
      const selected = view.selected.some((item) => item.key === story.key)
      const open = view.focused?.key === story.key
      return `<div class="issue-group${selected ? ' selected' : ''}">${issueRow(story, selected)}${open ? detail(story, true) : ''}</div>`
    }).join('')
  return `${epicBanner(view.epic, view.stories.length)}<div class="filters" role="toolbar" aria-label="Status">${filters}</div><div class="issues">${rows}</div>${planButton(view.selectedCount)}`
}

function epicBanner(epic, count) {
  return `<div class="epic">
    ${epicIcon()}
    <span class="epic-text"><span class="key">${escapeHtml(epic.key)}</span><span class="epic-name">${escapeHtml(epic.summary)}</span></span>
    <span class="count">${count}</span>
  </div>`
}

function issueRow(story, selected) {
  return `<button type="button" class="issue" data-select="${escapeHtml(story.key)}" aria-pressed="${selected ? 'true' : 'false'}">
    <span class="check" aria-hidden="true"></span>
    ${storyIcon()}
    <span class="issue-main">
      <span class="issue-top"><span class="key">${escapeHtml(story.key)}</span>${lozenge(story.status)}</span>
      <span class="summary">${escapeHtml(story.summary)}</span>
    </span>
  </button>`
}

function planButton(count) {
  if (!count) return ''
  const label = count === 1 ? 'Plan this story' : `Plan ${count} stories`
  return `<button type="button" id="bug-plan">${label}</button>`
}

function detail(story, compact) {
  const criteria = story.acceptanceCriteria.map((item) => `<li>${escapeHtml(item)}</li>`).join('')
  const heading = compact ? '' : `<div class="issue-kicker">${storyIcon()}<span class="key">${escapeHtml(story.key)}</span>${lozenge(story.status)}</div><h2>${escapeHtml(story.summary)}</h2>`
  return `<section class="issue-view${compact ? ' compact' : ''}">
    ${heading}
    <h3>Description</h3>
    <p>${escapeHtml(story.description)}</p>
    <h3>Acceptance criteria</h3>
    <ul>${criteria}</ul>
    ${compact ? '' : '<button type="button" id="bug-plan">Plan this story</button>'}
  </section>`
}

function lozenge(status) {
  return `<span class="lozenge ${statusClass(status)}">${escapeHtml(status)}</span>`
}

function statusClass(status) {
  if (status === 'In Development') return 'progress'
  if (status === 'In Testing') return 'testing'
  if (status === 'Done') return 'done'
  return 'todo'
}

function storyIcon() {
  return `<svg class="type" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><rect width="16" height="16" rx="3" fill="#36B37E"/><path fill="#fff" d="M3.5 4.2h9v1.3h-9zm0 3.1h9v1.3h-9zm0 3.1h5.5v1.3H3.5z"/></svg>`
}

function epicIcon() {
  return `<svg class="type" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><rect width="16" height="16" rx="3" fill="#6554C0"/><path fill="#fff" d="M9.2 1.6 4 8.2h3.1L6.2 14.4 12.4 7H9.1l.1-5.4z"/></svg>`
}

function clientScript() {
  return `<script>
    const vscode = acquireVsCodeApi()
    const send = (command, extra = {}) => vscode.postMessage({ command, ...extra })
    const link = () => document.getElementById('bug-link')?.value || ''
    document.getElementById('bug-link')?.addEventListener('change', (event) => send('load', { value: event.target.value }))
    document.getElementById('bug-load')?.addEventListener('click', () => send('load', { value: link() }))
    document.querySelectorAll('[data-filter]').forEach((button) => button.addEventListener('click', () => send('set-filter', { value: button.dataset.filter })))
    document.querySelectorAll('[data-select]').forEach((button) => button.addEventListener('click', () => send('select-story', { key: button.dataset.select })))
    document.getElementById('bug-plan')?.addEventListener('click', () => send('plan-story'))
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
  body { background: var(--vscode-sideBar-background, #1e1e1e); color: var(--vscode-foreground, #cccccc); font: 13px/1.4 var(--vscode-font-family, sans-serif); }
  button, input { font: inherit; color: inherit; }
  button:focus-visible, input:focus-visible { outline: 2px solid var(--vscode-focusBorder); outline-offset: 1px; }
  h2 { margin: 2px 0 8px; font-size: 16px; font-weight: 650; line-height: 1.3; color: var(--vscode-foreground, #cccccc); }
  h3 { margin: 12px 0 4px; font-size: 11px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: var(--vscode-descriptionForeground, #9d9d9d); }
  p { margin: 0; }
  ul { margin: 0; padding: 0; list-style: none; }
  li { position: relative; margin: 0 0 6px; padding-left: 18px; }
  li::before { content: ""; position: absolute; left: 0; top: 2px; width: 12px; height: 12px; border: 2px solid #36B37E; border-radius: 2px; box-sizing: border-box; }
  .body { box-sizing: border-box; height: 100%; overflow: auto; padding: 10px 12px 16px; }
  .hint { margin: 8px 0; color: var(--vscode-descriptionForeground, #9d9d9d); font-size: 12px; }
  .flag { margin: 8px 0; padding: 8px 10px; border-radius: 3px; background: color-mix(in srgb, var(--vscode-editorError-foreground, #f14c4c) 16%, transparent); color: var(--vscode-editorError-foreground, #f14c4c); }
  .search { display: flex; flex-direction: column; gap: 4px; font-size: 11px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: var(--vscode-descriptionForeground, #9d9d9d); }
  .search-row { display: flex; gap: 6px; }
  input { flex: 1; min-width: 0; box-sizing: border-box; padding: 6px 8px; background: var(--vscode-input-background, #313131); color: var(--vscode-input-foreground, var(--vscode-foreground, #cccccc)); border: 2px solid var(--vscode-input-border, transparent); border-radius: 3px; font-size: 13px; font-weight: 400; letter-spacing: 0; text-transform: none; }
  input:hover { background: var(--vscode-input-background); }
  #bug-load, #bug-plan { border: 0; border-radius: 3px; background: #0C66E4; color: #fff; font-weight: 650; cursor: pointer; }
  #bug-load { padding: 6px 10px; }
  #bug-load:hover, #bug-plan:hover { background: #0055CC; }
  #bug-plan { width: 100%; margin-top: 12px; padding: 8px 10px; }
  .epic { display: flex; align-items: center; gap: 8px; margin: 12px 0 8px; padding: 8px; border-radius: 3px; background: color-mix(in srgb, #6554C0 24%, transparent); box-shadow: inset 3px 0 0 #6554C0; }
  .epic-text { display: flex; flex-direction: column; min-width: 0; flex: 1; }
  .epic-name { font-weight: 650; }
  .count { min-width: 18px; padding: 0 6px; border-radius: 8px; background: color-mix(in srgb, var(--vscode-foreground, #cccccc) 12%, transparent); color: var(--vscode-descriptionForeground, #9d9d9d); font-size: 11px; font-weight: 700; text-align: center; }
  .filters { display: flex; flex-wrap: wrap; gap: 4px; margin: 0 0 4px; }
  .filters button { border: 0; border-radius: 3px; padding: 3px 6px; background: transparent; color: var(--vscode-descriptionForeground, #9d9d9d); font-size: 11px; font-weight: 700; cursor: pointer; }
  .filters button:hover { background: color-mix(in srgb, var(--vscode-foreground, #cccccc) 8%, transparent); }
  .filters button[aria-pressed="true"] { background: #0C66E4; color: #fff; }
  .issue-group { border-bottom: 1px solid var(--vscode-widget-border, #3c3c3c); }
  .issue-group.selected { background: color-mix(in srgb, #0C66E4 16%, transparent); box-shadow: inset 3px 0 0 #0C66E4; }
  .check { flex: 0 0 auto; width: 14px; height: 14px; margin-top: 1px; border: 2px solid #579DFF; border-radius: 2px; box-sizing: border-box; }
  .issue[aria-pressed="true"] .check { border-color: #0C66E4; background: #0C66E4; }
  .issue[aria-pressed="true"] .check::after { content: ""; display: block; width: 3px; height: 6px; margin: 1px 0 0 4px; border: solid #fff; border-width: 0 2px 2px 0; transform: rotate(45deg); }
  .issue { display: flex; align-items: flex-start; gap: 8px; width: 100%; margin: 0; padding: 8px 4px; border: 0; border-radius: 0; background: transparent; text-align: left; cursor: pointer; }
  .issue:hover { background: color-mix(in srgb, var(--vscode-foreground, #cccccc) 6%, transparent); }
  .issue-group.selected .issue:hover { background: transparent; }
  .issue-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
  .issue-top, .issue-kicker { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .key { color: #579DFF; font-size: 12px; font-weight: 650; }
  .summary { overflow-wrap: anywhere; }
  .type { flex: 0 0 auto; margin-top: 1px; }
  .lozenge { margin-left: auto; padding: 0 4px; border-radius: 3px; font-size: 10px; font-weight: 800; letter-spacing: 0.02em; line-height: 16px; text-transform: uppercase; white-space: nowrap; }
  .todo { background: #DFE1E6; color: #42526E; }
  .progress { background: #DEEBFF; color: #0052CC; }
  .testing { background: #FFF0B3; color: #7F5F01; }
  .done { background: #E3FCEF; color: #006644; }
  .issue-view { margin: 0 0 8px; padding: 10px; border: 1px solid var(--vscode-widget-border, #3c3c3c); border-radius: 3px; background: color-mix(in srgb, var(--vscode-foreground, #cccccc) 4%, transparent); }
  .issue-view.compact { margin: 0 8px 8px 28px; padding: 0 0 4px; border: 0; background: transparent; }
  .issue-view.compact h3:first-of-type { margin-top: 0; }
  .issue-kicker { margin-bottom: 6px; }
  .issue-kicker .lozenge { margin-left: 0; }
</style>
</head>
<body>${body}</body>
</html>`
}

function escapeHtml(value) {
  return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

module.exports = { renderBugs }
