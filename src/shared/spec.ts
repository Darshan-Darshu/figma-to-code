import type { AnnotationProject } from './annotation/index.js'

export type AppSpec = AnnotationProject

export interface SpecLoad {
  spec: AppSpec
  warning: string | null
}

export interface SpecSaveSuccess {
  ok: true
  revision: number
}

export interface SpecSaveFailure {
  ok: false
  message: string
}

export type SpecSaveResult = SpecSaveSuccess | SpecSaveFailure

export interface ExportNodeInput {
  fileKey: string
  nodeId: string
}

export interface ExportNodeSuccess {
  ok: true
  png: string | null
  svg: string | null
  warning: string | null
}

export type ExportNodeResult = ExportNodeSuccess | SpecSaveFailure
