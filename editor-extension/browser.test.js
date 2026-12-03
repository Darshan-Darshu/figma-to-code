const assert = require('node:assert/strict')
const test = require('node:test')
const { collectRuntimeErrors, prepareCapture, visible } = require('./browser')
const { EventEmitter } = require('node:events')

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