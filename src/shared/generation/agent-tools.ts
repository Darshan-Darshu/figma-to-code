export const MAX_ITERATIONS = 100
export const STATIONARITY_NUDGE = 8
export const STATIONARITY_STOP = 16
export const EXPLORE_STREAK = 8
export const CONTEXT_TOKENS = 32_768
export const COMPACT_RATIO = 0.7
export const KEEP_RECENT_TOOLS = 6
export const CLOSURE_ITERATIONS = 2
export const READ_LIMIT = 16_000
export const GREP_LIMIT = 30
export const CHARS_PER_TOKEN = 4

export const READ_ONLY_TOOLS = new Set(['grep_repo', 'read_file', 'list_dir', 'glob_files'])

export interface AgentToolCall {
  id: string
  name: string
  arguments: Record<string, string>
}

export interface AgentMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  toolCalls?: AgentToolCall[]
  name?: string
  toolCallId?: string
}

export interface AgentTurn {
  content: string
  toolCalls: AgentToolCall[]
  failed?: boolean
  timedOut?: boolean
  message?: string
}

export interface ToolDefinition {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: {
      type: 'object'
      properties: Record<string, { type: 'string'; description: string }>
      required: string[]
    }
  }
}

const stringParam = (description: string) => ({ type: 'string' as const, description })

function tool(name: string, description: string, properties: Record<string, { type: 'string'; description: string }>, required: string[]): ToolDefinition {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } }
}

export const AGENT_TOOLS: ToolDefinition[] = [
  tool('grep_repo', 'Search the project for a pattern. Results stop at 30 matches.', {
    pattern: stringParam('Text or regular expression to find.'),
    path: stringParam('Directory to search. Use . for the project root.')
  }, ['pattern']),
  tool('read_file', 'Read a project file. Long files are truncated.', {
    path: stringParam('Path relative to the project root.')
  }, ['path']),
  tool('list_dir', 'List the immediate children of a directory.', {
    path: stringParam('Directory relative to the project root. Use . for the root.')
  }, ['path']),
  tool('glob_files', 'Find files by a glob such as src/**/*.tsx.', {
    pattern: stringParam('Glob relative to the project root.')
  }, ['pattern']),
  tool('edit_file', 'Replace one exact snippet. The snippet must appear once.', {
    path: stringParam('Path relative to the project root.'),
    old_string: stringParam('Exact text to replace, including enough surrounding lines to be unique.'),
    new_string: stringParam('Replacement text.')
  }, ['path', 'old_string', 'new_string']),
  tool('write_file', 'Create a file that does not exist yet.', {
    path: stringParam('Path relative to the project root.'),
    contents: stringParam('Full file contents.')
  }, ['path', 'contents']),
  tool('run_command', 'Run npm run build, npm test, or npm install of one package.', {
    command: stringParam('The full command, for example npm run build.')
  }, ['command']),
  tool('attempt_completion', 'Ask to finish after the screens are implemented.', {
    summary: stringParam('What was implemented.')
  }, ['summary'])
]

export function agentTools(closure: boolean): ToolDefinition[] {
  if (!closure) return AGENT_TOOLS
  return AGENT_TOOLS.filter((item) => item.function.name === 'attempt_completion')
}

export function contextBudget(): number {
  return Math.floor(CONTEXT_TOKENS * CHARS_PER_TOKEN * COMPACT_RATIO)
}

export function toolFingerprint(call: AgentToolCall): string {
  const keys = Object.keys(call.arguments).sort()
  const args = keys.map((key) => `${key}=${call.arguments[key] ?? ''}`).join('&')
  return `${call.name}?${args}`
}

export function stationarityAction(fingerprints: string[]): 'ok' | 'nudge' | 'stop' {
  if (fingerprints.length === 0) return 'ok'
  const last = fingerprints[fingerprints.length - 1] ?? ''
  let count = 0
  for (let index = fingerprints.length - 1; index >= 0; index -= 1) {
    if (fingerprints[index] !== last) break
    count += 1
  }
  if (count >= STATIONARITY_STOP) return 'stop'
  if (count >= STATIONARITY_NUDGE) return 'nudge'
  return 'ok'
}

export function explorationStreak(names: string[]): boolean {
  if (names.length < EXPLORE_STREAK) return false
  return names.slice(-EXPLORE_STREAK).every((name) => READ_ONLY_TOOLS.has(name))
}

export function iterationNudge(iteration: number, max = MAX_ITERATIONS): string | null {
  const ratio = iteration / max
  if (ratio >= 0.95) return 'This is the last stretch. Fix the latest measurement or call attempt_completion.'
  if (ratio >= 0.9) return 'The iteration budget is nearly gone. Edit the mismatch or call attempt_completion.'
  if (ratio >= 0.75) return 'Most of the iteration budget is gone. Stop reading and edit the screens.'
  return null
}

export function closureOnly(iteration: number, max = MAX_ITERATIONS): boolean {
  return iteration > max - CLOSURE_ITERATIONS
}

export function truncateToolResult(name: string, text: string): string {
  if (name === 'grep_repo') {
    const lines = text.split('\n').filter((line) => line.length > 0)
    if (lines.length <= GREP_LIMIT) return text
    return `${lines.slice(0, GREP_LIMIT).join('\n')}\n${GREP_LIMIT} matches shown.`
  }
  if (text.length <= READ_LIMIT) return text
  return `${text.slice(0, READ_LIMIT)}\n…truncated`
}

export function compactMessages(messages: AgentMessage[], budget = contextBudget()): AgentMessage[] {
  if (estimate(messages) <= budget) return messages
  const toolIndexes = messages.flatMap((message, index) => message.role === 'tool' ? [index] : [])
  const keep = new Set(toolIndexes.slice(-KEEP_RECENT_TOOLS))
  return messages.map((message, index) => {
    if (message.role !== 'tool' || keep.has(index) || message.content.length <= 400) return message
    return { ...message, content: `${message.content.slice(0, 400)}\n…truncated` }
  })
}

export function splitCommand(line: string): { command: string; args: string[] } | null {
  const parts = line.trim().split(/\s+/).filter(Boolean)
  const command = parts[0]
  if (!command) return null
  return { command, args: parts.slice(1) }
}

export function estimate(messages: AgentMessage[]): number {
  return JSON.stringify(messages).length
}

export const STATIONARITY_NUDGE_TEXT = 'The same tool call was repeated. Read a different file or edit the screen.'
export const EXPLORE_NUDGE_TEXT = 'You have enough context. Edit a file or call attempt_completion.'
export const NO_EDIT_TEXT = 'attempt_completion was rejected because no edit has succeeded.'
export const CLOSURE_TEXT = 'Only attempt_completion is available on this iteration.'
