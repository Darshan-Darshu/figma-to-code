const assert = require('node:assert/strict')
const test = require('node:test')
const { prepareCapture } = require('./browser')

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