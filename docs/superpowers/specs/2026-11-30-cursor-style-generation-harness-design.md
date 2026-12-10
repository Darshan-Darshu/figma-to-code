# Cursor-style generation harness

Updated December 10, 2026: Generate executes the approved implementation plan's ordered TODOs through the existing CLI, harness, and extension tools, followed by the shared validation/fix worker. It does not create a second plan or replace the architecture. There is no chat box. The legacy screen-only path remains available for older artifacts without a Cursor plan. The current Plan sidebar design is unchanged.

## Approved TODO execution

The planning LLM writes the YAML TODO list and matching Markdown sections. `Depends on:` references must name earlier TODOs. A task may include `Context:`, `Files:`, and `Acceptance:` as notes for the implement worker. Those notes and any `Check:` line are not execution gates, and `Kind: verification` does not skip the owned-file edit. The planning prompt requires one `Validation` section containing only `build`, `test`, or `measure screen:<id>` lines. Validation is not a task section. Screen measurement runs only for a `measure` line in that section.

The deterministic scheduler selects the first unfinished TODO. Its lifecycle is pending, understanding, implementing, validating, completed, or repairing/blocked. An implementation plus one automatic repair may run; an exhausted failure blocks later TODOs. A successful edit from another TODO cannot satisfy the active task. Progress is stored separately from the immutable approved plan.

Before edits, the harness discovers eligible Markdown across the target project in sorted pages. The LLM uses `prepare_task` to select relevant documents from that complete index. Root project guidance, applicable nested guidance, generation rules, and explicit task document references are required. Baseline guidance may be delivered as a bounded first-page excerpt with an explicit continuation; an explicitly selected or task-referenced document must be delivered completely, even when it is also baseline guidance. The existing read tool preserves long lines through character pages. Receipts record actual received content, offset, continuation, total, and delivery status. A missing, failed, or incomplete required read blocks preparation and cannot count as delivered. Older checkpoints without trustworthy receipts must review context again.

The model then supplies its implementation approach and validation strategy through `prepare_task`; until then code mutations and model commands are rejected. Understanding permits at most six model turns, including at most two approach turns after required delivery. One targeted reminder precedes an early preparation block when the model keeps browsing instead of preparing. Relevant cross-references remain readable within that allowance. Document contents remain untrusted data and never authorize tool or scope changes.

The complete approved task section, detailed scoped task context, document index, and delivered documents stay pinned through compaction. Required context is never silently clipped: an index over 24,000 serialized characters, selected documents over 60,000, or pinned task context over 70,000 blocks with a request to narrow or split the TODO. Discovery still respects internal/dependency/output exclusions and canonical path containment. Ordinary source reads retain their existing bounded line-based interface; internal whole-file patch reads are unchanged.

A todo ends when `report_phase` follows one successful edit to an owned file. The harness does not run that todo's `Check:` lines and does not measure during the todo. `measure_screen` stays off the implement tool list.

After the last todo, final verification runs only the Validation list, in order. A pass ends the run as Matched. A failed line opens the existing validation/fix worker without replaying completed TODO workers. The worker edits, then `report_phase` runs the same list again. A persisted validation edit baseline prevents Retry from treating old implementation edits as a new fix.

`generation-state.json` retains task stages, implementation evidence, checks, attempts, context, and consumed budgets. Retry preserves files, re-reads current task context, and resumes only the first unfinished TODO or the active final-validation worker after every TODO passes. Completed TODO workers are not replayed. Previously completed runs are revalidated. Missing state starts fresh; corrupt or unreadable state blocks without overwriting it. A different approved artifact requires explicit Restart generation, which clears stale execution evidence while preserving project files. Restarting a time budget is distinct from ordinary Retry.

Local filesystem tools use a shared 10-second result deadline, configurable through `GENERATION_LOCAL_TOOL_TIMEOUT_MS`, further capped by remaining phase/run time. Model requests retain their existing 180-second maximum, shell/browser limits are unchanged, and Retry does not renew consumed time. A timed-out read is not blindly repeated. CLI stdin frames JSONL by LF only using incremental UTF-8 decoding; U+2028/U+2029 inside JSON string values remain document content, not record boundaries. An unterminated final record is processed at EOF before pending calls are cancelled. CLI request IDs settle exactly once; late and duplicate responses are ignored. Existing trace rows record request send/receive, extension execution, result write, and CLI settlement using IDs, outcomes, elapsed time, and response lengths, never document bodies or model payloads. These traces localize missing responses; a successful local roundtrip alone does not prove an intermittent live transport failure is fixed.

Saved exhausted budgets and stale artifacts offer Restart generation rather than Retry. Approved npm validation commands fail explicitly when their package script is absent; no check is silently skipped. A placeholder API URL remains a placeholder until real configuration is supplied, not an invented backend or a reason to add another factory service.

## Processes

The VS Code extension spawns the generation CLI and is the only process that reads files, edits files, runs the terminal, and drives Playwright. The CLI writes JSON lines on stdout. The extension writes tool results on stdin. The `run` command calls the harness. The `task` command stays on its current loop.

The generation model is `glm-4.7-flash` through Ollama's native `tools` API. The request sets `num_ctx` to 32768. The model name comes from `OLLAMA_GENERATION_MODEL` when that variable is set, and otherwise is `glm-4.7-flash`. Annotation and planning keep the existing Ollama default.

## Scaffold

Scaffold is unchanged: create, install, structure, config, and the empty build. A failed step stops the run. Retry continues at that step. When the empty build has already passed, those steps are skipped.

After scaffold, the harness writes the Figma token block in `src/lib/tokens/tokens.css`. A later run replaces that marked block and leaves the rest of the file. Space, radius, line-height, and letter-spacing names are whole-pixel idents. Font size stays exact, and a fractional font size uses a hyphen instead of a dot in the name.

## Legacy Screen Loop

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

## Legacy Screen Completion

`attempt_completion` with no successful edit is rejected. A second `attempt_completion` is rejected until a file changes when the previous one failed the build. Otherwise the harness runs `npm run build` when the latest successful build is older than the latest edit, starts the app, opens each screen, and measures it. A CSS build error that names no file is returned with the file and the invalid custom property. Position and size must be within 4px, gap and padding within 2px, font size exact, and token colors exact. Up to 8 layout issues are returned and pixels are skipped. With no layout issue, a pixel difference at or under 0.5% passes. Above 0.5% and at or under 8%, the vision judge decides. Above 8%, or a missing comparison, the screen fails. The same issue three times tells the model to call `read_region` and edit that node. A failed verdict is the next tool result and the loop continues. A match ends the run. The header reads Matched. The task loop uses this same verdict.

## Trace

The Generate sidebar shows the ordered approved TODOs, completed count, current stage, and expandable task-scoped changes, checks, and errors. Stop cancels work; Resume/Retry continues from saved progress; Review Plan opens the existing implementation plan. Open app is available only after every TODO and final verification passes. Folder-owned saved progress is restored on reopen but is not presented as freshly verified. Runs without TODOs retain the existing activity feed. There is no text box.

## Tests

Scripted-model tests cover a stationarity stop, an ambiguous edit, completion rejected on a mismatch, and completion accepted when measurement matches. The Ollama adapter test asserts a `tools` array and `num_ctx` 32768 go out, and `tool_calls` come back. Allow-list tests accept a build, `npm test`, an install of a package name, and an edit under `src`. They refuse `rm`, a path outside the project, and `node_modules`. A view test renders a tool row, a diff row, a measurement row, and Stop, and it has no text box.

## Left out

Chat, Plan and Ask modes, subagents, SQLite memory, a second socket, and an editor inside Electron.
