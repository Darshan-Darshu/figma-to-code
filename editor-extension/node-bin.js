const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

function nodeBin(root) {
  const base = root || process.env.NVM_DIR || path.join(os.homedir(), '.nvm')
  const versions = path.join(base, 'versions', 'node')
  if (!fs.existsSync(versions)) return null
  const installed = fs.readdirSync(versions).filter((name) => fs.existsSync(path.join(versions, name, 'bin', 'node')))
  const chosen = pickVersion(readAlias(base, 'default'), installed)
  if (!chosen) return null
  return path.join(versions, chosen, 'bin')
}

function readAlias(root, name, seen = new Set()) {
  if (!name || seen.has(name)) return name
  seen.add(name)
  const file = path.join(root, 'alias', name)
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return name
  const next = fs.readFileSync(file, 'utf8').trim()
  if (!next || next === name) return name
  return readAlias(root, next, seen)
}

function pickVersion(requested, installed) {
  if (installed.length === 0) return null
  const exact = installed.find((name) => name === requested || name === `v${requested}`)
  if (exact) return exact
  const major = /^v?(\d+)$/.exec(requested || '')
  const matches = major ? installed.filter((name) => name.startsWith(`v${major[1]}.`)) : installed
  return matches.sort(compareVersions).at(-1) || null
}

function compareVersions(left, right) {
  const a = left.replace(/^v/, '').split('.').map(Number)
  const b = right.replace(/^v/, '').split('.').map(Number)
  for (let index = 0; index < 3; index += 1) {
    const delta = (a[index] || 0) - (b[index] || 0)
    if (delta !== 0) return delta
  }
  return 0
}

module.exports = { nodeBin }
