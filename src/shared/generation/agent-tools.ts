export const MAX_ITERATIONS = 100
export const STATIONARITY_NUDGE = 8
export const STATIONARITY_STOP = 16
export const EXPLORE_STREAK = 8
export const IMPLEMENTATION_TURN_LIMIT = 8
export const IMPLEMENTATION_STALLED_TEXT = 'Generation stopped because no screen-code edit was applied after eight implementation turns.'
export const CONTEXT_TOKENS = 32_768
export const COMPACT_RATIO = 0.7
export const SUMMARY_RATIO = 0.85
export const KEEP_RECENT_TOOLS = 6
export const CLOSURE_ITERATIONS = 2
export const READ_LIMIT = 16_000
export const GREP_LIMIT = 30
export const CHARS_PER_TOKEN = 4

export const SEARCH_SCATTER = 6
export const REPEAT_ISSUE = 3

export const READ_ONLY_TOOLS = new Set(['grep_repo', 'read_file', 'list_dir', 'glob_files', 'get_screen', 'get_nodes', 'read_region'])

export interface AgentToolCall {
  id: string
  name: string
  arguments: Record<string, string>
  thoughtSignature?: string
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
  tool('get_screen', 'Read one screen: its visible text, frame size, fields, actions, and section ids.', {
    screenId: stringParam('Screen id from the design brief.')
  }, ['screenId']),
  tool('get_nodes', 'Read the text, auto-layout, and positioned nodes in one section. Omit parentId to list the top sections. Vectors and empty wrappers stay on read_region.', {
    screenId: stringParam('Screen id from the design brief.'),
    parentId: stringParam('Section node id or class. Leave empty for the top sections.')
  }, ['screenId']),
  tool('read_region', 'Read one design node and its latest measurement issue.', {
    screenId: stringParam('Screen id from the design brief.'),
    nodeId: stringParam('Node id from get_nodes.')
  }, ['screenId', 'nodeId']),
  tool('grep_repo', 'Search the project for a pattern. Pass glob to limit the files. Results stop at 30 matches.', {
    pattern: stringParam('Text or regular expression to find.'),
    path: stringParam('Directory or file to search. Use . for the project root.'),
    glob: stringParam('Optional glob such as src/**/*.tsx.')
  }, ['pattern']),
  tool('read_file', 'Read a project file. Pass start and end to read that inclusive range. A call returns at most 200 lines. Each line starts with its file line number and a pipe. That prefix is not part of the file. Do not copy it into old_string or new_string.', {
    path: stringParam('Path relative to the project root.'),
    start: stringParam('Optional 1-based line.'),
    end: stringParam('Optional inclusive end line. The range is capped at 200 lines.')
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
  tool('write_file', 'Create a file. It can replace a file this run already created.', {
    path: stringParam('Path relative to the project root.'),
    contents: stringParam('Full file contents.')
  }, ['path', 'contents']),
  tool('diagnostics', 'Read TypeScript errors for the named files. Use this while editing.', {
    paths: stringParam('Project paths separated by newlines.')
  }, ['paths']),
  tool('measure_screen', 'Build if needed, open one screen, and report layout and pixel differences. This does not finish the run.', {
    screenId: stringParam('Screen id from the design brief.')
  }, ['screenId']),
  tool('run_command', 'Run npm run build, npm test, or npm install of one package.', {
    command: stringParam('The full command, for example npm run build.')
  }, ['command']),
  tool('attempt_completion', 'Finish after measure_screen passes. This runs the full build and measures every screen.', {
    summary: stringParam('What was implemented.')
  }, ['summary'])
]

export function agentTools(closure: boolean, implementationRequired = false): ToolDefinition[] {
  if (closure) return AGENT_TOOLS.filter((item) => item.function.name === 'attempt_completion')
  if (implementationRequired) return AGENT_TOOLS.filter((item) => !READ_ONLY_TOOLS.has(item.function.name) || item.function.name === 'read_file')
  return AGENT_TOOLS
}

export function contextBudget(): number {
  return Math.floor(CONTEXT_TOKENS * CHARS_PER_TOKEN * COMPACT_RATIO)
}

export function summaryBudget(): number {
  return Math.floor(CONTEXT_TOKENS * CHARS_PER_TOKEN * SUMMARY_RATIO)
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

export function searchScatter(names: string[], fingerprints: string[]): boolean {
  if (names.length < SEARCH_SCATTER || fingerprints.length < SEARCH_SCATTER) return false
  const recentNames = names.slice(-SEARCH_SCATTER)
  if (!recentNames.every((name) => name === 'grep_repo')) return false
  const patterns = fingerprints.slice(-SEARCH_SCATTER).map((fingerprint) => {
    const match = fingerprint.match(/(?:^|&)pattern=([^&]*)/)
    return match?.[1] ?? fingerprint
  })
  return new Set(patterns).size === patterns.length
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
  const shrunk = shrinkHistory(messages, budget)
  if (estimate(shrunk) <= summaryBudget()) return shrunk
  return summarizePrefix(shrunk)
}

function shrinkHistory(messages: AgentMessage[], budget: number): AgentMessage[] {
  if (estimate(messages) <= budget) return messages
  const toolIndexes = messages.flatMap((message, index) => message.role === 'tool' ? [index] : [])
  const keepTools = new Set(toolIndexes.slice(-KEEP_RECENT_TOOLS))
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role === 'tool' && message.content.includes('error TS')) {
      keepTools.add(index)
      break
    }
  }
  const freshEdits = freshEditKeys(messages)
  const keepEdits = new Set(freshEdits.slice(-KEEP_RECENT_TOOLS))
  return messages.map((message, index) => {
    let next = message
    if (message.role === 'tool' && !keepTools.has(index) && message.content.length > 400 && !message.content.endsWith('\n…truncated')) {
      next = { ...message, content: `${message.content.slice(0, 400)}\n…truncated` }
    }
    if (next.toolCalls?.some((call) => isFreshEdit(call))) {
      next = {
        ...next,
        toolCalls: next.toolCalls.map((call, callIndex) => keepEdits.has(`${index}:${callIndex}`) ? call : shrinkCall(call))
      }
    }
    return next
  })
}

function freshEditKeys(messages: AgentMessage[]): string[] {
  const keys: string[] = []
  messages.forEach((message, index) => {
    message.toolCalls?.forEach((call, callIndex) => {
      if (isFreshEdit(call)) keys.push(`${index}:${callIndex}`)
    })
  })
  return keys
}

function isFreshEdit(call: AgentToolCall): boolean {
  if (call.name === 'edit_file') return typeof call.arguments.old_string === 'string' || typeof call.arguments.new_string === 'string'
  if (call.name === 'write_file') return typeof call.arguments.contents === 'string'
  return false
}

function shrinkCall(call: AgentToolCall): AgentToolCall {
  if (call.name === 'edit_file' && isFreshEdit(call)) {
    const path = call.arguments.path ?? ''
    return { ...call, arguments: { path, note: `Edited ${path || 'a file'}.` } }
  }
  if (call.name === 'write_file' && isFreshEdit(call)) {
    const path = call.arguments.path ?? ''
    return { ...call, arguments: { path, note: `Wrote ${path || 'a file'}.` } }
  }
  return call
}

function summarizePrefix(messages: AgentMessage[]): AgentMessage[] {
  const start = tailStart(messages)
  if (start <= 0) return messages
  const head = messages.slice(0, start)
  const pinned = head.filter((message) => message.role === 'system' || (message.role === 'user' && message.name === 'design_context'))
  const dropped = head.filter((message) => !pinned.includes(message))
  if (dropped.length === 0) return messages
  return [...pinned, { role: 'user', content: summaryText(dropped, messages) }, ...messages.slice(start)]
}

function tailStart(messages: AgentMessage[]): number {
  const starts: number[] = []
  const toolIndexes = messages.flatMap((message, index) => message.role === 'tool' ? [index] : [])
  if (toolIndexes.length > KEEP_RECENT_TOOLS) {
    let start = toolIndexes[toolIndexes.length - KEEP_RECENT_TOOLS] ?? 0
    if (start > 0 && messages[start - 1]?.role === 'assistant') start -= 1
    starts.push(start)
  }
  const editIndexes = messages.flatMap((message, index) => message.toolCalls?.some((call) => call.name === 'edit_file' || call.name === 'write_file') ? [index] : [])
  if (editIndexes.length > KEEP_RECENT_TOOLS) starts.push(editIndexes[editIndexes.length - KEEP_RECENT_TOOLS] ?? 0)
  if (starts.length === 0) return 0
  return Math.min(...starts)
}

function summaryText(dropped: AgentMessage[], all: AgentMessage[]): string {
  const files: string[] = []
  for (const message of dropped) {
    for (const call of message.toolCalls ?? []) {
      if ((call.name === 'edit_file' || call.name === 'write_file') && call.arguments.path) files.push(call.arguments.path)
    }
  }
  const error = latestError(all)
  return [
    'Earlier turns were compacted.',
    files.length > 0 ? `Files edited:\n${[...new Set(files)].join('\n')}` : '',
    error ? `Latest error:\n${error}` : ''
  ].filter(Boolean).join('\n\n')
}

function latestError(messages: AgentMessage[]): string {
  let found = ''
  for (const message of messages) {
    if (message.role !== 'tool') continue
    if (/error TS|error during build|lightningcss|expected .+actual|could not be measured|The project check failed|';' expected|Declaration or statement expected/i.test(message.content)) {
      found = message.content
    }
  }
  if (found.length <= 1500) return found
  const index = found.search(/error TS/i)
  if (index < 0) return found.slice(0, 1500)
  return found.slice(Math.max(0, index - 200), Math.max(0, index - 200) + 1500)
}

export function checkFailedText(content: string): boolean {
  return /error TS|error during build|lightningcss|The project check failed/i.test(content)
}

export function latestCheckFailed(messages: AgentMessage[]): boolean {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role !== 'tool') continue
    return checkFailedText(message.content)
  }
  return false
}

export function buildStillFailingText(issue: string): string {
  const named = issue.match(/([\w./-]+\.css:\d+)/)
  const target = named?.[1] ?? 'the file named in the error'
  return `attempt_completion was rejected because the build is still failing. Edit ${target}.`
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
export const SEARCH_SCATTER_TEXT = 'Several narrow searches missed. Pass a glob to grep_repo or read the file you already found.'
export const REPEAT_ISSUE_TEXT = 'The same measurement issue came back three times. Call read_region for that node and edit it.'
export const NO_EDIT_TEXT = 'attempt_completion was rejected because no edit has succeeded.'
export const CLOSURE_TEXT = 'Only attempt_completion is available on this iteration.'
export const TIMEOUT_TEXT = 'The model call timed out.'
export const BUILD_FAILED_TEXT = 'The project check failed. Edit the lines shown in the error.'
