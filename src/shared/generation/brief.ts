import { summarizeCodebase } from './codebase.js'
import type { GenerationTask } from './types.js'
import type { ToolResult } from './protocol.js'

export interface TaskBrief {
  summary: string
  diagnostics: string
}

export async function buildTaskBrief(
  call: (name: string, input: Record<string, string>) => Promise<ToolResult>,
  task: GenerationTask
): Promise<TaskBrief> {
  const tree = await call('list_tree', { path: 'src' })
  const pkg = await call('read_file', { path: 'package.json' })
  const diagnostics = await call('diagnostics', { paths: task.files.join('\n') })
  const summary = summarizeCodebase({
    packageJson: pkg.ok ? pkg.text : '',
    entries: tree.ok ? tree.text.split('\n').filter(Boolean) : []
  })
  const files = task.files.length > 0 ? `Files: ${task.files.join(', ')}` : 'Files: none'
  return { summary: [summary, files].filter(Boolean).join('\n') || 'Read the workspace.', diagnostics: diagnostics.ok ? diagnostics.text : '' }
}
