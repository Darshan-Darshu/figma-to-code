import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { reactConfig } from './config.ts'
import { loginGenerationInput } from './login-fixture.ts'
import { runScaffold } from './scaffold.ts'
import { compileProjectSpec } from './spec.ts'
import type { RunCommand } from './types.ts'

describe('runScaffold', () => {
  it('runs the react command list only after approval and records a passing empty check', async () => {
    const spec = compileProjectSpec(loginGenerationInput())
    const target = await mkdtemp(path.join(tmpdir(), 'generation-scaffold-'))
    const calls: string[] = []
    const run: RunCommand = async (command, args, cwd) => {
      calls.push(`${command} ${args.join(' ')} @ ${cwd}`)
      return { code: 0, stdout: '', stderr: '' }
    }
    const blocked = await runScaffold({ spec, config: reactConfig(spec.revision, 'draft'), targetDir: target, run })
    assert.equal(blocked.ok, false)
    assert.deepEqual(calls, [])

    const result = await runScaffold({ spec, config: reactConfig(spec.revision, 'approved'), targetDir: target, run })
    assert.equal(result.ok, true)
    assert.deepEqual(result.steps.slice(0, 2), ['create-project', 'install-packages'])
    assert.equal(result.steps.at(-1), 'empty-build')
    assert.match(calls[0] ?? '', /npm create vite@latest \. -- --template react-ts/)
    assert.match(calls[1] ?? '', /npm install/)
    assert.match(calls[2] ?? '', /npm install --save-dev vitest@4\.0\.18 jsdom@27\.4\.0/)
    assert.match(calls[3] ?? '', /npm run build/)
    assert.match(await readFile(path.join(target, 'vitest.config.ts'), 'utf8'), /environment: 'jsdom'/)
    const tokens = await readFile(path.join(target, 'src/lib/tokens/tokens.css'), 'utf8')
    assert.match(tokens, /Design tokens/)
  })

  it('stops when the target folder is not empty', async () => {
    const spec = compileProjectSpec(loginGenerationInput())
    const target = await mkdtemp(path.join(tmpdir(), 'generation-scaffold-'))
    await writeFile(path.join(target, 'keep.txt'), 'keep')
    let called = false
    const result = await runScaffold({
      spec,
      config: reactConfig(spec.revision, 'approved'),
      targetDir: target,
      run: async () => {
        called = true
        return { code: 0, stdout: '', stderr: '' }
      }
    })
    assert.equal(result.ok, false)
    assert.match(result.message, /not empty/)
    assert.equal(called, false)
  })

  it('returns the check failure and does not claim success', async () => {
    const spec = compileProjectSpec(loginGenerationInput())
    const target = await mkdtemp(path.join(tmpdir(), 'generation-scaffold-'))
    const result = await runScaffold({
      spec,
      config: reactConfig(spec.revision, 'approved'),
      targetDir: target,
      run: async (command, args) => ({ code: args[0] === 'run' ? 1 : 0, stdout: '', stderr: `${command} failed` })
    })
    assert.equal(result.ok, false)
    assert.match(result.message, /failed/)
    assert.equal(result.steps.at(-1), 'empty-build')
  })
})
