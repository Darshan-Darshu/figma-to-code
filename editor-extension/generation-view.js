function emptyView() {
  return { mode: 'idle', label: 'Idle', feed: [], trace: [], tasks: [] }
}

function applyGenerationEvent(state, event) {
  const next = { ...state, feed: state.feed.map((item) => ({ ...item })), trace: (state.trace || []).map((item) => ({ ...item })), tasks: (state.tasks || []).map((task) => ({ ...task })) }
  if (!event || typeof event !== 'object') return next
  if (event.kind === 'tasks' && Array.isArray(event.tasks)) {
    next.artifactId = event.artifactId || ''
    next.generationPolicy = event.generationPolicy === 'sequential-final' ? event.generationPolicy : undefined
    next.tasks = event.tasks.map((task) => ({ id: task.id, title: task.title, stage: 'pending', behaviorId: task.behaviorId || '', role: task.role === 'goal' ? 'goal' : 'file' }))
    return next
  }
  if (event.artifactId && next.artifactId && event.artifactId !== next.artifactId) return next
  if (event.kind === 'task') {
    const task = next.tasks.find((item) => item.id === event.id)
    if (task) {
      if (['pending', 'understanding', 'implementing', 'validating', 'repairing', 'completed', 'blocked'].includes(event.stage)) task.stage = event.stage
      if (typeof event.line === 'string') task.detail = event.line
      else if (event.stage === 'completed') task.detail = ''
    }
    return next
  }
  if (event.kind === 'validation' && event.validation && next.generationPolicy === 'sequential-final' && next.tasks.some((task) => task.role !== 'goal') && next.tasks.filter((task) => task.role !== 'goal').every((task) => task.stage === 'completed')) {
    next.validation = {
      attempt: Number(event.validation.attempt) || 1,
      status: ['running', 'passed', 'blocked'].includes(event.validation.status) ? event.validation.status : 'running',
        status: ['running', 'passed', 'blocked', 'stopped'].includes(event.validation.status) ? event.validation.status : 'running',
      checks: Array.isArray(event.validation.checks) ? event.validation.checks.slice(0, 24).flatMap((check) => {
        if (!check || typeof check !== 'object') return []
        return [{
          name: String(check.name || '').slice(0, 120),
          status: ['pending', 'running', 'passed', 'failed', 'skipped'].includes(check.status) ? check.status : 'pending',
          detail: String(check.detail || '').slice(-2400)
        }]
      }) : [],
      review: {
        status: ['pending', 'running', 'passed', 'failed', 'skipped'].includes(event.validation.review?.status) ? event.validation.review.status : 'pending',
        detail: String(event.validation.review?.detail || '').slice(-2400)
      }
    }
    return next
  }
  if (event.kind === 'status') {
    const incomplete = event.mode === 'verified' && next.tasks.some((task) => task.stage !== 'completed')
    next.mode = incomplete ? 'blocked' : event.mode || next.mode
    next.label = incomplete ? 'Required tasks are unfinished' : event.label || next.label
    next.budgetExhausted = event.budgetExhausted === true
    next.restartRequired = event.restartRequired === true
    next.pendingOperation = next.mode === 'running' && event.operation ? { taskId: event.taskId, operation: event.operation, id: event.id, elapsedMs: event.elapsedMs, limitMs: event.limitMs } : null
    return next
  }
  if (event.kind === 'trace') {
    next.trace.push({ tone: event.tone || 'note', id: event.id || '', line: event.line || '' })
    return next
  }
  if (event.kind === 'feed') {
    const item = {
      tone: event.tone || 'note',
      line: event.line || '',
      path: event.path || '',
      added: Number(event.added) || 0,
      removed: Number(event.removed) || 0,
      taskId: event.taskId || ''
    }
    if (item.tone === 'thinking') next.feed = next.feed.filter((entry) => entry.tone !== 'thinking')
    next.feed.push(item)
  }
  return next
}

function renderGeneration(state) {
  const globalFeed = state.feed.filter((item) => (!item.taskId || !(state.tasks || []).some((task) => task.id === item.taskId)) && !(state.validation && ['command', 'measure'].includes(item.tone)))
  const technicalDetails = state.trace?.length ? `<details class="technical-details" data-technical-details${state.technicalDetailsOpen ? ' open' : ''}><summary aria-label="View tool call details"><span>View tool call details</span><span class="meta">${state.trace.length}</span></summary><div class="technical-content">${feedOf(state.trace)}</div></details>` : ''
  return layout(`
    <header class="header">
      <div class="title-row">
        <h1>${state.sourceKind === 'api' ? 'Generate API' : 'Generate'}</h1>
        <span class="grow"></span>
        <span class="meta">${escapeHtml(state.label || 'Idle')}</span>
      </div>
    </header>
    <div class="body" data-identity="${escapeHtml(state.identity || state.artifactId || '')}">${tasksOf(state)}${state.validation ? validationOf(state.validation) : ''}${globalFeed.length || !state.tasks?.length ? feedOf(globalFeed) : ''}</div>
    <footer class="footer">${technicalDetails}${footer(state)}</footer>
    ${clientScript(state.runId)}
  `)
}

const STAGES = { pending: 'Pending', understanding: 'Understanding', implementing: 'Implementing', validating: 'Validating', repairing: 'Repairing', completed: 'Completed', blocked: 'Blocked' }

function tasksOf(state) {
  if (!state.tasks?.length) return ''
  const tasks = state.tasks
  const files = tasks.filter((task) => task.role !== 'goal')
  const counted = files.length > 0 ? files : tasks
  const completed = counted.filter((task) => task.stage === 'completed').length
  if (tasks.some((task) => task.behaviorId)) {
    const order = []
    for (const task of tasks) if (task.behaviorId && !order.includes(task.behaviorId)) order.push(task.behaviorId)
    const groups = order.map((behaviorId) => {
      const members = tasks.filter((task) => task.behaviorId === behaviorId)
      const fileTasks = members.filter((task) => task.role !== 'goal')
      const goal = members.find((task) => task.role === 'goal')
      return `<section data-behavior="${escapeHtml(behaviorId)}"><h2>${escapeHtml(behaviorId)}</h2>${goal ? `<p class="meta">${state.generationPolicy ? 'Final Validation' : 'Goal'} <span class="task-stage">${escapeHtml(STAGES[goal.stage] || 'Pending')}</span></p><p class="task-detail">${escapeHtml(goal.title)}</p>` : ''}<ol class="tasks">${fileTasks.map((task, index) => taskItem(state, task, index)).join('')}</ol></section>`
    }).join('')
    return `<section aria-label="Implementation progress"><p class="meta progress" role="status">${completed} / ${counted.length} ${state.generationPolicy ? 'generated' : 'completed'}</p>${groups}</section>`
  }
  return `<section aria-label="Implementation progress"><p class="meta progress" role="status">${completed} / ${counted.length} completed</p><ol class="tasks">${tasks.map((task, index) => taskItem(state, task, index)).join('')}</ol></section>`
}

function taskItem(state, task, index) {
  const active = !['pending', 'completed'].includes(task.stage)
  const entries = state.feed.filter((item) => item.taskId === task.id && !(state.validation && item.tone === 'check'))
  const stage = state.generationPolicy && task.stage === 'completed' && task.role !== 'goal' ? 'Generated' : STAGES[task.stage] || 'Pending'
  return `<li><details class="task ${escapeHtml(task.stage)}" data-task="${escapeHtml(task.id)}" ${active ? 'open' : ''}><summary><span class="task-number">${index + 1}</span><span class="task-title">${escapeHtml(task.title)}</span><span class="task-stage">${stage}</span></summary><div class="task-content">${task.detail ? `<p class="task-detail">${escapeHtml(task.detail)}</p>` : ''}${entries.length ? feedOf(entries) : ''}</div></details></li>`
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

function validationOf(validation) {
  const checks = validation.checks.map((check) => `<li class="validation-check ${escapeHtml(check.status)}"><span>${escapeHtml(check.name)}</span><span class="task-stage">${validationStatus(check.status)}</span>${check.detail ? `<p class="check">${escapeHtml(check.detail)}</p>` : ''}</li>`).join('')
  const review = `<div class="validation-review"><span>Whole-application review</span><span class="task-stage">${validationStatus(validation.review.status)}</span>${validation.review.detail ? `<p class="check">${escapeHtml(validation.review.detail)}</p>` : ''}</div>`
  return `<section class="validation-panel" aria-label="Final application validation"><div class="validation-heading"><h2>Final validation</h2><span class="task-stage">Attempt ${validation.attempt}: ${validationStatus(validation.status)}</span></div>${checks ? `<ul class="validation-checks">${checks}</ul>` : '<p class="meta">Preparing checks.</p>'}${review}</section>`
}

function validationStatus(status) {
  return ({ pending: 'Pending', running: 'Running', passed: 'Passed', failed: 'Failed', skipped: 'Skipped', blocked: 'Blocked', stopped: 'Stopped' })[status] || 'Pending'
}

function footer(state) {
  if (state.mode === 'running') return primary('Stop', 'stop')
  if (state.mode === 'blocked' || state.mode === 'stuck') return (state.budgetExhausted || state.restartRequired ? primary('Restart generation', 'restart') : primary('Retry', 'retry')) + '<button type="button" class="row" id="review-plan">Review Plan</button>'
  if (state.mode === 'verified') return state.sourceKind === 'api' ? primary('Open specification', 'open-spec') : primary('Open app', 'open-app')
  if (state.mode === 'stopped') return primary('Resume', 'continue')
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
    const saved = vscode.getState() || {}
    const identity = body?.dataset.identity || ''
    const current = saved.identity === identity ? saved : {}
    if (body) body.scrollTop = typeof current.scroll === 'number' ? current.scroll : body.scrollHeight
    body?.addEventListener('scroll', () => vscode.setState({ ...(vscode.getState() || {}), identity, scroll: body.scrollTop }))
    document.querySelectorAll('details[data-task]').forEach((element) => {
      if (typeof current.expanded?.[element.dataset.task] === 'boolean') element.open = current.expanded[element.dataset.task]
    })
    const technicalDetails = document.querySelector('details[data-technical-details]')
    if (technicalDetails && typeof current.technicalDetailsOpen === 'boolean') technicalDetails.open = current.technicalDetailsOpen
    document.addEventListener('toggle', (event) => {
      const element = event.target
      if (element.matches?.('details[data-technical-details]')) {
        const stored = vscode.getState() || {}
        vscode.setState({ ...stored, identity, technicalDetailsOpen: element.open })
        return
      }
      if (!element.matches?.('details[data-task]')) return
      const stored = vscode.getState() || {}
      vscode.setState({ ...stored, identity, expanded: { ...(stored.identity === identity ? stored.expanded : {}), [element.dataset.task]: element.open } })
    }, true)
    document.getElementById('primary')?.addEventListener('click', () => {
      const action = document.getElementById('primary').dataset.action
      send(action)
    })
    document.querySelectorAll('[data-file]').forEach((button) => button.addEventListener('click', () => send('open-file', { file: button.dataset.file })))
    document.getElementById('restart')?.addEventListener('click', () => send('restart'))
    document.getElementById('review-plan')?.addEventListener('click', () => send('review-plan'))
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
  * { box-sizing: border-box; }
  .progress { margin: 8px 0; }
  .task { border-bottom: 1px solid var(--vscode-widget-border); padding: 10px 0; }
  .task > summary { display: grid; grid-template-columns: 20px minmax(0, 1fr); align-items: start; gap: 2px 6px; cursor: pointer; list-style: none; }
  .task > summary::-webkit-details-marker { display: none; }
  .task > summary:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 3px; }
  .task-number { grid-row: span 2; font-size: 11px; color: var(--vscode-descriptionForeground); }
  .task-title { min-width: 0; overflow-wrap: anywhere; font-size: 12px; font-weight: 600; }
  .task-stage { grid-column: 2; font-size: 11px; color: var(--vscode-descriptionForeground); }
  .task.completed .task-stage { color: var(--vscode-testing-iconPassed); }
  .task.blocked .task-stage, .task-detail { color: var(--vscode-editorError-foreground); }
  .task-content { margin: 8px 0 0 26px; font-size: 11px; overflow-wrap: anywhere; }
  .technical-details { margin-bottom: 8px; }
  .technical-details > summary { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 8px; border: 1px solid var(--vscode-widget-border); border-radius: 4px; background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); cursor: pointer; font-size: 11px; }
  .technical-details > summary:hover { background: var(--vscode-button-secondaryHoverBackground); }
  .technical-content { max-height: 36vh; overflow: auto; margin: 6px 0 0; padding: 4px 8px; border: 1px solid var(--vscode-widget-border); overflow-wrap: anywhere; }
  .validation-panel { border-top: 1px solid var(--vscode-widget-border); margin: 12px 0; padding-top: 10px; }
  .validation-heading, .validation-check > span:first-child, .validation-review > span:first-child { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
  .validation-checks { list-style: none; margin: 8px 0; padding: 0; }
  .validation-check, .validation-review { border-bottom: 1px solid var(--vscode-widget-border); padding: 7px 0; font-size: 11px; overflow-wrap: anywhere; }
  .validation-check.passed > span:nth-child(2), .validation-review > span:nth-child(2) { color: var(--vscode-testing-iconPassed); }
  .validation-check.failed > span:nth-child(2) { color: var(--vscode-editorError-foreground); }
  .validation-check .check, .validation-review .check { margin: 5px 0 0; white-space: pre-wrap; }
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
