import type { Bounds } from './design.js'

export interface EditShape {
  id: string
  kind: 'frame' | 'rectangle'
  name: string
  parentId: string
  childIds: string[]
  bounds: Bounds
  fill: string
}

export interface EditText {
  id: string
  kind: 'text'
  name: string
  parentId: string
  bounds: Bounds
  fill: string
  content: string
  fontSize: number
}

export type EditNode = EditShape | EditText

export interface EditDocument {
  fileKey: string
  overrides: Record<string, Bounds>
  names: Record<string, string>
  content: Record<string, string>
  fontSizes: Record<string, number>
  fills: Record<string, string>
  nodes: Record<string, EditNode>
  roots: Record<string, string[]>
}

export interface EditLoad {
  document: EditDocument
  warning: string | null
}

export interface EditSaveSuccess {
  ok: true
}

export interface EditSaveFailure {
  ok: false
  message: string
}

export type EditSaveResult = EditSaveSuccess | EditSaveFailure

