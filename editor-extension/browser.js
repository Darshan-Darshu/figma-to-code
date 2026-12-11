const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')
const { inside, reviewBrowser } = require('./allow')
const { browserView } = require('./browser-view')
const { nodeBin } = require('./node-bin')

let browser
let page
let appTerminal
let runtimeErrors = []
let mirror
let editor
let pageFactory
let browserGeneration = 0
let mockRouter

function reset() {
  if (appTerminal) appTerminal.dispose()
  void closeBrowser()
  appTerminal = null
  runtimeErrors = []
  mirror = null
  editor = null
  pageFactory = null
}

function setPageFactory(factory) {
  pageFactory = factory
}

async function act(vscode, folder, input, signal) {
  const rejection = reviewBrowser(input)
  if (rejection) return { ok: false, text: rejection }
  const cleanup = input.action === 'stop'
  if (!cleanup && signal?.aborted) return { ok: false, text: 'Generation stopped.' }
  const abort = () => reset()
  if (!cleanup) signal?.addEventListener('abort', abort, { once: true })
  try {
    return await perform(vscode, folder, input)
  } catch (error) {
    return { ok: false, text: error instanceof Error ? error.message.split('\n')[0] : 'The browser action failed.' }
  } finally { signal?.removeEventListener('abort', abort) }
}

async function perform(vscode, folder, input) {
  if (input.action === 'start') {
    const generation = browserGeneration
    beginLiveView(vscode)
    const open = await portOpen(5173)
    if (generation !== browserGeneration) return { ok: false, text: 'Generation stopped.' }
    if (open) return appTerminal && path.resolve(appTerminal.creationOptions.cwd) === path.resolve(folder) ? { ok: true, text: 'The dev server is running.' } : { ok: false, text: 'Port 5173 is occupied by an unverified server. Stop it before verification.' }
    const started = await startApp(vscode, folder, input.framework || 'react')
    return started ? { ok: true, text: 'The dev server is running.' } : { ok: false, text: 'The dev server did not start.' }
  }
  if (input.action === 'stop') {
    await closeBrowser()
    if (appTerminal) {
      appTerminal.dispose()
      appTerminal = null
    }
    return { ok: true, text: 'stopped' }
  }
  if (input.action === 'preview') return openEditorPreview(vscode, folder, input.url)
  if (input.action === 'reset') { await closeBrowser(); runtimeErrors = []; return { ok: true, text: 'reset' } }
  if (input.action === 'errors') return { ok: true, text: JSON.stringify(runtimeErrors) }
  const ready = await ensurePage(vscode)
  if (!ready.ok) return ready
  if (input.action === 'open') {
    if (input.responses) {
      const responses = JSON.parse(input.responses)
      if (responses.some((response) => !response.available)) return { ok: false, text: 'Infrastructure verification failed: an approved API response example is required for browser verification.' }
      if (mockRouter) await page.unroute('**/*', mockRouter)
      mockRouter = async (route) => {
        const request = route.request()
        const url = new URL(request.url())
        const response = responses.find((item) => item.method === request.method() && matchRequestPath(item.path, url.pathname))
        if (!response) {
          if (['fetch', 'xhr'].includes(request.resourceType()) || !['GET', 'HEAD'].includes(request.method()) || (request.resourceType() === 'document' && url.origin !== 'http://127.0.0.1:5173')) return route.abort('blockedbyclient')
          return route.continue()
        }
        return route.fulfill({ status: response.status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: response.body === undefined ? '' : JSON.stringify(response.body) })
      }
      await page.route('**/*', mockRouter)
    }
    const width = Number(input.width)
    const height = Number(input.height)
    if (width > 0 && height > 0) await page.setViewportSize({ width: Math.round(width), height: Math.round(height) })
    await page.goto(input.url, { waitUntil: 'domcontentloaded' })
    return { ok: true, text: page.url() }
  }
  if (input.action === 'fill') {
    await page.fill(input.selector, input.value || '')
    return { ok: true, text: 'filled' }
  }
  if (input.action === 'check') {
    await page.locator(input.selector).setChecked(input.value === 'true')
    return { ok: true, text: 'checked' }
  }
  if (input.action === 'checked') return { ok: true, text: String(await page.locator(input.selector).isChecked()) }
  if (input.action === 'value') return { ok: true, text: await page.locator(input.selector).inputValue() }
  if (input.action === 'click') {
    const before = page.url()
    if (input.requestMethod) {
      const fields = JSON.parse(input.requestFields || '[]')
      let requestPath = input.requestPath
      for (const field of fields) if (field.path.startsWith('path.')) requestPath = requestPath.replace(`{${field.path.slice(5)}}`, encodeURIComponent(field.value))
      const [request] = await Promise.all([
        page.waitForRequest((request) => request.method() === input.requestMethod && matchRequestPath(requestPath, new URL(request.url()).pathname), { timeout: 10_000 }),
        page.click(input.selector)
      ])
      const issue = requestFieldIssue(request, fields)
      if (issue) return { ok: false, text: issue }
    } else await page.click(input.selector)
    await page.waitForURL((url) => url.href !== before, { timeout: 3000 }).catch(() => undefined)
    return { ok: true, text: page.url() }
  }
  if (input.action === 'url') return { ok: true, text: page.url() }
  if (input.action === 'text') return { ok: true, text: await page.locator('body').innerText() }
  if (input.action === 'visible') {
    return { ok: true, text: await visible(page, input.selector) ? 'true' : 'false' }
  }
  if (input.action === 'screenshot') {
    if (!inside(folder, input.path)) return { ok: false, text: `Rejected ${input.path}.` }
    const file = path.resolve(folder, input.path)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    await page.screenshot({ path: file })
    return { ok: true, text: input.path }
  }
  if (input.action === 'measure') return measurePage(input)
  return { ok: false, text: 'Rejected browser action.' }
}

function requestFieldIssue(request, fields) {
  const url = new URL(request.url())
  let body
  try { body = request.postDataJSON() } catch { body = null }
  for (const field of fields) {
    const [location, ...parts] = field.path.split('.')
    if (location === 'path') continue
    const actual = location === 'query' ? url.searchParams.get(parts.join('.'))
      : location === 'body' ? parts.reduce((value, part) => value && typeof value === 'object' && Object.hasOwn(value, part) ? value[part] : undefined, body) : undefined
    if (location !== 'body' && location !== 'query') return `Request mapping ${field.path} cannot be verified automatically.`
    if (String(actual) !== String(field.value)) return `The API request did not contain the expected value for ${field.path}.`
  }
  return null
}

function matchRequestPath(template, pathname) {
  const expected = template.split('/')
  const actual = pathname.split('/')
  return expected.length === actual.length && expected.every((part, index) => /^\{[^{}]+\}$/.test(part) ? actual[index].length > 0 : part === actual[index])
}

async function measurePage(input) {
  const width = Number(input.width)
  const height = Number(input.height)
  if (width > 0 && height > 0) await page.setViewportSize({ width: Math.round(width), height: Math.round(height) })
  await prepareCapture(page)
  const text = await page.evaluate(() => JSON.stringify([...document.querySelectorAll('[data-node]')].map((element) => {
    const rect = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    return {
      nodeId: element.getAttribute('data-node'),
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      fontSize: style.fontSize,
      color: style.color,
      backgroundColor: style.backgroundColor,
      text: element.children.length === 0 ? element.textContent : undefined,
      fontFamily: style.fontFamily,
      fontWeight: style.fontWeight,
      paddingTop: style.paddingTop,
      paddingRight: style.paddingRight,
      paddingBottom: style.paddingBottom,
      paddingLeft: style.paddingLeft,
      gap: style.gap
    }
  })))
  return { ok: true, text, code: 'ok' }
}

async function prepareCapture(activePage) {
  await activePage.evaluate(() => {
    if (document.querySelector('[data-generation-measure]')) return
    const style = document.createElement('style')
    style.setAttribute('data-generation-measure', 'true')
    style.textContent = '*,*::before,*::after{animation:none !important;transition:none !important;caret-color:transparent !important}'
    document.head.appendChild(style)
  })
  await activePage.waitForFunction(() => (!document.fonts || document.fonts.status === 'loaded') && [...document.images].every((image) => image.complete), null, { timeout: 15_000 })
  await activePage.evaluate(async () => {
    for (const image of document.images) {
      if (image.naturalWidth === 0) throw new Error(`An image failed to load at node ${image.getAttribute('data-node') || 'unknown'}.`)
      await image.decode()
    }
  })
}

async function runTerminal(vscode, cwd, name, command, args, logsDir, signal) {
  if (signal?.aborted) return Promise.resolve({ code: 1, text: 'Generation stopped.' })
  const stamp = `${Date.now()}-${Math.random().toString(16).slice(2)}`
  const dir = logsDir || path.join(cwd, '.generation')
  fs.mkdirSync(dir, { recursive: true })
  const codeFile = path.join(dir, `exit-${stamp}`)
  const logFile = path.join(dir, `log-${stamp}`)
  const script = withNode(`set -o pipefail; ${quote(command)} ${args.map(quote).join(' ')} 2>&1 | tee ${quote(logFile)}; echo \${PIPESTATUS[0]} > ${quote(codeFile)}`)
  const term = vscode.window.createTerminal({ name, cwd, shellPath: '/bin/bash', shellArgs: ['-lc', script] })
  let closed
  const quiesced = new Promise((resolve) => { closed = resolve })
  const listener = vscode.window.onDidCloseTerminal?.((terminal) => { if (terminal === term) closed() })
  term.show(true)
  try {
    const result = await waitCode(codeFile, logFile, term, signal)
    if (listener && (signal?.aborted || /timed out/.test(result.text))) await quiesced
    return result
  } finally { listener?.dispose() }
}

function appCommand(framework) {
  if (framework === 'next') return 'npm run dev -- --hostname 127.0.0.1 --port 5173'
  if (framework === 'angular') return 'npm run start -- --host 127.0.0.1 --port 5173'
  if (framework === 'react' || framework === 'vue') return 'npm run dev -- --host 127.0.0.1 --port 5173 --strictPort'
  throw new Error('The approved framework has no registered dev-server command.')
}

function startApp(vscode, cwd, framework = 'react') {
  const command = appCommand(framework)
  appTerminal = vscode.window.createTerminal({
    name: 'App',
    cwd,
    shellPath: '/bin/bash',
    shellArgs: ['-lc', withNode(command)]
  })
  appTerminal.show(true)
  return waitForPort(5173, 60_000)
}

function loadPlaywright() {
  const bundled = path.resolve(__dirname, '../../vscode/node_modules/playwright')
  if (fs.existsSync(path.join(bundled, 'package.json'))) return require(bundled)
  return require('playwright')
}

function beginLiveView(vscode) {
  if (vscode) editor = vscode
  try { browserView(vscode).show('Starting the app') } catch { /* validation continues without the tab */ }
}

function revealLive(vscode, activePage) {
  try {
    const view = browserView(vscode)
    if (view.isOpen()) return
    const current = typeof activePage?.url === 'function' ? activePage.url() : ''
    view.show(current && current !== 'about:blank' ? current : 'Starting the app')
  } catch { /* validation continues without the tab */ }
}

async function ensurePage(vscode) {
  let generation = browserGeneration
  if (vscode) editor = vscode
  if (page) {
    revealLive(vscode, page)
    return { ok: true, text: 'ready' }
  }
  if (pageFactory) return adoptPage(vscode, pageFactory)
  let chromium
  try {
    chromium = loadPlaywright().chromium
  } catch {
    return { ok: false, text: 'Playwright is not installed in the VS Code checkout.' }
  }
  const launches = [
    () => chromium.launch({ channel: 'chrome', headless: true }),
    () => chromium.launch({ headless: true })
  ]
  let last = 'Playwright could not start.'
  for (const launch of launches) {
    let launched
    try {
      launched = await launch()
      if (generation !== browserGeneration) { await launched.close(); return { ok: false, text: 'Generation stopped.' } }
      const created = await launched.newPage({ deviceScaleFactor: 1, reducedMotion: 'reduce', serviceWorkers: 'block' })
      if (generation !== browserGeneration) { await launched.close(); return { ok: false, text: 'Generation stopped.' } }
      browser = launched
      page = created
      collectRuntimeErrors(page, runtimeErrors)
      page.setDefaultTimeout(15000)
      await startMirror(vscode, page)
      if (generation !== browserGeneration) return { ok: false, text: 'Generation stopped.' }
      return { ok: true, text: 'ready' }
    } catch (error) {
      if (generation !== browserGeneration) { await launched?.close().catch(() => undefined); return { ok: false, text: 'Generation stopped.' } }
      last = error instanceof Error ? error.message.split('\n')[0] : last
      if (launched && browser !== launched) await launched.close().catch(() => undefined)
      await closeBrowser()
      generation = browserGeneration
    }
  }
  return { ok: false, text: last }
}

async function adoptPage(vscode, factory) {
  const generation = browserGeneration
  try {
    const created = await factory()
    if (generation !== browserGeneration) { await created.browser?.close(); return { ok: false, text: 'Generation stopped.' } }
    browser = created.browser || { async close() {} }
    page = created.page || created
    collectRuntimeErrors(page, runtimeErrors)
    if (page.setDefaultTimeout) page.setDefaultTimeout(15000)
    await startMirror(vscode, page)
    if (generation !== browserGeneration) return { ok: false, text: 'Generation stopped.' }
    return { ok: true, text: 'ready' }
  } catch (error) {
    if (generation !== browserGeneration) return { ok: false, text: 'Generation stopped.' }
    await closeBrowser()
    return { ok: false, text: error instanceof Error ? error.message.split('\n')[0] : 'Playwright could not start.' }
  }
}

async function startMirror(vscode, activePage) {
  const generation = browserGeneration
  let view
  let session
  try {
    view = browserView(vscode)
    const current = typeof activePage.url === 'function' ? activePage.url() : ''
    view.show(current && current !== 'about:blank' ? current : 'Starting the app')
    session = await activePage.context().newCDPSession(activePage)
    if (generation !== browserGeneration) { await session.detach?.(); return }
    mirror = session
    session.on('Page.screencastFrame', (frame) => {
      try { view.frame(frame.data) } catch { /* a dropped frame does not stop validation */ }
      Promise.resolve(session.send('Page.screencastFrameAck', { sessionId: frame.sessionId })).catch(() => undefined)
    })
    if (typeof activePage.on === 'function') {
      activePage.on('framenavigated', (frame) => {
        try {
          if (frame?.parentFrame?.()) return
          const url = typeof frame?.url === 'function' ? frame.url() : activePage.url()
          if (url) view.status(url)
        } catch { /* status is optional */ }
      })
    }
    await session.send('Page.startScreencast', { format: 'jpeg', quality: 50, maxWidth: 1200, everyNthFrame: 2 })
  } catch {
    mirror = null
    if (session?.detach) await session.detach().catch(() => undefined)
    try { view?.status('Live view unavailable') } catch { /* validation continues */ }
  }
}

async function closeBrowser() {
  browserGeneration += 1
  mockRouter = null
  const current = browser
  const session = mirror
  browser = null
  page = null
  mirror = null
  if (session?.detach) await session.detach().catch(() => undefined)
  else if (session?.send) await session.send('Page.stopScreencast').catch(() => undefined)
  if (current) await current.close().catch(() => undefined)
  if (!editor) return
  try { browserView(editor).status('Browser session ended') } catch { /* the tab is optional */ }
}

function waitCode(codeFile, logFile, terminal, signal) {
  const start = Date.now()
  return new Promise((resolve) => {
    let timer
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      resolve(result)
    }
    const abort = () => { terminal?.dispose(); finish({ code: 1, text: 'Generation stopped.' }) }
    signal?.addEventListener('abort', abort, { once: true })
    const tick = () => {
      if (signal?.aborted) return abort()
      if (!fs.existsSync(codeFile)) {
        if (Date.now() - start > 5 * 60 * 1000) { terminal?.dispose(); finish({ code: 1, text: 'The command timed out.' }) }
        else timer = setTimeout(tick, 200)
        return
      }
      const raw = fs.readFileSync(codeFile, 'utf8').trim()
      const code = raw === '' ? NaN : Number(raw)
      const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim() : ''
      finish({ code: Number.isFinite(code) ? code : 1, text: commandResultText(Number.isFinite(code) ? code : 1, log) })
    }
    tick()
  })
}

function withNode(script) {
  const bin = nodeBin()
  if (!bin) return script
  return `export PATH=${quote(bin)}:"$PATH"; ${script}`
}

function commandResultText(code, log) {
  if (code === 0) return 'The command passed.'
  const lines = String(log || '').split('\n').map((line) => line.trim()).filter(Boolean)
  const errors = lines.filter((line) => /error/i.test(line) && !/complete log of this run/i.test(line))
  const detailed = errors.filter((line) => line.replace(/^npm error(?: [a-z0-9]+)?/i, '').trim())
  const picked = (detailed.length > 0 ? detailed : errors).slice(0, 20)
  return picked.join('\n') || lines.at(-1) || 'The command failed.'
}

async function openEditorPreview(vscode, folder, url) {
  if (!(await portOpen(5173))) {
    const started = await startApp(vscode, folder)
    if (!started) return { ok: false, text: 'The dev server did not start.' }
  }
  const target = url || 'http://127.0.0.1:5173/'
  const opened = await showEditorBrowser(vscode, target)
  return opened ? { ok: true, text: `Opened ${target}` } : { ok: false, text: 'The editor browser is unavailable.' }
}

async function showEditorBrowser(vscode, url) {
  if (!vscode.commands?.executeCommand) return false
  const column = vscode.ViewColumn?.One ?? 1
  try {
    await vscode.commands.executeCommand('simpleBrowser.api.open', url, { viewColumn: column, preserveFocus: true })
    return true
  } catch {
    try {
      await vscode.commands.executeCommand('simpleBrowser.show', url)
      return true
    } catch {
      return false
    }
  }
}

function portOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' })
    const finish = (open) => {
      socket.removeAllListeners()
      socket.destroy()
      resolve(open)
    }
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

function waitForPort(port, timeout) {
  const start = Date.now()
  const generation = browserGeneration
  return new Promise((resolve) => {
    const tick = () => {
      portOpen(port).then((open) => {
        if (generation !== browserGeneration) resolve(false)
        else if (open) resolve(true)
        else if (Date.now() - start > timeout) resolve(false)
        else setTimeout(tick, 250)
      })
    }
    tick()
  })
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function quote(value) {
  return `'${String(value).replaceAll("'", `'\\''`)}'`
}

function gitCommit(folder, input) {
  const paths = String(input.paths || '').split('\n').filter(Boolean)
  const insideRepo = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: folder, encoding: 'utf8' })
  if (insideRepo.status !== 0) return { ok: false, text: 'No repository.' }
  const add = spawnSync('git', ['add', '--', ...paths], { cwd: folder, encoding: 'utf8' })
  if (add.status !== 0) return { ok: false, text: (add.stderr || 'git add failed.').trim() }
  const commit = spawnSync('git', ['commit', '-m', input.message || 'Generate', '--', ...paths], { cwd: folder, encoding: 'utf8' })
  if (commit.status !== 0) return { ok: false, text: (commit.stderr || commit.stdout || 'git commit failed.').trim() }
  return { ok: true, text: 'Committed.' }
}

async function visible(activePage, selector) {
  const elements = activePage.locator(selector)
  const count = await elements.count()
  for (let index = 0; index < count; index += 1) if (await elements.nth(index).isVisible()) return true
  return false
}

function collectRuntimeErrors(activePage, errors) {
  const record = (kind, message) => { if (errors.length < 30) errors.push({ kind, message: String(message).slice(0, 300) }) }
  activePage.on('pageerror', (error) => record('pageerror', error.message))
  activePage.on('console', (message) => { if (message.type() === 'error') record('console', message.text()) })
  activePage.on('requestfailed', (request) => record('requestfailed', `${request.method()} ${new URL(request.url()).pathname}`))
}

module.exports = { act, appCommand, beginLiveView, closeBrowser, collectRuntimeErrors, commandResultText, gitCommit, prepareCapture, requestFieldIssue, reset, runTerminal, setPageFactory, startApp, visible }
