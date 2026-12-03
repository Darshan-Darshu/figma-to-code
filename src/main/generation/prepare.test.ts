import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { ChildProcess } from 'node:child_process'
import { loginGenerationInput } from '../../shared/generation/login-fixture.ts'
import { compileProjectSpec } from '../../shared/generation/spec.ts'
import { readSnapshot } from '../../shared/generation/snapshot.ts'
import { editorMissingMessage, launchEditor, resolveEditor } from './launch.ts'
import { prepareGeneration } from './prepare.ts'
import { listStoredPlans } from './plan-store.ts'
import { saveProjectFolder } from './project-folder.ts'
import { saveAnnotationVersion } from '../figma/version-store.ts'

describe('prepareGeneration', () => {
  it('requires Figma and persists explicit Figma-only selection', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-selection-'))
    const input = loginGenerationInput()
    input.project.screens = []
    input.project.bindings = []
    const request = { action: 'write' as const, project: input.project, design: input.design, edits: null, knownIds: [...input.knownIds!], selectedRootIds: ['2:1'] }
    const result = await prepareGeneration({ root, projectRoot: root, extensionPath: root, request })
    assert.equal(result.ok, true)
    if (!result.ok) return
    const snapshot = JSON.parse(await readFile(path.join(result.blueprintDir, 'source/compile-input.json'), 'utf8'))
    assert.deepEqual(snapshot.selectedRootIds, ['2:1'])
    const spec = JSON.parse(await readFile(path.join(result.blueprintDir, 'contracts/project-spec.json'), 'utf8'))
    assert.equal(spec.screens.length, 1)
    assert.deepEqual(spec.operations, [])
    assert.equal((await prepareGeneration({ root, projectRoot: root, extensionPath: root, request: { ...request, design: null } })).ok, false)
  })

  it('does not fall back to an annotation default when no Figma root is selected', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-selection-required-'))
    const input = loginGenerationInput()
    const result = await prepareGeneration({
      root,
      projectRoot: root,
      extensionPath: root,
      request: { action: 'write', project: input.project, design: input.design, edits: null, knownIds: [...input.knownIds!] }
    })
    assert.equal(result.ok, false)
    if (!result.ok) assert.match(result.message, /Select at least one Figma screen/)
  })

  it('opens the editor from the current design before the plan is approved', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-prepare-'))
    const input = loginGenerationInput()
    const request = { action: 'open' as const, project: input.project, design: input.design ?? null, edits: null, knownIds: [...(input.knownIds ?? [])], selectedRootIds: ['2:1', '3:1'] }
    const editor = path.join(root, 'code.sh')
    const project = await mkdtemp(path.join(root, 'project-'))
    assert.equal((await saveProjectFolder(root, input.project.fileKey, project)).ok, true)
    let spawned: string[] = []
    const opened = await prepareGeneration({
      root,
      projectRoot: root,
      extensionPath: root,
      request,
      env: { FIGMA_CODE_EDITOR: editor },
      exists: (file) => file === editor || file === root,
      spawnProcess: (command, args, options) => {
        spawned = [command, ...args, options.env?.FIGMA_BLUEPRINT ?? '']
        return { unref() {} } as ChildProcess
      }
    })
    assert.equal(opened.ok, true)
    if (!opened.ok) return
    const snapshot = JSON.parse(await readFile(path.join(opened.blueprintDir, 'source', 'compile-input.json'), 'utf8')) as { project: { fileKey: string }; selectedRootIds?: string[] }
    assert.equal(snapshot.project.fileKey, input.project.fileKey)
    assert.deepEqual(snapshot.selectedRootIds, ['2:1', '3:1'])
    const restored = readSnapshot(snapshot)
    assert.ok(restored)
    const restoredSpec = compileProjectSpec(restored)
    assert.equal(restoredSpec.screens.length, 2, JSON.stringify(restoredSpec.gaps))
    assert.equal(spawned[0], editor)
    assert.equal(spawned.includes('--extensionDevelopmentPath'), true)
    assert.equal(spawned.includes(root), true)
    assert.equal(spawned.includes('--disable-extension=GitHub.copilot-chat'), true)
    assert.equal(spawned.includes(project), true)
    assert.equal(spawned.at(-1), opened.blueprintDir)

    input.project.plan.framework = 'react'
    const approved = await prepareGeneration({ root, projectRoot: root, extensionPath: root, request: { ...request, action: 'approve', project: input.project, selectedRootIds: undefined } })
    assert.equal(approved.ok, true, approved.message)
    const kept = await prepareGeneration({
      root,
      projectRoot: root,
      extensionPath: root,
      request: { ...request, project: input.project },
      env: { FIGMA_CODE_EDITOR: editor },
      exists: (file) => file === editor || file === root,
      spawnProcess: () => ({ unref() {} }) as ChildProcess
    })
    assert.equal(kept.ok, true)
    if (!kept.ok) return
    const keptConfig = JSON.parse(await readFile(path.join(kept.blueprintDir, 'generation', 'generation-config.json'), 'utf8')) as { status: string }
    assert.equal(keptConfig.status, 'approved')

    input.project.revision += 1
    const redrafted = await prepareGeneration({
      root,
      projectRoot: root,
      extensionPath: root,
      request: { ...request, project: input.project },
      env: { FIGMA_CODE_EDITOR: editor },
      exists: (file) => file === editor || file === root,
      spawnProcess: () => ({ unref() {} }) as ChildProcess
    })
    assert.equal(redrafted.ok, true)
    if (!redrafted.ok) return
    const draftConfig = JSON.parse(await readFile(path.join(redrafted.blueprintDir, 'generation', 'generation-config.json'), 'utf8')) as { status: string }
    assert.equal(draftConfig.status, 'draft')
  })

  it('keeps React when the editor opens again without a framework', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-prepare-'))
    const input = loginGenerationInput()
    input.project.plan.framework = 'react'
    const editor = path.join(root, 'code.sh')
    const project = await mkdtemp(path.join(root, 'project-'))
    assert.equal((await saveProjectFolder(root, input.project.fileKey, project)).ok, true)
    const request = { action: 'open' as const, project: input.project, design: input.design ?? null, edits: null, knownIds: [...(input.knownIds ?? [])], selectedRootIds: ['2:1'] }
    const first = await prepareGeneration({
      root,
      projectRoot: root,
      extensionPath: root,
      request,
      env: { FIGMA_CODE_EDITOR: editor },
      exists: (file) => file === editor || file === root,
      spawnProcess: () => ({ unref() {} }) as ChildProcess
    })
    assert.equal(first.ok, true)
    if (!first.ok) return
    input.project.plan.framework = null
    const second = await prepareGeneration({
      root,
      projectRoot: root,
      extensionPath: root,
      request: { ...request, project: input.project },
      env: { FIGMA_CODE_EDITOR: editor },
      exists: (file) => file === editor || file === root,
      spawnProcess: () => ({ unref() {} }) as ChildProcess
    })
    assert.equal(second.ok, true)
    if (!second.ok) return
    const snapshot = JSON.parse(await readFile(path.join(second.blueprintDir, 'source', 'compile-input.json'), 'utf8')) as { project: { plan: { framework: string | null } } }
    assert.equal(snapshot.project.plan.framework, 'react')
  })

  it('keeps Plan A after Plan B is published for another annotation version', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-plans-'))
    const cacheDir = await mkdtemp(path.join(tmpdir(), 'generation-plan-versions-'))
    const input = loginGenerationInput()
    const first = await saveAnnotationVersion(cacheDir, input.project)
    const second = await saveAnnotationVersion(cacheDir, input.project)
    assert.equal(first.ok && second.ok, true)
    if (!first.ok || !second.ok) return
    const base = { project: input.project, design: input.design, edits: null, knownIds: [...input.knownIds!], selectedRootIds: ['2:1'] }
    const planA = await prepareGeneration({ root, projectRoot: root, extensionPath: root, cacheDir, request: { action: 'write', ...base, annotationVersionId: first.entry.id } })
    const planB = await prepareGeneration({ root, projectRoot: root, extensionPath: root, cacheDir, request: { action: 'write', ...base, annotationVersionId: second.entry.id } })
    assert.equal(planA.ok && planB.ok, true)
    if (!planA.ok || !planB.ok) return
    assert.notEqual(planA.blueprintDir, planB.blueprintDir)
    assert.equal(planA.targetDir, planB.targetDir)
    const firstPlan = await readFile(path.join(planA.blueprintDir, 'planning', 'implementation-plan.md'), 'utf8')
    const secondPlan = await readFile(path.join(planB.blueprintDir, 'planning', 'implementation-plan.md'), 'utf8')
    assert.match(firstPlan, /Plan A/)
    assert.match(firstPlan, /Version 1/)
    assert.match(secondPlan, /Plan B/)
    assert.match(secondPlan, /Version 2/)
    assert.match(await readFile(path.join(planA.blueprintDir, 'planning', 'implementation-plan.md'), 'utf8'), /Plan A/)
  })

  it('opens a versioned plan with the project folder saved for the file', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-open-version-'))
    const cacheDir = await mkdtemp(path.join(tmpdir(), 'generation-open-version-cache-'))
    const input = loginGenerationInput()
    const saved = await saveAnnotationVersion(cacheDir, input.project)
    assert.equal(saved.ok, true)
    if (!saved.ok) return
    const editor = path.join(root, 'code.sh')
    const project = await mkdtemp(path.join(root, 'project-'))
    assert.equal((await saveProjectFolder(root, input.project.fileKey, project)).ok, true)
    const request = {
      action: 'open' as const,
      project: input.project,
      design: input.design ?? null,
      edits: null,
      knownIds: [...(input.knownIds ?? [])],
      selectedRootIds: ['2:1'],
      annotationVersionId: saved.entry.id
    }
    let spawned: string[] = []
    const opened = await prepareGeneration({
      root,
      projectRoot: root,
      extensionPath: root,
      cacheDir,
      request,
      env: { FIGMA_CODE_EDITOR: editor },
      exists: (file) => file === editor || file === root,
      spawnProcess: (command, args) => {
        spawned = [command, ...(args ?? [])]
        return { unref() {} } as ChildProcess
      }
    })
    assert.equal(opened.ok, true, opened.message)
    if (!opened.ok) return
    assert.match(opened.blueprintDir, /plans\/plan-/)
    assert.equal(spawned.includes(project), true)
    const [stored] = await listStoredPlans(root, input.project.fileKey)
    assert.ok(stored)
    const again = await prepareGeneration({
      root,
      projectRoot: root,
      extensionPath: root,
      cacheDir,
      request: { ...request, planId: stored.id, annotationVersionId: undefined, selectedRootIds: undefined },
      env: { FIGMA_CODE_EDITOR: editor },
      exists: (file) => file === editor || file === root,
      spawnProcess: (command, args) => {
        spawned = [command, ...(args ?? [])]
        return { unref() {} } as ChildProcess
      }
    })
    assert.equal(again.ok, true, again.message)
    assert.equal(spawned.includes(project), true)
  })
})

describe('launchEditor', () => {
  it('opens the built Code-OSS app instead of the script that needs a newer Node', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-launch-'))
    const binary = path.join(root, '.build', 'electron', 'Code - OSS.app', 'Contents', 'MacOS', 'Code - OSS')
    await mkdir(path.dirname(binary), { recursive: true })
    await writeFile(binary, '')
    const script = path.join(root, 'scripts', 'code.sh')
    await mkdir(path.dirname(script), { recursive: true })
    await writeFile(script, '')
    const target = path.join(root, 'app')
    const project = path.join(root, 'project')
    await mkdir(project)
    let spawned: { command: string; args: string[]; cwd?: string } | null = null
    launchEditor({
      editor: script,
      extensionPath: path.join(root, 'editor-extension'),
      targetDir: target,
      projectDir: project,
      blueprintDir: path.join(root, 'blueprint'),
      spawnProcess: (command, args, options) => {
        spawned = { command, args, cwd: options.cwd }
        return { unref() {} } as ChildProcess
      }
    })
    assert.equal(spawned?.command, binary)
    assert.equal(spawned?.cwd, root)
    assert.equal(spawned?.args[0], '.')
    assert.equal(spawned?.args.includes(target), false)
    assert.equal(spawned?.args.at(-1), project)
    assert.equal(spawned?.args.includes('--disable-extension=GitHub.copilot-chat'), true)
  })
})

describe('resolveEditor', () => {
  it('uses the sibling Code-OSS script when the env path is absent', () => {
    const root = '/projects/electron-project'
    const seen: string[] = []
    const resolved = resolveEditor(root, {}, (file) => {
      seen.push(file)
      return file.endsWith(`${path.sep}vscode${path.sep}scripts${path.sep}code.sh`)
    })
    assert.equal(resolved, path.resolve(root, '../vscode/scripts/code.sh'))
    assert.match(editorMissingMessage(root), /vscode/)
  })
})
