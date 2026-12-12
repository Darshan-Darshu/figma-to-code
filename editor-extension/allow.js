const path = require('node:path')
const fs = require('node:fs')

const DEV_LINE = 'npm run dev -- --host 127.0.0.1 --port 5173 --strictPort'

function commandText(command) {
  return [command.command, ...(command.args || [])].join(' ')
}

function safeRelative(relative) {
  if (relative === '.') return true
  if (!relative || relative.includes('\0') || path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) return false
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

const AGENT_BLOCKED = new Set(['node_modules', '.git', '.venv', 'design', '.generation', 'dist', 'build', 'generation-state.json', '.figma-plan.json', '.figma-blueprint.json'])

function reviewShell(role, command, args, config) {
  if (destructiveCommand(command, args)) return 'Rejected command.'
  if (config.sourceKind === 'api') {
    const commands = [config.verify, config.test, ...(role === 'session' ? config.setupCommands || [] : [])].filter(Boolean)
    return commands.some((entry) => entry.command === command && JSON.stringify(entry.args) === JSON.stringify(args)) ? null : 'Only exact approved backend commands can run.'
  }
  const line = [command, ...args].join(' ')
  if (role === 'model') return modelCommand(line, command, args, config)
  if (command === 'npm' && args[0] === 'install' && args.length > 1 && args.slice(1).every((item) => packageName(item) === item)) return null
  const launch = config.framework === 'next' ? 'npm run dev -- --hostname 127.0.0.1 --port 5173' : config.framework === 'angular' ? 'npm run start -- --host 127.0.0.1 --port 5173' : DEV_LINE
  const allowed = [commandText(config.create), commandText(config.install), commandText(config.verify), launch, ...(config.test ? [commandText(config.test)] : [])]
  if (config.packages && config.packages.length > 0) allowed.push(['npm', 'install', ...(config.frontendProfileVersion ? ['--save-dev'] : []), ...config.packages].join(' '))
  return allowed.includes(line) ? null : 'Rejected command.'
}

function modelCommand(line, command, args, config) {
  if (line === commandText(config.verify) || config.test && line === commandText(config.test) || line === 'npm test' || line === 'npm run test') return null
  if (command === 'npm' && args[0] === 'install' && args.length > 1 && args.slice(1).every((item) => packageName(item) === item)) return null
  return 'Only the project check command can run.'
}

function destructiveCommand(command, args) {
  if (command === 'rm' || command === 'sudo') return true
  if (command === 'git' && args[0] === 'reset' && args.includes('--hard')) return true
  if (command === 'git' && args[0] === 'push' && (args.includes('--force') || args.includes('-f') || args.includes('--force-with-lease'))) return true
  return false
}

function reviewEdit(root, relative, allow) {
  if (!inside(root, relative)) return `Rejected ${relative}.`
  if (!allow.includes(relative)) return `Rejected ${relative}.`
  return null
}

function reviewAgentPath(root, relative) {
  if (!inside(root, relative)) return `Rejected ${relative}.`
  const normalized = String(relative).replace(/\\/g, '/')
  if (normalized === '.figma-blueprint.json') return `Rejected ${relative}.`
  if (normalized.split('/').some((part) => AGENT_BLOCKED.has(part))) return `Rejected ${relative}.`
  const full = path.resolve(root, relative)
  if (fs.existsSync(root)) {
    let ancestor = full
    while (!fs.existsSync(ancestor) && ancestor !== path.dirname(ancestor)) ancestor = path.dirname(ancestor)
    const canonical = path.resolve(fs.realpathSync(ancestor), path.relative(ancestor, full))
    const actual = path.relative(fs.realpathSync(root), canonical)
    if (!safeRelative(actual) || actual.split(path.sep).some((part) => AGENT_BLOCKED.has(part))) return `Rejected ${relative}.`
  }
  return null
}

function reviewAgentList(root, relative) {
  if (relative === '.' || relative === '') return null
  return reviewAgentPath(root, relative)
}

function reviewBrowser(input) {
  const actions = new Set(['start', 'stop', 'reset', 'errors', 'open', 'fill', 'check', 'checked', 'value', 'click', 'url', 'text', 'visible', 'screenshot', 'preview', 'measure'])
  if (!actions.has(input.action || '')) return 'Rejected browser action.'
  if (input.url) {
    try { if (new URL(input.url).origin !== 'http://127.0.0.1:5173') return 'Rejected url.' } catch { return 'Rejected url.' }
  }
  if (input.path && (!safeRelative(input.path) || !String(input.path).startsWith('.generation/screenshots/'))) return `Rejected ${input.path}.`
  return null
}

function reviewGit(root, paths) {
  for (const file of paths) {
    if (!inside(root, file)) return `Rejected ${file}.`
  }
  return null
}

module.exports = { DEV_LINE, inside, reviewAgentList, reviewAgentPath, reviewBrowser, reviewEdit, reviewGit, reviewShell, safeRelative }
