const assert = require('node:assert/strict')
const { afterEach, describe, test } = require('node:test')
const { act, beginLiveView, closeBrowser, collectRuntimeErrors, prepareCapture, reset, setPageFactory, visible } = require('./browser')
const { createBrowserView } = require('./browser-view')
const { EventEmitter } = require('node:events')

function fakeVscode() {
  const vscode = {
    ViewColumn: { Beside: -2, One: 1 },
    created: 0,
    disposed: 0,
    panel: null,
    window: {
      createWebviewPanel(viewType, title, showOptions, options) {
        const webview = {
          html: '',
          messages: [],
          postMessage(message) { this.messages.push(message); return Promise.resolve() },
          onDidReceiveMessage() { return { dispose() {} } }
        }
        const panel = {
          viewType,
          title,
          showOptions,
          options,
          webview,
          reveals: [],
          reveal(column, preserveFocus) { this.reveals.push({ column, preserveFocus }) },
          dispose() { vscode.disposed += 1 },
          onDidDispose(handler) {
            panel.close = () => handler()
            return { dispose() {} }
          }
        }
        vscode.created += 1
        vscode.panel = panel
        return panel
      }
    }
  }
  return vscode
}

function pageWithoutLiveView() {
  return {
    context() { return { newCDPSession: async () => { throw new Error('cdp down') } } },
    on() {},
    url() { return 'http://127.0.0.1:5173/' },
    async goto() {},
    setDefaultTimeout() {}
  }
}

test('does not count hidden elements as visible', async () => {
  const page = { locator() { return { count: async () => 2, nth: (index) => ({ isVisible: async () => index === 1 }) } } }
  assert.equal(await visible(page, '[data-screen]'), true)
  page.locator = () => ({ count: async () => 1, nth: () => ({ isVisible: async () => false }) })
  assert.equal(await visible(page, '[data-screen]'), false)
})

test('records runtime failures without storing request query values', () => {
  const page = new EventEmitter()
  const errors = []
  collectRuntimeErrors(page, errors)
  page.emit('pageerror', new Error('broken state'))
  page.emit('console', { type: () => 'error', text: () => 'render failure' })
  page.emit('requestfailed', { method: () => 'GET', url: () => 'http://127.0.0.1:5173/api?token=secret' })
  assert.equal(errors.length, 3)
  assert.equal(JSON.stringify(errors).includes('secret'), false)
})

test('waits for capture resources before decoding images', async () => {
  const actions = []
  const page = {
    async evaluate() { actions.push('evaluate') },
    async waitForFunction(_predicate, _argument, options) {
      actions.push('wait')
      assert.equal(options.timeout, 15_000)
    }
  }
  await prepareCapture(page)
  assert.deepEqual(actions, ['evaluate', 'wait', 'evaluate'])
})

test('does not swallow capture readiness failures', async () => {
  const page = {
    async evaluate() {},
    async waitForFunction() { throw new Error('Image readiness timed out') }
  }
  await assert.rejects(prepareCapture(page), /Image readiness timed out/)
})

describe('live browser tab', { concurrency: false }, () => {
afterEach(() => { reset() })

test('browser session opens a tab and leaves it open after close', async () => {
  const vscode = fakeVscode()
  beginLiveView(vscode)
  assert.equal(vscode.created, 1)
  assert.equal(vscode.panel.title, 'Browser')
  assert.equal(vscode.panel.showOptions.preserveFocus, true)
  assert.equal(vscode.panel.options.retainContextWhenHidden, true)
  assert.ok(vscode.panel.webview.messages.some((message) => message.type === 'status' && message.text === 'Starting the app'))
  await closeBrowser()
  assert.equal(vscode.disposed, 0)
  assert.equal(vscode.created, 1)
  assert.equal(vscode.panel.webview.messages.at(-1).text, 'Browser session ended')
})

test('a closed browser tab stays closed until the next session action', () => {
  const vscode = fakeVscode()
  const view = createBrowserView(vscode)
  view.show('Starting the app')
  vscode.panel.close()
  assert.equal(view.frame('abc'), false)
  assert.equal(vscode.created, 1)
  view.show('Starting the app')
  assert.equal(vscode.created, 2)
})

test('screencast frames are acked and shown', async () => {
  const sends = []
  let onFrame
  const session = {
    on(event, handler) { if (event === 'Page.screencastFrame') onFrame = handler },
    send(method, params) { sends.push({ method, params }); return Promise.resolve() }
  }
  setPageFactory(async () => ({
    context() { return { newCDPSession: async () => session } },
    on() {},
    url() { return 'http://127.0.0.1:5173/' },
    async goto() {},
    setDefaultTimeout() {}
  }))
  const vscode = fakeVscode()
  const result = await act(vscode, process.cwd(), { action: 'open', url: 'http://127.0.0.1:5173/' })
  assert.equal(result.ok, true, result.text)
  assert.deepEqual(sends[0], { method: 'Page.startScreencast', params: { format: 'jpeg', quality: 50, maxWidth: 1200, everyNthFrame: 2 } })
  onFrame({ data: 'frame-bytes', sessionId: 4 })
  await Promise.resolve()
  assert.ok(vscode.panel.webview.messages.some((message) => message.type === 'frame' && message.data === 'frame-bytes'))
  assert.ok(sends.some((entry) => entry.method === 'Page.screencastFrameAck' && entry.params.sessionId === 4))
})

test('the next browser action reopens a tab the user closed', async () => {
  const session = {
    on() {},
    send() { return Promise.resolve() }
  }
  const fakePage = {
    context() { return { newCDPSession: async () => session } },
    on() {},
    url() { return 'http://127.0.0.1:5173/home' },
    async goto() {},
    setDefaultTimeout() {}
  }
  setPageFactory(async () => fakePage)
  const vscode = fakeVscode()
  const opened = await act(vscode, process.cwd(), { action: 'open', url: 'http://127.0.0.1:5173/' })
  assert.equal(opened.ok, true, opened.text)
  vscode.panel.close()
  const again = await act(vscode, process.cwd(), { action: 'url' })
  assert.equal(again.ok, true, again.text)
  assert.equal(vscode.created, 2)
})

test('browser actions succeed when the live view cannot start', async () => {
  setPageFactory(async () => pageWithoutLiveView())
  const vscode = fakeVscode()
  const result = await act(vscode, process.cwd(), { action: 'open', url: 'http://127.0.0.1:5173/' })
  assert.equal(result.ok, true, result.text)
  assert.equal(result.text, 'http://127.0.0.1:5173/')
  assert.ok(vscode.panel.webview.messages.some((message) => message.type === 'status' && message.text === 'Live view unavailable'))
})
})