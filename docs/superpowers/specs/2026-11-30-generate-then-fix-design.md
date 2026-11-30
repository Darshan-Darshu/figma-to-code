# Generate, then fix one failure

The blank Vite app is still created and its empty build still runs first. Generated UI is not checked until every screen task has been written. The fix loop then runs a check, observes one result, acts once, and runs again.

Cursor’s documented agent loop can check while it edits because the project already builds. This generator does not. A build during the write pass treats missing later files as bugs and stops the rest of the app from being generated.

## Passes

Scaffold tasks stay as they are. `create-project`, install, structure, config, and the empty build still run before any screen file is written. A failed scaffold step stops the run. Retry continues at that step.

The write pass then walks every `ui` and `integration` task. `verify` tasks are not sent to the model. The model may read the spec and write that task’s files. After a write, the observation is `Wrote path.` The write pass does not call diagnostics, the project build, spec checks, the browser, the screenshot judge, or known-issue repair.

A task is written when every file it names is non-empty. The model gets 8 turns. If a file is still empty, the task is recorded as missed and the remaining screens are still written. An import of a file that a later task will write is allowed. An import of a file that no task will write is still refused. A known request file is written immediately, with no check. `ask_user` can pause a write. A model that fails before answering retries that turn once. A timeout does not retry. If the model still does not answer, the run blocks and later screens are not started.

The fix pass starts only after the write pass finishes. It selects the first failure and stops:

1. The build runs the project check. The first `file:line:col` problem is the failure. If the build failed without that shape, the first non-empty output line is the failure.
2. Spec checks run only after the build passes. Checks walk the task graph and return the first failing check.
3. The browser runs only after every spec check passes. Screens run in graph order and stop at the first browser failure.
4. The screenshot judge runs only after every browser check passes. The model sees the first difference only.

One cycle is one action, then the build starts over:

- A missing package installs that package and does not edit code.
- Otherwise a known repair may change only the file named by that error. It does not scan other files.
- Otherwise the model receives that error and the text of the file it may edit, and returns one `edit_file` or `apply_patch`. Any other tool counts as no edit.

The editable file is the file named by a build error, the failing task’s files for a spec check, or the screen component and `src/App.tsx` for a browser or screenshot failure. Paths outside the project are still refused.

The same first error on 3 edits, or 3 cycles with no edit, or 24 cycles, stops as stuck. Retry continues the saved pass. Stop leaves the written files in place. No commit happens during writing or during a single fix. When the last screenshot passes, each task is committed with its title. A task with no files records "Nothing to commit." A commit failure is recorded and the run still verifies.

## Saved state

`generation-state.json` gains `phase` (`write` or `fix`), `written`, and `missed`. An older file with no phase stays in `write`, and its `verified` ids count as `written` so those files are not generated again.

The Generate sidebar shows `Writing {title}` during the write pass and `Fixing` during the fix pass. A missed row stays visible. Rows turn verified only when the whole fix pass passes.

## Tests

The session tests cover a later screen being written while an earlier file would fail the build, a fixer prompt that contains only the first failure, the build running again before the next failure, and the browser and screenshot staying behind the earlier gates. A missed file does not start the fixer. Three repeats, or 24 cycles, return stuck, and resume continues the fix pass. A missing-package cycle does not call the model. A known repair changes only the named file. Cancel, a missing frame image, and an unparseable judge stay covered.
