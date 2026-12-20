import type { AcTrView2d } from '@mlightcad/cad-simple-viewer'
import type { ViewBox } from '../types'
import '@flyfish-dev/cad-viewer/style.css'

/**
 * A "main drawing" view for the site plan. flyfish's extents include a few
 * remote survey-coordinate outliers, which makes its auto-fit look like a dot.
 * These bounds frame the plan itself (checked against the rendered DXF).
 */
export const SITEPLAN_FIT_BOX: ViewBox = {
  minX: 1_200_000,
  minY: -1_310_000,
  maxX: 3_600_000,
  maxY: 190_000
}

/** The uploaded heavy vector DXF is named with this marker. */
export const FLYFISH_DRAWING_MARK = '矢量版'

export function isFlyfishDrawing(name: string | undefined | null): boolean {
  return !!name && name.includes(FLYFISH_DRAWING_MARK)
}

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
      try { listener(...args) } catch { /* listener errors should not stop other subscribers */ }
    }
  }
}

let activeFlyfish: FlyfishAdapter | null = null
export function getActiveFlyfish(): FlyfishAdapter | null {
  return activeFlyfish
}

interface FlyfishAdapter {
  [key: string]: any
  __flyfish: true
  destroy(): void
  captureWorldBox?(box: ViewBox, longSide: number): Promise<string>
}

/**
 * Load a dense DXF/DWG with flyfish-dev/cad-viewer's retained WebGL renderer
 * (worker parsing, spatial buckets + viewport culling) and wrap it in the small
 * part of the AcTrView2d interface our whiteboard actually uses.
 *
 * Used only for the "矢量版" projects. The normal small-drawing path stays on
 * MLightCAD (with the familiar text rendering and existing E2E coverage).
 */
export async function loadFlyfishDrawing(
  host: HTMLElement,
  buffer: ArrayBuffer,
  fileName: string,
  savedView?: ViewBox | null
): Promise<AcTrView2d> {
  const { CadViewer } = await import('@flyfish-dev/cad-viewer')

  // Drop an existing flyfish container (e.g. after a drawing replacement).
  const old = host.querySelector<HTMLElement>('.flyfish-host')
  if (old) {
    try { (old as unknown as { __dispose?: () => void }).__dispose?.() } catch { /* ignore */ }
    old.remove()
  }

  const wrapper = document.createElement('div')
  wrapper.className = 'flyfish-host'
  wrapper.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:1;background:#fff'
  host.appendChild(wrapper)
  host.classList.add('is-flyfish')

  const base = (import.meta.env.BASE_URL || '/').replace(/\/$/, '')
  const wasmPath = `${window.location.origin}${base}/wasm/`
  const viewChanged = new MiniEmitter()
  const renderFrame = new MiniEmitter()
  let viewer: any = null

  try {
    viewer = new CadViewer({
      container: wrapper,
      renderer: 'auto',
      wasmPath,
      workerUrl: `${base}/wasm/dwg-worker.js`,
      dwfWasmUrl: `${wasmPath}dwfv-render.wasm`,
      autoFit: false,
      canvasOptions: {
        background: '#ffffff',
        foreground: '#111827',
        fitMode: 'auto',
        contrastMode: 'adaptive',
        minColorContrast: 2.0,
        showPageBounds: false,
        enableSpatialIndex: true,
        maxVerticesPerBatch: 32768,
        maxCurveSegments: 72,
        textMinPixelHeight: 4,
        maxVisibleTextLabels: 2400
      },
      onViewChange: () => {
        viewChanged.dispatch()
        renderFrame.dispatch()
      },
      onError: (error: Error) => console.error('[tushuo] flyfish viewer error', error)
    })

    await viewer.loadBuffer(buffer, fileName)
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    try { viewer.resize() } catch { /* ignore */ }

    const renderer = viewer.renderer
    const extents: ViewBox = isFlyfishDrawing(fileName)
      ? SITEPLAN_FIT_BOX
      : (() => {
          const b = renderer.getBounds()
          return { minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY }
        })()

    const supportsSavedView = !!savedView && savedView.maxX - savedView.minX > 1000 && savedView.maxY - savedView.minY > 1000

    const adapter: FlyfishAdapter = {
      __flyfish: true,
      events: { viewChanged, renderFrame },
      get canvas() { return viewer.canvas as HTMLCanvasElement },
      get width() { return (viewer.canvas as HTMLCanvasElement).clientWidth || 1 },
      get height() { return (viewer.canvas as HTMLCanvasElement).clientHeight || 1 },
      get internalCamera() {
        const self = adapter
        return { get zoom() { return renderer.getViewState().scale } }
      },
      get center() { const s = renderer.getViewState(); return { x: s.centerX, y: s.centerY } },
      get isDirty() { return false },
      set isDirty(_value: boolean) { /* flyfish renders synchronously via setters/render */ },
      backgroundColor: 0xffffff,
      isConvertingEntities: false,
      isProcessingEntities: false,
      sceneRenderCount: 1,
      getDrawingExtents() {
        return {
          min: { x: extents.minX, y: extents.minY },
          max: { x: extents.maxX, y: extents.maxY },
          isEmpty: () => false
        }
      },
      worldToScreen(p: { x: number; y: number }) {
        const q = renderer.worldToScreen(p)
        return { x: q.x, y: q.y }
      },
      screenToWorld(p: { x: number; y: number }) {
        const q = renderer.screenToWorld(p)
        return { x: q.x, y: q.y }
      },
      flyTo(center: { x: number; y: number }, zoom: number) {
        try {
          renderer.setViewState({ centerX: center.x, centerY: center.y, scale: zoom })
          renderer.render()
        } catch (error) { console.warn('[tushuo] flyfish flyTo failed', error) }
        viewChanged.dispatch()
        renderFrame.dispatch()
      },
      zoomTo(box: any, margin = 1) {
        try {
          // Accept both our flat ViewBox (saved views, initial site-plan fit)
          // and AcGeBox2d-like objects returned by getDrawingExtents()/restore.
          const flat = Number.isFinite(box?.minX) && Number.isFinite(box?.maxX)
          const minX = flat ? box.minX : box.min.x
          const maxX = flat ? box.maxX : box.max.x
          const minY = flat ? box.minY : box.min.y
          const maxY = flat ? box.maxY : box.max.y
          const dx = maxX - minX
          const dy = maxY - minY
          if (!(dx > 0 && dy > 0)) return
          const safeMargin = Number.isFinite(margin) && margin > 0 ? margin : 1
          const w = (viewer.canvas as HTMLCanvasElement).clientWidth || 1
          const h = (viewer.canvas as HTMLCanvasElement).clientHeight || 1
          const scale = Math.min(w / dx, h / dy) / safeMargin
          renderer.setViewState({ centerX: (minX + maxX) / 2, centerY: (minY + maxY) / 2, scale })
          renderer.render()
        } catch (error) { console.warn('[tushuo] flyfish zoomTo failed', error) }
        viewChanged.dispatch()
        renderFrame.dispatch()
      },
      async waitUntilIdle() { return true },
      zoomToFitDrawing() { adapter.zoomTo(adapter.getDrawingExtents(), 1.1) },
      destroy() {
        try { viewer.destroy() } catch { /* ignore */ }
        try { wrapper.remove() } catch { /* ignore */ }
        host.classList.remove('is-flyfish')
        if (activeFlyfish === adapter) activeFlyfish = null
        const w = window as Window & { __tuShuoFlyfish?: any }
        if (w.__tuShuoFlyfish === adapter) w.__tuShuoFlyfish = null
      },
      // filled below once the adapter exists; typed optional here
      captureWorldBox: undefined
    } as unknown as FlyfishAdapter

    ;(adapter as any).captureWorldBox = async (box: ViewBox, longSide: number): Promise<string> => {
      // Frame the world box on the current viewport, render, crop to the box,
      // then restore the previous view. This gives the print flow a usable
      // picture without reloading the document.
      const prev = renderer.getViewState()
      try {
        adapter.zoomTo(box, 1)
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
        const shot: HTMLCanvasElement = await viewer.captureCanvas()
        const canvas = viewer.canvas as HTMLCanvasElement
        const dpr = shot.width / Math.max(1, shot.clientWidth || canvas.clientWidth) || 1
        const tl = renderer.worldToScreen({ x: box.minX, y: box.maxY })
        const br = renderer.worldToScreen({ x: box.maxX, y: box.minY })
        const sx = Math.max(0, Math.min(shot.width, Math.min(tl.x, br.x) * dpr))
        const sy = Math.max(0, Math.min(shot.height, Math.min(tl.y, br.y) * dpr))
        const sw = Math.max(1, Math.min(shot.width - sx, Math.abs(br.x - tl.x) * dpr))
        const sh = Math.max(1, Math.min(shot.height - sy, Math.abs(br.y - tl.y) * dpr))
        const out = document.createElement('canvas')
        const ratio = Math.min(1, longSide / Math.max(sw, sh)) || 1
        out.width = Math.max(1, Math.round(sw * ratio))
        out.height = Math.max(1, Math.round(sh * ratio))
        const ctx = out.getContext('2d')
        if (!ctx) throw new Error('打印画布不可用')
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(0, 0, out.width, out.height)
        ctx.drawImage(shot, sx, sy, sw, sh, 0, 0, out.width, out.height)
        return out.toDataURL('image/png')
      } finally {
        try {
          renderer.setViewState({ centerX: prev.centerX, centerY: prev.centerY, scale: prev.scale })
          renderer.render()
          viewChanged.dispatch()
          renderFrame.dispatch()
        } catch { /* ignore */ }
      }
    }

    activeFlyfish = adapter
    ;(window as Window & { __tuShuoFlyfish?: any }).__tuShuoFlyfish = adapter
    ;(wrapper as any).__dispose = () => {
      try { adapter.destroy() } catch { /* ignore */ }
    }

    if (supportsSavedView) adapter.zoomTo(savedView as any, 1)
    else if (isFlyfishDrawing(fileName)) adapter.zoomTo(SITEPLAN_FIT_BOX, 1.1)
    else viewer.fit('auto')

    // make sure listeners registered after load see the initial camera too
    viewChanged.dispatch()
    renderFrame.dispatch()
    return adapter as unknown as AcTrView2d
  } catch (error) {
    try { viewer?.destroy() } catch { /* ignore */ }
    wrapper.remove()
    host.classList.remove('is-flyfish')
    throw error
  }
}

export function disposeFlyfishHost(host: HTMLElement): void {
  const old = host.querySelector<HTMLElement>('.flyfish-host')
  if (old) {
    try { (old as unknown as { __dispose?: () => void }).__dispose?.() } catch { /* ignore */ }
    old.remove()
  }
  host.classList.remove('is-flyfish')
}
