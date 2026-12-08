const path = require('node:path')

function renderPlan(state) {
  const mode = viewMode(state)
  const status = state.status
  return layout(`
    <header class="header">
      <div class="title-row">
        <h1>Plan</h1>
        ${status?.approved ? '<span class="meta">Approved</span>' : ''}
        <span class="grow"></span>
        ${frameworkControl(status, state.hasFolder)}
      </div>
      ${inventory(state)}
      ${status?.stale ? '<p class="warn">Annotations changed. Replan keeps accepted decisions that still apply.</p>' : ''}
    </header>
    <div class="body">${body(state, mode)}</div>
    <footer class="footer">${footer(state, mode)}</footer>
    ${clientScript()}
  `)
}

function sameFolder(left, right) {
  if (!left || !right) return false
  return path.resolve(left) === path.resolve(right)
}

function viewMode(state) {
  if (!state.hasFolder) return 'empty'
  if (!state.status) return 'missing'
  if (state.running) return 'running'
  if (state.status.stale) return 'stale'
  if (state.error && !sameFolder(state.folder, state.status.approvedFolder)) return 'failed'
  if (state.status.sessionStatus === 'failed') return 'failed'
  if (state.status.approved && state.planned && sameFolder(state.folder, state.status.approvedFolder)) return 'approved'
  if (sameFolder(state.folder, state.status.activeFolder) && state.status.sessionStatus === 'awaiting_clarification' && state.status.questions.length > 0) return 'questions'
  if (sameFolder(state.folder, state.status.planningFolder) && state.planned && (state.status.sessionStatus === 'awaiting_approval' || state.status.sessionStatus === 'needs_revision')) return 'review'
  return 'briefing'
}

const FRAMEWORKS = [
  ['react', 'React'],
  ['next', 'Next.js'],
  ['vue', 'Vue'],
  ['angular', 'Angular']
]

function frameworkControl(status, hasFolder) {
  const current = status?.framework || ''
  const known = FRAMEWORKS.some(([value]) => value === current)
  const options = FRAMEWORKS.map(([value, label]) => `<option value="${value}" ${current === value ? 'selected' : ''}>${label}</option>`).join('')
  return `<label class="framework">Framework
    <select id="framework" ${hasFolder && status ? '' : 'disabled'}>
      <option value="" ${known ? '' : 'selected'}>Choose a framework</option>
      ${options}
    </select>
  </label>`
}

function inventory(state) {
  const status = state.status
  if (!status) return '<p class="meta">No project is open.</p>'
  const counts = status.inventory
  const line = `${counts.screens} screens · ${counts.apis} APIs · ${counts.rules} rules · ${counts.documents} documents`
  const rows = (state.context || []).map((item) => `<button type="button" class="row" data-file="${escapeHtml(item.file)}">${escapeHtml(item.label)}</button>`).join('')
  const warnings = (status.warnings || []).map((warning) => `<p class="warn">${escapeHtml(warning)}</p>`).join('')
  return `<button type="button" class="inventory" id="inventory">${escapeHtml(line)}</button>
    ${state.inventoryOpen ? `<div class="stack">${rows}</div>` : ''}
    ${warnings}`
}

function body(state, mode) {
  const notice = state.error && mode !== 'running' && mode !== 'missing' ? `<p class="err">${escapeHtml(state.error)}</p>` : ''
  if (mode === 'empty') return '<p>Select the project folder in the Figma app, then open the editor.</p>'
  if (mode === 'missing') return `<p>${escapeHtml(state.error || 'Open this project from the Figma app.')}</p>`
  if (mode === 'running' || mode === 'failed' || mode === 'questions') return notice + activity(state) + failure(state)
  if (mode === 'review' || mode === 'approved') return notice + activity(state) + planCard(state, mode) + review(state, mode)
  return notice + briefing(state)
}

function briefing(state) {
  const status = state.status
  const screens = status.screens.map((screen) => `<li>${escapeHtml(screen.name)} <span class="meta">${escapeHtml(screen.route || 'Route missing')}</span></li>`).join('')
  const operations = status.operations.map((operation) => `<li>${escapeHtml(operation.method)} ${escapeHtml(operation.path)}</li>`).join('')
  const rules = status.rules.map((rule) => `<li>${escapeHtml(rule.title)}</li>`).join('')
  const documents = status.requirementDocuments.map((document) => `<li>${escapeHtml(document.name)}</li>`).join('')
  const constraint = state.constraintOpen
    ? '<textarea id="constraint" rows="3" placeholder="Add a constraint"></textarea>'
    : ''
  return `<section><h2>Screens</h2><ul>${screens || '<li class="meta">No screens yet.</li>'}</ul></section>
    <section><h2>APIs</h2><ul>${operations || '<li class="meta">No API operations yet.</li>'}</ul></section>
    <section><h2>Rules</h2><ul>${rules || '<li class="meta">No rules yet.</li>'}</ul></section>
    <section><h2>Documents</h2><ul>${documents || '<li class="meta">No requirement documents yet.</li>'}</ul></section>
    ${constraint}`
}

function activityRows(state) {
  if (Array.isArray(state.activity) && state.activity.length > 0) return state.activity
  if (Array.isArray(state.stages) && state.stages.length > 0) return state.stages
  return state.status?.stages || []
}

function activity(state) {
  const rows = activityRows(state).filter((stage) => stage.state === 'done' || stage.state === 'active' || stage.state === 'failed')
  if (rows.length === 0) return ''
  return `<ol class="activity">${rows.map((stage) => {
    const mark = stage.state === 'done' ? '✓' : stage.state === 'failed' ? '!' : '●'
    const detail = stage.detail ? `<span class="meta">${escapeHtml(stage.detail)}</span>` : ''
    return `<li class="${escapeHtml(stage.state)}"><span class="mark">${mark}</span><span>${escapeHtml(stage.label)}</span>${detail}</li>`
  }).join('')}</ol>`
}

function failure(state) {
  const failed = activityRows(state).find((stage) => stage.state === 'failed')
  if (failed?.detail || state.status?.sessionStatus !== 'failed') return ''
  return `<p class="err">${escapeHtml(state.status.message)}</p>`
}

function showPlanCard(state, mode) {
  if (mode === 'approved') return true
  if (mode !== 'review' || !state.status) return false
  return state.status.sessionStatus === 'awaiting_approval' && state.status.ok
}

function planCard(state, mode) {
  if (!showPlanCard(state, mode)) return ''
  const title = state.planTitle || (state.folder ? path.basename(state.folder) : 'Plan')
  const summary = state.status.summary || 'The plan is ready to build.'
  return `<article class="plan-card">
    <p class="eyebrow">Created Plan</p>
    <h2 class="plan-title">${escapeHtml(title)}</h2>
    <p class="summary">${escapeHtml(summary)}</p>
    <div class="plan-actions">
      <button type="button" class="view-plan" data-action="view-plan">View Plan</button>
      <button type="button" class="primary build" data-action="build">Build</button>
    </div>
  </article>`
}

function questionCard(status, openId) {
  const open = focusedQuestion(status, openId)
  if (!open) return ''
  const answered = new Map(status.answers.map((answer) => [answer.questionId, answer.value]))
  return `<article class="card ask" data-id="${escapeHtml(open.id)}" data-mandatory="${open.mandatory ? 'true' : 'false'}">
    <h2>${escapeHtml(open.title)}</h2>
    <p>${escapeHtml(open.why)}</p>
    ${chips(open)}
    ${control(open, answered.get(open.id))}
  </article>`
}

function focusedQuestion(status, openId) {
  const answered = new Set(status.answers.map((answer) => answer.questionId))
  return status.questions.find((question) => question.id === openId)
    || status.questions.find((question) => question.mandatory && !answered.has(question.id))
    || status.questions.find((question) => !answered.has(question.id))
    || status.questions[0]
}

function chips(question) {
  const parts = String(question.description || '').split(' · ').map((part) => part.trim()).filter(Boolean)
  if (parts.length === 0) return ''
  return `<p class="chips">${parts.map((part) => `<span class="chip">${escapeHtml(part)}</span>`).join('')}</p>`
}

function control(question, value) {
  if (question.type === 'text') {
    return `<textarea class="answer" rows="3" placeholder="${escapeHtml(question.recommendation || '')}">${escapeHtml(value || '')}</textarea>`
  }
  if (question.type === 'multiple') {
    const picked = new Set(String(value || '').split(',').map((item) => item.trim()))
    const options = question.options.map((option) => `<label class="option"><input type="checkbox" value="${escapeHtml(option.id)}" ${picked.has(option.id) || picked.has(option.label) ? 'checked' : ''}> ${escapeHtml(option.label)}${option.recommended ? ' <span class="meta">Recommended</span>' : ''}</label>`).join('')
    return `<div class="options">${options}</div>`
  }
  if (question.type === 'yesno' || question.type === 'confirm') {
    const yes = question.type === 'confirm' ? 'Use this' : 'Yes'
    const no = question.type === 'confirm' ? 'Choose another' : 'No'
    return `<div class="yesno">
      <button type="button" class="choice" data-value="${escapeHtml(yes)}">${escapeHtml(yes)}</button>
      <button type="button" class="choice" data-value="${escapeHtml(no)}">${escapeHtml(no)}</button>
    </div>`
  }
  const options = question.options.map((option) => `<label class="option"><input type="radio" name="answer" value="${escapeHtml(option.id)}" ${value === option.label || value === option.id ? 'checked' : ''}> ${escapeHtml(option.label)}${option.recommended ? ' <span class="meta">Recommended</span>' : ''}</label>`).join('')
  return `<div class="options">${options}</div>`
}

function review(state, mode) {
  const status = state.status
  const summary = showPlanCard(state, mode) || !status.summary ? '' : `<p class="summary">${escapeHtml(status.summary)}</p>`
  const stat = status.sessionStatus === 'needs_revision' || !status.ok
    ? `<p class="err">${escapeHtml(status.validationMessage)}</p>`
    : `<p class="meta">${status.inventory.screens} screens · ${status.taskCount} tasks · ${status.assumptions.length} assumptions · ${status.ok ? 'Valid' : escapeHtml(status.validationMessage)}</p>`
  const decisions = status.decisions.map((decision) => `<div class="row"><span><strong>${escapeHtml(decision.status === 'accepted' ? 'Accepted' : 'Proposed')}</strong> ${escapeHtml(decision.choice)}</span>${decision.status === 'proposed' ? `<button type="button" class="quiet accept" data-topic="${escapeHtml(decision.topic)}" data-choice="${escapeHtml(decision.choice)}" data-sources="${escapeHtml(decision.sources.join(','))}">Accept</button>` : ''}</div>`).join('')
  const assumptions = status.assumptions.map((item) => `<li>${escapeHtml(item.text)}</li>`).join('')
  const notes = status.reviewNotes.map((note) => `<li>${escapeHtml(note)}</li>`).join('')
  return `${summary}${stat}
    ${decisions ? `<section><h2>Decisions</h2>${decisions}</section>` : ''}
    <details ${state.assumptionsOpen ? 'open' : ''}><summary>${status.assumptions.length} assumptions</summary><ul>${assumptions || '<li class="meta">No assumptions yet.</li>'}</ul></details>
    ${notes ? `<section><h2>Review notes</h2><ul>${notes}</ul></section>` : ''}
    ${documents(state)}
    ${state.codebaseSummary ? `<section><h2>Existing code</h2><p class="meta">${escapeHtml(state.codebaseSummary)}</p></section>` : ''}`
}

function documents(state) {
  const groups = [
    ['Blueprint', (file) => file === 'PROJECT_SPEC.md'],
    ['Specs', (file) => file.startsWith('specs/')],
    ['Architecture', (file) => file.startsWith('architecture/')],
    ['Planning', (file) => file.startsWith('planning/') && file.endsWith('.md')]
  ]
  const lists = groups.map(([label, match]) => {
    const files = (state.docFiles || []).filter(match)
    if (files.length === 0) return ''
    const buttons = files.map((file) => `<button type="button" class="row doc ${file === state.selected ? 'selected' : ''}" data-file="docs/${escapeHtml(file)}">${escapeHtml(file)}</button>`).join('')
    return `<section><h2>${label}</h2>${buttons}</section>`
  }).join('')
  const outline = (state.outline || []).map((heading) => `<button type="button" class="row heading level-${heading.level}" data-file="docs/${escapeHtml(state.selected)}" data-line="${heading.line}">${escapeHtml(heading.text)}</button>`).join('')
  return `${lists}${outline ? `<section><h2>On this page</h2>${outline}</section>` : ''}`
}

function footer(state, mode) {
  const status = state.status
  const blocking = blockingQuestion(status)
  if (mode === 'empty') return primary('Select project folder', 'select-folder')
  if (mode === 'missing') return ''
  if (mode === 'running') return state.checking ? '<p class="meta" id="checking">Checking the answer…</p>' : ''
  if (mode === 'stale') return primary('Replan', 'replan')
  if (mode === 'failed') return primary('Retry', 'retry')
  if (mode === 'questions') {
    const open = focusedQuestion(status, state.openQuestion)
    const later = open && !open.mandatory ? '<button type="button" class="quiet" id="not-decided">Not decided yet</button>' : ''
    const submit = open && (open.type === 'text' || open.type === 'multiple') ? primary('Continue', 'continue', Boolean(blocking && blocking.id !== open.id)) : ''
    return `${questionCard(status, state.openQuestion)}${later}${submit}`
  }
  if (mode === 'approved') return '<button type="button" class="quiet" id="undo">Undo plan</button>'
  if (mode === 'review') {
    const retry = status.sessionStatus === 'needs_revision' || !status.ok
    const again = retry ? primary('Retry', 'retry') : ''
    return `<button type="button" class="quiet" id="undo">Undo plan</button>${again}`
  }
  const disabled = !FRAMEWORKS.some(([value]) => value === status.framework)
  return `<button type="button" class="quiet" id="constraint-toggle">Add a constraint</button>${primary('Plan', 'plan', disabled)}`
}

function blockingQuestion(status) {
  if (!status) return null
  const answered = new Set(status.answers.map((answer) => answer.questionId))
  return status.questions.find((question) => question.mandatory && !answered.has(question.id)) || null
}

function primary(label, action, disabled = false) {
  return `<button type="button" class="primary" id="primary" data-action="${escapeHtml(action)}" ${disabled ? 'disabled' : ''}>${escapeHtml(label)}</button>`
}

function clientScript() {
  return `<script>
    const vscode = acquireVsCodeApi()
    const send = (command, extra = {}) => vscode.postMessage({ command, ...extra })
    const saved = vscode.getState() || {}
    const body = document.querySelector('.body')
    const remember = () => {
      const current = vscode.getState() || {}
      vscode.setState({ ...current, scroll: body ? body.scrollTop : 0 })
    }
    if (body && typeof saved.scroll === 'number') body.scrollTop = saved.scroll
    body?.addEventListener('scroll', remember)
    const card = document.querySelector('.card')
    const field = card?.querySelector('textarea.answer')
    if (field && saved.draftQuestion === card.dataset.id && saved.draft && !field.value) field.value = saved.draft
    field?.addEventListener('input', () => vscode.setState({ ...(vscode.getState() || {}), draft: field.value, draftQuestion: card.dataset.id }))
    document.getElementById('inventory')?.addEventListener('click', () => send('toggle-inventory'))
    document.getElementById('framework')?.addEventListener('change', (event) => {
      if (event.target.value) send('update', { kind: 'framework', value: event.target.value })
    })
    document.getElementById('primary')?.addEventListener('click', () => {
      const action = document.getElementById('primary').dataset.action
      if (action === 'continue') send('continue', currentAnswer())
      else send(action)
    })
    document.getElementById('undo')?.addEventListener('click', () => send('undo-plan'))
    document.getElementById('constraint-toggle')?.addEventListener('click', () => send('toggle-constraint'))
    document.getElementById('not-decided')?.addEventListener('click', () => {
      if (card) send('answer', { question: card.dataset.id, notDecided: true })
    })
    document.querySelectorAll('[data-open]').forEach((button) => button.addEventListener('click', () => send('open-question', { question: button.dataset.open })))
    document.querySelectorAll('[data-file]').forEach((button) => button.addEventListener('click', () => send('open-doc', { file: button.dataset.file, line: Number(button.dataset.line || 0) })))
    document.querySelectorAll('.accept').forEach((button) => button.addEventListener('click', () => send('accept-decision', { topic: button.dataset.topic, value: button.dataset.choice, sources: button.dataset.sources })))
    document.querySelectorAll('[data-action]').forEach((button) => {
      if (button.id === 'primary') return
      button.addEventListener('click', () => send(button.dataset.action))
    })
    document.querySelectorAll('input[type=radio]').forEach((input) => input.addEventListener('change', () => {
      if (card) send('answer', { question: card.dataset.id, value: input.value })
    }))
    document.querySelectorAll('.choice').forEach((button) => button.addEventListener('click', () => {
      if (card) send('answer', { question: card.dataset.id, value: button.dataset.value })
    }))
    document.getElementById('constraint')?.addEventListener('change', (event) => send('constraint', { value: event.target.value }))
    function currentAnswer() {
      if (!card) return {}
      const field = card.querySelector('textarea.answer')
      const checks = [...card.querySelectorAll('input[type=checkbox]')]
      if (checks.length > 0) return { question: card.dataset.id, value: checks.filter((item) => item.checked).map((item) => item.value).join(',') }
      const selected = card.querySelector('input[type=radio]:checked')
      return { question: card.dataset.id, value: field ? field.value : (selected ? selected.value : '') }
    }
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
  button, input, select, textarea { font: inherit; color: inherit; }
  button:focus, input:focus, select:focus, textarea:focus { outline: 1px solid var(--vscode-focusBorder); }
  h1 { margin: 0; font-size: 13px; font-weight: 650; }
  h2 { margin: 12px 0 6px; font-size: 12px; font-weight: 650; color: var(--vscode-descriptionForeground); }
  p { margin: 0 0 8px; }
  ul, ol { margin: 0; padding-left: 18px; }
  .header, .footer { padding: 10px 12px; }
  .footer { border-top: 1px solid var(--vscode-widget-border); display: flex; flex-direction: column; gap: 8px; }
  .body { flex: 1; overflow: auto; padding: 4px 12px 12px; }
  .title-row, .row, .yesno { display: flex; align-items: center; gap: 8px; }
  .grow { flex: 1; }
  .meta, .quiet-line { color: var(--vscode-descriptionForeground); font-size: 11px; }
  .warn { color: var(--vscode-editorWarning-foreground); font-size: 12px; }
  .err { color: var(--vscode-editorError-foreground); }
  .summary { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
  .framework { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; }
  .framework select, textarea, .option { background: var(--vscode-input-background); color: var(--vscode-input-foreground, var(--vscode-foreground)); border: 1px solid var(--vscode-widget-border); border-radius: 4px; }
  .framework select { border: 0; background: transparent; }
  textarea { width: 100%; box-sizing: border-box; padding: 6px; }
  .inventory, .row, .quiet { border: 0; background: transparent; text-align: left; padding: 4px 0; cursor: pointer; }
  .row { width: 100%; border-bottom: 1px solid var(--vscode-widget-border); padding: 6px 2px; }
  .row:hover, .inventory:hover { background: var(--vscode-list-hoverBackground); }
  .selected { background: var(--vscode-list-hoverBackground); }
  .card { border: 1px solid var(--vscode-widget-border); border-radius: 6px; padding: 10px; margin: 0; }
  .plan-card { border: 1px solid var(--vscode-widget-border); border-radius: 8px; padding: 12px; margin: 8px 0; }
  .eyebrow { margin: 0 0 4px; font-size: 11px; color: var(--vscode-descriptionForeground); }
  .plan-title { margin: 0 0 6px; font-size: 13px; font-weight: 650; color: var(--vscode-foreground); }
  .plan-actions { display: flex; justify-content: flex-end; align-items: center; gap: 8px; margin-top: 8px; }
  .view-plan { border: 0; background: transparent; cursor: pointer; padding: 6px 8px; }
  .option { display: flex; gap: 6px; align-items: flex-start; padding: 6px; margin-top: 6px; }
  .yesno { margin-top: 8px; }
  .choice, .primary { border: 1px solid var(--vscode-focusBorder); border-radius: 4px; padding: 6px 10px; cursor: pointer; }
  .primary { width: 100%; background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  .primary.build { width: auto; }
  .chips { display: flex; flex-wrap: wrap; gap: 4px; }
  .chip { font-size: 11px; color: var(--vscode-descriptionForeground); border: 1px solid var(--vscode-widget-border); border-radius: 999px; padding: 1px 6px; }
  .primary:disabled, .choice:disabled { opacity: 0.45; cursor: default; }
  .quiet { color: var(--vscode-foreground); width: auto; }
  .activity { list-style: none; padding: 0; margin: 0 0 12px; }
  .activity li { display: flex; gap: 8px; align-items: baseline; padding: 3px 0; }
  .activity .done { color: var(--vscode-descriptionForeground); }
  .activity .failed { color: var(--vscode-editorError-foreground); }
  .mark { width: 14px; }
  .level-2 { padding-left: 10px; }
  .level-3 { padding-left: 18px; }
</style>
</head>
<body>${body}</body>
</html>`
}

function escapeHtml(value) {
  return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

module.exports = { renderPlan }
