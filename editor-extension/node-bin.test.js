const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { nodeBin } = require('./node-bin')

test('uses the nvm default major instead of an older node on the path', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nvm-'))
  for (const version of ['v20.16.0', 'v22.16.0', 'v24.22.3']) {
    fs.mkdirSync(path.join(root, 'versions', 'node', version, 'bin'), { recursive: true })
    fs.writeFileSync(path.join(root, 'versions', 'node', version, 'bin', 'node'), '')
  }
  fs.mkdirSync(path.join(root, 'alias'), { recursive: true })
  fs.writeFileSync(path.join(root, 'alias', 'default'), '22\n')
  assert.equal(nodeBin(root), path.join(root, 'versions', 'node', 'v22.16.0', 'bin'))
})
