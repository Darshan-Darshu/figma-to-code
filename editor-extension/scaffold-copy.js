const fs = require('node:fs')
const path = require('node:path')

const SKIP = new Set(['node_modules', '.generation', '.git'])

function placeScaffold(from, to, packageName) {
  const packageFile = path.join(to, 'package.json')
  const packageExisted = fs.existsSync(packageFile)
  copyTree(from, to)
  if (!fs.existsSync(packageFile)) return
  if (packageExisted) mergePackage(packageFile, path.join(from, 'package.json'))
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

module.exports = { placeScaffold }
