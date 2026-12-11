const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { describe, it } = require('node:test')
const { executeTool, globFiles, grepRepo, readFile, writeNewFile } = require('./tools')

describe('agent search tools', () => {
  for (const scenario of ['unchanged', 'changed', 'save-failed']) it(`reports actual editor save evidence: ${scenario}`, async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-save-evidence-'))
    const relative = 'src/evidence.ts'
    const file = path.join(folder, relative)
    let text = 'existing content'
    let dirty = false
    let edits = 0
    const document = {
      getText: () => text, positionAt: (offset) => offset,
      get isDirty() { return dirty },
      async save() { if (scenario === 'save-failed') return false; fs.writeFileSync(file, text); dirty = false; return true }
    }
    const vscode = {
      Uri: { file: (value) => value }, Range: class {}, ViewColumn: { One: 1 },
      WorkspaceEdit: class { replace(_file, _range, contents) { this.contents = contents } },
      workspace: { openTextDocument: async () => document, applyEdit: async (edit) => { edits += 1; text = edit.contents; dirty = true; return true } },
      window: { showTextDocument: async () => {} }
    }
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, text)
      const result = await executeTool(vscode, folder, '/blue', { name: 'edit_file', input: { path: relative, allow: relative, contents: scenario === 'unchanged' ? text : 'corrected content' } })
      assert.equal(result.ok, scenario !== 'save-failed')
      assert.equal(result.changed === true, scenario === 'changed')
      assert.equal(edits, scenario === 'unchanged' ? 0 : 1)
      assert.equal(fs.readFileSync(file, 'utf8'), scenario === 'changed' ? 'corrected content' : 'existing content')
    } finally { fs.rmSync(folder, { recursive: true, force: true }) }
  })

  it('reports a missing approved test script without running a terminal or claiming a pass', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-command-readiness-'))
    const blueprint = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-command-blueprint-'))
    try {
      fs.mkdirSync(path.join(blueprint, 'generation'))
      fs.writeFileSync(path.join(blueprint, 'generation/generation-config.json'), JSON.stringify({ create: { command: 'npm', args: ['create', 'vite@latest', '.'] }, verify: { command: 'npm', args: ['run', 'build'] }, packages: [] }))
      fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ scripts: { build: 'vite build' } }))
      const result = await executeTool(null, folder, blueprint, { name: 'run_command', input: { command: 'npm test' } })
      assert.equal(result.ok, false)
      assert.equal(result.code, 'failed')
      assert.match(result.text, /no "test" script/)
      assert.match(result.text, /This check has not passed/)
    } finally { fs.rmSync(folder, { recursive: true, force: true }); fs.rmSync(blueprint, { recursive: true, force: true }) }
  })

  it('rejects new files beneath a symlinked ancestor outside the project', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-path-'))
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-outside-'))
    try {
      fs.symlinkSync(outside, path.join(folder, 'linked'))
      const result = await writeNewFile(null, folder, { path: 'linked/new.ts', contents: 'escape' })
      assert.equal(result.ok, false)
      assert.match(result.text, /Rejected/)
      assert.equal(fs.existsSync(path.join(outside, 'new.ts')), false)
    } finally { fs.rmSync(folder, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }) }
  })

  it('pages Markdown discovery and losslessly reads long lines with explicit missing-file errors', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-docs-'))
    try {
      fs.mkdirSync(path.join(folder, 'custom'))
      for (let index = 0; index < 205; index += 1) fs.writeFileSync(path.join(folder, 'custom', `${String(index).padStart(3, '0')}.md`), 'reference')
      const source = `${'a'.repeat(15000)}\nlast line`
      fs.writeFileSync(path.join(folder, 'README.MD'), source)
      const files = []
      let offset = 0
      do {
        const result = await executeTool(null, folder, '/blue', { name: 'glob_files', input: { pattern: '**/*.md', format: 'page', offset: String(offset) } })
        assert.equal(result.ok, true)
        const page = JSON.parse(result.text)
        files.push(...page.files)
        offset = page.next
      } while (offset !== null)
      assert.equal(files.length, 206)
      assert.ok(files.includes('README.MD'))
      let content = ''
      let version
      offset = 0
      do {
        const result = await executeTool(null, folder, '/blue', { name: 'read_file', input: { path: 'README.MD', format: 'page', offset: String(offset) } })
        assert.equal(result.ok, true)
        const page = JSON.parse(result.text)
        assert.equal(page.offset, content.length)
        assert.match(page.version, /^[a-f0-9]{64}$/)
        if (version) assert.equal(page.version, version)
        version = page.version
        content += page.content
        offset = page.next
      } while (offset !== null)
      assert.equal(content, source)
      fs.writeFileSync(path.join(folder, 'README.MD'), source.replace('last line', 'next line'))
      const changed = await executeTool(null, folder, '/blue', { name: 'read_file', input: { path: 'README.MD', format: 'page', offset: '0' } })
      assert.equal(JSON.parse(changed.text).total, source.length)
      assert.notEqual(JSON.parse(changed.text).version, version)
      const missing = await executeTool(null, folder, '/blue', { name: 'read_file', input: { path: 'missing.md', format: 'page' } })
      assert.equal(missing.code, 'not_found')
      assert.equal(missing.ok, false)
      const ordinaryMissing = await executeTool(null, folder, '/blue', { name: 'read_file', input: { path: 'missing.md' } })
      assert.equal(ordinaryMissing.code, 'not_found')
      assert.equal(ordinaryMissing.ok, false)
    } finally { fs.rmSync(folder, { recursive: true, force: true }) }
  })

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
