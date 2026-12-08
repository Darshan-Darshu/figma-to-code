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
  svgUrl?: string | null
  imageRef: string | null
  text: string | null
  fontSize: number | null
  fontWeight: number | null
  fill: string | null
  cornerRadius: number | null
  opacity: number
  inspect?: NodeInspect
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
  styles?: FileStyle[]
  structureComplete?: boolean
  metadataVersion?: number
  scopedImport?: boolean
  pendingNodeIds?: string[]
}

export type DesignPaint =
  | { type: 'solid'; color: string }
  | { type: 'gradient'; stops: { color: string; position: number }[] }
  | { type: 'image'; imageRef?: string }

export type DesignEffect =
  | { type: 'shadow'; color: string | null; offsetX: number; offsetY: number; blur: number; spread: number }
  | { type: 'blur'; blur: number }

export interface FileColorStyle {
  id: string
  name: string
  kind: 'color'
  paints: DesignPaint[]
}

export interface FileTextStyle {
  id: string
  name: string
  kind: 'text'
  fontFamily: string | null
  fontSize: number | null
  fontWeight: number | null
  lineHeight: number | null
  letterSpacing: number | null
}

export interface FileEffectStyle {
  id: string
  name: string
  kind: 'effect'
  effects: DesignEffect[]
}

export type FileStyle = FileColorStyle | FileTextStyle | FileEffectStyle

export interface NodeLayout {
  direction: 'horizontal' | 'vertical'
  gap: number
  paddingTop: number
  paddingRight: number
  paddingBottom: number
  paddingLeft: number
  primaryAlign: string
  counterAlign: string
  horizontal: string | null
  vertical: string | null
}

export interface NodeInspect {
  fillStyle: string | null
  textStyle: string | null
  effectStyle: string | null
  fontFamily: string | null
  lineHeight: number | null
  letterSpacing: number | null
  textAlign: string | null
  textCase: string | null
  fills: DesignPaint[]
  stroke: { color: string | null; weight: number | null } | null
  effects: DesignEffect[]
  corners: [number, number, number, number] | null
  layout: NodeLayout | null
  componentName: string | null
  variants: { name: string; value: string }[]
  component?: {
    id: string | null
    key: string | null
    setId: string | null
    remote: boolean | null
    properties: { name: string; type: string | null; value: unknown }[]
    definitions: { name: string; type: string | null; defaultValue?: unknown; variantOptions?: string[] }[] | null
  }
  exportSettings?: { format: string; suffix: string; constraint?: { type: string; value: number } }[]
  prototype?: { transitionNodeId?: string; transitionDuration?: number; transitionEasing?: string; reactions?: unknown[] }
}

export interface ImageUpdate {
  nodeId: string
  imageUrl: string | null
  svgUrl?: string | null
  warning?: string
}

export interface RenderNodesInput {
  fileKey: string
  nodeIds: string[]
}

export type RenderNodesResult = { ok: true; updates: ImageUpdate[] } | { ok: false; message: string }

export interface ImportProgress {
  jobId?: string
  sessionId?: string
  version?: string
  phase?: 'loading' | 'ready' | 'rendering' | 'complete' | 'paused' | 'failed' | 'cancelled'
  message?: string
  fileKey: string
  pageId: string
  completedPages: number
  totalPages: number
  currentPage?: number
  pageName?: string
  completedFrames?: number
  totalFrames?: number
  requiresToken?: boolean
  updates: ImageUpdate[]
  styles?: FileStyle[]
  nodeDetails?: {
    nodes: Record<string, DesignNode>
    pendingNodeIds: string[]
    complete: boolean
  }
}

export interface ImportSuccess {
  ok: true
  file: DesignFile
  jobId?: string
}

export interface ImportFailure {
  ok: false
  error: 'bad-url' | 'unauthorized' | 'not-found' | 'rate-limit' | 'cancelled' | 'figma'
  message: string
}

export type ImportResult = ImportSuccess | ImportFailure

export type ResumeImportResult = { ok: true } | { ok: false; message: string }

export interface ImportInput {
  url: string
  token: string
}

export interface SelectedImportInput extends ImportInput {
  sessionId: string
  selectedPageIds: string[]
}

export interface PageListSuccess {
  ok: true
  sessionId: string
  fileKey: string
  name: string
  version: string
  pages: { id: string; name: string }[]
  importedPageIds: string[]
}

export type PageListResult = PageListSuccess | ImportFailure

export interface RecentProject {
  fileKey: string
  name: string
  url: string
  openedAt: string
  thumbnailUrl: string | null
}

export type OpenRecentResult =
  | { ok: true; file: DesignFile; jobId?: string }
  | { ok: false; message: string }
