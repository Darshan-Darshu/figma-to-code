# Generation agent

One Generate click, from an approved plan, creates the Vite React TypeScript app when the empty build has not passed, then walks the existing task graph. The CLI session is the brain. The VS Code extension is the only process that edits files, reads language-server problems, runs the terminal, drives Playwright, and commits. Planning stays on its current commands.

## Session

`run` on the generation CLI speaks JSON lines. The CLI writes `event` and `tool` objects on stdout. The extension writes `result`, `answer`, and `cancel` objects on stdin.

The model may `read_file`, `edit_file`, request `diagnostics`, run `npm run build`, or `ask_user`. Spec lookup stays inside the CLI. The session itself runs scaffold commands, the dev server, Playwright, the screenshot judge, and the local git commit. Both sides refuse a path outside the project. After scaffold, an edit must be one of the files named on the current task.

`generation-state.json` records `emptyBuild`, `verified`, `scaffoldSteps`, and `blocked`. A second Generate skips finished work and reruns the blocked task. Generate refuses a plan that is not approved. An older state file with only `emptyBuild` and `verified` still loads. When `emptyBuild` is true, scaffold steps are already done.

## Engines

The engines are modules under `src/shared/generation`, called by one session. Tests use an in-memory tool port.

Project intelligence reads `package.json`, the `src` tree, the task files, and the current diagnostics before any edit. It does not call the model.

Task execution allows eight model turns in an attempt. Edits go out as tool requests, land as VS Code workspace edits, and are saved before the next tool runs. The first edit of a file reveals it once. Diagnostics ask the language server to read the task files before the result is used.

A file task (`ui` or `integration`) passes when three gates pass, in order: no new diagnostics on the task files, `npm run build`, then the existing spec checks. Problems already present in the brief do not fail the task. When a check reports a missing npm package, the session adds it to package.json, runs npm install, and runs the check again. An edit that imports a project file that does not exist is refused. The model is told to use fetch in the named file and to keep the HTTP method and path in that file.

A screen `verify` task runs those three gates, and only when they pass it runs the browser and the screenshot. When the browser check fails, the task writes the missing screen and the app route. It does not ask the user. The extension loads Playwright from the VS Code checkout beside this project, at `vscode/node_modules/playwright`, and drives the installed Chrome browser. It opens `http://127.0.0.1:5173` plus the screen route, fills `[data-field]`, clicks `[data-action]`, and expects the annotated success route. When the action has no success route, it expects the error-frame text, or a visible `[data-screen]` when the screen has neither. The screenshot is saved at `.generation/screenshots/<screenId>.png` and judged against `design/frames/<screenId>.png`.

The Figma app copies that PNG from the design cache when it writes the blueprint. A missing image fails the visual gate with "Import the frame image again." The judge is not called. An unparseable judge response fails with "The screenshot could not be judged."

A code task has five attempts. A failed gate is appended to the next attempt, including an import that does not match an export. The files named in the error can be edited, and the checks run again. A recognized code error, such as a useQuery call missing queryKey or an import that does not match the export, is rewritten and checked again. After the fifth failure the session stops and later tasks stay waiting. Scaffold has no repair loop. A failed create, install, or empty build stops the run, keeps the folder, and Retry continues at the failed step. The run process exits when the step stops, so Retry can start again. `npm create vite` runs non-interactively in an empty directory and the React app is copied into the open project. Files already in that project stay. Create is recorded only when `package.json` was written. Retry runs create again when that file is missing. When `package.json` and a Vite config are already there, create is skipped.

A verified task with files is committed locally on the current branch. The message is the task title. A missing repo or a commit failure is recorded, and the task still counts as verified. Nothing is pushed. A task with no files records "Nothing to commit." and still verifies.

React rules require `data-screen`, `data-field`, and `data-action` from the spec on the screen root, fields, and actions.

## Failure and stop

A model transport or JSON failure retries that turn once, then blocks the task without marking it verified. `ask_user` pauses the same attempt and waits for the answer. It does not spend a repair attempt. Stop finishes the current tool, closes Playwright and the dev server, leaves written files in place, and leaves the active task unverified. The state file is updated when a scaffold step finishes, a task is verified, or a task is recorded as blocked.

Generation commands run with the Node from the user's nvm default, so `node` and `npm` are the same install. The empty project check runs `npm run build`. When that build fails because a native package is missing, the check installs the packages again and builds once more. The dev server stops when the session ends. Open app starts it again when port 5173 is closed.

## Generate view

Generate is a second webview in the Plan sidebar. It uses the same header, scrolling body, footer, and VS Code theme variables as the plan view.

The header shows Idle, Creating project, Writing the task, Repair 2 of 3, Needs you, Blocked, or Verified, plus the verified count. The body lists every task. The selected row shows its trace: brief, edits with added and removed counts, build result, gate lines, repair note, and a screenshot button. Clicking an edit or a screenshot opens that file.

Scaffold and build use a Generation terminal. The dev server uses an App terminal. The sidebar does not copy the terminal transcript.

The footer shows Generate, Stop while running, Retry on a blocked task, and Open app when every task is verified. The approved Plan footer is Generate. It focuses this view and starts the run.

## Tests

`npm test` covers the session with a memory port and a scripted model: scaffold stop and resume, a non-empty folder, rejected edits, the diagnostic baseline, three attempts then a blocked graph, `ask_user`, resume, cancel, a missing frame image, an unparseable judge, and git failure still verifying. Allowlist tests refuse paths and commands outside the session and model lists. A view render test covers Stop, Retry, and the screenshot button.

The live check is one approved login plan: Generate, watch the sidebar and both terminals, confirm the browser reaches the success route, and open the screenshot from the trace.

## Left unchanged

Vue, Angular, and Next.js stay unavailable. The plan panel's questions, approval, and documents stay as they are. The agent does not push, does not delete an existing project folder, and does not edit files outside the current task. The existing `scaffold` and `task` CLI commands stay available.
