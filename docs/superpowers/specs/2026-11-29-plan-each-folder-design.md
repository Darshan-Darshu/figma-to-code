# Plan each folder

Opening a project folder that is not the approved folder shows Plan. Plan runs the planning agent, writes the plan files into that folder, and waits for Approve. Generate runs only in the folder that was approved for the current plan.

One Figma file has one planning session. That session records which folder the current plan belongs to.

## What the user sees

Opening a folder does not start the model. The user clicks Plan.

A folder with no plan of its own shows Plan, even when this Figma file was already approved in another folder. The context notes in `context/` are still written when the panel opens. They are not the plan.

Starting Plan in any folder other than the approved folder clears the shared approval. Generate waits in every folder.

When the agent finishes and writes the plan, that folder shows the plan documents and Approve plan. Another folder does not show those documents or Approve.

Approve turns Generate on only in the folder that received this plan. Opening that same folder again stays on Generate. Opening any other folder shows Plan.

## Where approval is stored

The planning session in the blueprint gains three folder paths, saved with `path.resolve`:

- `approvedFolder`: the folder whose plan is approved. Generate is allowed only here.
- `planningFolder`: the folder that has a written plan waiting for Approve.
- `suspendedFolder`: the approved folder that was cleared because a new Plan run started. It is restored only when that run stops before writing the plan.

`activeFolder` is the folder where the current Plan, Continue, or Retry run was started.

The selected project folder in `project-folder.json` is only the folder the Figma app opens. It is not the approval.

Path checks compare resolved paths. Approve and Generate use the workspace folder that is open in the editor.

Opening the editor still rewrites the blueprint and keeps an approved config when the annotation revision matches and the session approval is already approved with an `approvedFolder`. It does not copy that approval onto the folder being opened. While approval is pending, opening the editor leaves the config pending.

## Plan

The approved short-circuit stays only when the open folder is `approvedFolder` and the session is approved. Plan then reports that the plan is approved and does not publish again.

In every other folder, Plan starts the planning agent. At the start it sets:

- `suspendedFolder` to the previous `approvedFolder`
- `approvedFolder` to empty
- `activeFolder` to the open folder
- `planningFolder` to empty
- session approval to pending
- generation config status to draft

Generate is then refused in every folder.

A run that stops with open questions leaves those fields in place. The active folder shows the questions. Generate stays off. Continue resumes that run from the active folder. Plan in a different folder discards the open questions and starts a new run.

A run that writes the plan sets `planningFolder` to `activeFolder`, clears `activeFolder` and `suspendedFolder`, and leaves approval pending. The plan markdown and `.figma-plan.json` with `written: true` are written in that folder. The panel shows the documents and Approve plan.

## Approve and Generate

Approve is accepted only when the open folder is `planningFolder` and the plan files are present. It sets `approvedFolder` to that folder, clears `planningFolder`, marks the session and the generation config approved, and shows Generate.

Approve from any other folder is refused. The button is hidden there.

Generate runs only when the open folder is `approvedFolder`, the session and config are approved, and that folder has its plan files. Any other folder is refused with "Plan this folder before generating."

## Failure, undo, and stale annotations

If the agent fails before it writes the plan, including a validation failure, the previous approval is restored. `approvedFolder` returns to `suspendedFolder`, the session and config are approved again, and `suspendedFolder` and `activeFolder` are cleared. The panel keeps that error and shows Retry in the folder where Plan was clicked. A fresh open of that folder shows Plan. Generate works again in the restored folder.

Retry in a folder that is not `approvedFolder` uses the same clear-and-run path as Plan.

Undo plan deletes that folder's `docs/` plan files and `.figma-plan.json`. If that folder is `approvedFolder` or `planningFolder`, those paths are cleared and approval returns to pending. The panel shows Plan.

An annotation change still marks the plan stale. Replan in the open folder clears the approval the same way Plan does. Generate returns only after that folder's new plan is approved. A replan that fails before writing restores the previous approved folder.

## Existing approved plans

A session that is already approved and has no folder paths is bound at the start of the status check used by the panel and by Generate, before that check allows or refuses Generate. If the open folder already contains plan files, that folder is saved as `approvedFolder`. A folder without plan files is not bound, and the existing approval stays in place with `approvedFolder` empty.

`test` already has plan files, so opening it keeps Generate. `test-02` has no plan files, so it shows Plan. Clicking Plan there clears the `test` approval until the new plan is approved or the run fails before writing.

## Tests

Tests cover:

- An unplanned folder shows Plan while another folder is approved.
- Plan in the unplanned folder clears `approvedFolder` and sets the config to draft.
- A question leaves Generate waiting and keeps `suspendedFolder`.
- A failure before publish restores the previous approved folder.
- A written plan sets `planningFolder` and does not restore the old folder.
- Approve from another folder is refused.
- Approve from `planningFolder` sets `approvedFolder`.
- Generate in another folder is refused.
- Generate in `approvedFolder` is allowed.
- An approved session with no folder path binds the first open folder that already has plan files, and does not bind a folder without them.
- Undo in the approved folder clears the approval.

## Left unchanged

The planning agent stages, questions, and document contents stay as they are. Context files are still written on open. Vue, Angular, and Next.js stay unavailable. Generate still reads the blueprint task graph. It does not read the markdown in the folder to decide what to build.
