# Annotation Versions and Selective Plans

## Outcome

A user can freeze the whole annotation project as version 1, keep annotating, and freeze later work as version 2, version 3, and so on. Two versions can be merged into the next version. Unique notes are kept. Where the same layer and category disagree, the user picks the winner before the merged version is saved.

Planning takes one saved version and the screens the user selects. It reads the generated app and drafts only the screens that are missing and the annotation behavior that is not already in the code. Approving that draft stores a plan. Plan A and Plan B can both exist. Generation runs only the plan the user selects.

The generation agent loop does not change. It still executes one approved plan with the same tools, gates, and measurement. It does not choose versions, merge annotations, or decide what is already implemented.

## Current boundaries

The live annotation project is one `AnnotationProject` in the Figma cache, saved by `saveAnnotationProject`. Undo and redo in `src/shared/annotation/history.ts` keep editor history for that working copy. They are not versions.

Planning scopes the live project by selected Figma frame ids in `scopedInput`. A reviewed plan is one blueprint at `<generation root>/<fileKey>/blueprint`, including `planning/artifact.json` and `planning/implementation-plan.md`. The generated app is `<generation root>/<fileKey>/app`. `summarizeCodebase` only reports package metadata and folder names. The agent in `src/shared/generation/agent-harness.ts` implements the approved artifact it is given.

## Versions

Versions are immutable snapshots stored beside the working project, not inside it and not in the undo stack. For a Figma file they live under the annotation cache as `versions/<fileKey>/index.json` plus one `versions/<fileKey>/<versionId>.json` snapshot. The working spec file stays the editor copy.

Each index entry has `id`, `number`, `name`, `createdAt`, and `parentIds`. `number` starts at 1 and increases by one for every save or merge. Numbers are never reused. The default name is `Version N`. The user may rename a version; renaming changes the index entry only. Plans already published keep the version name they stored at approval. `parentIds` is empty for a save from the working copy and contains the two parent ids for a merge.

A snapshot is a full `AnnotationProject` for the same `fileKey`: sources, auth profiles, operations, tags, rules, documents, stores, screens, bindings, annotations, components, roles, permission gates, role source, and the plan record. The snapshot keeps the revision it had when it was saved, but that revision is not compared with the working copy. Saving or merging a version does not write the working spec file and does not change the undo stack.

Save version copies the current working project into a new snapshot. An empty annotation list is allowed. Open version replaces the working project with a copy of the snapshot. The save assigns the next working revision and ignores the revision stored in the snapshot, so an older snapshot can still be opened over a newer working copy. Undo history resets to that loaded copy. The snapshot file is not rewritten. Further edits stay on the working copy until the user saves another version.

A version from a different `fileKey` cannot be saved, opened, or merged.

## Merge

Merge takes exactly two versions of the same file. It does not overwrite either parent and it does not replace the working copy. The result is a new snapshot whose number is the next number and whose `parentIds` are the two parents.

Records with an id other than node annotations are merged by that id. Screens, bindings, operations, rules, documents, stores, components, roles, permission gates, auth profiles, sources, and tags follow this rule. A record present on only one side is kept. A record present on both sides with the same content is kept once. A record present on both sides with different content is a conflict, and the user picks one whole record.

Node annotations are matched by `nodeId` plus `category`, not by annotation id. All annotations with that same pair on one version are one side's set. A set present on only one side is kept. Two sets with the same `data` and `customFields` are kept once, ignoring annotation order, using the annotation ids from the lower version number. Field order inside `customFields` still counts. Two sets whose `data` or `customFields` differ are one conflict, and the user picks one whole set. `expanded` and `source` do not make a conflict.

The annotation plan record (`framework`, assumptions, extra criteria, and links) is one conflict when the two versions differ. The user picks one whole record. This record is not a stored generation plan. `fileKey` must match. `revision` on the merged snapshot is 0 because the snapshot is new. `migrationWarnings` are the union of both parents' warnings, each warning kept once.

Merge cannot be saved until every conflict has a pick. Cancelling merge writes nothing. Opening the merged version is a separate action.

## Planning input

Planning requires one saved version id and at least one selected Figma frame. The compile input carries that version id. Scope and the planning facts are built from the snapshot, then limited to the selected frames by the existing `scopedInput` rules. The working copy is not the source while a version is selected. A missing version, a version for another file, or a snapshot that fails to load stops planning with a message to choose a saved version. Figma is still required. Frames the user did not select are not added.

## Remaining work

The generated app directory is `<generation root>/<fileKey>/app`. Planning reads source files there for the selected screens only. A file matches a screen when it contains a `data-screen` attribute whose value is that screen's id. When no file matches that way, a file matches if it contains the screen route as a quoted path. Every matching file is part of that screen's comparison set. A screen with no matching file is missing and is planned in full, including its layout and every annotation behavior from the snapshot.

For a matched screen, the planning prompt receives the snapshot behavior for that screen and the text of the matched files. The draft may include an annotation, binding, query, action, or permission gate only when that behavior is not present in those files. Behavior that is present is omitted from the task graph. The draft lists omitted items with the file that already contains them, and lists planned items with the missing behavior. The user approves that draft before it becomes a stored plan.

If the app directory does not exist, every selected screen is missing and is planned in full. If a matched file exists but cannot be read, that screen's snapshot behavior is treated as not implemented and is shown in the draft so the user can remove it or keep it. An unreadable file is not treated as proof that the behavior exists.

The planner does not add screens that were not selected, does not invent behavior that is absent from the snapshot, and does not drop a missing behavior without listing it in the draft.

## Stored plans

Approving a draft publishes a new plan. It does not delete or replace another plan. Plans are stored at `<generation root>/<fileKey>/plans/<planId>/` using the current blueprint layout: `planning/artifact.json`, `planning/implementation-plan.md`, `PROJECT_SPEC.md`, and the other rendered plan documents. `planId` is a new id. Labels follow creation order: Plan A, Plan B, Plan C, and onward. A label is not reused.

The plan record stores the version id, version number, version name, selected screen ids and names, the matched source paths, and the label. `PROJECT_SPEC.md` and `planning/implementation-plan.md` begin with that label, the version number and name, the version id, and the selected screen names. The task graph contains only the tasks in the approved delta. An existing screen's tasks name the files to edit and the behavior to add. A missing screen's tasks name the files to create. Tasks do not mention screens or behaviors the draft left out.

The source fingerprint includes the version id, the snapshot hash, the selected frames, and a hash of the source excerpts used for the comparison. An unreadable matched file is hashed as unreadable, so a later successful read is a different source and requires a new plan. Changing the version, the selection, the snapshot, the Figma input, or those excerpts makes the approval stale and requires a new plan. Replanning publishes a new plan rather than rewriting the old directory.

A blueprint that already exists at `<generation root>/<fileKey>/blueprint` stays readable. The plan list shows it as `Earlier plan` when it is present. New approvals go only under `plans/<planId>/`.

## Generation

The generation view lists stored plans, including `Earlier plan` when that legacy blueprint exists. The user selects one plan. Generation passes that plan's blueprint directory to the existing prepare and CLI path. Every plan writes and reads the same app directory, `<generation root>/<fileKey>/app`.

`agent-harness` still receives one approved artifact and implements the tasks in it. Tools, gates, measurement, and the instruction to follow the approved plan stay as they are. The harness is not given version merging, plan selection, or a second way to decide remaining work. If the selected plan says to fill a behavior on an existing Login screen, that is because the plan's tasks say so.

## Out of scope

This design does not change Figma import, the undo stack's edit behavior, the agent tool list, or the screenshot and build gates. It does not add a generated-annotation ledger. It does not delete versions or plans. It does not turn annotation history into git commits. Vue, Angular, and Next.js stay unavailable.

## Tests

Version tests cover saving a snapshot without changing the working file, opening a version into the working copy without rewriting the snapshot, refusing a different `fileKey`, and assigning the next number.

Merge tests cover keeping a note that exists on only one side, keeping one copy when `data` and `customFields` match, refusing to save while a same-layer same-category conflict has no pick, keeping both parents after the merge, and leaving the working copy unchanged.

Planning tests cover reading the selected snapshot instead of the working copy, planning every selected screen when the app directory is absent, omitting behavior that is present in a matched file, keeping behavior in the draft when the matched file cannot be read, and refusing screens that were not selected.

Plan-store tests cover Plan A remaining after Plan B is published, both documents naming their screens and annotation version, and generation resolving the selected plan directory while the app directory stays shared. Existing agent-harness tests continue to describe one approved plan and are not rewritten into a version-aware agent.
