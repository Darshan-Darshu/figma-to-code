const assert = require('node:assert/strict')
const { describe, it } = require('node:test')
const { reviewAgentPath, reviewBrowser, reviewEdit, reviewGit, reviewShell } = require('./allow')

const config = {
  create: { command: 'npm', args: ['create', 'vite@latest', '.', '--', '--template', 'react-ts'] },
  install: { command: 'npm', args: ['install'] },
  verify: { command: 'npm', args: ['run', 'build'] },
  packages: []
}

describe('extension allowlist', () => {
  it('refuses paths and commands the extension must refuse', () => {
    const root = '/tmp/project'
    assert.match(reviewEdit(root, '../secrets', ['src/App.tsx']), /Rejected/)
    assert.match(reviewEdit(root, 'src/App.tsx', ['src/components/screens/LoginForm.tsx']), /Rejected/)
    assert.equal(reviewEdit(root, 'src/components/screens/LoginForm.tsx', ['src/components/screens/LoginForm.tsx']), null)
    assert.equal(reviewShell('model', 'npm', ['run', 'build'], config), null)
    assert.equal(reviewShell('model', 'npm', ['test'], config), null)
    assert.equal(reviewShell('model', 'npm', ['install', 'react-router-dom'], config), null)
    assert.equal(reviewShell('model', 'npm', ['install'], config), 'Only the project check command can run.')
    assert.equal(reviewAgentPath(root, 'src/App.tsx'), null)
    assert.match(reviewAgentPath(root, '../secrets'), /Rejected/)
    assert.match(reviewAgentPath(root, 'node_modules/react/index.js'), /Rejected/)
    assert.equal(reviewShell('session', 'npm', ['install', 'react-router-dom'], config), null)
    assert.equal(reviewShell('session', 'npm', ['install', '../secret'], config), 'Rejected command.')
    assert.equal(reviewShell('session', 'rm', ['-rf', '.'], config), 'Rejected command.')
    assert.equal(reviewShell('session', 'npm', ['run', 'dev', '--', '--host', '127.0.0.1', '--port', '5173', '--strictPort'], config), null)
    assert.match(reviewGit(root, ['../secrets']), /Rejected/)
    assert.match(reviewBrowser({ action: 'screenshot', path: 'src/a.png' }), /Rejected/)
    assert.equal(reviewBrowser({ action: 'open', url: 'http://example.com' }), 'Rejected url.')
  })
})
