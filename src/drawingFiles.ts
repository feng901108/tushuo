/**
 * 图纸文件格式判断与上传前检查。
 *
 * 图说的「图纸 Drawing」不只接收 DWG/DXF：PDF 与常见图片也可以作为底图。
 * 这里集中管理扩展名白名单与上传前检查，首页新建项目、空画板添加第一张图纸、
 * 已有项目「添加图纸」都走同一套规则，避免三处提示 / accept 不一致。
 *
 * 注意：PDF 的多页拆分在服务端按 `pages` 参数完成，每页成为一张独立 Drawing
 *（共享同一个 PDF asset），因此每页仍然有自己的批注与上次视图。
 */

export const DRAWING_CAD_EXTS = ['dwg', 'dxf'] as const
export const DRAWING_IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif'] as const
export const DRAWING_PDF_EXTS = ['pdf'] as const
export const DRAWING_EXTS = [...DRAWING_CAD_EXTS, ...DRAWING_PDF_EXTS, ...DRAWING_IMAGE_EXTS] as const

/** 首页与工作台文件选择框的 accept，与后端 TYPES_BY_KIND.drawing 保持一致。 */
export const DRAWING_ACCEPT = '.dwg,.dxf,.pdf,.png,.jpg,.jpeg,.webp,.gif,.avif'
export const DRAWING_FORMATS = 'DWG、DXF、PDF、图片'
export const DRAWING_FORMATS_LONG = 'DWG、DXF、PDF、PNG、JPG、WEBP、GIF、AVIF'
/** 与 server/index.mjs 的 DRAWINGS_MAX 保持一致。 */
export const DRAWINGS_MAX = 40

export function drawingExt(name: string): string {
  const base = String(name ?? '').replace(/\\/g, '/').split('/').pop() ?? ''
  const dot = base.lastIndexOf('.')
  return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : ''
}

export type DrawingFileKind = 'cad' | 'pdf' | 'image' | null

export function drawingKindByExt(ext: string): DrawingFileKind {
  const normalized = ext.toLowerCase()
  if ((DRAWING_CAD_EXTS as readonly string[]).includes(normalized)) return 'cad'
  if (normalized === 'pdf') return 'pdf'
  if ((DRAWING_IMAGE_EXTS as readonly string[]).includes(normalized)) return 'image'
  return null
}

export function isRasterDrawingExt(ext: string): boolean {
  const kind = drawingKindByExt(ext)
  return kind === 'pdf' || kind === 'image'
}

export const DRAWING_FORMAT_ERROR = `图纸格式不支持，请选择 ${DRAWING_FORMATS}（${DRAWING_IMAGE_EXTS.map((ext) => ext.toUpperCase()).join('、')}）文件。`

export interface DrawingFileInfo {
  kind: Exclude<DrawingFileKind, null>
  /** PDF 页数；非 PDF 恒为 1。 */
  pages: number
}

/**
 * 上传前在浏览器里做一次轻量校验：
 * - PDF：用 pdf.js 打开并读页数，加密 / 损坏 / 超过项目上限提前报清楚；
 * - 图片：用 createImageBitmap 解码（很大的图片跳过，交给查看器报错）。
 * - DWG/DXF：保持原有解析路径，不在上传前额外解析。
 * 校验失败会在创建项目 / 上传之前抛错，不会留下空项目或脏资产。
 */
export async function inspectDrawingFile(file: File): Promise<DrawingFileInfo> {
  if (!file || !file.name) throw new Error('没有选择文件，请重新选择。')
  if (!file.size) throw new Error('文件是空的，请重新选择一份完整的图纸。')
  const ext = drawingExt(file.name)
  const kind = drawingKindByExt(ext)
  if (!kind) throw new Error(DRAWING_FORMAT_ERROR)

  if (kind === 'pdf') {
    const { countPdfPages, friendlyPdfError } = await import('./cad/pdfSource')
    let pages: number
    try {
      pages = await countPdfPages(file)
    } catch (error) {
      throw new Error(friendlyPdfError(error))
    }
    if (!Number.isFinite(pages) || pages < 1) throw new Error('这份 PDF 里没有可显示的页面。')
    if (pages > DRAWINGS_MAX) {
      throw new Error(`这份 PDF 有 ${pages} 页，超过一个项目最多 ${DRAWINGS_MAX} 张图纸的上限，请拆分后再上传。`)
    }
    return { kind, pages }
  }

  if (kind === 'image') {
    if (file.size <= 64 * 1024 * 1024 && typeof createImageBitmap === 'function') {
      let bitmap: ImageBitmap | null = null
      try {
        bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
      } catch {
        throw new Error('这张图片无法解码，请确认文件没有损坏（支持 PNG、JPG、WEBP、GIF、AVIF）。')
      } finally {
        bitmap?.close?.()
      }
    }
    return { kind, pages: 1 }
  }

  return { kind, pages: 1 }
}
