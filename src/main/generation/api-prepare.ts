import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { apiContextText, type ApiContextInput } from '../../shared/generation/api-source.js'
import { editorMissingMessage, launchEditor, resolveEditor } from './launch.js'

export async function prepareApiEditor(options: {
  root: string
  projectRoot: string
  input: ApiContextInput
  env?: NodeJS.ProcessEnv
  launch?: typeof launchEditor
}): Promise<{ blueprintDir: string; targetDir: string }> {
  const input = { ...options.input, target: await realpath(options.input.target) }
  if (!input.reviewed) throw new Error('Review the API context before opening the editor.')
  const text = apiContextText(input)
  const key = createHash('sha256').update(input.target).digest('hex')
  const blueprintDir = path.join(options.root, 'api', key)
  const pointerFile = path.join(input.target, '.figma-blueprint.json')
  try {
    if ((await lstat(pointerFile)).isSymbolicLink()) throw new Error('The project pointer cannot be a symbolic link.')
    const pointer = JSON.parse(await readFile(pointerFile, 'utf8')) as { blueprintDir?: string }
    if (pointer.blueprintDir !== blueprintDir) throw new Error('This folder belongs to another UI/API project. Select a different folder.')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const editor = resolveEditor(options.projectRoot, options.env)
  if (!editor) throw new Error(editorMissingMessage(options.projectRoot))
  const extensionPath = path.join(options.projectRoot, 'editor-extension')
  if (!existsSync(extensionPath)) throw new Error('The generation extension is missing.')
  await mkdir(path.join(blueprintDir, 'source'), { recursive: true })
  const previous = await readFile(path.join(blueprintDir, 'source', 'api-input.json'), 'utf8').then(JSON.parse).catch(() => null) as ApiContextInput | null
  if (previous?.framework) input.framework = previous.framework
  await writeFile(path.join(blueprintDir, 'source', 'api-input.json'), JSON.stringify(input))
  await writeFile(path.join(blueprintDir, 'source', 'api-context.md'), text)
  await writeFile(pointerFile, JSON.stringify({ blueprintDir }))
  ;(options.launch ?? launchEditor)({ editor, extensionPath, targetDir: input.target, projectDir: input.target, blueprintDir, env: options.env })
  return { blueprintDir, targetDir: input.target }
}