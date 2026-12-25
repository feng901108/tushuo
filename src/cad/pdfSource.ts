/**
 * PDF 页 → 浏览器 Canvas（pdf.js）。
 *
 * 只做「把 PDF 的某一页画成一块高清底图」这一件事：
 * - 不把 PDF 当成批注图片资源，PDF 仍然是 Drawing；
 * - 页面内容只通过 pdf.js 渲染到 canvas，不注入 HTML / 不执行脚本；
 * - 多页由服务端拆成多张 Drawing（同一份 PDF asset，page 1..N），
 *   每页有自己的批注 / 视图，互不影响。
 */
import * as pdfjsLib from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

// pdf.js v6 的 worker 是 ES module；Vite 会把 ?url 资源放到构建产物里并带
// 上部署 base 前缀，部署在子路径时也能加载（与 MLightCAD 的 worker 同理）。
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl

/** 把 pdf.js 的异常翻译成用户能看懂的提示。 */
export function friendlyPdfError(error: unknown): string {
  const name = typeof error === 'object' && error && 'name' in error ? String((error as { name: unknown }).name) : ''
  if (name === 'PasswordException') return '这份 PDF 设置了打开密码。请先在 PDF 软件里解除密码，再上传一份。'
  if (name === 'InvalidPDFException') return 'PDF 文件已损坏或格式不正确，请重新导出后再上传。'
  if (name === 'MissingPDFException') return '读取不到这个 PDF，请重新选择文件。'
  if (name === 'UnexpectedResponseException') return '读取 PDF 时服务器返回了意外响应，请稍后重试。'
  const message = error instanceof Error && error.message ? error.message : ''
  return message ? `PDF 打不开：${message}` : 'PDF 打不开，请确认文件没有损坏或加密。'
}

async function openPdfDocument(buffer: ArrayBuffer | Uint8Array) {
  const data = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  const task = pdfjsLib.getDocument({ data, useSystemFonts: true })
  return task.promise
}

/** 读取 PDF 页数（上传前校验；不会渲染页面）。 */
export async function countPdfPages(blob: Blob): Promise<number> {
  const buffer = await blob.arrayBuffer()
  const doc = await openPdfDocument(buffer)
  try {
    return doc.numPages
  } finally {
    await doc.loadingTask.destroy().catch(() => {})
  }
}

export interface PdfPageHandle {
  /** 世界坐标宽 / 高（PDF point，旋转后）。 */
  width: number
  height: number
  pageNumber: number
  pageCount: number
  /** 单页位图的最大渲染倍率（受 6000px 长边限制，避免爆内存）。 */
  maxScale: number
  /** 按 scale（相对 PDF point）渲染整页，返回新的 canvas。并发调用串行执行。 */
  render(scale: number): Promise<HTMLCanvasElement>
  destroy(): void
}

/**
 * 打开 PDF 的指定页（1-based）。调用方按需 render(scale) 生成位图；
 * 放大查看 / 打印时可再次以更高倍率渲染，因此文字在线条放大后仍然清晰。
 */
export async function openPdfPage(buffer: ArrayBuffer, pageNumber = 1): Promise<PdfPageHandle> {
  const doc = await openPdfDocument(buffer)
  let page: Awaited<ReturnType<typeof doc.getPage>>
  try {
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > doc.numPages) {
      throw new Error(`这份 PDF 只有 ${doc.numPages} 页，第 ${pageNumber} 页不存在。`)
    }
    page = await doc.getPage(pageNumber)
  } catch (error) {
    await doc.loadingTask.destroy().catch(() => {})
    throw error
  }

  const baseViewport = page.getViewport({ scale: 1 })
  const width = baseViewport.width
  const height = baseViewport.height
  const maxScale = Math.max(0.5, Math.min(8, 6000 / Math.max(width, height)))
  let destroyed = false
  let tail: Promise<void> = Promise.resolve()

  async function renderAt(scale: number): Promise<HTMLCanvasElement> {
    const viewport = page.getViewport({ scale })
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.ceil(viewport.width))
    canvas.height = Math.max(1, Math.ceil(viewport.height))
    await page.render({ canvas, viewport, background: '#ffffff' }).promise
    return canvas
  }

  function render(scale: number): Promise<HTMLCanvasElement> {
    const wanted = Math.max(0.5, Math.min(Number.isFinite(scale) ? scale : 1, maxScale))
    const run = tail.then(() => {
      if (destroyed) throw new Error('PDF 页面已关闭，请重新打开。')
      return renderAt(wanted)
    })
    // 某次渲染失败不能卡死后续的放大 / 打印渲染请求。
    tail = run.then(() => undefined, () => undefined)
    return run
  }

  return {
    width,
    height,
    pageNumber,
    pageCount: doc.numPages,
    maxScale,
    render,
    destroy() {
      if (destroyed) return
      destroyed = true
      try { void page.cleanup() } catch { /* ignore */ }
      void doc.loadingTask.destroy().catch(() => {})
    }
  }
}
