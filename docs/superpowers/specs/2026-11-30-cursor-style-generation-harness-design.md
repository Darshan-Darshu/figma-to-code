# Cursor-style generation harness

Generate runs one tool-calling loop. The approved Figma plan is the prompt. The run finishes when screenshot measurement matches the design. Planning and annotation stay as they are. There is no chat box.

## Processes

The VS Code extension spawns the generation CLI and is the only process that reads files, edits files, runs the terminal, and drives Playwright. The CLI writes JSON lines on stdout. The extension writes tool results on stdin. The `run` command calls the harness. The `task` command stays on its current loop.

The generation model is `glm-4.7-flash` through Ollama's native `tools` API. The request sets `num_ctx` to 32768. The model name comes from `OLLAMA_GENERATION_MODEL` when that variable is set, and otherwise is `glm-4.7-flash`. Annotation and planning keep the existing Ollama default.

## Scaffold

Scaffold is unchanged: create, install, structure, config, and the empty build. A failed step stops the run. Retry continues at that step. When the empty build has already passed, those steps are skipped.

After scaffold, the harness writes `src/lib/tokens/tokens.css` from the design contracts when that file does not already contain custom properties. The comment written by scaffold does not count as tokens.

## Loop

The first user message lists the screens, routes, design contracts, and the files named by the plan. The model then searches, reads, edits, and runs the allowed commands. It is not walked through the task graph.

The loop allows 100 iterations. Read-only tools in one response run together. Edits and commands run one after another. The same tool call with the same arguments is nudged at 8 repeats and stops the run at 16. Eight reads with no edit get a nudge to edit or finish. At 75%, 90%, and 95% of the iteration budget the prompt gets more urgent. Iterations 99 and 100 offer only `attempt_completion`.

Past 70% of the context budget, tool results older than the last 6 are shortened. The context budget is 70% of 32768 tokens, counted as characters at 4 characters per token.

A transport error retries that model call once, then the run blocks. Stop finishes the current tool, closes Playwright and the dev server, and leaves the files. The transcript, iteration, and edit count are saved in `generation-state.json`. Retry loads that transcript and does not repeat a scaffold step that already passed. A run that already matched returns without calling the model again.

## Tools

The model calls these tools:

- `grep_repo`, `read_file`, `list_dir`, and `glob_files`. Grep results stop at 30 matches. A file read returned to the model stops at 16,000 characters.
- `edit_file` replaces one exact snippet. Zero matches or more than one match is a miss. The model reads the file and tries again.
- `write_file` creates a file that is not there. An existing file is not replaced whole.
- `run_command` may run `npm run build`, `npm test`, and `npm install` of a real package name.
- `attempt_completion` asks to finish and carries a short summary.

The model may edit any path inside the project. `node_modules`, `.git`, `design`, and `.figma-blueprint.json` are refused. A path outside the project is refused. `git reset --hard`, `rm`, and `git push --force` are refused. The model does not receive the browser, measurement, or the dev server.

The extension keeps the existing whole-file `edit_file` for scaffold and the `task` command. Agent edits send `scope` `agent` and use exact search-replace.

## Finish

`attempt_completion` with no successful edit is rejected. Otherwise the harness runs `npm run build` when the latest successful build is older than the latest edit, starts the app, opens each screen, and measures it. Position and size must be within 4px, gap and padding within 2px, font size exact, and token colors exact. The first mismatch is appended as the next user message and the loop continues. A match ends the run. The header reads Matched.

## Trace

The Generate sidebar is one feed. The header reads Idle, Creating project, Implementing, Measuring, Matched, Blocked, or Stopped. The body shows the latest thinking line, a tool row, an edit row with added and removed counts that opens the file, the tail of a command, a measurement row, and a screenshot row that opens the PNG. The footer is Generate, Stop, Retry, or Open app. There is no task list and no text box.

## Tests

Scripted-model tests cover a stationarity stop, an ambiguous edit, completion rejected on a mismatch, and completion accepted when measurement matches. The Ollama adapter test asserts a `tools` array and `num_ctx` 32768 go out, and `tool_calls` come back. Allow-list tests accept a build, `npm test`, an install of a package name, and an edit under `src`. They refuse `rm`, a path outside the project, and `node_modules`. A view test renders a tool row, a diff row, a measurement row, and Stop, and it has no text box.

## Left out

Chat, Plan and Ask modes, subagents, SQLite memory, a second socket, and an editor inside Electron.
