import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { describe, it } from 'node:test'
import { missingPackages, reviewAgentPath, reviewBrowser, reviewEdit, reviewGit, reviewRead, reviewShell } from './allow.ts'
import { dependencyInstallCommands, frameworkConfig, reactConfig } from './config.ts'

const config = reactConfig(1, 'approved')

describe('generation allowlist', () => {
  it('keeps exact four-framework runner approvals identical in the host and extension', () => {
    const extension = createRequire(import.meta.url)('../../../editor-extension/allow.js')
    for (const framework of ['react', 'vue', 'next', 'angular']) {
      const profile = frameworkConfig(framework, 1, 'approved', true)!
      const install = dependencyInstallCommands(profile).at(-1)!
      for (const gate of [reviewShell, extension.reviewShell as typeof reviewShell]) {
        assert.equal(gate('session', install.command, install.args, profile), null)
        assert.notEqual(gate('model', install.command, install.args, profile), null)
        for (const role of ['model', 'session'] as const) {
          assert.equal(gate(role, profile.test!.command, profile.test!.args, profile), null)
          assert.notEqual(gate(role, profile.test!.command, [...profile.test!.args, '--unexpected'], profile), null)
        }
        assert.notEqual(gate('session', install.command, [...install.args, 'unapproved@1.0.0'], profile), null)
      }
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
