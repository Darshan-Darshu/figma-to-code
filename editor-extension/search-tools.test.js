const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { describe, it } = require('node:test')
const { executeTool, globFiles, grepRepo, readFile, writeNewFile } = require('./tools')

describe('agent search tools', () => {
  it('hides internal state consistently while allowing source, assets, and planning docs', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-search-'))
    try {
      const hidden = ['generation-state.json', '.figma-plan.json', '.figma-blueprint.json', '.generation/log.txt', 'dist/index.js', 'build/index.js']
      const visible = ['src/App.tsx', 'assets/logo.svg', 'docs/planning/task-breakdown.md']
      for (const file of [...hidden, ...visible]) {
        fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true })
        fs.writeFileSync(path.join(folder, file), 'SearchNeedle')
      }
      fs.symlinkSync(path.join(folder, 'generation-state.json'), path.join(folder, 'alias.json'))
      const glob = globFiles(folder, '**/*').text
      const grep = grepRepo(folder, 'SearchNeedle', '.').text
      const tree = await executeTool(null, folder, '/blue', { name: 'list_tree', input: { path: '.' } })
      for (const file of [...hidden, 'alias.json']) {
        assert.equal(readFile(folder, file).ok, false)
        assert.equal(glob.includes(file), false)
        assert.equal(grep.includes(file), false)
      }
      assert.equal(tree.text.includes('generation-state'), false)
      for (const file of visible) { assert.equal(readFile(folder, file).ok, true); assert.equal(glob.includes(file), true); assert.equal(grep.includes(file), true) }
    } finally { fs.rmSync(folder, { recursive: true, force: true }) }
  })
  it('finds a line and a nested tsx file, and skips node_modules', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-search-'))
    fs.mkdirSync(path.join(folder, 'src', 'components'), { recursive: true })
    fs.mkdirSync(path.join(folder, 'node_modules', 'pkg'), { recursive: true })
    fs.writeFileSync(path.join(folder, 'src', 'App.tsx'), 'export const title = "Login"\n')
    fs.writeFileSync(path.join(folder, 'src', 'components', 'Form.tsx'), 'export function Form() { return null }\n')
    fs.writeFileSync(path.join(folder, 'node_modules', 'pkg', 'index.js'), 'export const title = "Login"\n')
    const found = grepRepo(folder, 'Login', '.')
    assert.equal(found.ok, true)
    assert.match(found.text, /src\/App\.tsx:1:/)
    assert.equal(found.text.includes('node_modules'), false)
    const files = globFiles(folder, 'src/**/*.tsx')
    assert.match(files.text, /src\/App\.tsx/)
    assert.match(files.text, /src\/components\/Form\.tsx/)
    assert.equal(files.text.includes('node_modules'), false)
  })

  it('reads from a start line and searches a file path', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-search-'))
    fs.mkdirSync(path.join(folder, 'src'), { recursive: true })
    const lines = Array.from({ length: 400 }, (_, index) => index === 99 ? 'const Dashboard = broken' : `L${index + 1}`)
    fs.writeFileSync(path.join(folder, 'src', 'Screen.tsx'), `${lines.join('\n')}\n`)
    const read = readFile(folder, 'src/Screen.tsx', '90')
    assert.equal(read.ok, true)
    assert.equal(read.text.split('\n')[0], 'L90')
    assert.equal(read.text.split('\n').length, 200)
    assert.match(read.text, /const Dashboard = broken/)
    assert.equal(read.text.includes('L89'), false)
    const found = grepRepo(folder, 'Dashboard', 'src/Screen.tsx')
    assert.equal(found.ok, true)
    assert.match(found.text, /src\/Screen\.tsx:100:/)
    assert.equal(found.text.includes('ENOTDIR'), false)
    const ranged = readFile(folder, 'src/Screen.tsx', '90', '95')
    assert.equal(ranged.text.split('\n').length, 6)
    assert.equal(ranged.text.split('\n')[0], 'L90')
    assert.equal(ranged.text.split('\n')[5], 'L95')
    assert.equal(/^\s*\d+\|/m.test(ranged.text), false)
    assert.equal(/^\s*\d+\|/m.test(read.text), false)
  })

  it('limits grep to a glob and refuses to replace an existing file without overwrite', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-search-'))
    fs.mkdirSync(path.join(folder, 'src'), { recursive: true })
    fs.mkdirSync(path.join(folder, 'design'), { recursive: true })
    fs.writeFileSync(path.join(folder, 'src', 'App.tsx'), 'export const title = "Login"\n')
    fs.writeFileSync(path.join(folder, 'src', 'note.js'), 'export const title = "Login"\n')
    fs.writeFileSync(path.join(folder, 'design', 'frame.json'), 'export const title = "Login"\n')
    const found = grepRepo(folder, 'Login', '.', 'src/**/*.tsx')
    assert.match(found.text, /src\/App\.tsx:1:/)
    assert.equal(found.text.includes('note.js'), false)
    assert.equal(found.text.includes('design'), false)
    const rejected = await writeNewFile(null, folder, { path: 'src/App.tsx', contents: 'nope' })
    assert.equal(rejected.ok, false)
    assert.match(rejected.text, /already exists/)
  })
})
