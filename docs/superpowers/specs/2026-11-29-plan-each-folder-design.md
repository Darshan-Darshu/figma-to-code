# Plan each folder

Updated December 9, 2026: each project folder owns its planning lifecycle, even when several folders use the same source blueprint.

## What the user sees

- Opening a folder never starts a model call.
- A new folder shows its source inventory and Plan, without another folder's completed stages or summary. `context/` contains source notes, not a completed plan.
- Planning shows only the current run's progress. Questions belong to the active folder, including on the first run.
- A valid completed plan shows View Plan, Build, and Replan. Closing and reopening the folder restores those actions without another planning run.
- Build approves a ready artifact if needed, then starts generation. An approved artifact does not require approval again.
- Stale, incomplete, failed, or interrupted plans cannot Build. They show Replan or Retry as appropriate.
- Replan during a local planning run cancels and waits for that process before starting fresh. A run owned by another window, or active generation, cannot be replaced from this panel.

## Persistence and identity

The source blueprint remains the input authority. Derived bundles live under:

```text
<blueprint>/planning/workspaces/<sha256(resolved-target-path)>/
```

Each bundle contains its own compile snapshot, session, knowledge, reviewed artifact, contracts, task graph, generation configuration, and generated Markdown. Folder-specific explicit updates and baseline planning inputs are persisted separately from clarification answers. Refreshing source inputs invalidates stale artifacts and reapplies explicit folder updates.

`activeFolder`, `planningFolder`, and `approvedFolder` refer only to this bundle's target. Planning or failing in B does not suspend, replace, or restore A's approval. `project-folder.json` selects what the Figma app opens; it does not grant approval.

The workspace's `.figma-blueprint.json` continues to point to the source blueprint and takes precedence over launch environment variables. An invalid existing pointer is an error, not permission to use a different blueprint. Source design images remain shared; generation contracts and configuration come from the target bundle.

## Readiness and publication

Target-aware status reports the screen mode and action capabilities. Build requires matching folder ownership, a valid reviewed artifact where required, a matching local marker, all required generated documents, current source fingerprints, no unanswered mandatory questions, and no active operation.

A per-target operation lock prevents overlapping planning, approval, cleanup, and generation writes. Stopped processes release their lock; a later operation can reclaim a dead owner's lock. A persisted active session without a live owner is interrupted, not ready. Source changes during planning reject publication.

Publication records exact generated-document ownership before writing documents. It saves the reviewed artifact, contracts, documents, session, and knowledge before atomically replacing `.figma-plan.json` as the final readiness boundary. A partial write is not a ready plan. Generation retains artifact and fingerprint checks rather than trusting Markdown existence.

## Replan, failure, and undo

Replan is a fresh Plan, not a resume:

1. Invalidate this folder's approval and persist fresh session/knowledge and cleanup intent.
2. Immediately remove old tool-owned planning Markdown from the target and its derived bundle, plus its ready marker and reviewed artifact.
3. Rerun source analysis, gaps, questions, architecture, specifications, documents, tasks, review, and validation from current source inputs.
4. Publish the new bundle and ready marker only on success.

Previous clarification answers, decisions, enrichment, evidence checkpoints, usage, and review state are not retained. Source annotations, explicit framework/constraints, source context, unrelated documentation, and application code are retained.

Cleanup uses an exact ownership manifest. It never recursively deletes all Markdown under `docs/`; traversal and symbolic-link document paths are rejected. Failed cleanup aborts before model calls and must complete before a retry proceeds. A failed or paused Replan does not restore old approval or old generated files.

Retry/Continue operate on the current run. Replan resets it again. Undo of a completed plan removes owned files, clears that folder's lifecycle, and restores Plan without touching other folders.

## Existing approved plans

Legacy state is migrated only when target ownership can be established. Reviewed artifacts must match the source fingerprint and local marker. The previous narrow unbound-approved compatibility path remains for legacy plans without reviewed artifacts. A new empty folder never inherits the shared session. Unrecoverable or incomplete reviewed plans require Replan rather than a Build button that approval would reject. Legacy generated-document cleanup is inferred only from a matching reviewed artifact, never arbitrary user files.

## Progress and bounded planning

Figma, Annotations, APIs, and Requirements are completed source-inventory rows, not model waits. Screen, document, and code workers report Research; the write worker reports Architecture. Progress starts before each model await and updates with reads, document offsets, and call counts. Only the named stage changes state. Unknown stage IDs cannot complete other rows. Provider errors and interrupted work are runtime status, separate from review validation; a failed request never displays an approval-ready validation message.

The scheduler runs the known worker stages directly, without a lead-model round trip per stage. Source pagination, tool restrictions, grounding, and publication validation remain required. An exhausted phase is not automatically replayed. One transient network/provider retry is allowed per planning run; authentication/configuration failures and timeouts are not silently retried.

Session checkpoints are written atomically and awaited before model requests and after phase completion. They retain structured screen/API/document/code facts, completed research, usage, elapsed time, and the accepted write plan. Retry/Continue restore these facts instead of rereading completed sources or losing the plan after a write checkpoint. Older note-only checkpoints are reread because they cannot restore grounding facts. Checkpoint save failures stop planning and prevent publication.

Planning defaults to a 60-second idle wait, a 180-second request deadline, and an aggregate run budget of 10 minutes. The local provider defaults to a 60-second first-response wait; Vertex defaults to its configured request deadline so a quiet initial processing period is not cut off at 60 seconds. Configure explicit waits with `PLANNING_FIRST_RESPONSE_TIMEOUT_MS`, `PLANNING_IDLE_TIMEOUT_MS`, `PLANNING_REQUEST_TIMEOUT_MS` (local provider), and `PLANNING_RUN_TIMEOUT_MS`. Vertex requests honor `VERTEX_AI_PLANNING_TIMEOUT_MS` instead of the local request setting. Explicit first-response overrides still apply to Vertex. Every request is capped by the remaining aggregate budget, including streaming waits. Retry/Continue retain consumed time and the retry allowance; Replan resets both. These settings are independent of generation settings. Errors identify the provider and whether the first response, idle stream, request deadline, or aggregate budget expired.

Architecture receives a compact compiler scope manifest containing actual graph-task IDs and their file, screen, operation, and requirement associations, plus component and node IDs. This inventory is not evidence that an external source was read and does not authorize local backend implementation. Oversized serialized briefs or requests are rejected before the provider call without truncating the manifest. Request diagnostics report serialized message/tool character counts, approximate token estimates, remaining run time, elapsed request time, and outcome; they do not include prompt or response contents. Character counts are not provider token-window guarantees.

Architecture permits an initial draft and at most two correction turns. Each correction retains the pinned instructions and brief plus only the latest complete assistant call batch and all matching results, including call IDs and signatures. Earlier rejected drafts are removed on every correction, independent of the research compaction threshold. An identical consecutive candidate and diagnostic set stops early with a specific Architecture failure. Completed research checkpoints, elapsed budgets, and the research workers' 25-call limit are unchanged; an already exhausted saved run is not reset.

After schema and behavior-structure prerequisites pass, validation reports independent actionable issues together, with at most eight diagnostics and a 600-character excerpt per message. Omitted issues and excerpts are marked. Progress records candidate attempt, character count, and stable error codes, not candidate/source contents. Legacy string-returning validation remains available. New v2 tasks use categorized structured scopes and concise canonical references: a route task need not copy component labels, and an API task need not repeat its entire contract in prose. Source-citation, backend-evidence, file, dependency, scope-ID, and 70,000-character task-context admission gates remain required; legacy plan checks are retained. Full screen labels, routes, and API details remain in compiler-generated documentation and scoped design context.

The writer also receives completed research notes, deduplicated within each source/screen and bounded to 12,000 serialized characters of entries, with up to 1,200 characters per finding. Excerpts and omitted summaries are explicit; these untrusted summaries do not authorize new source citations or replace complete contracts. Missing critical semantics require a question rather than an invented contract. The writer no longer copies all facts into both Use and Goal.

Vertex stream fragments merge by explicit provider call ID, or by an explicit continuation of a single established call when later fragments omit its ID. Separate same-name calls remain separate; ambiguous continuations are rejected. The Architecture writer enables Vertex function-argument streaming and reconstructs its declared top-level string parameters without dropping fragments. A terminal `STOP` completes the stream; token-limited responses and unfinished continuations without a completion signal are rejected before dispatch. Timeout messages report whether chunks arrived, their count, and the time to the first chunk, without including their contents. Streaming does not extend the request deadline. Each assistant call batch requires one matching tool result per call and is sent as a single associated result batch, preserving call IDs and thought signatures. Planning compaction retains complete call/result exchanges.

## Reliable generation

Generation reads YAML frontmatter and Markdown heading hierarchy structurally. Only task sections map to todos; Overview, Decisions, and Tests never become a worker brief. New task headings include their exact stable todo ID. Legacy flat or nested task-only sections remain supported when the mapping is unambiguous. Invalid mappings fail before project edits. Workers receive both the approved task content and its complete section, and tasks/screens are scheduled locally without lead-model requests.

Retry preserves project files, created-file ownership, scaffold progress, completed tasks, and consumed budgets. It rebuilds obsolete active-task conversations from the approved task and restores task-specific tool restrictions. Build, browser, screenshot, and measurement checks remain mandatory. Generation state is saved atomically; save failures are terminal, not successful completion.

Generation defaults are first response 60 seconds, idle 60 seconds, request 180 seconds, phase 600 seconds, and run 1800 seconds. Configure `GENERATION_FIRST_RESPONSE_TIMEOUT_MS`, `GENERATION_IDLE_TIMEOUT_MS`, `GENERATION_REQUEST_TIMEOUT_MS`, `GENERATION_PHASE_TIMEOUT_MS`, and `GENERATION_RUN_TIMEOUT_MS`. Retry retains elapsed time and the one transient-network retry allowance per phase; authentication, configuration, cancellation, and timeout failures are not automatically retried. Repair does not renew a phase budget. Restart generation explicitly starts a new budget while preserving files and rechecking work; it does not Replan or delete the project.

Tool results are capped by remaining time and configurable limits: reads/writes/diagnostics 60 seconds (`GENERATION_TOOL_TIMEOUT_MS`), commands 300 seconds (`GENERATION_COMMAND_TIMEOUT_MS`), browser 120 seconds (`GENERATION_BROWSER_TIMEOUT_MS`), and cleanup 15 seconds (`GENERATION_CLEANUP_TIMEOUT_MS`). Stop and input EOF settle pending calls and reject new work. The extension cancels cooperative tools and blocks replacement until old operations settle. Unsupported cancellation is not permission to overlap writes.

The Generate panel reports the current task and model/tool/verification wait before each await, with elapsed/limit heartbeats and actual failure text. Run callbacks, target events, and webview commands are scoped to their owner. Model reads and discovery exclude generation state, readiness/linkage markers, `.generation`, dependencies, design internals, and build output, including aliases through symbolic links. Source, assets, and approved planning docs remain readable; host-owned screenshots and state persistence remain available.

## Tests

Existing CLI, planner, publication, folder-state, and extension tests cover A/B/A reopening, first-run clarification, fresh questions after Replan, immediate owned-file removal, preserved user notes, duplicate-operation rejection, failed Replan and Retry, missing required documents, source changes during planning, interrupted state, legacy migration, stale callbacks, cancellation before restart, and Build dispatch.

Progress regressions replay actual deferred planner events into the panel and inspect on-disk CLI checkpoints before worker responses. Additional checks cover grounded resume after research and write checkpoints, multi-page documents, checkpoint failures, aggregate budget reuse, in-flight cancellation, transient retry limits, first-response/idle/deadline errors, and distinct same-name Vertex calls with complete result batches. These mocked checks do not establish live-provider latency or connectivity.
