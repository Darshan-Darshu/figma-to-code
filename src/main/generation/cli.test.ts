import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { blueprintFiles, compileBlueprint } from '../../shared/generation/blueprint.ts'
import { planFiles } from '../../shared/generation/snapshot.ts'
import { loginGenerationInput } from '../../shared/generation/login-fixture.ts'
import { writeFile, mkdir } from 'node:fs/promises'
import { runCli } from './cli.ts'
import { compileProjectSpec } from '../../shared/generation/spec.ts'
import { prepareGeneration } from './prepare.ts'
import { saveProjectFolder } from './project-folder.ts'
import type { ChildProcess } from 'node:child_process'

function groundedEnrichment() {
  return {
    summary: [{ text: 'Login collects an email and a password.', kind: 'fact', sources: ['screen:screen-login'] }],
    objectives: [],
    journeys: [],
    nonFunctional: [{ text: 'The login form can be completed from the keyboard.', kind: 'assumption', sources: ['screen:screen-login'] }],
    decisions: [{
      id: 'routing',
      topic: 'routing',
      choice: 'One route per screen.',
      reasoning: 'Login uses /login.',
      alternatives: ['A single page without a route'],
      tradeoffs: 'Each screen keeps its own path.',
      needsApproval: true,
      sources: ['screen:screen-login']
    }]
  }
}

describe('runCli', () => {
  it('plans and approves Figma-only selection and preserves the artifact when the editor reopens', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'figma-only-plan-'))
    const blueprint = path.join(root, 'file', 'blueprint')
    const target = path.join(root, 'app')
    const input = loginGenerationInput()
    input.project.screens = []; input.project.bindings = []; input.project.annotations = []
    input.project.plan.framework = 'react'
    input.selectedRootIds = ['2:1']
    const screenId = compileProjectSpec(input).screens[0]!.id
    for (const [name, contents] of Object.entries(planFiles(input, 'draft').files)) {
      const file = path.join(blueprint, name)
      await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, contents)
    }
    assert.equal(await runCli(['plan', '--blueprint', blueprint, '--target', target], { completePlan: async (messages) => {
      if (messages[0]!.content.includes('missing project')) {
        assert.match(messages[1]!.content, /"selectedRootIds":\["2:1"\]/)
        assert.match(messages[1]!.content, /"status":"unlinked"/)
      }
      return { ok: true, body: { summary: [{ text: 'Preserve the selected Figma layout.', sources: [`screen:${screenId}`] }], decisions: [{ topic: 'routing', choice: 'Use the recorded route.', reasoning: 'The selected screen has a route.', sources: [`screen:${screenId}`] }] } }
    } }), 0)
    assert.equal(await runCli(['approve', '--blueprint', blueprint, '--target', target]), 0)
    const artifact = await readFile(path.join(blueprint, 'planning/artifact.json'), 'utf8')
    const model = JSON.parse(artifact).model
    assert.equal(model.spec.screens.length, 1)
    assert.deepEqual(model.spec.operations, [])
    assert.deepEqual(input.project.screens, [])
    await saveProjectFolder(root, 'file', target)
    const editor = path.join(root, 'code.sh')
    const request = { action: 'open' as const, project: input.project, design: input.design, edits: null, knownIds: [...input.knownIds!], selectedRootIds: input.selectedRootIds }
    const opened = await prepareGeneration({ root, projectRoot: root, extensionPath: root, request, env: { FIGMA_CODE_EDITOR: editor }, exists: () => true, spawnProcess: () => ({ unref() {} }) as ChildProcess })
    assert.equal(opened.ok, true)
    assert.equal(await readFile(path.join(blueprint, 'planning/artifact.json'), 'utf8'), artifact)
    assert.equal(JSON.parse(await readFile(path.join(blueprint, 'generation/generation-config.json'), 'utf8')).status, 'approved')
  })

  it('scaffolds from an approved plan and then verifies the login form task', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-cli-'))
    const blueprint = path.join(root, 'blueprint')
    const target = path.join(root, 'app')
    await mkdir(blueprint)
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const files = blueprintFiles(compileBlueprint(input, 'approved'))
    for (const [name, contents] of Object.entries(files)) {
      const file = path.join(blueprint, name)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, contents)
    }

    const scaffold = await runCli(['scaffold', '--blueprint', blueprint, '--target', target], {
      run: async () => ({ code: 0, stdout: '', stderr: '' })
    })
    assert.equal(scaffold, 0)
    const state = JSON.parse(await readFile(path.join(target, 'generation-state.json'), 'utf8')) as { emptyBuild: boolean }
    assert.equal(state.emptyBuild, true)
    assert.match(await readFile(path.join(target, 'src/lib/tokens/tokens.css'), 'utf8'), /Design tokens/)

    const form = [
      'export function LoginForm() {',
      '  return <form><input name="email" type="email" required /><input name="password" required /></form>',
      '}'
    ].join('\n')
    const task = await runCli(['task', '--blueprint', blueprint, '--target', target, '--id', 'login-form'], {
      complete: async () => ({ tool: { name: 'edit_file', input: { path: 'src/components/screens/LoginForm.tsx', contents: form } } })
    })
    assert.equal(task, 0)
    assert.match(await readFile(path.join(target, 'src/components/screens/LoginForm.tsx'), 'utf8'), /type="email"/)
    const after = JSON.parse(await readFile(path.join(target, 'generation-state.json'), 'utf8')) as { verified: string[] }
    assert.deepEqual(after.verified, ['login-form'])
  })

  it('refuses a code task before the empty project check', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-cli-'))
    const blueprint = path.join(root, 'blueprint')
    const target = path.join(root, 'app')
    await mkdir(blueprint)
    await mkdir(target)
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const files = blueprintFiles(compileBlueprint(input, 'approved'))
    for (const [name, contents] of Object.entries(files)) {
      const file = path.join(blueprint, name)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, contents)
    }
    const code = await runCli(['task', '--blueprint', blueprint, '--target', target, '--id', 'login-form'])
    assert.equal(code, 1)
  })

  it('approves the login plan only after React is selected and refuses to scaffold a draft', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-cli-'))
    const blueprint = path.join(root, 'blueprint')
    const target = path.join(root, 'app')
    const files = planFiles(loginGenerationInput(), 'draft').files
    for (const [name, contents] of Object.entries(files)) {
      const file = path.join(blueprint, name)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, contents)
    }
    assert.equal(await runCli(['approve', '--blueprint', blueprint]), 1)
    assert.equal(await runCli(['update', '--blueprint', blueprint, '--kind', 'framework', '--value', 'react']), 0)
    const scaffold = await runCli(['scaffold', '--blueprint', blueprint, '--target', target], {
      run: async () => ({ code: 0, stdout: '', stderr: '' })
    })
    assert.equal(scaffold, 1)
    assert.equal(await runCli(['approve', '--blueprint', blueprint]), 0)
    const config = JSON.parse(await readFile(path.join(blueprint, 'generation', 'generation-config.json'), 'utf8')) as { status: string }
    assert.equal(config.status, 'approved')
  })

  it('writes grounded docs only after the agent returns a draft', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-cli-'))
    const blueprint = path.join(root, 'blueprint')
    const target = path.join(root, 'app')
    const input = loginGenerationInput()
    const writePlan = async () => {
      const files = planFiles(input, 'draft').files
      for (const [name, contents] of Object.entries(files)) {
        const file = path.join(blueprint, name)
        await mkdir(path.dirname(file), { recursive: true })
        await writeFile(file, contents)
      }
    }
    await writePlan()
    let calls = 0
    assert.equal(await runCli(['plan', '--blueprint', blueprint, '--target', target], {
      completePlan: async () => {
        calls += 1
        throw new Error('The model should not be called before a framework is selected.')
      }
    }), 1)
    assert.equal(calls, 0)
    await assert.rejects(readFile(path.join(target, 'docs', 'PROJECT_SPEC.md'), 'utf8'))

    input.project.plan.framework = 'react'
    await writePlan()
    assert.equal(await runCli(['plan', '--blueprint', blueprint, '--target', target], {
      completePlan: async () => {
        calls += 1
        return { ok: false, message: 'Ollama is not running at http://127.0.0.1:11434.' }
      }
    }), 0)
    assert.equal(calls, 0)
    await assert.rejects(readFile(path.join(target, 'docs', 'PROJECT_SPEC.md'), 'utf8'))

    const failed = await runCli(['plan', '--continue', '--blueprint', blueprint, '--target', target], {
      completePlan: async () => ({ ok: false, message: 'Ollama is not running at http://127.0.0.1:11434.' })
    })
    assert.equal(failed, 1)
    await assert.rejects(readFile(path.join(target, 'docs', 'PROJECT_SPEC.md'), 'utf8'))
    await assert.rejects(readFile(path.join(target, '.figma-plan.json'), 'utf8'))

    const rejected = await runCli(['plan', '--continue', '--blueprint', blueprint, '--target', target], {
      completePlan: async () => ({
        ok: true,
        body: {
          summary: [{ text: 'Use Vue and src/pages.', kind: 'fact', sources: ['screen:screen-login'] }]
        }
      })
    })
    assert.equal(rejected, 1)
    await assert.rejects(readFile(path.join(target, 'docs', 'PROJECT_SPEC.md'), 'utf8'))

    const planned = await runCli(['plan', '--continue', '--blueprint', blueprint, '--target', target], {
      completePlan: async () => ({ ok: true, body: groundedEnrichment() })
    })
    assert.equal(planned, 0)
    const spec = await readFile(path.join(target, 'docs', 'PROJECT_SPEC.md'), 'utf8')
    assert.match(spec, /email is required/i)
    assert.match(spec, /Framework: React/)
    assert.match(spec, /2:2/)
    assert.doesNotMatch(spec, /Vue/)
    assert.doesNotMatch(spec, /src\/pages/)
    const pointer = JSON.parse(await readFile(path.join(target, '.figma-blueprint.json'), 'utf8')) as { blueprintDir: string }
    assert.equal(pointer.blueprintDir, blueprint)
    const marker = JSON.parse(await readFile(path.join(target, '.figma-plan.json'), 'utf8')) as { written: boolean }
    assert.equal(marker.written, true)
    const artifactBefore = await readFile(path.join(blueprint, 'planning/artifact.json'), 'utf8')
    assert.equal(await runCli(['approve', '--blueprint', blueprint, '--target', target]), 0)
    assert.equal(await readFile(path.join(blueprint, 'planning/artifact.json'), 'utf8'), artifactBefore)
    assert.match(await readFile(path.join(blueprint, 'PROJECT_SPEC.md'), 'utf8'), /keyboard/)
    assert.equal(await readFile(path.join(blueprint, 'PROJECT_SPEC.md'), 'utf8'), await readFile(path.join(target, 'docs/PROJECT_SPEC.md'), 'utf8'))
    const changed = JSON.parse(await readFile(path.join(blueprint, 'source/compile-input.json'), 'utf8'))
    changed.design.nodes['2:2'].text = 'Changed without annotation revision'
    await writeFile(path.join(blueprint, 'source/compile-input.json'), JSON.stringify(changed))
    assert.equal(await runCli(['approve', '--blueprint', blueprint, '--target', target]), 1)
    assert.equal(await runCli(['run', '--blueprint', blueprint, '--target', target]), 1)
  })

  it('writes the context folder without writing the plan', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-cli-'))
    const blueprint = path.join(root, 'blueprint')
    const target = path.join(root, 'app')
    await mkdir(target)
    const files = planFiles(loginGenerationInput(), 'draft').files
    for (const [name, contents] of Object.entries(files)) {
      const file = path.join(blueprint, name)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, contents)
    }
    assert.equal(await runCli(['context', '--blueprint', blueprint, '--target', target]), 0)
    assert.match(await readFile(path.join(target, 'context', 'figma.md'), 'utf8'), /Login/)
    assert.match(await readFile(path.join(target, 'context', 'annotations.md'), 'utf8'), /screen-login/)
    assert.match(await readFile(path.join(target, 'context', 'api.md'), 'utf8'), /POST \/api\/auth\/login/)
    await assert.rejects(readFile(path.join(target, 'docs', 'PROJECT_SPEC.md'), 'utf8'))
  })

  it('plans a new folder again and generates only in the approved folder', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-cli-'))
    const blueprint = path.join(root, 'blueprint')
    const approved = path.join(root, 'approved')
    const fresh = path.join(root, 'fresh')
    await mkdir(approved, { recursive: true })
    await mkdir(path.join(approved, 'docs'), { recursive: true })
    await writeFile(path.join(approved, 'docs', 'PROJECT_SPEC.md'), '# Plan\n')
    await writeFile(path.join(approved, '.figma-plan.json'), `${JSON.stringify({ written: true })}\n`)
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const files = planFiles(input, 'approved').files
    for (const [name, contents] of Object.entries(files)) {
      const file = path.join(blueprint, name)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, contents)
    }
    const session = {
      schemaVersion: 1,
      id: 'session-file',
      fileKey: input.project.fileKey,
      specRevision: input.project.revision,
      status: 'approved',
      completedStages: [],
      projectModelVersion: 1,
      artifactVersion: 1,
      pendingQuestions: [],
      answers: [],
      approval: 'approved',
      approvedFolder: null,
      planningFolder: null,
      suspendedFolder: null,
      activeFolder: null,
      stale: false,
      reviewNotes: [],
      codebaseSummary: null,
      enrichment: null,
      usage: { prompt: 0, completion: 0 }
    }
    await mkdir(path.join(blueprint, 'planning'), { recursive: true })
    await writeFile(path.join(blueprint, 'planning', 'session.json'), `${JSON.stringify(session)}\n`)

    assert.equal(await runCli(['status', '--blueprint', blueprint, '--target', fresh]), 0)
    const unbound = JSON.parse(await readFile(path.join(blueprint, 'planning', 'session.json'), 'utf8')) as { approvedFolder: string | null }
    assert.equal(unbound.approvedFolder, null)
    assert.equal(await runCli(['status', '--blueprint', blueprint, '--target', approved]), 0)
    const bound = JSON.parse(await readFile(path.join(blueprint, 'planning', 'session.json'), 'utf8')) as { approvedFolder: string }
    assert.equal(bound.approvedFolder, approved)

    const stderr: string[] = []
    const original = process.stderr.write
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderr.push(String(chunk))
      return true
    }) as typeof process.stderr.write
    try {
      assert.equal(await runCli(['run', '--blueprint', blueprint, '--target', fresh]), 1)
    } finally {
      process.stderr.write = original
    }
    assert.match(stderr.join(''), /Plan this folder before generating/)

    assert.equal(await runCli(['plan', '--blueprint', blueprint, '--target', fresh], {
      completePlan: async () => ({ ok: false, message: 'The model stopped.' })
    }), 0)
    const paused = JSON.parse(await readFile(path.join(blueprint, 'planning', 'session.json'), 'utf8')) as { approvedFolder: string | null; suspendedFolder: string; approval: string }
    assert.equal(paused.approvedFolder, null)
    assert.equal(paused.suspendedFolder, approved)
    assert.equal(paused.approval, 'pending')
    const drafted = JSON.parse(await readFile(path.join(blueprint, 'generation', 'generation-config.json'), 'utf8')) as { status: string }
    assert.equal(drafted.status, 'draft')

    assert.equal(await runCli(['plan', '--continue', '--blueprint', blueprint, '--target', fresh], {
      completePlan: async () => ({ ok: false, message: 'The model stopped.' })
    }), 1)
    const restored = JSON.parse(await readFile(path.join(blueprint, 'planning', 'session.json'), 'utf8')) as { approvedFolder: string; approval: string; suspendedFolder: string | null }
    assert.equal(restored.approvedFolder, approved)
    assert.equal(restored.approval, 'approved')
    assert.equal(restored.suspendedFolder, null)
    const config = JSON.parse(await readFile(path.join(blueprint, 'generation', 'generation-config.json'), 'utf8')) as { status: string }
    assert.equal(config.status, 'approved')

    assert.equal(await runCli(['undo', '--blueprint', blueprint, '--target', approved]), 0)
    const cleared = JSON.parse(await readFile(path.join(blueprint, 'planning', 'session.json'), 'utf8')) as { approvedFolder: string | null; approval: string }
    assert.equal(cleared.approvedFolder, null)
    assert.equal(cleared.approval, 'pending')
    await assert.rejects(readFile(path.join(approved, '.figma-plan.json'), 'utf8'))
  })
})
