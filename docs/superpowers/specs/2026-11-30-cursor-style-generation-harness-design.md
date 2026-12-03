# Cursor-style generation harness

Generate runs one tool-calling loop. The approved Figma plan is the prompt. The run finishes when screenshot measurement matches the design. Planning and annotation stay as they are. There is no chat box.

## Processes

The VS Code extension spawns the generation CLI and is the only process that reads files, edits files, runs the terminal, and drives Playwright. The CLI writes JSON lines on stdout. The extension writes tool results on stdin. The `run` command calls the harness. The `task` command stays on its current loop.

The generation model is `glm-4.7-flash` through Ollama's native `tools` API. The request sets `num_ctx` to 32768. The model name comes from `OLLAMA_GENERATION_MODEL` when that variable is set, and otherwise is `glm-4.7-flash`. Annotation and planning keep the existing Ollama default.

## Scaffold

Scaffold is unchanged: create, install, structure, config, and the empty build. A failed step stops the run. Retry continues at that step. When the empty build has already passed, those steps are skipped.

After scaffold, the harness writes the Figma token block in `src/lib/tokens/tokens.css`. A later run replaces that marked block and leaves the rest of the file. Space, radius, line-height, and letter-spacing names are whole-pixel idents. Font size stays exact, and a fractional font size uses a hyphen instead of a dot in the name.

## Loop

The first user message is a short design brief: screen id, name, route, and frame size, the recorded visible text, the framework and packages, then the API operation ids, project rules, and the files named by the plan. The default frame is what must be visible. The model calls `get_screen`, `get_nodes`, and `read_region` for the section it is editing. It is not walked through the task graph.

The loop allows 100 iterations. Read-only tools in one response run together. Edits, diagnostics, measurement, and commands run one after another. The same tool call with the same arguments is nudged at 8 repeats and stops the run at 16. Every `attempt_completion` counts as that same call, whatever summary it carries. Eight reads with no edit get a nudge to edit or finish. Six `grep_repo` calls in a row with different patterns get a nudge to pass a glob or read the file already found. At 75%, 90%, and 95% of the iteration budget the prompt gets more urgent. Iterations 99 and 100 offer only `attempt_completion`.

Past 70% of the context budget, tool results older than the last 6 are shortened. The design brief stays pinned. The context budget is 70% of 32768 tokens, counted as characters at 4 characters per token.

A transport error retries that model call once, then the run blocks. Stop finishes the current tool, closes Playwright and the dev server, and leaves the files. The transcript, iteration, edit count, and files created in the run are saved in `generation-state.json`. Retry loads that transcript and does not repeat a scaffold step that already passed. A run that already matched is measured again. A stale match returns to the loop.

## Tools

The model calls these tools:

- `get_screen`, `get_nodes`, and `read_region` read the approved design. They do not return screenshot bytes. `get_screen` includes the visible text and the frame size. `get_nodes` returns text, auto-layout, and positioned nodes. A vector or an empty wrapper is read with `read_region`. Position is set on `[data-node="the node id"]`. The shared class is only for the repeated look.
- `grep_repo`, `read_file`, `list_dir`, and `glob_files`. Grep accepts a glob and stops at 30 matches. A file read accepts an inclusive end line and stops at 200 lines. Each line returned to the model starts with its file line number and a pipe. That prefix is not part of the file. A file read returned to the model stops at 16,000 characters.
- `edit_file` replaces one exact snippet. Zero matches or more than one match is a miss. The model reads the file and tries again.
- `write_file` creates a file. It may replace a file this run already created. Any other existing file is refused.
- `diagnostics` reads TypeScript errors for the named files.
- `measure_screen` checks one screen and returns the shared visual verdict. It does not finish the run.
- `run_command` may run `npm run build`, `npm test`, and `npm install` of a real package name.
- `attempt_completion` asks to finish and carries a short summary. It runs the same verdict for every screen.

The model may edit any path inside the project. `node_modules`, `.git`, `design`, and `.figma-blueprint.json` are refused. A path outside the project is refused. `git reset --hard`, `rm`, and `git push --force` are refused. The model does not receive the browser or the dev server. Measurement goes through `measure_screen` and `attempt_completion`.

The extension keeps the existing whole-file `edit_file` for scaffold and the `task` command. Agent edits send `scope` `agent` and use exact search-replace.

## Finish

`attempt_completion` with no successful edit is rejected. A second `attempt_completion` is rejected until a file changes when the previous one failed the build. Otherwise the harness runs `npm run build` when the latest successful build is older than the latest edit, starts the app, opens each screen, and measures it. A CSS build error that names no file is returned with the file and the invalid custom property. Position and size must be within 4px, gap and padding within 2px, font size exact, and token colors exact. Up to 8 layout issues are returned and pixels are skipped. With no layout issue, a pixel difference at or under 0.5% passes. Above 0.5% and at or under 8%, the vision judge decides. Above 8%, or a missing comparison, the screen fails. The same issue three times tells the model to call `read_region` and edit that node. A failed verdict is the next tool result and the loop continues. A match ends the run. The header reads Matched. The task loop uses this same verdict.

## Trace

The Generate sidebar is one feed. The header reads Idle, Creating project, Implementing, Measuring, Matched, Blocked, or Stopped. The body shows the latest thinking line, a tool row, an edit row with added and removed counts that opens the file, the tail of a command, a measurement row, and a screenshot row that opens the PNG. The footer is Generate, Stop, Retry, or Open app. There is no task list and no text box.

## Tests

Scripted-model tests cover a stationarity stop, an ambiguous edit, completion rejected on a mismatch, and completion accepted when measurement matches. The Ollama adapter test asserts a `tools` array and `num_ctx` 32768 go out, and `tool_calls` come back. Allow-list tests accept a build, `npm test`, an install of a package name, and an edit under `src`. They refuse `rm`, a path outside the project, and `node_modules`. A view test renders a tool row, a diff row, a measurement row, and Stop, and it has no text box.

## Left out

Chat, Plan and Ask modes, subagents, SQLite memory, a second socket, and an editor inside Electron.
