import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { missingPackages, reviewAgentPath, reviewBrowser, reviewEdit, reviewGit, reviewRead, reviewShell } from './allow.ts'
import { frameworkConfig, reactConfig } from './config.ts'
import { frameworkLaunch } from './adapter.ts'

const config = reactConfig(1, 'approved')

describe('generation allowlist', () => {
  it('authorizes only the selected native runner and launch commands', () => {
    for (const framework of ['react', 'vue', 'next', 'angular']) {
      const config = frameworkConfig(framework, 1, 'approved')!
      assert.equal(reviewShell('model', config.test!.command, config.test!.args, config), null)
      const launch = frameworkLaunch(framework)
      assert.equal(reviewShell('session', launch.command, launch.args, config), null)
      assert.notEqual(reviewShell('model', 'npm', ['exec', '--', 'unapproved-runner'], config), null)
      assert.notEqual(reviewShell('session', launch.command, [...launch.args, '--arbitrary'], config), null)
    }
  })
  it('refuses paths and commands outside the session and model lists', () => {
    assert.equal(reviewEdit('../secrets', ['src/App.tsx']), 'Rejected ../secrets.')
    assert.equal(reviewEdit('src/App.tsx', ['src/components/screens/LoginForm.tsx']), 'Rejected src/App.tsx.')
    assert.equal(reviewEdit('src/components/screens/LoginForm.tsx', ['src/components/screens/LoginForm.tsx']), null)
    assert.equal(reviewRead('package.json'), null)
    assert.match(reviewRead('/etc/passwd') ?? '', /Rejected/)
    assert.equal(reviewShell('model', 'npm', ['run', 'build'], config), null)
    assert.equal(reviewShell('model', 'npm', ['test'], config), null)
    assert.equal(reviewShell('model', 'npm', ['install', 'react-router-dom'], config), null)
    assert.equal(reviewShell('model', 'npm', ['install'], config), 'Only the project check command can run.')
    assert.equal(reviewAgentPath('src/App.tsx'), null)
    assert.match(reviewAgentPath('../secrets') ?? '', /Rejected/)
    assert.match(reviewAgentPath('node_modules/react/index.js') ?? '', /Rejected/)
    assert.match(reviewAgentPath('.git/config') ?? '', /Rejected/)
    assert.equal(reviewShell('model', 'rm', ['-rf', '.'], config), 'Rejected command.')
    assert.equal(reviewShell('model', 'git', ['reset', '--hard'], config), 'Rejected command.')
    assert.equal(reviewShell('session', 'npm', ['create', 'vite@latest', '.', '--', '--template', 'react-ts'], config), null)
    assert.equal(reviewShell('session', 'npm', ['run', 'dev', '--', '--host', '127.0.0.1', '--port', '5173', '--strictPort'], config), null)
    assert.equal(reviewShell('session', 'npm', ['install', 'react-router-dom'], config), null)
    assert.equal(reviewShell('session', 'npm', ['install', '../secret'], config), 'Rejected command.')
    assert.deepEqual(missingPackages("Cannot find module 'react-router-dom' or its corresponding type declarations."), ['react-router-dom'])
    assert.deepEqual(missingPackages("Cannot find module '../api'"), [])
    assert.deepEqual(missingPackages("Cannot find module 'node-fetch'"), [])
    assert.equal(reviewShell('session', 'rm', ['-rf', '.'], config), 'Rejected command.')
    assert.equal(reviewGit(['../secrets']), 'Rejected ../secrets.')
    assert.equal(reviewGit(['src/components/screens/LoginForm.tsx']), null)
    assert.equal(reviewBrowser({ action: 'screenshot', path: '.generation/screenshots/screen-login.png' }), null)
    assert.match(reviewBrowser({ action: 'screenshot', path: 'src/a.png' }) ?? '', /Rejected/)
    assert.equal(reviewBrowser({ action: 'open', url: 'http://127.0.0.1:5173/login' }), null)
    assert.equal(reviewBrowser({ action: 'open', url: 'http://example.com' }), 'Rejected url.')
    assert.equal(reviewBrowser({ action: 'preview', url: 'http://127.0.0.1:5173/login' }), null)
    assert.equal(reviewBrowser({ action: 'preview', url: 'http://example.com' }), 'Rejected url.')
  })
})
