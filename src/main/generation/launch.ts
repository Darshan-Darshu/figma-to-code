import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

export function resolveEditor(projectRoot: string, env: NodeJS.ProcessEnv = process.env, exists: (file: string) => boolean = existsSync): string | null {
  const configured = env.FIGMA_CODE_EDITOR?.trim()
  if (configured && exists(configured)) return configured
  for (const relative of ['../vscode/scripts/code.sh', '../vscode/scripts/code']) {
    const candidate = path.resolve(projectRoot, relative)
    if (exists(candidate)) return candidate
  }
  return null
}

export function launchEditor(input: {
  editor: string
  extensionPath: string
  targetDir: string
  blueprintDir: string
  projectDir: string
  env?: NodeJS.ProcessEnv
  spawnProcess?: typeof spawn
}): void {
  const run = input.spawnProcess ?? spawn
  const env = editorEnvironment(input.env, input.blueprintDir, input.projectDir)
  const built = builtEditor(input.editor)
  const child = built
    ? run(built.binary, ['.', '--disable-extension=vscode.vscode-api-tests', '--disable-extension=GitHub.copilot-chat', '--extensionDevelopmentPath', input.extensionPath, input.projectDir], {
      cwd: built.root,
      detached: true,
      stdio: 'ignore',
      env
    })
    : run(input.editor, ['--disable-extension=GitHub.copilot-chat', '--extensionDevelopmentPath', input.extensionPath, input.projectDir], {
      detached: true,
      stdio: 'ignore',
      env: { ...env, VSCODE_SKIP_PRELAUNCH: '1' }
    })
  child.unref()
}

function editorEnvironment(base: NodeJS.ProcessEnv | undefined, blueprintDir: string, projectDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...(base ?? process.env),
    FIGMA_BLUEPRINT: blueprintDir,
    FIGMA_PROJECT: projectDir,
    NODE_ENV: 'development',
    VSCODE_DEV: '1',
    VSCODE_CLI: '1'
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ATOM_SHELL_INTERNAL_RUN_AS_NODE
  return env
}

function builtEditor(script: string): { root: string; binary: string } | null {
  const name = path.basename(script)
  if (name !== 'code.sh' && name !== 'code') return null
  const root = path.resolve(path.dirname(script), '..')
  const binary = path.join(root, '.build', 'electron', 'Code - OSS.app', 'Contents', 'MacOS', 'Code - OSS')
  return existsSync(binary) ? { root, binary } : null
}

export function editorMissingMessage(projectRoot: string): string {
  return `Build VS Code open source beside this project at ${path.resolve(projectRoot, '../vscode')}, or set FIGMA_CODE_EDITOR to the Code-OSS script.`
}
