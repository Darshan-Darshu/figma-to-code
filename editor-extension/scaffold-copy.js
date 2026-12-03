const fs = require('node:fs')
const path = require('node:path')

const SKIP = new Set(['node_modules', '.generation', '.git'])

function createCommandArgs(command, args) {
  const vite = command === 'npm' && args.includes('vite@latest')
  if (vite && !args.includes('--no-interactive')) return [...args, '--no-interactive']
  return args
}

function scaffoldSource(dir) {
  if (fs.existsSync(path.join(dir, 'package.json'))) return dir
  const children = fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !SKIP.has(entry.name))
  const found = children.filter((entry) => fs.existsSync(path.join(dir, entry.name, 'package.json')))
  return found.length === 1 ? path.join(dir, found[0].name) : dir
}

function placeScaffold(from, to, packageName) {
  const source = scaffoldSource(from)
  const packageFile = path.join(to, 'package.json')
  const packageExisted = fs.existsSync(packageFile)
  copyTree(source, to)
  if (!fs.existsSync(packageFile)) return
  if (packageExisted) mergePackage(packageFile, path.join(source, 'package.json'))
  else if (packageName) renamePackage(packageFile, packageName)
}

function renamePackage(file, name) {
  const current = JSON.parse(fs.readFileSync(file, 'utf8'))
  current.name = name
  fs.writeFileSync(file, `${JSON.stringify(current, null, 2)}\n`)
}

function copyTree(from, to) {
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue
    const source = path.join(from, entry.name)
    const destination = path.join(to, entry.name)
    if (entry.isDirectory()) {
      fs.mkdirSync(destination, { recursive: true })
      copyTree(source, destination)
      continue
    }
    if (fs.existsSync(destination)) continue
    fs.copyFileSync(source, destination)
  }
}

function mergePackage(destination, source) {
  if (!fs.existsSync(source)) return
  const current = JSON.parse(fs.readFileSync(destination, 'utf8'))
  const incoming = JSON.parse(fs.readFileSync(source, 'utf8'))
  current.scripts = { ...(incoming.scripts || {}), ...(current.scripts || {}) }
  current.dependencies = { ...(incoming.dependencies || {}), ...(current.dependencies || {}) }
  current.devDependencies = { ...(incoming.devDependencies || {}), ...(current.devDependencies || {}) }
  if (!current.type && incoming.type) current.type = incoming.type
  fs.writeFileSync(destination, `${JSON.stringify(current, null, 2)}\n`)
}

module.exports = { createCommandArgs, placeScaffold, scaffoldSource }
