export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

export interface DesignNode {
  id: string
  name: string
  type: string
  parentId: string | null
  childIds: string[]
  bounds: Bounds | null
  renderBounds: Bounds | null
  visible: boolean
  imageUrl: string | null
  imageRef: string | null
  text: string | null
  fontSize: number | null
  fontWeight: number | null
  fill: string | null
  cornerRadius: number | null
  opacity: number
}

export interface DesignPage {
  id: string
  name: string
  childIds: string[]
}

export interface DesignFile {
  name: string
  fileKey: string
  version: string
  pages: DesignPage[]
  nodes: Record<string, DesignNode>
  warnings: string[]
}

export interface ImageUpdate {
  nodeId: string
  imageUrl: string | null
  warning?: string
}

export interface ImportProgress {
  fileKey: string
  pageId: string
  completedPages: number
  totalPages: number
  updates: ImageUpdate[]
}

export interface ImportSuccess {
  ok: true
  file: DesignFile
}

export interface ImportFailure {
  ok: false
  error: 'bad-url' | 'unauthorized' | 'not-found' | 'rate-limit' | 'figma'
  message: string
}

export type ImportResult = ImportSuccess | ImportFailure

export interface ImportInput {
  url: string
  token: string
}

export interface RecentProject {
  fileKey: string
  name: string
  url: string
  openedAt: string
  thumbnailUrl: string | null
}

export type OpenRecentResult =
  | { ok: true; file: DesignFile }
  | { ok: false; message: string }
