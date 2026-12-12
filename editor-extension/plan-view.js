const path = require('node:path')

function renderPlan(state) {
  const mode = viewMode(state)
  const status = state.status
  const statusLabel = { running: 'Working', approved: 'Approved', questions: 'Needs input', review: status?.sessionStatus === 'needs_revision' ? 'Needs revision' : 'Ready', failed: 'Needs attention', stale: 'Out of date', briefing: 'Draft' }[mode]
  return layout(`
    <header class="header">
      <div class="title-row">
        <h1>${status?.sourceKind === 'api' ? 'API Plan' : 'Plan'}</h1>
        ${statusLabel ? `<span class="status-label">${escapeHtml(statusLabel)}</span>` : ''}
        <span class="grow"></span>
        ${frameworkControl(status, state.hasFolder && !state.running && status?.mode !== 'running' && !status?.generating)}
      </div>
      ${inventory(state)}
      ${mode === 'stale' ? '<p class="warn">The plan is out of date or incomplete. Replan starts fresh from the current sources.</p>' : ''}
    </header>
    <main class="body" data-folder="${escapeHtml(state.folder)}" data-identity="${escapeHtml(state.identity || '')}">${body(state, mode)}</main>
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
  if (state.status.target && !sameFolder(state.folder, state.status.target)) return 'briefing'
  if (state.status.mode) return state.status.mode
  if (state.error && !sameFolder(state.folder, state.status.approvedFolder)) return 'failed'
  if (state.status.sessionStatus === 'failed') return 'failed'
  if (sameFolder(state.folder, state.status.activeFolder) && state.status.sessionStatus === 'awaiting_clarification' && state.status.questions.length > 0) return 'questions'
  const revisionHere = state.planned && sameFolder(state.folder, state.status.planningFolder) && (state.status.sessionStatus === 'needs_revision' || state.status.ok === false)
  if (revisionHere) return 'review'
  if (state.planned && state.status.stale) return 'stale'
  if (state.status.approved && state.planned && sameFolder(state.folder, state.status.approvedFolder)) return 'approved'
  if (state.planned && sameFolder(state.folder, state.status.planningFolder) && state.status.sessionStatus === 'awaiting_approval') return 'review'
  if (state.planned) return 'stale'
  if (state.status.stale) return 'stale'
  return 'briefing'
}

const FRAMEWORKS = [
  ['react', 'React'],
  ['next', 'Next.js'],
  ['vue', 'Vue'],
  ['angular', 'Angular']
]

function frameworkControl(status, hasFolder) {
  if (status?.sourceKind === 'api') {
    const language = status.language || ''
    const languages = [['java', 'Java'], ['go', 'Go'], ['nodejs', 'Node.js'], ['python', 'Python']]
    const choices = (status.backendFrameworks || []).filter((item) => item.language === language)
    return `<label class="framework">Language<select id="backend-language" ${hasFolder ? '' : 'disabled'}><option value="">Choose language</option>${languages.map(([value, label]) => `<option value="${value}" ${language === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label><label class="framework">Framework<select id="framework" ${hasFolder && language ? '' : 'disabled'}><option value="">Choose framework</option>${choices.map((item) => `<option value="${escapeHtml(item.value)}" ${status.framework === item.value ? 'selected' : ''}>${escapeHtml(item.label)}</option>`).join('')}</select></label>`
  }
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
  const line = status.sourceKind === 'api' ? `${counts.apis} APIs · ${counts.documents} documents` : `${counts.screens} screens · ${counts.apis} APIs · ${counts.rules} rules · ${counts.documents} documents`
  const rows = [...(state.context || []), ...(status.sourceKind === 'api' ? status.contextDocuments || [] : [])].map((item) => `<button type="button" class="row" data-file="${escapeHtml(item.file)}">Open ${escapeHtml(item.label)}</button>`).join('')
  const warnings = (status.warnings || []).map((warning) => `<p class="warn">${escapeHtml(warning)}</p>`).join('')
  const groups = [
    ['Screens', status.screens.map((item) => `${item.name} · ${item.route || 'Route missing'}`)],
    ['APIs', status.operations.map((item) => `${item.method} ${item.path}`)],
    ['Rules', status.rules.map((item) => item.title)],
    ['Documents', status.requirementDocuments.map((item) => item.name)]
  ].filter(([, items]) => items.length).map(([label, items]) => `<div class="source-group"><h2>${label}</h2><ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul></div>`).join('')
  return `<details class="sources" data-persist="sources" ${state.inventoryOpen ? 'open' : ''}><summary><span>Sources</span><span class="meta">${escapeHtml(line)}</span></summary><div class="source-list">${groups}${rows}</div></details>
    ${status.sourceKind === 'api' && status.contextProgress ? `<p class="meta">Research ${Number(status.contextProgress.completed)}/${Number(status.contextProgress.total)} · Synthesis ${Number(status.contextProgress.synthesis)}/${Number(status.contextProgress.total)} · Review ${Number(status.contextProgress.review)}/${Number(status.contextProgress.total)}</p>` : ''}
    ${status.sourceKind === 'api' && status.planningBudget ? `<p class="meta">Pass ${Number(status.planningBudget.pass)} · ${Number(status.planningBudget.turns)}/25 turns · ${Math.ceil(Number(status.planningBudget.elapsedMs) / 1000)}/600s · ${Number(status.planningBudget.lifetimeTurns)} total turns</p>` : ''}${warnings}`
}

function body(state, mode) {
  const notice = state.error && mode !== 'running' && mode !== 'missing' && !(state.status?.sourceKind === 'api' && state.error === state.status.message) ? `<p class="err">${escapeHtml(state.error)}</p>` : ''
  if (mode === 'empty') return '<p>Select the project folder in the Figma app, then open the editor.</p>'
  if (mode === 'missing') return `<p>${escapeHtml(state.error || 'Open this project from the Figma app.')}</p>`
  if (mode === 'running' || mode === 'failed' || mode === 'questions') return notice + activity(state) + failure(state) + (mode === 'questions' ? clarification(state) : '')
  if (mode === 'review' || mode === 'approved' || (mode === 'stale' && state.planned)) return notice + activity(state) + planCard(state, mode) + review(state, mode)
  return notice + briefing(state)
}

function briefing(state) {
  const constraint = state.constraintOpen
    ? '<textarea id="constraint" rows="3" placeholder="Add a constraint"></textarea>'
    : ''
  return `<div class="preflight"><h2>Project blueprint</h2><p class="meta">Ready to plan</p></div>${constraint}`
}

function activityRows(state) {
  if (Array.isArray(state.activity) && state.activity.length > 0) return state.activity
  if (Array.isArray(state.stages) && state.stages.length > 0) return state.stages
  return state.status?.stages || []
}

function activity(state) {
  const rows = activityRows(state).filter((stage) => stage.state === 'done' || stage.state === 'active' || stage.state === 'failed')
  if (rows.length === 0) return ''
  const current = rows.find((stage) => stage.state === 'active') || rows.find((stage) => stage.state === 'failed')
  const live = current ? `${current.label} · ${current.state === 'failed' ? 'Needs attention' : 'Working'}` : state.running ? 'Working' : 'Activity'
  return `<section class="planning-activity" aria-label="Planning activity"><p class="activity-live" role="status">${escapeHtml(live)}</p>${rows.map((stage) => {
    const detail = stage.detail ? `<p class="phase-purpose">${escapeHtml(stage.detail)}</p>` : ''
    return `<details class="phase ${escapeHtml(stage.state)}" data-persist="stage:${escapeHtml(stage.id)}" ${stage.state !== 'done' ? 'open' : ''}>
      <summary><span class="activity-mark ${escapeHtml(stage.state)}" aria-hidden="true"></span><span class="phase-name">${escapeHtml(stage.label)}</span><span class="sr-only">${escapeHtml(stage.state === 'active' ? 'Working' : stage.state)}</span></summary>
      <div class="phase-content">${detail || `<p class="meta">${stage.state === 'done' ? 'Completed' : stage.state === 'failed' ? 'Needs attention' : 'In progress'}</p>`}</div>
    </details>`
  }).join('')}</section>`
}

function clarification(state) {
  const status = state.status
  const open = focusedQuestion(status, state.openQuestion)
  const unanswered = status.questions.filter((question) => !status.answers.some((answer) => answer.questionId === question.id))
  const navigation = status.questions.length > 1 ? `<nav class="question-nav" aria-label="Questions">${status.questions.map((question, index) => `<button type="button" class="question-index ${open?.id === question.id ? 'selected' : ''}" data-open="${escapeHtml(question.id)}" aria-label="Question ${index + 1}" aria-current="${open?.id === question.id ? 'step' : 'false'}">${index + 1}</button>`).join('')}</nav>` : ''
  const later = open && (status.sourceKind === 'api' || !open.mandatory) ? `<button type="button" class="quiet" id="not-decided">${status.sourceKind === 'api' ? 'Skip' : 'Not decided yet'}</button>` : ''
  const blocking = blockingQuestion(status)
  const submit = open && (open.type === 'text' || open.type === 'multiple') ? primary('Continue', 'continue', Boolean(blocking && blocking.id !== open.id)) : ''
  return `<section class="clarification"><div class="title-row"><h2>Needs your input</h2><span class="meta">${unanswered.length} remaining</span></div>${navigation}${questionCard(status, state.openQuestion)}<div class="question-actions">${later}${submit}</div></section>`
}

function failure(state) {
  const failed = activityRows(state).find((stage) => stage.state === 'failed')
  if (failed?.detail || state.status?.sessionStatus !== 'failed' && state.status?.mode !== 'failed') return ''
  return `<p class="err">${escapeHtml(state.status.message)}</p>`
}

function showPlanCard(state, mode) {
  if (!state.status) return false
  if (mode === 'stale') return Boolean(state.planned)
  if (mode === 'approved') return true
  if (mode !== 'review') return false
  if (!state.planned) return false
  const revisionHere = sameFolder(state.folder, state.status.planningFolder) && (state.status.sessionStatus === 'needs_revision' || state.status.ok === false)
  return !revisionHere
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
      ${mode !== 'stale' && state.status.canBuild !== false ? '<button type="button" class="primary build" data-action="build">Build</button>' : ''}
    </div>
  </article>`
}

function questionCard(status, openId) {
  const open = focusedQuestion(status, openId)
  if (!open) return ''
  const answered = new Map(status.answers.map((answer) => [answer.questionId, answer.value]))
  return `<article class="card ask" data-id="${escapeHtml(open.id)}" data-mandatory="${open.mandatory ? 'true' : 'false'}">
    <h2>${escapeHtml(open.title || open.prompt)}</h2>
    <p>${escapeHtml(open.why || open.source)}</p>
    <p class="meta">${status.sourceKind === 'api' ? 'Decision pending.' : open.mandatory ? 'Required before planning can continue.' : 'Optional clarification.'}</p>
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

function replanButton(state) {
  return `<button type="button" class="quiet" data-action="replan" ${state.status?.canReplan === false && !state.running || state.status?.generating ? 'disabled' : ''}>Replan</button>`
}

function footer(state, mode) {
  const status = state.status
  if (mode === 'empty') return primary('Select project folder', 'select-folder')
  if (mode === 'missing') return ''
  if (mode === 'running') return `${state.checking ? '<p class="meta" id="checking">Checking the answer…</p>' : ''}${replanButton(state)}`
  if (mode === 'stale') return primary('Replan', 'replan', status.canReplan === false)
  if (mode === 'failed') return `${replanButton(state)}${status.sourceKind === 'api' && status.canContinuePass ? primary('Continue', 'continue-pass') : primary('Retry', 'retry', status.canRetry === false)}`
  if (mode === 'questions') return `${replanButton(state)}<p class="meta">Planning is paused for your answer.</p>`
  if (mode === 'approved') return `<button type="button" class="quiet" id="undo" ${status.generating ? 'disabled' : ''}>Undo plan</button>${replanButton(state)}`
  if (mode === 'review') {
    const retry = status.sessionStatus === 'needs_revision' || status.ok === false
    const again = retry ? primary('Retry', 'retry') : ''
    return `<button type="button" class="quiet" id="undo">Undo plan</button>${replanButton(state)}${again}`
  }
  const disabled = status.canPlan === false || !(status.sourceKind === 'api' ? (status.backendFrameworks || []).some((item) => item.value === status.framework) : FRAMEWORKS.some(([value]) => value === status.framework))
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
    const body = document.querySelector('.body')
    const send = (command, extra = {}) => vscode.postMessage({ command, identity: body?.dataset.identity || '', ...extra })
    const folder = body?.dataset.folder || ''
    const stored = vscode.getState() || {}
    const saved = stored.folder === folder ? stored : {}
    document.querySelectorAll('details[data-persist]').forEach((element) => {
      if (typeof saved.expanded?.[element.dataset.persist] === 'boolean') element.open = saved.expanded[element.dataset.persist]
    })
    document.addEventListener('toggle', (event) => {
      const element = event.target
      if (!element.matches?.('details[data-persist]')) return
      const current = vscode.getState() || {}
      vscode.setState({ ...current, folder, expanded: { ...(current.folder === folder ? current.expanded : {}), [element.dataset.persist]: element.open } })
    }, true)
    const remember = () => {
      const current = vscode.getState() || {}
      vscode.setState({ ...current, folder, scroll: body ? body.scrollTop : 0 })
    }
    if (body && typeof saved.scroll === 'number') body.scrollTop = saved.scroll
    body?.addEventListener('scroll', remember)
    const card = document.querySelector('.card')
    const field = card?.querySelector('textarea.answer')
    if (field && saved.draftQuestion === card.dataset.id && saved.draft && !field.value) field.value = saved.draft
    field?.addEventListener('input', () => vscode.setState({ ...(vscode.getState() || {}), folder, draft: field.value, draftQuestion: card.dataset.id }))
    document.getElementById('framework')?.addEventListener('change', (event) => {
      if (event.target.value) send('update', { kind: 'framework', value: event.target.value })
    })
    document.getElementById('backend-language')?.addEventListener('change', (event) => {
      if (event.target.value) send('update', { kind: 'language', value: event.target.value })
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
  * { box-sizing: border-box; }
  .header { border-bottom: 1px solid var(--vscode-widget-border); }
  .body { min-height: 0; overflow-x: hidden; padding-top: 12px; }
  .title-row { flex-wrap: wrap; }
  .title-row > *, .phase-name { min-width: 0; }
  .framework { margin-left: auto; }
  .framework select { max-width: 120px; }
  .status-label { font-size: 11px; color: var(--vscode-descriptionForeground); }
  .sources { margin-top: 10px; }
  summary { cursor: pointer; }
  summary:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 3px; }
  .sources > summary { display: flex; flex-wrap: wrap; gap: 4px 10px; align-items: center; font-size: 12px; }
  .sources > summary::before { content: '›'; }
  .sources[open] > summary::before { content: '⌄'; }
  .sources > summary .meta { overflow-wrap: anywhere; }
  .source-list { max-height: 220px; overflow: auto; padding: 4px 0 8px 12px; }
  .source-group li { font-size: 11px; overflow-wrap: anywhere; padding: 2px 0; }
  .planning-activity { margin-bottom: 12px; }
  .activity-live { font-size: 11px; color: var(--vscode-descriptionForeground); margin-bottom: 14px; }
  .phase { position: relative; padding: 0 0 14px 18px; border-left: 1px solid var(--vscode-widget-border); margin-left: 5px; }
  .phase:last-child { border-left-color: transparent; }
  .phase > summary { display: flex; align-items: baseline; gap: 7px; list-style: none; position: relative; }
  .phase > summary::-webkit-details-marker { display: none; }
  .phase > summary > .activity-mark { position: absolute; left: -24px; top: 4px; background-color: var(--vscode-sideBar-background); }
  .phase-name { font-size: 12px; font-weight: 600; overflow-wrap: anywhere; }
  .phase > summary::after { content: '›'; margin-left: auto; color: var(--vscode-descriptionForeground); }
  .phase[open] > summary::after { content: '⌄'; }
  .phase-content { padding-top: 7px; }
  .phase-purpose { font-size: 11px; color: var(--vscode-descriptionForeground); overflow-wrap: anywhere; }
  .activity-mark { display: inline-block; flex: 0 0 12px; width: 12px; height: 12px; border: 1px solid currentColor; border-radius: 50%; color: var(--vscode-descriptionForeground); }
  .activity-mark.done::after { content: '✓'; display: block; font-size: 10px; line-height: 10px; text-align: center; color: var(--vscode-testing-iconPassed, var(--vscode-foreground)); }
  .activity-mark.failed { color: var(--vscode-editorError-foreground); }
  .activity-mark.failed::after { content: '!'; display: block; font-size: 10px; line-height: 10px; text-align: center; }
  .activity-mark.active { border-color: var(--vscode-widget-border); border-top-color: var(--vscode-progressBar-background); animation: planning-spin 1s linear infinite; }
  .clarification { padding-top: 8px; border-top: 1px solid var(--vscode-widget-border); }
  .clarification .title-row { justify-content: space-between; }
  .clarification .card { border: 0; padding: 0; }
  .clarification h2 { color: var(--vscode-foreground); }
  .question-nav { display: flex; gap: 4px; flex-wrap: wrap; margin: 8px 0; }
  .question-index { width: 26px; height: 26px; border: 1px solid var(--vscode-widget-border); background: transparent; border-radius: 3px; cursor: pointer; }
  .question-index.selected { border-color: var(--vscode-focusBorder); }
  .question-actions { display: flex; flex-wrap: wrap; gap: 8px; margin: 10px 0; }
  .question-actions .primary { width: auto; margin-left: auto; }
  .plan-title, .row, .summary, .card, .option, .warn, .err { overflow-wrap: anywhere; }
  .preflight { padding: 8px 0 16px; }
  .preflight h2 { color: var(--vscode-foreground); font-size: 13px; }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  @keyframes planning-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .activity-mark.active { animation: none; border-color: var(--vscode-progressBar-background); } }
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
