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

test('keeps every TypeScript error from the build log', () => {
  const log = [
    'src/components/screens/Screen02Screen.tsx(6,47): error TS2345: Argument of type \'string\' is not assignable to parameter of type \'UseQueryOptions\'.',
    'src/components/screens/Screen02Screen.tsx(18,18): error TS2345: Argument of type \'unknown\' is not assignable to parameter of type \'SetStateAction<null>\'.',
    'npm error path /tmp/package.json'
  ].join('\n')
  const text = commandResultText(1, log)
  assert.match(text, /UseQueryOptions/)
  assert.match(text, /SetStateAction<null>/)
  assert.match(text, /package.json/)
})
