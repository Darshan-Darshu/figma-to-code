# Implementation slices

Build in this order. Each slice is shippable on its own. Later slices call the functions the earlier slices export. Do not start the modal before `compilePlan` passes the login fixture.

Lists, `repeatOf`, stores, and component contracts stay out of every slice.

## Slice 1 — Readiness and compiler

Files:

- `src/shared/annotation/readiness.ts`
- `src/shared/annotation/agent/intent.ts`
- `src/shared/annotation/agent/compile.ts`
- `src/shared/annotation/agent/compile.test.ts`

Work:

- Widen the button check as specified in `01-architecture.md`. `isSubmit` remains true when the single step is a call and success or failure steps are present.
- Add `Intent`, `parseIntent`, and `compilePlan(project, design, grounding)`.
- `compilePlan` writes the login shape: `form.email`, `form.password`, rules, one call action, `requestMap` only for fields `operationAccepts` allows, `onSuccess` navigate, `onFailure` feature `error`, and the error `ScreenFrame`.
- A second compile with the same grounding updates the stable action id and does not duplicate it.
- An existing input path is left in place and returned as a conflict.
- A manual operation is created only when the grounded call matches no catalog operation.

Fixture: a minimal `DesignFile` with a Login frame, Email and Password text-plus-rectangle pairs, a Login button, a sibling Error frame, and a Dashboard frame. Assert `screenDiagnostics` has no errors on that screen after compile. Assert the pre-change `singleStep` shape would have failed, by expecting the new action to be ready.

## Slice 2 — Cards, clustering, grounding

Files:

- `src/shared/annotation/agent/cards.ts`
- `src/shared/annotation/agent/ground.ts`
- `src/shared/annotation/agent/ground.test.ts`

Work:

- Build control cards and the page frame index from `DesignFile`.
- Cluster state frames by stem.
- Page scope and selection scope follow `01-architecture.md`, including descendants of the selected node and sibling frames for error and navigate targets.
- Structural scoring, label handoff from `TEXT` to the grouped control, and the generic-name sibling rule.
- Return each mention as `ready`, `ambiguous`, `unresolved`, or `outside`.

Fixtures:

- A Login button inside the form beats a Login button on Dashboard.
- The Email label hands off to the rectangle in the same group.
- `Rectangle 124` with a sibling text `Email` becomes the Email control.
- Selecting the Email group does not ground the Login button (`outside`).
- `Login` and `Login error` cluster. Controls bind on `Login` only. `Login error` is `role: 'error'`.

No Ollama and no DOM in this slice. Tests run with `npm test`.

## Slice 3 — Ollama IPC

Files:

- `src/main/agent/ollama.ts`
- `src/main/ipc.ts`
- `src/preload/preload.ts`
- `src/shared/agent.ts` for the input and result types
- `src/main/agent/ollama.test.ts` with a stubbed `fetch`

Work:

- `POST http://127.0.0.1:11434/api/chat` as specified in `02-ollama.md`.
- Model name from `OLLAMA_MODEL`, default `qwen2.5:14b`.
- Validate the handler input. Parse and retry once. Timeout at 60 seconds.
- Expose `parseAnnotationIntent` on `window.api`.

The test does not require a running Ollama. It feeds a canned chat response and asserts `parseIntent` output, a rejected node-id field, and the down-server failure.

## Slice 4 — Modal, both entries, confirm

Files:

- `src/renderer/index.html`
- `src/renderer/styles.css`
- `src/renderer/canvas.ts` for the page-row button
- `src/renderer/annotations.ts` for the layer button
- `src/renderer/agent-modal.ts`
- `src/renderer/agent-modal.test.ts` for the preview filter, if the test setup can load the module without a browser. Otherwise keep the preview rules in `src/shared/annotation/agent/preview.ts` and test that.

Work:

- Page-row button on the selected page only. Inspector button when a layer is focused.
- Shared modal: screen, API checkboxes, brief, Annotate, questions, preview, confirm, cancel. Behavior is `03-ui.md`.
- Annotate calls `parseAnnotationIntent`, then grounding, then `compilePlan` on a copy of the project.
- Questions resolve locally. Confirm persists through the existing spec save used by the annotation panel and refreshes the inspector. Cancel writes nothing.
- Conflicts and outside-selection rows are visible and excluded from confirm.

Manual check once the app is running: page mode on a login page, then selection mode on the Email group, and confirm that Email is annotated while the Login button is listed as outside.

## Slice 5 — Brief, page, documents, image

Files:

- `src/shared/annotation/agent/evidence.ts`
- `src/shared/annotation/agent/activity.ts`
- `src/shared/annotation/agent/ground.ts` for `visionOffers`
- `src/shared/annotation/agent/decide.ts`
- `src/main/agent/ollama.ts` for `agent:vision` and `agent:retrieve`
- `src/renderer/agent-modal.ts` and `src/renderer/index.html` for the page header and the stage list

Work:

- The brief is parsed with notes limited to checked-document passages that mention this screen or a selected API. The canvas page comes from the page button and is shown as `Page · Design`. The annotation screen is still chosen in the dialog.
- When more than four of those passages match, `agent:retrieve` ranks that filtered set with `nomic-embed-text`. `applyDocumentEvidence` reads the same passages and can add required, email format, or a checked call only when the passage states them.
- Text grounding then ranks the enriched mentions. One vision call sends the cached frame PNG and the top candidates. `decide` merges the text winner and the image pick.
- The dialog lists Brief, Page, Documents, Layers, Image, and Decision as each one finishes.

This slice does not render a new screenshot and does not call the Figma API.
