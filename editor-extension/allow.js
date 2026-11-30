const path = require('node:path')

const DEV_LINE = 'npm run dev -- --host 127.0.0.1 --port 5173 --strictPort'

function commandText(command) {
  return [command.command, ...(command.args || [])].join(' ')
}

function safeRelative(relative) {
  if (relative === '.') return true
  if (!relative || path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) return false
  return true
}

function inside(root, relative) {
  if (!safeRelative(relative) || relative === '.') return false
  const full = path.resolve(root, relative)
  const base = path.resolve(root) + path.sep
  return full.startsWith(base)
}

const PACKAGE_NAME = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/

function packageName(specifier) {
  const trimmed = String(specifier || '').trim()
  if (!trimmed || trimmed.startsWith('.') || trimmed.startsWith('/') || trimmed.startsWith('node:')) return null
  const parts = trimmed.split('/')
  const name = trimmed.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
  return PACKAGE_NAME.test(name) ? name : null
}

function reviewShell(role, command, args, config) {
  const line = [command, ...args].join(' ')
  if (role === 'model') return line === commandText(config.verify) ? null : 'Only the project check command can run.'
  if (command === 'npm' && args[0] === 'install' && args.length > 1 && args.slice(1).every((item) => packageName(item) === item)) return null
  const allowed = [commandText(config.create), commandText(config.install), commandText(config.verify), DEV_LINE]
  if (config.packages && config.packages.length > 0) allowed.push(['npm', 'install', ...config.packages].join(' '))
  return allowed.includes(line) ? null : 'Rejected command.'
}

function reviewEdit(root, relative, allow) {
  if (!inside(root, relative)) return `Rejected ${relative}.`
  if (!allow.includes(relative)) return `Rejected ${relative}.`
  return null
}

function reviewBrowser(input) {
  const actions = new Set(['start', 'stop', 'open', 'fill', 'click', 'url', 'text', 'visible', 'screenshot', 'preview'])
  if (!actions.has(input.action || '')) return 'Rejected browser action.'
  if (input.url && !String(input.url).startsWith('http://127.0.0.1:5173')) return 'Rejected url.'
  if (input.path && (!safeRelative(input.path) || !String(input.path).startsWith('.generation/screenshots/'))) return `Rejected ${input.path}.`
  return null
}

function reviewGit(root, paths) {
  for (const file of paths) {
    if (!inside(root, file)) return `Rejected ${file}.`
  }
  return null
}

module.exports = { DEV_LINE, inside, reviewBrowser, reviewEdit, reviewGit, reviewShell, safeRelative }
