# Annotation Versions and Selective Plans Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a user save whole-project annotation versions, merge two versions after resolving conflicts, and plan or generate only the selected version's remaining screen work.

**Architecture:** Version snapshots live beside the working spec. Merge is a pure comparison of those snapshots. Planning keeps the current agent and, when a version is selected, reads the generated app and stores a new plan directory without replacing older plans.

**Tech Stack:** TypeScript, Node test runner, Electron IPC, existing annotation panel.

## Global Constraints

- The generation agent loop, tools, gates, and measurement stay unchanged.
- Undo and redo stay editor history, not versions.
- A version from a different file key cannot be saved, opened, or merged.
- Merge does not overwrite either parent or the working copy.
- Plan labels follow creation order and are not reused.
- Every stored plan reads and writes the same app directory.
- Existing planning without a version id keeps the current single blueprint.

### Task 1: Version snapshots and merge

- [ ] Add pure save metadata, conflict detection, and merge application with tests.
- [ ] Store snapshots under the annotation cache without writing the working spec.
- [ ] Replace the working copy on open, assigning the next revision.

### Task 2: Annotation panel

- [ ] Show versions on the Handoff tab.
- [ ] Save the current annotations as the next version, open a version, rename it, and merge two versions after picks.

### Task 3: Selective plans

- [ ] Compare selected screens with generated source.
- [ ] Publish Plan A, Plan B, and later plans without deleting older plans or the legacy blueprint.
- [ ] Generate only the selected plan through the existing prepare path.

### Task 4: Verify

- [ ] Run the new tests and the generation prepare tests.
