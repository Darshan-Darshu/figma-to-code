import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { linkProjectFolder, publishPlanDocs, removeGeneratedPlanDocs } from './publish.ts'

describe('publishPlanDocs', () => {
  it('removes only owned Markdown and rejects traversal and symlink escapes', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-cleanup-'))
    await mkdir(path.join(root, 'docs'), { recursive: true })
    await writeFile(path.join(root, 'docs/PROJECT_SPEC.md'), 'generated')
    await writeFile(path.join(root, 'docs/notes.md'), 'personal')
    await writeFile(path.join(root, 'outside.md'), 'outside')
    await assert.rejects(removeGeneratedPlanDocs(root, ['PROJECT_SPEC.md', '../outside.md']), /Invalid/)
    assert.equal(await readFile(path.join(root, 'docs/PROJECT_SPEC.md'), 'utf8'), 'generated')
    await symlink(path.join(root, 'outside.md'), path.join(root, 'docs/link.md'))
    await assert.rejects(removeGeneratedPlanDocs(root, ['link.md']), /symbolic links/)
    await removeGeneratedPlanDocs(root, ['PROJECT_SPEC.md', 'specs/missing.md'])
    await assert.rejects(readFile(path.join(root, 'docs/PROJECT_SPEC.md')), { code: 'ENOENT' })
    assert.equal(await readFile(path.join(root, 'docs/notes.md'), 'utf8'), 'personal')
    assert.equal(await readFile(path.join(root, 'outside.md'), 'utf8'), 'outside')
  })

  it('copies the plan markdown and leaves the contracts in the blueprint', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-publish-'))
    const blueprint = path.join(root, 'blueprint')
    const target = path.join(root, 'project')
    await mkdir(path.join(blueprint, 'specs'), { recursive: true })
    await mkdir(path.join(blueprint, 'planning'), { recursive: true })
    await mkdir(path.join(blueprint, 'generation'), { recursive: true })
    await mkdir(path.join(blueprint, 'contracts'), { recursive: true })
    await mkdir(path.join(blueprint, 'source'), { recursive: true })
    await writeFile(path.join(blueprint, 'PROJECT_SPEC.md'), '# Plan\n')
    await writeFile(path.join(blueprint, 'specs', 'product-requirements.md'), '# Requirements\n')
    await writeFile(path.join(blueprint, 'planning', 'task-graph.json'), '{}\n')
    await writeFile(path.join(blueprint, 'generation', 'generation-rules.md'), '# Rules\n')
    await writeFile(path.join(blueprint, 'contracts', 'project-spec.json'), '{}\n')
    await writeFile(path.join(blueprint, 'source', 'compile-input.json'), '{}\n')
    await mkdir(target)
    await writeFile(path.join(target, 'keep.txt'), 'stay\n')
    await publishPlanDocs(blueprint, target)
    assert.equal(await readFile(path.join(target, 'docs', 'PROJECT_SPEC.md'), 'utf8'), '# Plan\n')
    assert.equal(await readFile(path.join(target, 'docs', 'specs', 'product-requirements.md'), 'utf8'), '# Requirements\n')
    assert.equal(await readFile(path.join(target, 'docs', 'generation', 'generation-rules.md'), 'utf8'), '# Rules\n')
    assert.equal(await readFile(path.join(target, 'keep.txt'), 'utf8'), 'stay\n')
    await assert.rejects(readFile(path.join(target, 'PROJECT_SPEC.md'), 'utf8'))
    await assert.rejects(readFile(path.join(target, 'docs', 'planning', 'task-graph.json'), 'utf8'))
    await assert.rejects(readFile(path.join(target, 'contracts', 'project-spec.json'), 'utf8'))
    await assert.rejects(readFile(path.join(target, 'source', 'compile-input.json'), 'utf8'))
    const pointer = JSON.parse(await readFile(path.join(target, '.figma-blueprint.json'), 'utf8')) as { blueprintDir: string }
    assert.equal(pointer.blueprintDir, blueprint)
  })

  it('records the blueprint pointer and does not create docs', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'generation-link-'))
    const blueprint = path.join(root, 'blueprint')
    const target = path.join(root, 'project')
    await mkdir(blueprint)
    await mkdir(target)
    await writeFile(path.join(target, 'keep.txt'), 'stay\n')
    await linkProjectFolder(blueprint, target)
    const pointer = JSON.parse(await readFile(path.join(target, '.figma-blueprint.json'), 'utf8')) as { blueprintDir: string }
    assert.equal(pointer.blueprintDir, blueprint)
    assert.equal(await readFile(path.join(target, 'keep.txt'), 'utf8'), 'stay\n')
    await assert.rejects(readFile(path.join(target, 'docs', 'PROJECT_SPEC.md'), 'utf8'))
  })
})
