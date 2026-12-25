import type { AcApDocManager, AcTrView2d } from '@mlightcad/cad-simple-viewer'
import type { ViewBox } from '../types'

export interface CadEngine {
  manager: AcApDocManager
  getView: () => AcTrView2d
}

let enginePromise: Promise<CadEngine> | null = null
let initialisedHost: HTMLElement | null = null

const ASSET_BASE = `${(import.meta.env.BASE_URL || '/').replace(/\/$/, '')}/assets`
const WORKERS = {
  mtextRender: `${ASSET_BASE}/mtext-renderer-worker.js`,
  dwgParser: `${ASSET_BASE}/libredwg-parser-worker.js`
}

const CAD_DATA_BASE_URL =
  (import.meta.env.VITE_CAD_DATA_BASE_URL as string | undefined) ||
  'https://cdn.jsdelivr.net/gh/mlightcad/cad-data@main/'

/**
 * Boot the upstream MLightCAD viewer once per page.
 *
 * We deliberately opt out of MLightCAD's own toolbars / command line / view cube:
 * the host UI is tailored for people who have never used CAD, while the mature
 * WebGL renderer, DWG/DXF parsers and workers do all the heavy lifting.
 */
export async function initCadEngine(host: HTMLElement): Promise<CadEngine> {
  if (enginePromise) return enginePromise
  if (initialisedHost && initialisedHost !== host) {
    throw new Error('图纸引擎只能在当前页面初始化一次，请刷新页面重试。')
  }
  initialisedHost = host

  enginePromise = (async () => {
    const viewer: any = await import('@mlightcad/cad-simple-viewer')
    const data: any = await import('@mlightcad/data-model')
    const converter: any = await import('@mlightcad/libredwg-converter')

    // Configure BEFORE createInstance so the first paint already has no CAD chrome.
    const SettingManager = viewer.AcApSettingManager
    SettingManager.configure({
      storageKey: 'tushuo.cad.settings.v1',
      defaults: {
        isDebug: false,
        isShowCommandLine: false,
        isShowCoordinate: false,
        isShowEntityInfo: false,
        isShowLanguageSelector: false,
        isShowRibbon: false,
        isShowToolbar: false,
        isShowViewCubeCompass: false,
        isShowShortCutToolbar: false,
        isShowStats: false,
        hideTouchPointTutorial: true,
        navigationQuality: 'quality'
      }
    })
    const settings = SettingManager.instance
    for (const key of [
      'isShowCommandLine',
      'isShowCoordinate',
      'isShowEntityInfo',
      'isShowLanguageSelector',
      'isShowRibbon',
      'isShowToolbar',
      'isShowViewCubeCompass',
      'isShowShortCutToolbar',
      'isShowStats'
    ]) {
      settings.set(key, false, { persist: false })
    }

    // A CAD novice drags with the left button to pan. Keep the other gestures for
    // CAD commands that this product never exposes; wheel zoom is built in.
    try {
      const bindings = viewer.acapDefaultMouseBindings?.()
      if (bindings) {
        bindings['2d'] = { ...bindings['2d'], pan: 'left', select: 'middle', confirm: 'left' }
        settings.set('mouseBindings', bindings, { persist: false })
      }
    } catch (error) {
      console.warn('[tushuo] mouse binding setup failed', error)
    }

    try {
      viewer.acedApplyUiTheme?.('light', host)
    } catch {
      // theme is cosmetic only
    }

    const dwgConverter = new converter.AcDbLibreDwgConverter({
      convertByEntityType: false,
      useWorker: true,
      parserWorkerUrl: WORKERS.dwgParser
    })
    data.AcDbDatabaseConverterManager.instance.register(data.AcDbFileType.DWG, dwgConverter)

    const ready = await viewer.AcApDocManager.checkWebworkerReadiness(WORKERS)
    if (!ready) {
      throw new Error('CAD 解析组件没有就绪。请确认 /assets 下的 worker 与 wasm 文件可访问。')
    }

    viewer.AcApDocManager.createInstance({
      container: host,
      busyIndicatorHost: host,
      autoResize: true,
      baseUrl: CAD_DATA_BASE_URL,
      webworkerFileUrls: WORKERS,
      checkWorkersOnInit: true,
      useMainThreadDraw: false,
      disableExport: true
    })

    const manager = viewer.AcApDocManager.instance as AcApDocManager

    const paintWhiteCanvas = () => {
      try {
        manager.curView.backgroundColor = 0xffffff
      } catch {
        // view isn't ready yet; the next event will try again
      }
    }
    manager.events.documentActivated.addEventListener(paintWhiteCanvas)
    manager.events.initialSceneReady.addEventListener(paintWhiteCanvas)

    return {
      manager,
      getView: () => manager.curView
    }
  })()

  try {
    return await enginePromise
  } catch (error) {
    enginePromise = null
    initialisedHost = null
    throw error
  }
}

async function waitForFirstRender(view: AcTrView2d, timeoutMs: number): Promise<boolean> {
  if (Number(view.sceneRenderCount ?? 0) > 0) return true
  const started = performance.now()
  while (performance.now() - started < timeoutMs) {
    await new Promise<void>((resolve) => window.setTimeout(resolve, 100))
    if (Number(view.sceneRenderCount ?? 0) > 0) return true
  }
  return false
}


/**
 * Our "raster underlay" DXF files contain one IMAGE entity whose file name is
 * a same-origin `/api/...` URL for the pre-rendered PNG. MLightCAD does not
 * fetch IMAGE file names itself, so load the blob and attach it before the
 * conversion finishes (the image entity then draws exactly like a normal CAD
 * image, with the regular pan/zoom/annotation pipeline).
 */
async function attachRasterImageBlobs(manager: any): Promise<number> {
  let attached = 0
  try {
    const msp = manager.curDocument?.database?.tables?.blockTable?.modelSpace
    if (!msp) return 0
    const iterator = msp.newIterator?.()
    if (!iterator) return 0
    for (const entity of iterator) {
      try {
        if (entity?.dxfTypeName !== 'IMAGE' || entity.image) continue
        const name = String(entity.imageFileName ?? '')
        if (!name.startsWith('/api/')) continue
        const response = await fetch(name)
        if (!response.ok) continue
        entity.image = await response.blob()
        attached += 1
      } catch (error) {
        console.warn('[tushuo] failed to attach raster image', error)
      }
    }
  } catch (error) {
    console.warn('[tushuo] raster image scan failed', error)
  }
  return attached
}

export async function loadCadDrawing(
  engine: CadEngine,
  fileName: string,
  buffer: ArrayBuffer,
  savedView?: ViewBox | null
): Promise<AcTrView2d> {
  const debug = import.meta.env.DEV
  const t0 = performance.now()
  const mark = (label: string) => {
    if (debug) console.info('[tushuo-timing]', label, Math.round(performance.now() - t0))
  }
  mark('load start')
  const viewer: any = await import('@mlightcad/cad-simple-viewer')
  // Very large / dense drawings (e.g. site plans with tens of thousands of
  // contour entities) can monopolize the main thread while the spatial index is
  // built. For those files only, skip that index (this UI has no canvas picking);
  // normal files keep the standard path so extents/fitting behaves exactly as
  // before.
  const LARGE_FILE_BYTES = 4 * 1024 * 1024
  const useLargeMode = buffer.byteLength >= LARGE_FILE_BYTES
  mark('largeMode=' + String(useLargeMode) + ' bytes=' + buffer.byteLength)
  const options = {
    mode: viewer.AcEdOpenMode?.Read ?? 0,
    // Show the progressive linework as soon as it lands. Do not wait for every
    // font/glyph and the full spatial index before the user can see the drawing.
    progressiveRendering: true,
    drawNoPlotLayers: false,
    circleSides: 50,
    ...(useLargeMode ? { skipSpatialIndex: true } : {}),
    openViewMode: viewer.AcApOpenViewMode?.Extents ?? 'extents'
  }

  // A saved camera can only be restored safely after the initial framing has
  // finished. For a fresh open there is nothing to restore, so waiting on
  // initialSceneReady would just hold the loading screen for tens of seconds on
  // large drawings (and made the browser look hung / crash-prone).
  const initialCleanup: { fn: (() => void) | null } = { fn: null }
  const initialSceneReady = new Promise<boolean>((resolve) => {
    const manager = engine.manager
    let settled = false
    const finish = (value: boolean) => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      manager.events.initialSceneReady.removeEventListener(onReady)
      initialCleanup.fn = null
      resolve(value)
    }
    const onReady = () => finish(true)
    const timer = window.setTimeout(() => finish(false), savedView ? 20000 : 11000)
    manager.events.initialSceneReady.addEventListener(onReady)
    initialCleanup.fn = () => finish(false)
  })

  let ok = false
  mark('before openDocument')
  try {
    ok = await engine.manager.openDocument(fileName, buffer, options)
  } catch (error) {
    initialCleanup.fn?.()
    throw error
  }
  mark('openDocument resolved')
  if (!ok) {
    initialCleanup.fn?.()
    throw new Error('图纸没有成功打开，请确认文件没有损坏或加密。')
  }

  // For our lightweight raster-underlay DXF: attach the pre-rendered PNG blob
  // to its IMAGE entity. This has to happen before the entity conversion drains.
  const attachedImages = await attachRasterImageBlobs(engine.manager)
  if (attachedImages > 0) {
    mark('attached raster images=' + attachedImages)
    // The image entity may already have been visited as a "missing image" by
    // the in-flight first conversion. Regen once with the blob now attached.
    try {
      const manager: any = engine.manager
      const view: any = manager.curView
      const db: any = manager.curDocument?.database
      view.clearForRegen()
      // clearForRegen drops the converted layer buckets; re-register the DB
      // layers before database.regen() converts the (now loaded) image entity.
      if (db?.tables?.layerTable?.newIterator) {
        for (const layer of db.tables.layerTable.newIterator()) view.addLayer(layer)
      }
      await db.regen()
    } catch (error) {
      console.warn('[tushuo] raster image regen failed', error)
    }
  }

  const view = engine.manager.curView
  const sceneReady = useLargeMode ? false : await initialSceneReady
  mark('initialSceneReady=' + String(sceneReady))
  // Model space opens on a dark canvas by default. This product is print-oriented:
  // a white sheet keeps true layer colours visible and makes print previews honest.
  view.backgroundColor = 0xffffff

  if (useLargeMode) {
    // Skipping the spatial index leaves the standard "isProcessingEntities"
    // waiter in a pending state, so don't wait for it. Show a progressive frame
    // and fit from the scene extents that are available so far.
    const gotFrame = await waitForFirstRender(view, 8000)
    mark('large first render=' + String(gotFrame))
    if (savedView) {
      await restoreViewBox(view, savedView)
      view.isDirty = true
      view.events.viewChanged.dispatch()
    } else {
      fitDrawing(view)
      scheduleLargeAutoFit(view)
    }
    await new Promise<void>((resolve) => {
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()))
    })
    mark('load returning')
    return view
  }
  if (savedView && sceneReady) {
    await restoreViewBox(view, savedView)
    // Programmatic zoomTo does not dispatch viewChanged. Mark dirty and notify so
    // the board overlay and the WebGL frame both redraw at the restored camera.
    view.isDirty = true
    view.events.viewChanged.dispatch()
    await new Promise<void>((resolve) => {
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()))
    })
  } else if (sceneReady) {
    // Normal-sized drawing: initial framing and first paint are done.
    view.backgroundColor = 0xffffff
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
  } else {
    // Big drawing: the browser shouldn't sit on a blocking loading overlay for
    // minutes. Show progressive linework as soon as a frame exists and let the
    // rest continue in the background while the user can pan/zoom.
    const gotFrame = await waitForFirstRender(view, 8000)
    mark('first render after timeout=' + String(gotFrame))
    view.backgroundColor = 0xffffff
    fitDrawing(view)
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
  }

  mark('load returning')
  return view
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function getViewBox(view: AcTrView2d): ViewBox | null {
  try {
    const corners = [
      view.screenToWorld({ x: 0, y: 0 }),
      view.screenToWorld({ x: view.width, y: 0 }),
      view.screenToWorld({ x: 0, y: view.height }),
      view.screenToWorld({ x: view.width, y: view.height })
    ]
    const xs = corners.map((p) => p.x)
    const ys = corners.map((p) => p.y)
    const box = {
      minX: Math.min(...xs),
      minY: Math.min(...ys),
      maxX: Math.max(...xs),
      maxY: Math.max(...ys)
    }
    if (Object.values(box).every(Number.isFinite) && box.maxX > box.minX && box.maxY > box.minY) {
      return box
    }
  } catch {
    // view might be mid-reset
  }
  return null
}

export async function restoreViewBox(view: AcTrView2d, box: ViewBox): Promise<void> {
  const values = [box.minX, box.minY, box.maxX, box.maxY]
  if (!values.every(Number.isFinite) || box.maxX <= box.minX || box.maxY <= box.minY) return
  try {
    const data: any = await import('@mlightcad/data-model')
    const acBox = new data.AcGeBox2d(
      { x: box.minX, y: box.minY },
      { x: box.maxX, y: box.maxY }
    )
    // margin is a multiplier, not padding: 0 would divide by Number.EPSILON
    // and zoom to 4e18. The saved box IS the visible viewport, so 1 = exact frame.
    view.zoomTo(acBox, 1)
  } catch (error) {
    console.warn('[tushuo] failed to restore saved view', error)
  }
}

/**
 * Large-mode drawings start fitting with the geometry that has converted so far.
 * When the background conversion ends, fit once more — but never fight the user
 * if they already started panning/zooming or clicked the canvas in the meantime.
 */
function scheduleLargeAutoFit(view: AcTrView2d): void {
  let interacted = false
  let ignoring = false
  let checks = 0
  const markInteraction = () => {
    if (!ignoring) interacted = true
  }
  const onViewChanged = () => {
    if (!ignoring) interacted = true
  }
  const cleanup = () => {
    window.clearInterval(timer)
    view.canvas.removeEventListener('pointerdown', markInteraction, true)
    view.canvas.removeEventListener('wheel', markInteraction, true)
    view.events.viewChanged.removeEventListener(onViewChanged)
  }
  view.canvas.addEventListener('pointerdown', markInteraction, true)
  view.canvas.addEventListener('wheel', markInteraction, true)
  view.events.viewChanged.addEventListener(onViewChanged)
  const timer = window.setInterval(() => {
    checks += 1
    if (interacted || checks > 600 || !view.isConvertingEntities) {
      cleanup()
      if (!interacted && checks <= 600) {
        ignoring = true
        fitDrawing(view)
        ignoring = false
      }
    }
  }, 1000)
}

export function fitDrawing(view: AcTrView2d): void {
  try {
    // Prefer a synchronous fit from the scene's current bounds. For normal
    // drawings this is the full extents after initial ready; for large drawings
    // it works even while the skipped-index conversion is still streaming.
    const box = (view as any).getDrawingExtents?.()
    if (box && !box.isEmpty?.()) {
      view.zoomTo(box, 1.1)
      view.isDirty = true
      view.events.viewChanged.dispatch()
      return
    }
    view.zoomToFitDrawing(350)
  } catch {
    // ignore
  }
}

export function zoomBy(view: AcTrView2d, factor: number): void {
  try {
    const nextZoom = clamp(view.internalCamera.zoom * factor, 1e-8, 1e9)
    view.flyTo(view.center, nextZoom)
    view.events.viewChanged.dispatch()
  } catch (error) {
    console.warn('[tushuo] zoom failed', error)
  }
}

export function centerOnPoint(view: AcTrView2d, point: { x: number; y: number }): void {
  try {
    view.flyTo({ x: point.x, y: point.y }, view.internalCamera.zoom)
    view.events.viewChanged.dispatch()
  } catch (error) {
    console.warn('[tushuo] center view failed', error)
  }
}

/**
 * True when the current viewport contains the whole drawing extents (with a
 * little breathing room), i.e. the user is looking at a fitted view. Used to
 * keep a fitted drawing fitted when the desktop review dock narrows the canvas,
 * without ever resetting a zoomed-in / panned view.
 */
export function isDrawingFullyVisible(view: AcTrView2d, tolerance = 0.03): boolean {
  try {
    const box = getViewBox(view)
    const extents = (view as any).getDrawingExtents?.()
    if (!box || !extents?.min || !extents?.max) return false
    const width = extents.max.x - extents.min.x
    const height = extents.max.y - extents.min.y
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return false
    const tx = width * tolerance
    const ty = height * tolerance
    return (
      box.minX <= extents.min.x + tx &&
      box.maxX >= extents.max.x - tx &&
      box.minY <= extents.min.y + ty &&
      box.maxY >= extents.max.y - ty
    )
  } catch {
    return false
  }
}

/**
 * Remove a raster (PDF / photo) viewer left in the host and let it clean up its
 * canvas / listeners. Kept here (instead of importing rasterEngine) so the
 * raster viewer stays in its own lazy chunk and is not loaded for CAD drawings.
 */
export function disposeRasterView(host: HTMLElement): void {
  const old = host.querySelector<HTMLElement>('.raster-host')
  if (old) {
    try { (old as unknown as { __dispose?: () => void }).__dispose?.() } catch { /* ignore */ }
    old.remove()
  }
  host.classList.remove('is-raster')
  const w = window as Window & { __tuShuoRaster?: { destroy?: () => void } }
  if (w.__tuShuoRaster) {
    try { w.__tuShuoRaster.destroy?.() } catch { /* ignore */ }
  }
}

/** Convert a browser client point to CAD world coordinates. */
export function clientPointToWorld(view: AcTrView2d, clientX: number, clientY: number): { x: number; y: number } {
  const rect = view.canvas.getBoundingClientRect()
  const p = view.screenToWorld({ x: clientX - rect.left, y: clientY - rect.top })
  return { x: p.x, y: p.y }
}

/**
 * Convert world point to coordinates relative to an overlay element that covers
 * the CAD viewport. Uses the real canvas rectangle, so DPR / padding differences
 * cannot detach stickers from the drawing.
 */
export function worldToOverlayPoint(
  view: AcTrView2d,
  overlayEl: HTMLElement,
  point: { x: number; y: number }
): { x: number; y: number } {
  const screen = view.worldToScreen(point)
  const canvasRect = view.canvas.getBoundingClientRect()
  const overlayRect = overlayEl.getBoundingClientRect()
  return {
    x: screen.x + canvasRect.left - overlayRect.left,
    y: screen.y + canvasRect.top - overlayRect.top
  }
}

/** The canvas fills the viewport; client coords relative to it drive printing. */
export function getViewportRect(view: AcTrView2d): DOMRect {
  return view.canvas.getBoundingClientRect()
}

/** Convert a world rectangle into a canvas capture. Returns a transparent/white PNG data URL. */
export async function captureWorldBox(box: ViewBox, longSide = 2400): Promise<string> {
  const host = window as Window & { __tuShuoRaster?: any; __tuShuoFlyfish?: any }
  // PDF / 图片底图：直接从底图位图裁剪（PDF 会按打印尺寸重新渲染高清页）。
  if (host.__tuShuoRaster?.captureWorldBox) return host.__tuShuoRaster.captureWorldBox(box, longSide)
  const flyfish = host.__tuShuoFlyfish
  if (flyfish?.captureWorldBox) return flyfish.captureWorldBox(box, longSide)
  const viewer: any = await import('@mlightcad/cad-simple-viewer')
  const data: any = await import('@mlightcad/data-model')
  const acBox = new data.AcGeBox2d(
    { x: box.minX, y: box.minY },
    { x: box.maxX, y: box.maxY }
  )
  const convertor = new viewer.AcApRasterImageConvertor('png')
  const dataUrl: string | undefined = await convertor.captureToDataUrl(acBox, longSide)
  if (!dataUrl) throw new Error('打印图像生成失败，请重试。')
  return dataUrl
}

/**
 * Replace MLightCAD's very steep default wheel zoom with a smoother,
 * pointer-centred zoom. Trackpad pinch arrives as ctrl+wheel; scroll wheels
 * arrive as plain wheel. We intercept in capture phase so the internal
 * OrbitControls handler does not also apply its own zoom step.
 */
export function installWheelZoom(view: AcTrView2d): () => void {
  const canvas = view.canvas
  // Listen on the whole stage: the annotation cards sit above the canvas and
  // should still allow wheel zoom without having to move off the card first.
  const target = (canvas.closest('.stage') as HTMLElement | null) ?? canvas
  const onWheel = (event: WheelEvent) => {
    if (!event.deltaY || !Number.isFinite(event.deltaY)) return
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
    const rect = canvas.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const px = Math.max(0, Math.min(rect.width, event.clientX - rect.left))
    const py = Math.max(0, Math.min(rect.height, event.clientY - rect.top))
    const zoom = view.internalCamera.zoom
    const sensitivity = event.ctrlKey ? 0.01 : 0.0012
    const nextZoom = clamp(zoom * Math.exp(-event.deltaY * sensitivity), 1e-8, 1e9)
    if (Math.abs(nextZoom - zoom) < 1e-9) return
    try {
      const world = view.screenToWorld({ x: px, y: py })
      const dx = px - rect.width / 2
      const dy = py - rect.height / 2
      const nextCenter = {
        x: world.x - dx / nextZoom,
        y: world.y + dy / nextZoom
      }
      view.flyTo(nextCenter, nextZoom)
      view.isDirty = true
      view.events.viewChanged.dispatch()
    } catch (error) {
      console.warn('[tushuo] wheel zoom failed', error)
    }
  }
  target.addEventListener('wheel', onWheel, { capture: true, passive: false })
  return () => target.removeEventListener('wheel', onWheel, true)
}
