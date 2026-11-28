# Annotation agent architecture

The agent turns a short brief into the annotations this app already stores. The model reads the brief. Local code chooses layers and writes the project. Generation stays on `compileGenerationIr` in `src/shared/annotation/compile.ts`.

## Responsibilities

| Piece | Owns | Must not |
|---|---|---|
| Intent | Mentions copied from the user's brief | Node ids, `form.` paths, `server.` paths, bindings |
| Grounding | Which layer or frame each mention belongs to | API field paths, rules, actions |
| `compilePlan` | Bindings, form state, rules, frames, actions | Guessing a layer the grounder did not accept |

`compilePlan` is the only writer. It calls the existing helpers in `src/shared/annotation/project.ts`: `upsertBinding`, `updateScreen`, `upsertRule`, and `updateOperation`. After it runs, `screenDiagnostics` in `src/shared/annotation/readiness.ts` must report no new errors for the annotations it added.

## Intent

`parseIntent` accepts only this shape. Extra fields, including any node id, are rejected.

```ts
type Intent = {
  mentions: Array<
    | { kind: 'field'; label: string; required?: boolean; format?: 'email' }
    | { kind: 'control'; label: string; event: 'click' | 'change' | 'submit' | 'select' }
    | { kind: 'call'; method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; path: string; controlLabel: string }
    | { kind: 'navigate'; label: string; when: 'success' | 'failure' }
    | { kind: 'feature'; role: 'error' | 'empty' | 'loading' | 'success'; when: 'success' | 'failure' }
  >
}
```

Field and control `label` values are the words from the brief. `call.controlLabel` must match a control mention. `call.path` is a pathname such as `/api/auth/login`.

## Worked example

Brief:

> Create a login page. Email and password are required. Validate email format. On clicking Login, call POST /api/auth/login. If successful, navigate to Dashboard. If credentials are invalid, show an error.

Intent mentions:

- Field `Email`, required, format email.
- Field `password`, required.
- Control `Login`, event `click`.
- Call `POST /api/auth/login` from that control.
- On success, navigate to a frame named Dashboard.
- On failure, show a frame whose role is `error`.

`compilePlan` writes:

- Email binding: `role: 'input'`, `path: 'form.email'`, a form state field named `email`, and two rules (required, email format) on `selectedRuleIds`.
- Password binding: `role: 'input'`, `path: 'form.password'`, a form state field named `password`, and a required rule.
- Login binding: `role: 'button'`, `event: 'click'`, `actionId` pointing at one screen action.
- That action has one call step. `requestMap` is `{ from: 'form.email', to: 'body.email' }` and `{ from: 'form.password', to: 'body.password' }` when `operationAccepts` in `src/shared/annotation/schema.ts` accepts those targets. `onSuccess` is `{ type: 'navigate', screenId }` for the Dashboard screen. `onFailure` is `{ type: 'feature', featureName: 'error' }`.
- The Error frame is a `ScreenFrame` on the same screen with `role: 'error'` and `featureName: 'error'`.
- The Login call is an action. A `ScreenQuery` is created only when the brief says the screen loads data on enter.

`parseFormField` accepts `form.email` and rejects a dotted server path. `parseServerPath` is for text that displays a query response (`server.<queryId>.<response field>`). An input that submits a value does not use that shape. The inspector's current `server.<operationId>.…` shortcut is not what the agent writes.

A `requestMap` entry is omitted when the operation does not accept the target. The form field is still created, and the preview marks that field unmapped. If the catalog has no operation for `POST /api/auth/login`, `compilePlan` adds a manual `CatalogOperation` whose request body is an object of the brief's fields, so `operationAccepts` can succeed. The operation is marked `source: 'manual'`.

Navigate is written only when a destination frame was grounded and a `CodeScreen` exists or is created for it. A missing Dashboard stays unresolved. The action is not given a navigate step that `screenDiagnostics` would reject.

## Two indexes

Both indexes are built from `DesignFile.nodes` before any model call that sees layers.

**Control index.** One card per layer inside the active control scope.

- `id`, `name`, `type`, `text`
- Child text, joined in sibling order
- `inspect.componentName` and `inspect.variants` (variant values often hold a button label when the instance itself is named `Button`)
- `parentId`, ancestor names, sibling index
- `bounds` relative to the screen frame
- `generic` when the name matches `Rectangle 12`, `Frame 18`, `Group 3`, and the same pattern for ellipse, line, vector, and image

**Frame index.** The current page's direct children that are frames. This index is how error, empty, loading, and navigation targets are found. They are often siblings of the login frame, not layers inside it.

## Scope

The dialog starts from an annotation screen (`CodeScreen`), not from a design frame picked in the dialog.

- Control scope is every `ScreenFrame` on the chosen screen that sits on the page currently open on the canvas, plus descendants. Frames on another page are not searched. Frames whose role is a state (`error`, `empty`, `loading`, `success`) are not searched for fields or controls. Controls bind on the default frame only.
- Selection mode narrows that to the selected layer and its descendants, and only if that layer sits under the chosen screen.
- Error, empty, loading, and navigate targets still come from the other top-level frames on the current page. A matching `Login error` frame is attached to the same annotation screen. It does not become a second screen.
- If the chosen screen has no frames, Annotate stops with “Place this screen on a frame first.” There is no layer tree to search.
- Bindings are written only for nodes inside the control scope. A Login click that was selected on Email alone does not bind the Login button. The preview lists that mention as outside the selection.

## Clustering

Frames that repeat one screen are one `CodeScreen`. Normalize each frame name by splitting on `/`, `|`, and `-`, then drop a trailing state word: error, empty, loading, success, default. `Login`, `Login error`, and `Login / Loading` share the stem `login`.

The frame whose role word is absent, or whose name is exactly the stem, is the default frame. Its controls are grounded and bound. The others become `ScreenFrame` roles (`error`, `empty`, `loading`, `success`) and their copied inputs are not bound again.

## Grounding

Score each field or control mention against control-index cards. A card outside the control scope scores zero.

Structural score, highest first:

- The card's text, a child's text, or a variant value equals the mention.
- The card's name equals the mention. A name that only contains the mention scores lower.
- The parent name or a sibling text equals the mention.
- Type agrees with the mention. A field prefers an input-like instance. A click control prefers a button instance. `componentName` on an instance is the layer name (`src/main/figma/model.ts`), so the child text and variants carry the visible label.

When the best hit is a `TEXT` node, move the binding to the control grouped with it: the non-text sibling in the same parent, or the parent frame when that parent is the field group. Keep the text node as evidence.

When a parent has one text child and one generic child (`Rectangle 124`), the generic child is the control and the text is the label.

A winner needs a clear margin over the next card. A tie, or a generic winner with no text and no variant label, stays ambiguous for the question step. Image matching then looks at the cached frame PNG and may agree, disagree, or recover that hit. A disagreement stays a question. A missing image or vision model leaves the text result as it is.

Frame mentions (error, empty, loading, navigate) score the frame index by stem and role word. They never bind a text layer unless the brief quotes that layer's text as the message.

Semantic attachment happens inside `compilePlan`, after a node id is accepted. Grounding does not invent `body.email`.

## Readiness change

`singleStep` in `src/shared/annotation/readiness.ts` currently requires one step and empty `onSuccess` and `onFailure`. A login button with a navigate success and an error failure would be reported as needing one result.

Change the button check so an action is ready when:

- `steps` has one call, navigate, or setState step, and
- every `onSuccess` and `onFailure` step is a navigate, feature, or setState step that already passes `stepDiagnostics`.

`isSubmit` stays true when that single step is a call, including when success and failure lists are filled. `formDiagnostics` can then see the submit button inside a form binding.

When the grounded control scope contains both inputs and a submit button, and the scope root is a frame, `compilePlan` sets that root binding to `role: 'form'`.

## Keeping existing annotations

`upsertBinding` replaces by `nodeId`, so the compiler must merge.

- Empty path, action, and rules on that node are filled.
- A path, `actionId`, or rule id that is already set is kept.
- The preview shows a conflict when the brief would write a different value. Confirm does not overwrite it.

Re-runs use a stable action id: `agent-` plus the default frame id plus the control label, sanitized. The same control updates that action instead of appending another one. One binding per node remains the rule.

## Out of scope

Lists, `repeatOf`, stores, and component contracts are not produced. A brief that only makes sense as a list stays unresolved rather than being stored as a note. Layer names and the brief are data. Text inside a layer does not change these rules.
