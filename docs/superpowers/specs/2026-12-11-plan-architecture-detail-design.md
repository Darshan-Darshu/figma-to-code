# Richer plan context for the generation agent

Date: 2026-12-11

Behavior groups stay. The YAML `todos` list is still only file todos, grouped by `behavior`. Under each `## Behavior <id>`, `Decision`, `Goal`, and optional `Depends on` stay, then the same 1 to 4 file todos. Generation runs those file todos first and checks the behavior goal after them.

`implementation-plan.md` also carries an `## Architecture` section and a prose `Write` recipe on each file todo. The generation agent receives both in the task message. It may change file paths, edit the shell, and add one package when that is what makes the behavior goal true. A goal passes only when the shell file contains the mounted component name.

Plans with no `## Architecture` section keep the current owned-file rules.

## Architecture

`## Architecture` is a reserved H2. It has:

- `Shell:` one project path
- `Tree:` one bullet per file, including the shell and every `Files` path
- `Mounts:` one bullet per UI screen, `screenId: Component from path at /route in shell`
- `How to write:` prose for state, API flow, styling, and what the shell renders

No code fence.

## File todos

Each file todo keeps `Use`, `Files`, and `Goal`. `Use` stays a short citation. `Write` adds:

- `Exports:`
- `Data:`
- `Mount:` the shell and export, or `none` for a helper or API file
- `Constraints:`

A screen behavior's `Goal` says the shell renders that screen. `Write` does not replace the todo list.

The planner rejects a version-2 plan when Architecture is missing a part, a screen has no Mount, the shell or a `Files` path is missing from the tree, a screen file's `Write` mount names a different shell or export, a `Write` label is empty, or Architecture or `Write` contains a code fence.

## Generation

The task message includes the Architecture section and that file's `Write` lines. When Architecture is present, an edit outside `Files` is allowed, including the shell. `docs/` stays closed. The framework and styling system stay as recorded. `report_phase` does not require the planned `Files` paths to be written.

`report_goal` accepts optional `shell` and `export`. Pass requires the agent to report pass and the shell file on disk to contain the mounted component. Without `shell` and `export`, the name comes from the Architecture mount for this behavior's screens. When both are set, the check uses that shell and that export, and some project file must export it. A name that appears only in the summary fails. One repair, then a second failure blocks later behaviors. Build stays in final Validation.
