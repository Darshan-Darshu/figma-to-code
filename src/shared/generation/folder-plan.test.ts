import assert from 'node:assert/strict'
import path from 'node:path'
import { describe, it } from 'node:test'
import { createSession } from './session.ts'
import {
  allowFolderGeneration,
  applyPlanResult,
  approveFolderPlan,
  beginFolderPlan,
  bindApprovedFolder,
  shouldBeginFolderPlan,
  undoFolderPlan
} from './folder-plan.ts'
import { panelMode } from './panel.ts'
import type { PlanPanelStatus, PlanningSession } from './types.ts'

const oldFolder = path.resolve('/projects/test')
const newFolder = path.resolve('/projects/test-02')

function approvedSession(): PlanningSession {
  return {
    ...createSession('file', 43),
    status: 'approved',
    approval: 'approved',
    approvedFolder: oldFolder
  }
}

function status(partial: Partial<PlanPanelStatus>): PlanPanelStatus {
  return partial as PlanPanelStatus
}

describe('folder plan', () => {
  it('starts a plan in an unplanned folder and keeps the approved folder on Plan', () => {
    const session = approvedSession()
    assert.equal(shouldBeginFolderPlan(session, oldFolder, 'start'), false)
    assert.equal(shouldBeginFolderPlan(session, newFolder, 'start'), true)
    const begun = beginFolderPlan(session, newFolder)
    assert.equal(begun.approvedFolder, null)
    assert.equal(begun.suspendedFolder, oldFolder)
    assert.equal(begun.activeFolder, newFolder)
    assert.equal(begun.approval, 'pending')
    assert.equal(begun.status, 'initializing')
  })

  it('keeps Generate waiting while a question is open', () => {
    const begun = beginFolderPlan(approvedSession(), newFolder)
    const asked = { ...begun, status: 'awaiting_clarification' as const, pendingQuestions: [] }
    const paused = applyPlanResult(asked, newFolder, false, 0)
    assert.equal(paused.suspendedFolder, oldFolder)
    assert.equal(paused.approval, 'pending')
    assert.equal(allowFolderGeneration(paused, oldFolder, true).ok, false)
    assert.equal(allowFolderGeneration(paused, newFolder, false).ok, false)
  })

  it('restores the previous folder when the run stops before writing', () => {
    const begun = beginFolderPlan(approvedSession(), newFolder)
    const failed = applyPlanResult({ ...begun, status: 'failed' }, newFolder, false, 1)
    assert.equal(failed.approvedFolder, oldFolder)
    assert.equal(failed.suspendedFolder, null)
    assert.equal(failed.approval, 'approved')
    assert.equal(failed.status, 'approved')
    assert.equal(allowFolderGeneration(failed, oldFolder, true).ok, true)
    assert.deepEqual(allowFolderGeneration(failed, newFolder, false), { ok: false, message: 'Plan this folder before generating.' })
  })

  it('waits for approval in the folder that received the plan', () => {
    const begun = beginFolderPlan(approvedSession(), newFolder)
    const written = applyPlanResult({ ...begun, status: 'awaiting_approval' }, newFolder, true, 0)
    assert.equal(written.planningFolder, newFolder)
    assert.equal(written.suspendedFolder, null)
    assert.equal(written.approvedFolder, null)
    assert.deepEqual(allowFolderGeneration(written, newFolder, true), { ok: false, message: 'Approve the plan before generating.' })
    assert.deepEqual(approveFolderPlan(written, oldFolder, true), { ok: false, message: 'Plan this folder before approving.' })
    const approved = approveFolderPlan(written, newFolder, true)
    assert.equal(approved.ok, true)
    if (!approved.ok) return
    assert.equal(approved.session.approvedFolder, newFolder)
    assert.equal(approved.session.planningFolder, null)
    assert.equal(allowFolderGeneration(approved.session, newFolder, true).ok, true)
    assert.deepEqual(allowFolderGeneration(approved.session, oldFolder, true), { ok: false, message: 'Plan this folder before generating.' })
  })

  it('binds an approved session to the first folder that already has plan files', () => {
    const session = { ...approvedSession(), approvedFolder: null }
    assert.equal(bindApprovedFolder(session, newFolder, false), null)
    assert.equal(bindApprovedFolder(session, oldFolder, true)?.approvedFolder, oldFolder)
    assert.equal(bindApprovedFolder({ ...session, planningFolder: newFolder }, oldFolder, true), null)
  })

  it('clears approval when the approved folder undoes its plan', () => {
    const cleared = undoFolderPlan(approvedSession(), oldFolder)
    assert.equal(cleared?.approvedFolder, null)
    assert.equal(cleared?.approval, 'pending')
    assert.equal(undoFolderPlan(approvedSession(), newFolder), null)
  })
})

describe('plan panel folder mode', () => {
  it('shows Plan for an unplanned folder while another folder is approved', () => {
    const base = { hasFolder: true, hasBlueprint: true, running: false, planned: false }
    assert.equal(panelMode({
      ...base,
      folder: newFolder,
      status: status({ approved: true, stale: false, sessionStatus: 'approved', questions: [], approvedFolder: oldFolder })
    }), 'briefing')
    assert.equal(panelMode({
      ...base,
      planned: true,
      folder: oldFolder,
      status: status({ approved: true, stale: false, sessionStatus: 'approved', questions: [], approvedFolder: oldFolder })
    }), 'approved')
  })

  it('keeps a folder ready when it has plan files while another folder is awaiting approval', () => {
    assert.equal(panelMode({
      hasFolder: true,
      hasBlueprint: true,
      running: false,
      planned: true,
      folder: newFolder,
      status: status({ approved: false, stale: false, sessionStatus: 'awaiting_approval', questions: [], planningFolder: newFolder })
    }), 'review')
    assert.equal(panelMode({
      hasFolder: true,
      hasBlueprint: true,
      running: false,
      planned: true,
      folder: oldFolder,
      status: status({ approved: false, ok: true, stale: false, sessionStatus: 'awaiting_approval', questions: [], planningFolder: newFolder })
    }), 'review')
  })

  it('shows the ready plan when this folder has plan files and the session no longer matches', () => {
    assert.equal(panelMode({
      hasFolder: true,
      hasBlueprint: true,
      running: false,
      planned: true,
      folder: newFolder,
      status: status({ approved: false, ok: true, stale: false, sessionStatus: 'initializing', questions: [], planningFolder: null, approvedFolder: null })
    }), 'review')
  })

  it('shows Retry while the failed plan error is still open', () => {
    assert.equal(panelMode({
      hasFolder: true,
      hasBlueprint: true,
      running: false,
      planned: false,
      failedHere: true,
      folder: newFolder,
      status: status({ approved: true, stale: false, sessionStatus: 'approved', questions: [], approvedFolder: oldFolder })
    }), 'failed')
  })
})
