/**
 * 轻量栅格底图查看器（PDF 页 / 图片）。
 *
 * 图说的白板能力（批注、圈画、缩放、上次视图、框选打印、公开分享）都只依赖
 * AcTrView2d 的一小部分接口。这里用一块 <canvas> + 一台简单的 y 轴向上的相机
 * 实现同样的接口，把 PDF 页 / 图片当作「图纸」铺在画布上：
 *
 * - 世界坐标：PDF 用 PDF point（y 向上，左下角原点），图片用像素（y 向上）。
 *   批注继续以世界坐标保存，切换查看器不影响已有的批注位置。
 * - 缩放 / 平移 / 双指捏合 / 滚轮缩放（沿用 installWheelZoom）/ 适应全图。
 * - PDF 放大后按需用 pdf.js 重新渲染更高清的一页（不是 CSS 拉伸）。
 * - captureWorldBox 直接从底图位图裁剪，供「框选打印」合成批注使用。
 *
 * 真正的 DWG/DXF 仍然走 MLightCAD（或 flyfish），不经过这里。
 */
import type { AcTrView2d } from '@mlightcad/cad-simple-viewer'
import type { ViewBox } from '../types'
import type { PdfPageHandle } from './pdfSource'

class MiniEmitter {
  private listeners = new Set<(...args: unknown[]) => void>()
  addEventListener(listener: (...args: unknown[]) => void) {
    this.listeners.add(listener)
  }
  removeEventListener(listener: (...args: unknown[]) => void) {
    this.listeners.delete(listener)
  }
  dispatch(...args: unknown[]) {
    for (const listener of [...this.listeners]) {
      try { listener(...args) } catch { /* listener errors must not break the viewer */ }
    }
  }
}

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif'
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function dprOf(): number {
  // 上限 2：手机上 dpr 3 会让 2D canvas 多占很多内存，画质提升有限。
  return Math.min(2, Math.max(1, window.devicePixelRatio || 1))
}

function flatViewBox(box: any): ViewBox | null {
  if (!box) return null
  const flat = Number.isFinite(box.minX) && Number.isFinite(box.minY) && Number.isFinite(box.maxX) && Number.isFinite(box.maxY)
  if (flat) return { minX: box.minX, minY: box.minY, maxX: box.maxX, maxY: box.maxY }
  if (box.min && box.max && Number.isFinite(box.min.x) && Number.isFinite(box.min.y) && Number.isFinite(box.max.x) && Number.isFinite(box.max.y)) {
    return { minX: box.min.x, minY: box.min.y, maxX: box.max.x, maxY: box.max.y }
  }
  return null
}

function imageDims(image: CanvasImageSource): { width: number; height: number } {
  const anyImage = image as any
  const width = anyImage.naturalWidth || anyImage.width || 0
  const height = anyImage.naturalHeight || anyImage.height || 0
  return { width, height }
}

let activeRaster: RasterAdapter | null = null

export interface RasterAdapter {
  [key: string]: any
  __raster: true
  destroy(): void
  captureWorldBox(box: ViewBox, longSide: number): Promise<string>
}

export function getActiveRaster(): RasterAdapter | null {
  return activeRaster
}

/** 删除 host 里的栅格查看器 DOM（切换图纸 / 卸载时调用）。 */
export function disposeRasterHost(host: HTMLElement): void {
  const old = host.querySelector<HTMLElement>('.raster-host')
  if (old) {
    try { (old as unknown as { __dispose?: () => void }).__dispose?.() } catch { /* ignore */ }
    old.remove()
  }
  host.classList.remove('is-raster')
  if (activeRaster) {
    try { activeRaster.destroy() } catch { /* ignore */ }
  }
}

async function decodeImage(buffer: ArrayBuffer, ext: string): Promise<{ image: CanvasImageSource; width: number; height: number; close: () => void }> {
  const blob = new Blob([buffer], { type: IMAGE_MIME[ext] || 'application/octet-stream' })
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' })
      if (bitmap.width > 0 && bitmap.height > 0) {
        return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close?.() }
      }
      bitmap.close?.()
    } catch {
      // fall through to the <img> decoder (some browsers reject an AVIF/GIF in createImageBitmap)
    }
  }
  const url = URL.createObjectURL(blob)
  try {
    const img = new Image()
    img.decoding = 'async'
    img.src = url
    await img.decode()
    if (!img.naturalWidth || !img.naturalHeight) throw new Error('empty image')
    return { image: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) }
  } catch {
    URL.revokeObjectURL(url)
    throw new Error('这张图片无法解码，请确认文件没有损坏（支持 PNG、JPG、WEBP、GIF、AVIF）。')
  }
}

export interface RasterLoadOptions {
  ext: string
  name: string
  /** PDF 页码（1-based）；多页 PDF 在服务端被拆成多张 Drawing。 */
  page?: number
  savedView?: ViewBox | null
}

export async function loadRasterDrawing(
  host: HTMLElement,
  buffer: ArrayBuffer,
  options: RasterLoadOptions
): Promise<AcTrView2d> {
  const ext = String(options.ext || '').toLowerCase()
  disposeRasterHost(host)
  host.classList.remove('is-flyfish')

  let pdfPage: PdfPageHandle | null = null
  let image: CanvasImageSource | null = null
  let width = 0
  let height = 0
  let imageClose: () => void = () => {}
  let renderScale = 0

  try {
    if (ext === 'pdf') {
      const { openPdfPage } = await import('./pdfSource')
      pdfPage = await openPdfPage(buffer, options.page ?? 1)
      width = pdfPage.width
      height = pdfPage.height
    } else {
      const decoded = await decodeImage(buffer, ext)
      image = decoded.image
      width = decoded.width
      height = decoded.height
      imageClose = decoded.close
    }
    if (!(width > 0 && height > 0)) throw new Error('图纸尺寸为空，无法显示。')

    const wrapper = document.createElement('div')
    wrapper.className = 'raster-host'
    wrapper.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:2;background:#fff'
    const canvas = document.createElement('canvas')
    canvas.className = 'raster-canvas'
    canvas.setAttribute('aria-label', options.name || '图纸底图')
    canvas.dataset.drawingPage = String(options.page ?? 1)
    canvas.dataset.drawingExt = ext
    canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;background:#fff'
    wrapper.appendChild(canvas)
    host.appendChild(wrapper)
    host.classList.add('is-raster')

    const viewChanged = new MiniEmitter()
    const renderFrame = new MiniEmitter()

    let destroyed = false
    let zoom = 1
    let center = { x: width / 2, y: height / 2 }
    let hasFramed = false
    let sceneRenderCount = 0
    let paintRaf = 0
    let qualityTimer = 0
    let upgrading = false
    let pendingScale = 0
    let pdfReady = !pdfPage

    const cssWidth = () => canvas.clientWidth || host.clientWidth || 1
    const cssHeight = () => canvas.clientHeight || host.clientHeight || 1

    function extents() {
      return { min: { x: 0, y: 0 }, max: { x: width, y: height }, isEmpty: () => false }
    }

    function worldToScreen(point: { x: number; y: number }) {
      const w = cssWidth(), h = cssHeight()
      return { x: (point.x - center.x) * zoom + w / 2, y: (center.y - point.y) * zoom + h / 2 }
    }

    function screenToWorld(point: { x: number; y: number }) {
      const w = cssWidth(), h = cssHeight()
      return { x: (point.x - w / 2) / zoom + center.x, y: center.y - (point.y - h / 2) / zoom }
    }

    function setViewBox(box: ViewBox, margin = 1): boolean {
      const dx = box.maxX - box.minX
      const dy = box.maxY - box.minY
      if (!(dx > 0 && dy > 0) || !Number.isFinite(dx) || !Number.isFinite(dy)) return false
      const safeMargin = Number.isFinite(margin) && margin > 0 ? margin : 1
      zoom = clamp(Math.min(cssWidth() / dx, cssHeight() / dy) / safeMargin, 1e-6, 1e9)
      center = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 }
      return true
    }

    function fitInternal() {
      setViewBox({ minX: 0, minY: 0, maxX: width, maxY: height }, 1.1)
    }

    function paint() {
      if (destroyed) return
      const w = cssWidth(), h = cssHeight()
      const ratio = dprOf()
      const pixelW = Math.max(1, Math.round(w * ratio))
      const pixelH = Math.max(1, Math.round(h * ratio))
      if (canvas.width !== pixelW || canvas.height !== pixelH) {
        canvas.width = pixelW
        canvas.height = pixelH
      }
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, w, h)
      if (image) {
        const left = (0 - center.x) * zoom + w / 2
        const top = (center.y - height) * zoom + h / 2
        ctx.imageSmoothingEnabled = true
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(image, left, top, width * zoom, height * zoom)
      }
      sceneRenderCount += 1
      renderFrame.dispatch()
    }

    function requestPaint() {
      if (destroyed || paintRaf) return
      paintRaf = requestAnimationFrame(() => {
        paintRaf = 0
        paint()
      })
    }

    function emitViewChanged() {
      viewChanged.dispatch()
    }

    async function upgradeQuality() {
      if (!pdfPage || destroyed) return
      const target = clamp(zoom * dprOf() * 1.25, 0.75, pdfPage.maxScale)
      if (target <= renderScale * 1.5) return
      if (upgrading) { pendingScale = Math.max(pendingScale, target); return }
      upgrading = true
      let wanted = Math.max(target, pendingScale)
      pendingScale = 0
      try {
        // 渲染期间用户可能继续放大：循环到当前倍率已经足够清晰为止。
        while (pdfPage && !destroyed && wanted > renderScale * 1.5) {
          const next = await pdfPage.render(wanted)
          if (destroyed) return
          image = next
          renderScale = wanted
          requestPaint()
          if (!pdfPage) break
          const fresh = clamp(zoom * dprOf() * 1.25, 0.75, pdfPage.maxScale)
          wanted = Math.max(wanted, fresh, pendingScale)
          pendingScale = 0
        }
      } catch (error) {
        if (!destroyed) console.warn('[tushuo] PDF 高清重绘失败，继续使用当前底图', error)
      } finally {
        upgrading = false
        pendingScale = 0
      }
    }

    function scheduleQuality() {
      if (!pdfPage || destroyed || !pdfReady) return
      if (qualityTimer) window.clearTimeout(qualityTimer)
      qualityTimer = window.setTimeout(() => {
        qualityTimer = 0
        void upgradeQuality()
      }, 420)
    }
    viewChanged.addEventListener(scheduleQuality)

    function frameInitial() {
      if (hasFramed || destroyed) return
      const w = cssWidth(), h = cssHeight()
      if (w <= 1 || h <= 1) return
      const saved = flatViewBox(options.savedView)
      if (!(saved && setViewBox(saved, 1))) fitInternal()
      hasFramed = true
      emitViewChanged()
    }

    const view: RasterAdapter = {
      __raster: true,
      events: { viewChanged, renderFrame },
      get canvas() { return canvas },
      get width() { return cssWidth() },
      get height() { return cssHeight() },
      get internalCamera() {
        return { get zoom() { return zoom } }
      },
      get center() { return { x: center.x, y: center.y } },
      get isDirty() { return false },
      set isDirty(value: boolean) { if (value) requestPaint() },
      backgroundColor: 0xffffff,
      isConvertingEntities: false,
      isProcessingEntities: false,
      get sceneRenderCount() { return sceneRenderCount },
      getDrawingExtents: extents,
      worldToScreen,
      screenToWorld,
      flyTo(nextCenter: { x: number; y: number }, nextZoom: number) {
        if (!Number.isFinite(nextCenter?.x) || !Number.isFinite(nextCenter?.y) || !Number.isFinite(nextZoom)) return
        center = { x: nextCenter.x, y: nextCenter.y }
        zoom = clamp(nextZoom, 1e-6, 1e9)
        emitViewChanged()
        requestPaint()
      },
      zoomTo(box: any, margin = 1) {
        const flat = flatViewBox(box)
        if (flat && setViewBox(flat, margin)) {
          hasFramed = true
          emitViewChanged()
          requestPaint()
        }
      },
      zoomToFitDrawing() { fitInternal(); hasFramed = true; emitViewChanged(); requestPaint() },
      async waitUntilIdle() { return true },
      async captureWorldBox(box: ViewBox, longSide: number): Promise<string> {
        const fixed = flatViewBox(box)
        if (!fixed) throw new Error('打印范围不合法，请重新框选。')
        const dx = fixed.maxX - fixed.minX
        const dy = fixed.maxY - fixed.minY
        if (!(dx > 0 && dy > 0)) throw new Error('打印范围不合法，请重新框选。')
        // PDF 在框选打印时再按打印尺寸渲染一次高分辨率位图（上限 6000px 长边）。
        if (pdfPage && !destroyed) {
          const wanted = clamp(longSide / Math.max(dx, dy), 0.75, pdfPage.maxScale)
          if (wanted > renderScale * 1.15) {
            try {
              const next = await pdfPage.render(wanted)
              if (!destroyed) {
                image = next
                renderScale = wanted
                requestPaint()
              }
            } catch (error) {
              console.warn('[tushuo] 打印时渲染高清 PDF 失败，使用当前底图', error)
            }
          }
        }
        const outW = Math.max(1, Math.round((dx / Math.max(dx, dy)) * longSide))
        const outH = Math.max(1, Math.round((dy / Math.max(dx, dy)) * longSide))
        const out = document.createElement('canvas')
        out.width = outW
        out.height = outH
        const ctx = out.getContext('2d')
        if (!ctx) throw new Error('打印画布不可用。')
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(0, 0, outW, outH)
        if (image) {
          const dims = imageDims(image)
          // 只画底图与框选范围的交集（框选越界时其余区域保持白底）。
          const ix0 = Math.max(fixed.minX, 0)
          const ix1 = Math.min(fixed.maxX, width)
          const iy0 = Math.max(fixed.minY, 0)
          const iy1 = Math.min(fixed.maxY, height)
          if (ix1 > ix0 && iy1 > iy0 && dims.width > 0 && dims.height > 0) {
            const sx = (ix0 / width) * dims.width
            const sy = ((height - iy1) / height) * dims.height
            const sw = ((ix1 - ix0) / width) * dims.width
            const sh = ((iy1 - iy0) / height) * dims.height
            const fx = (ix0 - fixed.minX) / dx
            const fy = (fixed.maxY - iy1) / dy
            const fw = (ix1 - ix0) / dx
            const fh = (iy1 - iy0) / dy
            ctx.imageSmoothingEnabled = true
            ctx.imageSmoothingQuality = 'high'
            ctx.drawImage(image, sx, sy, sw, sh, fx * outW, fy * outH, fw * outW, fh * outH)
          }
        }
        return out.toDataURL('image/png')
      },
      destroy() {
        if (destroyed) return
        destroyed = true
        if (paintRaf) cancelAnimationFrame(paintRaf)
        if (qualityTimer) window.clearTimeout(qualityTimer)
        ro.disconnect()
        canvas.removeEventListener('pointerdown', onPointerDown)
        canvas.removeEventListener('pointermove', onPointerMove)
        canvas.removeEventListener('pointerup', onPointerUp)
        canvas.removeEventListener('pointercancel', onPointerUp)
        try { pdfPage?.destroy() } catch { /* ignore */ }
        try { imageClose() } catch { /* ignore */ }
        try { wrapper.remove() } catch { /* ignore */ }
        host.classList.remove('is-raster')
        if (activeRaster === view) activeRaster = null
        const w = window as Window & { __tuShuoRaster?: unknown }
        if (w.__tuShuoRaster === view) w.__tuShuoRaster = undefined
      }
    } as unknown as RasterAdapter

    /* ------------------------- pointer pan / pinch ------------------------- */
    const pointers = new Map<number, { x: number; y: number }>()
    let pinch: { dist: number; zoom: number; world: { x: number; y: number } } | null = null

    const localPoint = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect()
      return { x: clientX - rect.left, y: clientY - rect.top }
    }
    const beginPinch = () => {
      const values = [...pointers.values()]
      if (values.length < 2) return
      const a = localPoint(values[0].x, values[0].y)
      const b = localPoint(values[1].x, values[1].y)
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      pinch = {
        dist: Math.max(1, Math.hypot(values[0].x - values[1].x, values[0].y - values[1].y)),
        zoom,
        world: screenToWorld(mid)
      }
    }
    function onPointerDown(event: PointerEvent) {
      if (event.pointerType === 'mouse' && event.button !== 0) return
      event.preventDefault()
      try { canvas.setPointerCapture(event.pointerId) } catch { /* ignore */ }
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (pointers.size === 2) beginPinch()
      else if (pointers.size > 2) pinch = null
    }
    function onPointerMove(event: PointerEvent) {
      const previous = pointers.get(event.pointerId)
      if (!previous) return
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (pointers.size >= 2 && pinch) {
        const values = [...pointers.values()]
        const a = localPoint(values[0].x, values[0].y)
        const b = localPoint(values[1].x, values[1].y)
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
        const dist = Math.max(1, Math.hypot(values[0].x - values[1].x, values[0].y - values[1].y))
        zoom = clamp(pinch.zoom * (dist / pinch.dist), 1e-6, 1e9)
        center = {
          x: pinch.world.x - (mid.x - cssWidth() / 2) / zoom,
          y: pinch.world.y + (mid.y - cssHeight() / 2) / zoom
        }
        emitViewChanged()
        requestPaint()
        return
      }
      const dx = event.clientX - previous.x
      const dy = event.clientY - previous.y
      if (dx === 0 && dy === 0) return
      center = { x: center.x - dx / zoom, y: center.y + dy / zoom }
      emitViewChanged()
      requestPaint()
    }
    function onPointerUp(event: PointerEvent) {
      pointers.delete(event.pointerId)
      if (pointers.size < 2) pinch = null
      try { canvas.releasePointerCapture(event.pointerId) } catch { /* ignore */ }
    }
    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('pointermove', onPointerMove)
    canvas.addEventListener('pointerup', onPointerUp)
    canvas.addEventListener('pointercancel', onPointerUp)

    const ro = new ResizeObserver(() => {
      if (destroyed) return
      if (!hasFramed) frameInitial()
      requestPaint()
    })
    ro.observe(wrapper)
    ;(wrapper as any).__dispose = () => { try { view.destroy() } catch { /* ignore */ } }

    // 初始 PDF 位图：按当前画布尺寸（或恢复的视图倍率）选一个清晰的倍率。
    if (pdfPage) {
      const w = cssWidth(), h = cssHeight()
      let effectiveZoom = Math.min(w / width, h / height)
      const saved = flatViewBox(options.savedView)
      if (saved && saved.maxX > saved.minX && saved.maxY > saved.minY) {
        const savedZoom = Math.min(w / (saved.maxX - saved.minX), h / (saved.maxY - saved.minY))
        if (Number.isFinite(savedZoom) && savedZoom > 0) effectiveZoom = savedZoom
      }
      const initialScale = clamp(effectiveZoom * dprOf() * 1.25, 0.75, pdfPage.maxScale)
      image = await pdfPage.render(initialScale)
      renderScale = initialScale
      if (destroyed || !wrapper.isConnected) {
        // 用户在 PDF 还在渲染时切换了图纸：这个查看器已经被 dispose 掉了。
        throw new Error('图纸加载已取消')
      }
      pdfReady = true
    }

    activeRaster = view
    ;(window as Window & { __tuShuoRaster?: unknown }).__tuShuoRaster = view

    frameInitial()
    paint()
    if (pdfPage) scheduleQuality()

    return view as unknown as AcTrView2d
  } catch (error) {
    const stale = host.querySelector<HTMLElement>('.raster-host')
    try { (stale as unknown as { __dispose?: () => void } | null)?.__dispose?.() } catch { /* ignore */ }
    try { pdfPage?.destroy() } catch { /* ignore */ }
    try { imageClose() } catch { /* ignore */ }
    try { stale?.remove() } catch { /* ignore */ }
    host.classList.remove('is-raster')
    throw error
  }
}
