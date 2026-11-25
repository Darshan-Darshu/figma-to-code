import type { Bounds } from './design.js'

export type LineFlow = 'se' | 'sw' | 'ne' | 'nw'

export interface EditShape {
  id: string
  kind: 'frame' | 'section' | 'rectangle' | 'ellipse' | 'polygon' | 'star' | 'slice' | 'line' | 'arrow'
  name: string
  parentId: string
  childIds: string[]
  bounds: Bounds
  fill: string
  flow?: LineFlow
}

export interface EditMedia {
  id: string
  kind: 'image' | 'video'
  name: string
  parentId: string
  childIds: string[]
  bounds: Bounds
  fill: string
  src: string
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
  pathId?: string
}

export type EditNode = EditShape | EditMedia | EditText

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
