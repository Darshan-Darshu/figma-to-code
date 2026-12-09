import path from 'node:path'
import type { PlanningSession } from './types.js'

export function folderPath(value: string | null | undefined): string | null {
  if (!value || !value.trim()) return null
  return path.resolve(value)
}

export function sameFolder(left: string | null | undefined, right: string | null | undefined): boolean {
  const first = folderPath(left)
  const second = folderPath(right)
  return first !== null && first === second
}

export function shouldBeginFolderPlan(session: PlanningSession, target: string, action: string): boolean {
  if (action === 'continue' && sameFolder(session.activeFolder, target)) return false
  if (action === 'start' && session.status === 'awaiting_approval' && sameFolder(session.planningFolder, target)) return false
  if (action === 'start' && session.approval === 'approved' && session.status === 'approved' && sameFolder(session.approvedFolder, target)) return false
  return true
}

export function beginFolderPlan(session: PlanningSession, target: string): PlanningSession {
  return {
    ...session,
    suspendedFolder: session.approvedFolder,
    approvedFolder: null,
    planningFolder: null,
    activeFolder: folderPath(target),
    approval: 'pending',
    status: 'initializing',
    pendingQuestions: []
  }
}

export function applyPlanResult(session: PlanningSession, target: string, published: boolean, code: number): PlanningSession {
  if (published) {
    return {
      ...session,
      planningFolder: folderPath(target),
      activeFolder: null,
      suspendedFolder: null,
      approval: 'pending'
    }
  }
  if (code !== 0 && session.suspendedFolder) {
    return {
      ...session,
      approvedFolder: session.suspendedFolder,
      suspendedFolder: null,
      activeFolder: null,
      planningFolder: null,
      approval: 'approved',
      status: 'approved'
    }
  }
  return session
}

export function approveFolderPlan(session: PlanningSession, target: string, written: boolean): { ok: true; session: PlanningSession } | { ok: false; message: string } {
  if (written && session.status === 'approved' && session.approval === 'approved' && sameFolder(session.approvedFolder, target)) return { ok: true, session }
  if (!written || session.status !== 'awaiting_approval' || !sameFolder(session.planningFolder, target)) {
    return { ok: false, message: 'Plan this folder before approving.' }
  }
  return {
    ok: true,
    session: {
      ...session,
      approvedFolder: session.planningFolder,
      planningFolder: null,
      activeFolder: null,
      suspendedFolder: null,
      status: 'approved',
      approval: 'approved'
    }
  }
}

export function bindApprovedFolder(session: PlanningSession, target: string, written: boolean): PlanningSession | null {
  if (session.approval !== 'approved' || session.approvedFolder || session.planningFolder || session.activeFolder || session.suspendedFolder || !written) return null
  return { ...session, approvedFolder: folderPath(target) }
}

export function undoFolderPlan(session: PlanningSession, target: string): PlanningSession | null {
  const approved = sameFolder(session.approvedFolder, target)
  const planning = sameFolder(session.planningFolder, target)
  if (!approved && !planning) return null
  return {
    ...session,
    approvedFolder: approved ? null : session.approvedFolder,
    planningFolder: planning ? null : session.planningFolder,
    approval: 'pending',
    status: 'initializing'
  }
}

export function allowFolderGeneration(session: PlanningSession | null, target: string, written: boolean): { ok: true } | { ok: false; message: string } {
  if (session && sameFolder(session.approvedFolder, target) && session.approval === 'approved' && written) return { ok: true }
  if (session && sameFolder(session.planningFolder, target) && written) return { ok: false, message: 'Approve the plan before generating.' }
  return { ok: false, message: 'Plan this folder before generating.' }
}
