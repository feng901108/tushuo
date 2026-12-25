export type Role = 'edit' | 'comment' | 'view'

export type AccountRole = 'admin' | 'member' | 'client'
export type AccountKind = 'team' | 'client' | 'legacy'

export interface AuthAccount {
  id: string
  kind: AccountKind
  role: AccountRole
  status: 'active' | 'disabled'
  displayName: string
  username?: string
  phone?: string
  organization?: string
  projectIds?: string[]
  avatarUrl?: string | null
  isLegacy?: boolean
  createdAt?: string | null
  updatedAt?: string | null
  lastLoginAt?: string | null
}

export interface ProjectSummary {
  id: string
  title: string
  description: string
  createdAt: string
  updatedAt: string
  drawingName: string | null
  drawingCount?: number
  itemCount: number
  role: Role
}

export type ItemType = 'image' | 'video' | 'note' | 'pin' | 'region'
export type ItemColor = 'clay' | 'sage' | 'ochre' | 'ink'

export interface Asset {
  id: string
  name: string
  mime: string
  size: number
  kind: 'image' | 'video' | 'drawing'
  ext: string
  createdAt: string
}

export interface Drawing {
  id: string
  assetId: string
  name: string
  ext: string
  size: number
  uploadedAt: string
  view: ViewBox | null
  /** PDF 多页拆分后的页码（1-based）。旧数据 / 非多页 PDF / 其他格式没有此字段。 */
  page?: number
}

export interface BoardPoint {
  x: number
  y: number
}

export interface BoardItem {
  id: string
  type: ItemType
  drawingId: string
  /** World-space CAD anchor, in drawing coordinates. */
  x: number
  y: number
  title: string
  body: string
  assetId?: string
  /** Card width in CSS pixels. */
  width?: number
  color?: ItemColor
  /** Small JPEG data URL captured from a video, used in print previews. */
  poster?: string
  /** Filled freehand / rectangle region, in drawing world coordinates. */
  points?: BoardPoint[]
  /** Fill opacity for a region (0.05..0.9). */
  opacity?: number
  createdAt: string
}

export interface ViewBox {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export interface Project {
  id: string
  title: string
  description: string
  createdAt: string
  updatedAt: string
  drawings: Drawing[]
  items: BoardItem[]
  assets: Asset[]
  role: Role
  shareToken?: string
}

export interface ProjectPatch {
  title?: string
  description?: string
}

export interface DrawingPatch {
  items?: BoardItem[]
  view?: ViewBox | null
}

export interface PaletteEntry {
  label: string
  accent: string
  accentSoft: string
  note: string
  noteLine: string
  text: string
}

export const PALETTES: Record<ItemColor, PaletteEntry> = {
  clay: {
    label: '砖红',
    accent: '#B64B2F',
    accentSoft: '#F1D9CF',
    note: '#F7E5DC',
    noteLine: '#D8A18C',
    text: '#6E2A18'
  },
  sage: {
    label: '松绿',
    accent: '#4F6F58',
    accentSoft: '#DCE6DA',
    note: '#E5ECDF',
    noteLine: '#9DB29A',
    text: '#294332'
  },
  ochre: {
    label: '藤黄',
    accent: '#A47A27',
    accentSoft: '#F2E5C2',
    note: '#F8EDCB',
    noteLine: '#D4BB7A',
    text: '#5B4112'
  },
  ink: {
    label: '青墨',
    accent: '#3E566A',
    accentSoft: '#DAE2E9',
    note: '#E4EAEF',
    noteLine: '#9FB1C1',
    text: '#243646'
  }
}

export const ITEM_TYPE_LABEL: Record<ItemType, string> = {
  image: '图片',
  video: '视频',
  note: '便签',
  pin: '标记',
  region: '区域'
}

export const DEFAULT_WIDTH: Record<ItemType, number> = {
  image: 248,
  video: 288,
  note: 232,
  pin: 28,
  region: 200
}

export function projectRole(project: Project | null | undefined): Role {
  return project?.role ?? 'edit'
}
