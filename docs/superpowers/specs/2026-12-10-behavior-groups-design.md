# Behavior groups in the implementation plan

Date: 2026-12-10

There is one implementation plan, `docs/planning/implementation-plan.md`. Inside it, a behavior is one group: one goal, then a sub-list of 1 to 4 file todos. The file todos are the only steps that write code. After those files exist, generation reads them and the Decisions section and states the group goal. The next group starts only after that goal passes. The number of groups is not capped. A larger feature adds another group instead of a fifth file todo.

Plans with no `Behavior` heading keep flat execution. The planner emits only behavior groups. Generation uses the new path when the approved plan contains behavior groups.

## Plan markdown

The YAML list contains only file todos. Each item has `id`, `content`, `status: pending`, and `behavior`.

Reserved H2 sections are Overview, Decisions, Tests, and Validation. Each behavior is an H2 titled `Behavior <id>`. File todos are H3 sections under that behavior, and the heading contains the YAML id. A behavior heading is not a file-writing task.

Decisions are bullets of `id: statement`. Ids are unique. A behavior cites one of them with `Decision:`.

A behavior section contains:

- `Decision:` one decision id
- `Goal:` the outcome that is true only after this behavior's files exist
- `Depends on:` an earlier behavior id, or omitted

A file section contains:

- `Use:` the components, tokens, routes, API fields, and docs the worker must follow
- `Files:` one source path, plus an optional test path ending in `.test.ts`, `.test.tsx`, `.spec.ts`, or `.spec.tsx`
- `Goal:` what that file itself must contain
- `Depends on:` an earlier file todo in the same behavior, or omitted

The parser rejects a behavior plan when:

- a behavior has fewer than 1 or more than 4 file todos
- a YAML todo is missing, duplicated, or not under its behavior, or behavior todos are interleaved
- a file dependency is not an earlier todo in the same behavior
- a behavior dependency is not an earlier behavior
- `Use`, `Files`, or either goal is empty
- a file todo has a `Check:` line or `Kind: verification`

Validation stays one H2 after the behaviors. Each bullet is one of:

- `build` or `build: <outcome>`
- `test` or `test: <outcome>`
- `measure screen:<id>` or `measure screen:<id>: <outcome>`
- `read: <outcome>` with `Decision:` and `Files:` on that same bullet

`build`, `test`, and `measure` may also name a decision and files. Any other line is an error. A missing check is added by editing this section. Generation does not invent or append checks.

## Generation

File workers receive the behavior goal, the cited decision, and that file's `Use`, `Files`, and local goal. `report_phase` passes only when every path in `Files` was created or edited during that todo.

The goal checkpoint is read-only. Its tools are `read_file` and `report_goal`. The model reads each created file and `docs/planning/implementation-plan.md`, then calls `report_goal` with `pass` or `fail`. The harness accepts `pass` only when those reads happened and each owned file was written by the behavior. It does not scan file contents. A fail repairs that behavior once, then runs the goal checkpoint again. A second failure blocks later behaviors.

Saved progress stores each file todo, the behavior stage (`files`, `goal`, `completed`), and the files written for that behavior. Retry resumes the open file todo or the open goal checkpoint. Completed file workers are not replayed.

Validation runs `build`, `test`, and `measure` in order. Outcome text is included in the fix worker's failure. After those commands pass, each `read` check is given to a read-only validation pass. The pass is accepted only when the named files and the plan were read and the model reports `pass`. A failed read check uses the existing fix worker. The next `report_phase` reruns the command checks and the read checks.

## Sidebar

The Generate sidebar shows each behavior, its file todos, and the goal stage. The count is completed file todos over file todos. The status line names the open behavior.
