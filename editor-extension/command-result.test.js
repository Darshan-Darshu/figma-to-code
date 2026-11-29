const assert = require('node:assert/strict')
const test = require('node:test')
const { commandResultText } = require('./browser')

test('reports the package.json npm error instead of the log path', () => {
  const log = [
    'npm warn cli npm v11.4.1 does not support Node.js v20.16.0.',
    'npm error code ENOENT',
    'npm error enoent Could not read package.json: Error: ENOENT: no such file or directory, open \'/Users/dhrva/Project/figma-ui-factory/test/package.json\'',
    'npm error enoent This is related to npm not being able to find a file.',
    'npm error enoent',
    'npm error A complete log of this run can be found in: /Users/dhrva/.npm/_logs/debug-0.log'
  ].join('\n')
  assert.match(commandResultText(1, log), /Could not read package.json/)
  assert.equal(commandResultText(0, log), 'The command passed.')
})
