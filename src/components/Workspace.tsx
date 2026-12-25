import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowLeft,
  Check,
  ChevronUp,
  ChevronsDown,
  ChevronsUp,
  CircleHelp,
  Crosshair,
  Eye,
  FileText,
  Image as ImageIcon,
  ImagePlus,
  LocateFixed,
  LoaderCircle,
  Maximize2,
  MessageSquare,
  Minus,
  PaintBucket,
  Plus,
  RefreshCw,
  ScanLine,
  Share2,
  StickyNote,
  Trash2,
  UploadCloud,
  Video,
  X
} from 'lucide-react'
import type { AcTrView2d } from '@mlightcad/cad-simple-viewer'
import {
  assetUrl,
  createBoardItem,
  deleteDrawing,
  formatBytes,
  isTypingTarget,
  publicAssetUrl,
  rememberLocalProject,
  updateDrawing,
  updateProject,
  uploadAsset,
  uploadDrawing,
  withBase
} from '../api'
import type { SaveState } from '../api'
import {
  captureWorldBox,
  centerOnPoint,
  clientPointToWorld,
  disposeRasterView,
  fitDrawing,
  getViewBox,
  initCadEngine,
  installWheelZoom,
  isDrawingFullyVisible,
  loadCadDrawing,
  zoomBy
} from '../cad/engine'
import BoardOverlay from '../cad/BoardOverlay'
import { composePrintImage, downloadDataUrl, downloadPdf, printDataUrl, readImageSize } from '../print'
import type { PrintSession } from '../print'
import { extractVideoPoster } from '../videoPoster'
import { DRAWINGS_MAX, DRAWING_ACCEPT, DRAWING_FORMAT_ERROR, drawingExt, drawingKindByExt, inspectDrawingFile, isRasterDrawingExt } from '../drawingFiles'
import { DEFAULT_WIDTH, ITEM_TYPE_LABEL, PALETTES } from '../types'
import type { BoardItem, BoardPoint, Drawing, DrawingPatch, ItemColor, ItemType, Project, ProjectPatch, Role, ViewBox } from '../types'
import PrintSelection from './PrintSelection'
import RegionDrawLayer from '../cad/RegionDrawLayer'
import type { RegionShape } from '../cad/RegionDrawLayer'
import type { PrintSelectionResult } from './PrintSelection'
import { Wordmark } from './Logo'
import ThemeToggle from './ThemeToggle'
import { readFoldedIds, writeFoldedIds } from '../foldState'
import { HelpModal, PrintModal, ShareModal } from './Modals'
import ImageLightbox from './ImageLightbox'
import type { PrintUiState } from './Modals'

interface WorkspaceProps {
  initialProject: Project
  accessKey: string
  role: Role
  publicShareToken?: string
}

type LoadState = 'loading' | 'ready' | 'error' | 'empty'
type Placement = { type: ItemType; file?: File }

interface UploadingMedia {
  label: string
  percent: number
  fileName?: string
}

interface PrintableRequest {
  box: { minX: number; minY: number; maxX: number; maxY: number }
  cssWidth: number
  cssHeight: number
}

interface DrawingBusy {
  fileName: string
  percent: number
}

const PALETTE_ORDER: ItemColor[] = ['clay', 'sage', 'ochre', 'ink']

function kindOfMedia(file: File): 'image' | 'video' | null {
  const name = file.name.toLowerCase()
  const type = (file.type || '').toLowerCase()
  if (type.startsWith('image/')) return 'image'
  if (type.startsWith('video/')) return 'video'
  if (/\.(png|jpe?g|webp|gif|avif)$/.test(name)) return 'image'
  if (/\.(mp4|webm|m4v|mov)$/.test(name)) return 'video'
  return null
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message
  return fallback
}

function safeFileName(title: string): string {
  return (title || '图说').replace(/[\\/:*?"<>|]/g, '_').trim().slice(0, 60) || '图说'
}

export default function Workspace({ initialProject, accessKey, role, publicShareToken }: WorkspaceProps) {
  // 团队编辑（edit）、客户批注（comment）、旧只读分享（view）。
  const canAnnotate = role !== 'view'
  const [project, setProject] = useState<Project>(() => ({ ...initialProject, role }))
  const projectRef = useRef(project)
  projectRef.current = project
  const [activeDrawingId, setActiveDrawingId] = useState<string | null>(initialProject.drawings[0]?.id ?? null)
  const activeDrawingIdRef = useRef(activeDrawingId)
  activeDrawingIdRef.current = activeDrawingId
  const activeDrawing = project.drawings.find((drawing) => drawing.id === activeDrawingId) ?? project.drawings[0] ?? null
  const activeDrawingRef = useRef(activeDrawing)
  activeDrawingRef.current = activeDrawing
  const drawingItems = activeDrawing ? project.items.filter((item) => item.drawingId === activeDrawing.id) : []
  const drawingItemsRef = useRef(drawingItems)
  drawingItemsRef.current = drawingItems
  const [view, setView] = useState<AcTrView2d | null>(null)
  const [loadState, setLoadState] = useState<LoadState>(initialProject.drawings.length ? 'loading' : 'empty')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [saveState, setSaveState] = useState<SaveState>(role === 'view' ? 'readonly' : 'saved')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [panelOpen, setPanelOpen] = useState(false)
  const [foldedIds, setFoldedIds] = useState<Set<string>>(() => new Set(readFoldedIds(initialProject.id)))
  const [placing, setPlacing] = useState<Placement | null>(null)
  const [regionTool, setRegionTool] = useState<{ color: ItemColor; shape: RegionShape } | null>(null)
  const [uploadingMedia, setUploadingMedia] = useState<UploadingMedia | null>(null)
  const [printMode, setPrintMode] = useState(false)
  const [printState, setPrintState] = useState<PrintUiState | null>(null)
  const [shareOpen, setShareOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [dragOverWorkspace, setDragOverWorkspace] = useState(false)
  const [lightboxId, setLightboxId] = useState<string | null>(null)
  const [drawingBusy, setDrawingBusy] = useState<DrawingBusy | null>(null)
  const [deletingDrawingId, setDeletingDrawingId] = useState('')
  const [drawingsOpen, setDrawingsOpen] = useState(false)
  const [refining, setRefining] = useState(false)
  const [toast, setToast] = useState<{ id: number; message: string; tone: 'info' | 'error' } | null>(null)

  const hostRef = useRef<HTMLDivElement | null>(null)
  const stageRef = useRef<HTMLElement | null>(null)
  const mediaInputRef = useRef<HTMLInputElement | null>(null)
  const drawingInputRef = useRef<HTMLInputElement | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  const mediaKindRef = useRef<'image' | 'video'>('image')
  const printRunRef = useRef(0)
  const previewRunRef = useRef(0)

  const pendingMetaRef = useRef<ProjectPatch>({})
  const pendingDrawingsRef = useRef(new Map<string, DrawingPatch>())
  const saveTimerRef = useRef<number | null>(null)
  const savingRef = useRef(false)
  const hasPendingSaves = useCallback(
    () => Object.keys(pendingMetaRef.current).length > 0 || pendingDrawingsRef.current.size > 0,
    []
  )
  const assetUrlFor = useCallback(
    (assetId: string) => publicShareToken ? publicAssetUrl(publicShareToken, assetId) : assetUrl(project.id, accessKey, assetId),
    [project.id, accessKey, publicShareToken]
  )

  const notify = useCallback((message: string, tone: 'info' | 'error' = 'info') => {
    setToast({ id: Date.now(), message, tone })
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3600)
  }, [])

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (project.drawings.length === 0) {
      if (activeDrawingId !== null) setActiveDrawingId(null)
      return
    }
    if (!activeDrawingId || !project.drawings.some((drawing) => drawing.id === activeDrawingId)) {
      setActiveDrawingId(project.drawings[0].id)
    }
  }, [project.drawings, activeDrawingId])

  const flushSave = useCallback(async (): Promise<void> => {
    if (!canAnnotate || savingRef.current) return
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    const meta = pendingMetaRef.current
    const drawingPatches = [...pendingDrawingsRef.current.entries()].map(([drawingId, patch]) => ({ drawingId, patch }))
    if (drawingPatches.length === 0 && Object.keys(meta).length === 0) {
      setSaveState('saved')
      return
    }
    pendingMetaRef.current = {}
    pendingDrawingsRef.current = new Map()
    savingRef.current = true
    setSaveState('saving')
    setSaveError(null)
    let failed = false
    let failureMessage = ''

    for (const { drawingId, patch } of drawingPatches) {
      try {
        const response = await updateDrawing(projectRef.current.id, drawingId, accessKey, patch)
        const nextProject: Project = {
          ...projectRef.current,
          updatedAt: response.project.updatedAt,
          drawings: patch.view !== undefined
            ? projectRef.current.drawings.map((drawing) => drawing.id === drawingId ? { ...drawing, view: patch.view ?? null } : drawing)
            : projectRef.current.drawings
        }
        projectRef.current = nextProject
        setProject(nextProject)
      } catch (error) {
        failed = true
        failureMessage = errorMessage(error, '保存失败，请检查网络')
        const live = pendingDrawingsRef.current.get(drawingId) ?? {}
        pendingDrawingsRef.current.set(drawingId, { ...patch, ...live })
        setSaveError(failureMessage)
      }
    }

    if (Object.keys(meta).length > 0) {
      try {
        const response = await updateProject(projectRef.current.id, accessKey, meta)
        const nextProject = { ...projectRef.current, updatedAt: response.project.updatedAt }
        projectRef.current = nextProject
        setProject(nextProject)
      } catch (error) {
        failed = true
        pendingMetaRef.current = { ...meta, ...pendingMetaRef.current }
        setSaveError(errorMessage(error, failureMessage || '保存失败，请检查网络'))
      }
    }

    savingRef.current = false
    if (failed) {
      setSaveState('error')
      return
    }
    if (hasPendingSaves()) {
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null
        void flushSave()
      }, 450)
    } else {
      setSaveState('saved')
    }
  }, [canAnnotate, accessKey, hasPendingSaves])

  const queueSave = useCallback(
    (patch: ProjectPatch & DrawingPatch) => {
      if (!canAnnotate) return
      let queued = false
      if (patch.title !== undefined) { pendingMetaRef.current.title = patch.title; queued = true }
      if (patch.description !== undefined) { pendingMetaRef.current.description = patch.description; queued = true }
      if (patch.items !== undefined || patch.view !== undefined) {
        const drawingId = activeDrawingIdRef.current
        if (!drawingId) return
        const current = pendingDrawingsRef.current.get(drawingId) ?? {}
        pendingDrawingsRef.current.set(drawingId, {
          ...current,
          ...(patch.items !== undefined ? { items: patch.items } : {}),
          ...(patch.view !== undefined ? { view: patch.view } : {})
        })
        queued = true
      }
      if (!queued) return
      setSaveState('saving')
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null
        void flushSave()
      }, 650)
    },
    [canAnnotate, flushSave]
  )

  // 切换 / 添加 / 删除图纸前，等当前所有图纸的保存真正落盘。
  const settleSaves = useCallback(async () => {
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if (!savingRef.current && hasPendingSaves()) await flushSave()
      if (!savingRef.current && !hasPendingSaves()) return
      await new Promise((resolve) => window.setTimeout(resolve, 50))
    }
  }, [flushSave, hasPendingSaves])

  // Make sure unsaved work gets a last chance when the tab is hidden or the page changes.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden' && hasPendingSaves()) {
        void flushSave()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      if (canAnnotate && hasPendingSaves()) void flushSave().catch(() => {})
    }
  }, [flushSave, canAnnotate, hasPendingSaves])

  useEffect(() => {
    document.title = `${project.title || '图纸沟通'} · 图说`
  }, [project.title])

  useEffect(() => {
    if (role === 'edit' && accessKey) {
      rememberLocalProject({
        id: project.id,
        editToken: accessKey,
        title: project.title || '未命名图纸项目',
        createdAt: project.createdAt
      })
    }
  }, [role, project.id, project.title, project.createdAt, accessKey])

  /* -------------------------- CAD viewer lifecycle ------------------------- */

  useEffect(() => {
    const drawing = activeDrawing
    if (!drawing) {
      setView(null)
      setLoadState('empty')
      return
    }
    let cancelled = false
    setView(null)
    setRegionTool(null)
    setLoadState('loading')
    setLoadError(null)
    ;(async () => {
      try {
        const host = hostRef.current
        if (!host) throw new Error('画布容器还没有准备好')
        disposeRasterView(host)
        const response = await fetch(assetUrlFor(drawing.assetId))
        if (!response.ok) throw new Error(`图纸文件读取失败（${response.status}）`)
        const buffer = await response.arrayBuffer()
        let loadedView: AcTrView2d
        const raster = isRasterDrawingExt(drawing.ext)
        if (raster) {
          // PDF 页 / 图片：轻量 canvas 查看器（同一个 AcTrView2d 接口子集）。
          const oldFly = host.querySelector<HTMLElement>('.flyfish-host')
          if (oldFly) {
            ;(oldFly as unknown as { __dispose?: () => void }).__dispose?.()
            oldFly.remove()
          }
          host.classList.remove('is-flyfish')
          const { loadRasterDrawing } = await import('../cad/rasterEngine')
          loadedView = await loadRasterDrawing(host, buffer, {
            ext: drawing.ext,
            name: drawing.name,
            page: drawing.page ?? 1,
            savedView: drawing.view ?? null
          })
        } else if (drawing.name.includes('矢量版') || drawing.size > 4 * 1024 * 1024) {
          // Dense vector plans use flyfish-dev/cad-viewer's retained WebGL
          // renderer (worker parsing + viewport culling). It is loaded lazily.
          const { loadFlyfishDrawing } = await import('../cad/flyfishEngine')
          loadedView = await loadFlyfishDrawing(host, buffer, drawing.name, drawing.view ?? null)
        } else {
          const oldFly = host.querySelector<HTMLElement>('.flyfish-host')
          if (oldFly) {
            ;(oldFly as unknown as { __dispose?: () => void }).__dispose?.()
            oldFly.remove()
          }
          host.classList.remove('is-flyfish')
          const engine = await initCadEngine(host)
          loadedView = await loadCadDrawing(engine, drawing.name, buffer, drawing.view ?? null)
          if (import.meta.env.DEV) {
            ;(window as Window & { __tuShuoManager?: unknown }).__tuShuoManager = engine.manager
          }
        }
        if (cancelled) {
          // 若加载期间用户已经切到别的图纸，别让这个查看器（及其全局钩子）留下来。
          if ((loadedView as any).__raster || (loadedView as any).__flyfish) {
            try { (loadedView as any).destroy?.() } catch { /* ignore */ }
          }
          return
        }
        setView(loadedView)
        setLoadState('ready')
      } catch (error) {
        if (cancelled) return
        console.error('[tushuo] drawing load failed', error)
        setLoadError(errorMessage(error, '图纸没有成功打开'))
        setLoadState('error')
        setView(null)
      }
    })()
    return () => {
      cancelled = true
    }
    // drawing.view is only the initial framing; later view saves must not reload the file.
    // drawing.id is required because multi-page PDF drawings share one assetId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDrawing?.id, activeDrawing?.assetId, project.id, accessKey, reloadKey, assetUrlFor])

  useEffect(() => {
    if (import.meta.env.DEV && view) {
      ;(window as Window & { __tuShuoView?: unknown }).__tuShuoView = view
    }
  }, [view])

  useEffect(() => {
    if (!view) return
    return installWheelZoom(view)
  }, [view])

  // Desktop review dock / window resize changes the canvas host width; the CAD
  // viewer auto-resizes its projection but keeps the old zoom, which would crop
  // a view that used to show the whole drawing. Keep a *fitted* view fitted
  // (after the viewer has refreshed its internal size) and leave zoomed-in or
  // panned views exactly where the user put them.
  useEffect(() => {
    const host = hostRef.current
    if (!view || !host || loadState !== 'ready') return
    let lastWidth = host.clientWidth
    let lastHeight = host.clientHeight
    let fitted = isDrawingFullyVisible(view)
    let raf = 0
    let settling = false
    let refit = false

    const settle = (tries: number) => {
      // The viewer's own ResizeObserver refreshes view.width/height on the next
      // tick; wait for that before (optionally) calling the existing zoomTo fit.
      const synced = Math.floor(view.width) === host.clientWidth && Math.floor(view.height) === host.clientHeight
      if (!synced && tries < 40) {
        raf = requestAnimationFrame(() => settle(tries + 1))
        return
      }
      raf = 0
      settling = false
      if (refit) fitDrawing(view)
      refit = false
      fitted = isDrawingFullyVisible(view)
    }

    const observer = new ResizeObserver(() => {
      const width = host.clientWidth
      const height = host.clientHeight
      if (width === lastWidth && height === lastHeight) return
      lastWidth = width
      lastHeight = height
      if (!width || !height) return
      refit = fitted && window.innerWidth >= 1200
      settling = true
      if (raf) cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => settle(0))
    })

    // While a resize is settling the viewport is mid-crop; don't let that
    // overwrite the pre-resize "fitted" reading until refit/measure completes.
    const onViewChanged = () => {
      if (!settling) fitted = isDrawingFullyVisible(view)
    }
    view.events.viewChanged.addEventListener(onViewChanged)
    observer.observe(host)
    return () => {
      observer.disconnect()
      view.events.viewChanged.removeEventListener(onViewChanged)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [view, loadState])

  useEffect(() => {
    const disposable = view as unknown as { __flyfish?: boolean; __raster?: boolean; destroy?: () => void } | null
    if (!disposable || (!disposable.__flyfish && !disposable.__raster)) return
    return () => {
      try { disposable.destroy?.() } catch { /* ignore */ }
    }
  }, [view])

  useEffect(() => {
    if (!view || loadState !== 'ready') {
      setRefining(false)
      return
    }
    let active = true
    const check = () => {
      if (!active) return
      try {
        // isConvertingEntities is the reliable signal here. With the large-file
        // spatial-index bypass, isProcessingEntities can stay true after the
        // visible conversion is complete, which would leave this banner forever.
        const converting = !!view.isConvertingEntities
        setRefining(converting)
      } catch {
        setRefining(false)
      }
    }
    check()
    const timer = window.setInterval(check, 1000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [view, loadState])

  useEffect(() => {
    if (!view || !canAnnotate) return
    let timer: number | null = null
    let lastSample = 0
    let lastFingerprint = ''
    const fingerprintOf = (box: ReturnType<typeof getViewBox>): string => {
      if (!box) return ''
      return [box.minX, box.minY, box.maxX, box.maxY].map((n) => n.toPrecision(9)).join('|')
    }
    lastFingerprint = fingerprintOf(getViewBox(view))

    // OrbitControls panning does not always dispatch viewChanged, while wheel zoom
    // does. Sampled render-frame checks catch every camera change without turning
    // 60fps animation into 60 saves/second.
    const checkCamera = (force = false) => {
      const now = performance.now()
      if (!force && now - lastSample < 260) return
      lastSample = now
      const box = getViewBox(view)
      if (!box) return
      const fingerprint = fingerprintOf(box)
      if (fingerprint === lastFingerprint) return
      lastFingerprint = fingerprint
      if (timer !== null) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = null
        const latest = getViewBox(view)
        if (latest) queueSave({ view: latest })
      }, 900)
    }
    const onFrame = () => checkCamera(false)
    const onViewChanged = () => checkCamera(true)
    view.events.renderFrame.addEventListener(onFrame)
    view.events.viewChanged.addEventListener(onViewChanged)
    return () => {
      if (timer !== null) window.clearTimeout(timer)
      view.events.renderFrame.removeEventListener(onFrame)
      view.events.viewChanged.removeEventListener(onViewChanged)
    }
  }, [view, role, queueSave])

  /* ---------------------- Canvas card fold state ----------------------
     Folded cards are local view state (project + item ids in localStorage).
     Missing records mean "expanded" (legacy look); new items are never folded. */
  useEffect(() => {
    writeFoldedIds(project.id, foldedIds)
  }, [project.id, foldedIds])

  const revealItem = useCallback((id: string) => {
    setFoldedIds((current) => {
      if (!current.has(id)) return current
      const next = new Set(current)
      next.delete(id)
      return next
    })
  }, [])

  const setItemFolded = useCallback((id: string, folded: boolean) => {
    setFoldedIds((current) => {
      if (current.has(id) === folded) return current
      const next = new Set(current)
      if (folded) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  const collapseAllItems = () => {
    setFoldedIds((current) => {
      const next = new Set(current)
      for (const item of drawingItemsRef.current) next.add(item.id)
      return next
    })
  }

  const expandAllItems = () => {
    setFoldedIds((current) => {
      if (!drawingItemsRef.current.some((item) => current.has(item.id))) return current
      const next = new Set(current)
      for (const item of drawingItemsRef.current) next.delete(item.id)
      return next
    })
  }

  /* -------------------------- Editing helpers ------------------------- */

  const commitItems = useCallback(
    (items: BoardItem[]) => {
      const drawingId = activeDrawingIdRef.current
      if (!drawingId) return
      const ownItems = items.map((item) => ({ ...item, drawingId }))
      const otherItems = projectRef.current.items.filter((item) => item.drawingId !== drawingId)
      const next = { ...projectRef.current, items: [...otherItems, ...ownItems] }
      projectRef.current = next
      setProject(next)
      queueSave({ items: ownItems })
    },
    [queueSave]
  )

  const patchItem = useCallback(
    (id: string, patch: Partial<BoardItem>) => {
      if (!canAnnotate) return
      const items = drawingItemsRef.current.map((item) => (item.id === id ? { ...item, ...patch } : item))
      commitItems(items)
    },
    [commitItems, canAnnotate]
  )

  const cycleColor = useCallback((): ItemColor => {
    return PALETTE_ORDER[drawingItemsRef.current.length % PALETTE_ORDER.length]
  }, [])

  const addItemAt = useCallback(
    (item: BoardItem, focusTitle = false) => {
      commitItems([...drawingItemsRef.current, item])
      // Newly added annotations must always be visible, even right after
      // "全部收起" (their id is new, but reveal defensively too).
      revealItem(item.id)
      setSelectedId(item.id)
      setPanelOpen(true)
      if (focusTitle) {
        window.setTimeout(() => document.getElementById('detail-title-input')?.focus(), 80)
      }
    },
    [commitItems, revealItem]
  )

  const updateTitle = (value: string) => {
    if (role !== 'edit') return
    const next = { ...projectRef.current, title: value.slice(0, 80) }
    projectRef.current = next
    setProject(next)
    queueSave({ title: next.title })
  }

  /* -------------------------- Add annotations ------------------------- */

  const pickMedia = (kind: 'image' | 'video') => {
    if (!canAnnotate || loadState !== 'ready') return
    mediaKindRef.current = kind
    const input = mediaInputRef.current
    if (!input) return
    input.accept =
      kind === 'image'
        ? 'image/png,image/jpeg,image/webp,image/gif,image/avif,.png,.jpg,.jpeg,.webp,.gif,.avif'
        : 'video/mp4,video/webm,video/quicktime,video/x-m4v,.mp4,.webm,.mov,.m4v'
    input.value = ''
    input.click()
  }

  const onMediaPicked = (file: File) => {
    const kind = kindOfMedia(file)
    if (!kind) {
      notify('请选择图片（PNG/JPG/WEBP/GIF/AVIF）或视频（MP4/WEBM/MOV）。', 'error')
      return
    }
    setPrintMode(false)
    setPlacing({ type: kind, file })
  }

  const addNoteOrPin = (type: 'note' | 'pin') => {
    if (!canAnnotate || loadState !== 'ready') return
    setPlacing({ type })
  }

  const handleRegionCreate = (points: BoardPoint[], centroid: BoardPoint) => {
    if (!regionTool || !canAnnotate) return
    const drawingId = activeDrawingIdRef.current
    if (!drawingId) return
    const item = createBoardItem(
      {
        type: 'region',
        x: centroid.x,
        y: centroid.y,
        points,
        opacity: 0.32,
        color: regionTool.color
      },
      DEFAULT_WIDTH.region,
      drawingId
    )
    setRegionTool(null)
    addItemAt(item, true)
    notify('区域已添加，可在右侧改颜色或写说明')
  }

  const handleRegionInvalid = () => notify('区域太小了，请拖大一点再松开', 'error')

  const uploadMediaAt = async (file: File, kind: 'image' | 'video', anchor: { x: number; y: number }) => {
    setUploadingMedia({ label: kind === 'image' ? '图片' : '视频', percent: 0, fileName: file.name })
    try {
      const [uploaded, poster] = await Promise.all([
        uploadAsset(projectRef.current.id, accessKey, file, kind, (percent) => {
          setUploadingMedia((current) => (current ? { ...current, percent } : current))
        }),
        kind === 'video' ? extractVideoPoster(file) : Promise.resolve(undefined)
      ])
      const drawingId = activeDrawingIdRef.current
      if (!drawingId) return
      const item = createBoardItem(
        {
          type: kind,
          x: anchor.x,
          y: anchor.y,
          assetId: uploaded.asset.id,
          poster,
          color: cycleColor()
        },
        DEFAULT_WIDTH[kind],
        drawingId
      )
      addItemAt(item, true)
      notify(kind === 'image' ? '图片已贴到图纸上' : '视频已贴到图纸上')
    } catch (error) {
      notify(errorMessage(error, '上传失败，请重试'), 'error')
    } finally {
      setUploadingMedia(null)
    }
  }

  const placeFromClient = (placingNow: Placement, clientX: number, clientY: number) => {
    if (!view) return
    const anchor = clientPointToWorld(view, clientX, clientY)
    if (placingNow.type === 'note' || placingNow.type === 'pin') {
      setPlacing(null)
      const drawingId = activeDrawingIdRef.current
      if (!drawingId) return
      const item = createBoardItem(
        { type: placingNow.type, x: anchor.x, y: anchor.y, color: cycleColor() },
        DEFAULT_WIDTH[placingNow.type],
        drawingId
      )
      addItemAt(item, true)
      return
    }
    if (placingNow.type === 'image' || placingNow.type === 'video') {
      if (!placingNow.file) {
        setPlacing(null)
        return
      }
      setPlacing(null)
      void uploadMediaAt(placingNow.file, placingNow.type, anchor)
    }
  }

  const placeDroppedFiles = async (files: File[], clientX: number, clientY: number) => {
    if (!view || !canAnnotate) return
    const mediaFiles = files
      .map((file) => ({ file, kind: kindOfMedia(file) }))
      .filter((entry): entry is { file: File; kind: 'image' | 'video' } => entry.kind !== null)
    const ignored = files.length - mediaFiles.length
    if (mediaFiles.length === 0) {
      notify('这里只接收参考图片和视频；DWG、DXF、PDF、图片图纸请用「添加图纸」上传。', 'error')
      return
    }
    if (ignored > 0) notify(`已忽略 ${ignored} 个不支持的文件；只接收图片（PNG/JPG/WEBP/GIF/AVIF）或视频（MP4/WEBM/MOV）。`, 'error')
    setPlacing(null)
    const rect = view.canvas.getBoundingClientRect()
    // Multiple files get a small staircase offset, clamped inside the visible
    // canvas so a pasted/dropped batch never lands outside the viewport.
    const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
    for (let index = 0; index < mediaFiles.length; index++) {
      const { file, kind } = mediaFiles[index]
      const offset = index * 24
      const px = clamp(clientX + offset, rect.left + 24, Math.max(rect.left + 24, rect.right - 24))
      const py = clamp(clientY + offset, rect.top + 24, Math.max(rect.top + 24, rect.bottom - 24))
      const anchor = clientPointToWorld(view, px, py)
      await uploadMediaAt(file, kind, anchor)
    }
  }

  // Latest drop handler for the window-level listeners below (avoids re-binding
  // listeners on every render while keeping a non-stale closure).
  const dropFilesRef = useRef<(files: File[], clientX: number, clientY: number) => void>(() => {})
  dropFilesRef.current = (files, clientX, clientY) => { void placeDroppedFiles(files, clientX, clientY) }

  const mediaImportEnabled = canAnnotate && loadState === 'ready' && !!view
    && !printMode && !placing && !regionTool && !uploadingMedia && !drawingBusy && !deletingDrawingId
    && !printState && !shareOpen && !helpOpen && !drawingsOpen && !lightboxId

  // Whole-workspace drag & drop + clipboard paste for image / video annotations.
  // Window listeners are active only while the workspace is editable and idle.
  // Text-only drags / pastes return before preventDefault, so typing / pasting
  // text in inputs and textareas behaves exactly as before.
  useEffect(() => {
    if (!mediaImportEnabled || !view) return
    let depth = 0
    const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files')
    const onDragEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return
      depth += 1
      setDragOverWorkspace(true)
    }
    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
      setDragOverWorkspace(true)
    }
    const onDragLeave = (event: DragEvent) => {
      if (!hasFiles(event)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDragOverWorkspace(false)
    }
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      depth = 0
      setDragOverWorkspace(false)
      const files = Array.from(event.dataTransfer?.files ?? [])
      if (!files.length) return
      const rect = view.canvas.getBoundingClientRect()
      const inside = event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom
      const x = inside ? event.clientX : rect.left + rect.width / 2
      const y = inside ? event.clientY : rect.top + rect.height / 2
      dropFilesRef.current(files, x, y)
    }
    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented) return
      const data = event.clipboardData
      if (!data) return
      const files: File[] = Array.from(data.files ?? [])
      if (files.length === 0 && data.items) {
        for (const item of Array.from(data.items)) {
          if (item.kind !== 'file') continue
          const file = item.getAsFile()
          if (file) files.push(file)
        }
      }
      // No file (plain text / html / rich text) → leave the default paste alone.
      if (files.length === 0) return
      event.preventDefault()
      const rect = view.canvas.getBoundingClientRect()
      dropFilesRef.current(files, rect.left + rect.width / 2, rect.top + rect.height / 2)
    }
    const onBlur = () => { depth = 0; setDragOverWorkspace(false) }
    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    window.addEventListener('paste', onPaste)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
      window.removeEventListener('paste', onPaste)
      window.removeEventListener('blur', onBlur)
      setDragOverWorkspace(false)
    }
  }, [mediaImportEnabled, view])

  /* -------------------------- Drawing upload ------------------------- */

  const openDrawingPicker = () => {
    if (role !== 'edit' || drawingBusy) return
    if (drawingInputRef.current) {
      drawingInputRef.current.value = ''
      drawingInputRef.current.click()
    }
  }

  const handleDrawingFile = async (file: File) => {
    if (role !== 'edit' || drawingBusy || deletingDrawingId) return
    if (!drawingKindByExt(drawingExt(file.name))) {
      notify(DRAWING_FORMAT_ERROR, 'error')
      return
    }
    setDrawingsOpen(false)
    setDrawingBusy({ fileName: file.name, percent: 0 })
    try {
      // 先在本机检查 PDF 页数 / 图片能否解码，失败就不打扰服务端，也不留下脏数据。
      const info = await inspectDrawingFile(file)
      const remaining = DRAWINGS_MAX - projectRef.current.drawings.length
      if (info.pages > remaining) {
        throw new Error(info.pages > 1
          ? `这个项目最多 ${DRAWINGS_MAX} 张图纸；这份 PDF 有 ${info.pages} 页，当前只剩 ${Math.max(0, remaining)} 张的位置。`
          : `这个项目最多 ${DRAWINGS_MAX} 张图纸。`)
      }
      try { await settleSaves() } catch { /* 添加图纸不依赖当前保存是否成功 */ }
      const response = await uploadDrawing(
        projectRef.current.id,
        accessKey,
        file,
        (percent) => setDrawingBusy({ fileName: file.name, percent }),
        { pages: info.pages }
      )
      const next: Project = {
        ...response.project,
        role: 'edit'
      }
      projectRef.current = next
      setProject(next)
      setActiveDrawingId(response.drawing.id)
      setSelectedId(null)
      setPrintState(null)
      setPrintMode(false)
      setPlacing(null)
      setRegionTool(null)
      setLoadState('loading')
      notify(info.pages > 1
        ? `已添加 PDF「${file.name}」的 ${info.pages} 页，每页是一张图纸`
        : `已添加图纸「${response.drawing.name}」`)
    } catch (error) {
      notify(errorMessage(error, '图纸上传失败，请重试'), 'error')
    } finally {
      setDrawingBusy(null)
    }
  }

  /* -------------------------- Print workflow ------------------------- */

  const closePrint = useCallback(() => {
    printRunRef.current += 1
    previewRunRef.current += 1
    setPrintState(null)
  }, [])

  const switchDrawing = async (drawingId: string) => {
    if (!drawingId) return
    if (drawingBusy || uploadingMedia || deletingDrawingId || loadState === 'loading') {
      notify('当前操作完成后再切换图纸', 'error')
      return
    }
    setDrawingsOpen(false)
    if (drawingId === activeDrawingId) return
    await settleSaves()
    setSelectedId(null)
    setPlacing(null)
    setRegionTool(null)
    setPrintMode(false)
    closePrint()
    setView(null)
    setLoadError(null)
    setLoadState('loading')
    setActiveDrawingId(drawingId)
  }

  const removeDrawing = async (drawing: Drawing) => {
    if (role !== 'edit' || deletingDrawingId) return
    const count = project.items.filter((item) => item.drawingId === drawing.id).length
    const ok = window.confirm(`删除图纸「${drawing.name}」${count > 0 ? `会同时删除它上面的 ${count} 条批注` : ''}，确定删除吗？`)
    if (!ok) return
    setDeletingDrawingId(drawing.id)
    try {
      await settleSaves()
      const response = await deleteDrawing(projectRef.current.id, drawing.id, accessKey)
      pendingDrawingsRef.current.delete(drawing.id)
      const next: Project = { ...response.project, role: 'edit' }
      projectRef.current = next
      setProject(next)
      setSelectedId(null)
      setPrintMode(false)
      setPlacing(null)
      setRegionTool(null)
      closePrint()
      if (activeDrawingIdRef.current === drawing.id) setActiveDrawingId(next.drawings[0]?.id ?? null)
      notify(`图纸「${drawing.name}」已删除`)
    } catch (error) {
      notify(errorMessage(error, '删除图纸失败，请重试'), 'error')
    } finally {
      setDeletingDrawingId('')
    }
  }

  const startRegionTool = () => {
    if (!canAnnotate || loadState !== 'ready' || !view) return
    setSelectedId(null)
    setPlacing(null)
    closePrint()
    setPrintMode(false)
    setShareOpen(false)
    setHelpOpen(false)
    setRegionTool({ color: cycleColor(), shape: 'lasso' })
  }

  const startCapture = useCallback(
    async (request: PrintableRequest) => {
      const runId = ++printRunRef.current
      previewRunRef.current += 1
      setPrintState({ status: 'capturing', include: true, request })
      try {
        const baseUrl = await captureWorldBox(request.box, 2400)
        const size = await readImageSize(baseUrl)
        if (runId !== printRunRef.current) return
        const session: PrintSession = {
          baseUrl,
          baseWidth: size.width,
          baseHeight: size.height,
          box: request.box,
          cssWidth: request.cssWidth,
          cssHeight: request.cssHeight
        }
        const include = drawingItemsRef.current.length > 0
        const preview = await composePrintImage(
          session,
          drawingItemsRef.current,
          include,
          assetUrlFor
        )
        if (runId !== printRunRef.current) return
        setPrintState({ status: 'ready', include, request, session, preview })
      } catch (error) {
        if (runId !== printRunRef.current) return
        console.error('[tushuo] print capture failed', error)
        setPrintState({
          status: 'error',
          include: true,
          request,
          error: errorMessage(error, '打印预览生成失败')
        })
      }
    },
    [assetUrlFor]
  )

  const enterPrintMode = () => {
    if (!view || loadState !== 'ready') return
    setSelectedId(null)
    setPlacing(null)
    setShareOpen(false)
    setHelpOpen(false)
    closePrint()
    setPrintMode(true)
  }

  const onSelectionComplete = (result: PrintSelectionResult) => {
    setPrintMode(false)
    void startCapture(result)
  }

  const retryCapture = () => {
    if (printState) void startCapture(printState.request)
  }

  const toggleIncludeAnnotations = () => {
    const current = printState
    if (!current || !current.session || current.status !== 'ready') return
    const include = !current.include
    const runId = ++previewRunRef.current
    setPrintState({ ...current, include, previewLoading: true })
    void composePrintImage(
      current.session,
      drawingItemsRef.current,
      include,
      assetUrlFor
    )
      .then((preview) => {
        if (runId !== previewRunRef.current) return
        setPrintState((latest) =>
          latest && latest.status === 'ready' ? { ...latest, include, preview, previewLoading: false } : latest
        )
      })
      .catch((error) => {
        if (runId !== previewRunRef.current) return
        setPrintState((latest) => (latest ? { ...latest, previewLoading: false } : latest))
        notify(errorMessage(error, '批注合成失败，请重试'), 'error')
      })
  }

  const printPreview = () => {
    if (!printState?.preview) return
    try {
      printDataUrl(printState.preview)
    } catch (error) {
      notify(errorMessage(error, '无法打开打印窗口'), 'error')
    }
  }

  const downloadPng = () => {
    if (!printState?.preview) return
    downloadDataUrl(printState.preview, `${safeFileName(projectRef.current.title)}-框选区域.png`)
    notify('PNG 已开始下载')
  }

  const downloadPdfFile = async () => {
    if (!printState?.preview || !printState.session) return
    try {
      const landscape = printState.session.baseWidth >= printState.session.baseHeight
      await downloadPdf(printState.preview, `${safeFileName(projectRef.current.title)}-框选区域.pdf`, landscape)
      notify('PDF 已开始下载')
    } catch (error) {
      notify(errorMessage(error, 'PDF 生成失败，请重试'), 'error')
    }
  }

  /* -------------------------- Selection, delete, keyboard ------------------------- */

  const selectItem = (id: string | null) => {
    setSelectedId(id)
    if (id) {
      // Selecting from a canvas badge, the review list or locate expands that
      // annotation only; other folded cards stay folded.
      revealItem(id)
      setPanelOpen(true)
    }
  }

  const deleteItem = (id: string) => {
    if (!canAnnotate) return
    const item = drawingItemsRef.current.find((entry) => entry.id === id)
    if (!item) return
    const ok = window.confirm(`删除这条${ITEM_TYPE_LABEL[item.type]}批注？`)
    if (!ok) return
    commitItems(drawingItemsRef.current.filter((entry) => entry.id !== id))
    setSelectedId(null)
    notify('已删除这条批注')
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (lightboxId) return
      if (isTypingTarget(event.target)) {
        ;(event.target as HTMLElement).blur()
        return
      }
      if (shareOpen) {
        setShareOpen(false)
        return
      }
      if (helpOpen) {
        setHelpOpen(false)
        return
      }
      if (printState) {
        if (printState.status === 'capturing') return
        closePrint()
        return
      }
      if (printMode) {
        setPrintMode(false)
        return
      }
      if (regionTool) {
        setRegionTool(null)
        return
      }
      if (placing) {
        setPlacing(null)
        return
      }
      if (selectedId) setSelectedId(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [shareOpen, helpOpen, printState, printMode, placing, regionTool, selectedId, closePrint, lightboxId])

  useEffect(() => {
    setLightboxId(null)
  }, [activeDrawingId])

  /* -------------------------- Derived view data ------------------------- */

  const activeItem = selectedId ? drawingItems.find((item) => item.id === selectedId) ?? null : null
  const activeIndex = activeItem ? drawingItems.findIndex((item) => item.id === activeItem.id) : -1
  const isBlocked = printMode || !!placing || !!uploadingMedia || !!drawingBusy || !!deletingDrawingId || !!regionTool
  const title = project.title || '未命名图纸项目'
  const lightboxItem = lightboxId
    ? project.items.find((item) => item.id === lightboxId && item.type === 'image' && item.assetId) ?? null
    : null
  const openImageLightbox = useCallback((item: BoardItem) => {
    if (item.type !== 'image' || !item.assetId) return
    setLightboxId(item.id)
  }, [])
  const foldedCount = drawingItems.reduce((count, item) => count + (foldedIds.has(item.id) ? 1 : 0), 0)
  const allFolded = drawingItems.length > 0 && foldedCount === drawingItems.length
  const noneFolded = foldedCount === 0

  const saveIndicator =
    role === 'view' ? null : saveState === 'saving' ? (
      <span className="save-state" data-testid="save-status"><LoaderCircle size={13} className="spin" /> 保存中…</span>
    ) : saveState === 'error' ? (
      <button
        type="button"
        className="save-state is-error"
        data-testid="save-status"
        title={saveError ?? undefined}
        onClick={() => void flushSave()}
      >
        <AlertCircle size={13} /> 保存失败 · 重试
      </button>
    ) : (
      <span className="save-state" data-testid="save-status"><Check size={13} /> 已自动保存</span>
    )

  return (
    <div
      className={`workspace${printMode ? ' is-selecting' : ''}${placing ? ' is-placing' : ''}${regionTool ? ' is-drawing-region' : ''}`}
      data-testid="workspace"
    >
      <header className="topbar">
        <div className="topbar-left">
          <a className="topbar-brand" href={withBase('/')} aria-label="图说首页" title="回到首页">
            <Wordmark compact />
          </a>
          <span className="topbar-sep" aria-hidden="true" />
          <div className="project-head">
            {role === 'edit' ? (
              <input
                className="project-title-input"
                aria-label="项目名称"
                data-testid="project-title-input"
                value={project.title}
                maxLength={80}
                onChange={(event) => updateTitle(event.target.value)}
                onBlur={() => {
                  if (!projectRef.current.title.trim()) updateTitle('未命名图纸项目')
                }}
                placeholder="给这个项目起个名字"
              />
            ) : (
              <h1 className="project-title-text">{title}</h1>
            )}
            <div className="project-subline">
              <span className="engine-tag">CAD · PDF · 图片白板</span>
              {role === 'view' ? (
                <span className="save-state readonly" data-testid="save-status"><Eye size={13} /> 只读分享</span>
              ) : (
                saveIndicator
              )}
            </div>
          </div>
        </div>

        <div className="topbar-actions">
          <button
            type="button"
            className="btn subtle drawings-toggle"
            onClick={() => setDrawingsOpen(true)}
            aria-haspopup="dialog"
            data-testid="drawings-button"
          >
            <FileText size={16} />
            <span className="btn-label">图纸</span>
            <span className="count-badge">{project.drawings.length}</span>
          </button>
          <button
            type="button"
            className={`btn subtle panel-toggle${panelOpen ? ' is-active' : ''}`}
            onClick={() => setPanelOpen((open) => !open)}
            aria-expanded={panelOpen}
            aria-controls="board-panel"
            data-testid="panel-toggle"
          >
            <MessageSquare size={16} />
            <span className="btn-label">批注</span>
            <span className="count-badge">{drawingItems.length}</span>
          </button>
          <ThemeToggle />
          <button
            type="button"
            className="icon-btn help-button"
            onClick={() => setHelpOpen(true)}
            aria-label="使用说明"
            title="使用说明"
          >
            <CircleHelp size={18} />
          </button>
          <button
            type="button"
            className="btn outline print-button"
            onClick={enterPrintMode}
            disabled={!view || loadState !== 'ready'}
            data-testid="print-button"
          >
            <ScanLine size={16} />
            <span className="btn-label">框选打印</span>
          </button>
          {role === 'edit' ? (
            <button
              type="button"
              className="btn primary share-button"
              onClick={() => setShareOpen(true)}
              data-testid="share-button"
            >
              <Share2 size={16} />
              <span className="btn-label">分享给客户</span>
            </button>
          ) : role === 'comment' ? (
            <span className="readonly-badge commenter-badge" title="客户账号可以查看和添加批注，但不能更换图纸"><MessageSquare size={14} /> 客户可批注</span>
          ) : (
            <span className="readonly-badge"><Eye size={14} /> 只读浏览</span>
          )}
        </div>
      </header>

      <div className="ws-body">
        <aside className="ws-left" aria-label="图纸目录">
          <a className="l-back" href={withBase('/')}>
            <ArrowLeft size={15} /> 所有项目
          </a>
          <div className="l-project">
            <span className="l-eyebrow">项目 / PROJECT</span>
            <div className="l-name">{title}</div>
            <span className="l-id">{project.id}</span>
          </div>
          <div className="l-sec">
            <div className="l-sec-head"><span>图纸</span><span>{project.drawings.length} 张</span></div>
            {project.drawings.length === 0 ? (
              <p className="l-empty">还没有图纸</p>
            ) : project.drawings.map((drawing, index) => {
              const count = project.items.filter((item) => item.drawingId === drawing.id).length
              const current = drawing.id === activeDrawing?.id
              return (
                <button
                  type="button"
                  key={drawing.id}
                  className={`sheet-item${current ? ' is-active' : ''}`}
                  onClick={() => { if (!current) void switchDrawing(drawing.id) }}
                  disabled={!!drawingBusy || !!deletingDrawingId || loadState === 'loading'}
                  aria-current={current ? 'true' : undefined}
                >
                  <span className="sheet-no">{String(index + 1).padStart(2, '0')}</span>
                  <span className="sheet-title">{drawing.name}</span>
                  <span className="sheet-count">{count} 条</span>
                </button>
              )
            })}
            {role === 'edit' ? (
              <button
                type="button"
                className="sheet-add"
                onClick={openDrawingPicker}
                disabled={!!drawingBusy || !!deletingDrawingId}
              >
                <Plus size={15} /> 添加图纸
              </button>
            ) : null}
          </div>
          <div className="l-sec">
            <div className="l-sec-head"><span>图纸信息</span></div>
            <dl className="l-meta">
              <div><dt>格式</dt><dd>{activeDrawing ? activeDrawing.ext.toUpperCase() : '—'}</dd></div>
              <div><dt>大小</dt><dd>{activeDrawing ? formatBytes(activeDrawing.size) : '—'}</dd></div>
              <div><dt>批注</dt><dd>{drawingItems.length}</dd></div>
              <div><dt>权限</dt><dd>{role === 'edit' ? '可编辑' : role === 'comment' ? '可批注' : '只读'}</dd></div>
            </dl>
          </div>
          <div className="l-foot">
            <i className={`dot${saveState === 'error' ? ' is-error' : ''}`} aria-hidden="true" />
            <span>{role === 'view' ? '只读分享' : saveState === 'saving' ? '正在保存…' : saveState === 'error' ? '保存失败' : '已自动保存'}</span>
          </div>
        </aside>

        <main
        ref={stageRef}
        className="stage"
        data-testid="stage"
      >
        <div className="stage-main">
        <div ref={hostRef} className="cad-host" aria-label="图纸画布" data-testid="cad-canvas" />

        {view ? (
          <BoardOverlay
            view={view}
            items={drawingItems}
            selectedId={selectedId}
            readOnly={role === 'view'}
            blocked={isBlocked}
            assetUrlFor={assetUrlFor}
            collapsedIds={foldedIds}
            onSelect={selectItem}
            onMove={(id, x, y) => patchItem(id, { x, y })}
            onToggleCollapse={setItemFolded}
            onOpenImage={openImageLightbox}
          />
        ) : null}

        {view && regionTool ? (
          <RegionDrawLayer
            view={view}
            color={regionTool.color}
            shape={regionTool.shape}
            onColorChange={(color) => setRegionTool((current) => (current ? { ...current, color } : current))}
            onShapeChange={(shape) => setRegionTool((current) => (current ? { ...current, shape } : current))}
            onCreate={handleRegionCreate}
            onCancel={() => setRegionTool(null)}
            onInvalid={handleRegionInvalid}
          />
        ) : null}

        {view ? (
          <div className="view-tools" role="toolbar" aria-label="缩放工具">
            <button type="button" onClick={() => zoomBy(view, 1.25)} aria-label="放大" title="放大（滚轮向上）">
              <Plus size={19} />
            </button>
            <button type="button" onClick={() => zoomBy(view, 0.8)} aria-label="缩小" title="缩小（滚轮向下）">
              <Minus size={19} />
            </button>
            <span className="tool-sep" aria-hidden="true" />
            <button type="button" onClick={() => fitDrawing(view)} aria-label="适应全图" title="适应全图">
              <Maximize2 size={17} />
            </button>
          </div>
        ) : null}

        {view && drawingItems.length > 0 ? (
          <div className="fold-bar" role="group" aria-label="画布批注卡片展开控制" data-testid="fold-bar">
            <span className="fold-count" data-testid="fold-count">{foldedCount}/{drawingItems.length} 已收起</span>
            <span className="fold-sep" aria-hidden="true" />
            <button
              type="button"
              className="fold-btn"
              data-testid="fold-expand-all"
              onClick={expandAllItems}
              disabled={noneFolded}
              title="展开画布上的全部批注卡片"
            >
              <ChevronsUp size={14} aria-hidden="true" /> 全部展开
            </button>
            <button
              type="button"
              className="fold-btn"
              data-testid="fold-collapse-all"
              onClick={collapseAllItems}
              disabled={allFolded}
              title="收起全部批注卡片，只留下编号"
            >
              <ChevronsDown size={14} aria-hidden="true" /> 全部收起
            </button>
          </div>
        ) : null}

        {view && loadState === 'ready' ? (
          <>
            <div className="canvas-note"><span className="note-dot" /> {activeDrawing && isRasterDrawingExt(activeDrawing.ext) ? '高清底图 · 打印同屏' : '白底 · 彩线 · 打印同屏'}</div>
            <div className="gesture-hint">滚轮缩放 · 按住空白拖动平移</div>
            <div className="mobile-hint">点编号看批注 · 双指放大</div>
            {refining ? (
              <div className="refining-banner" role="status">
                <LoaderCircle size={14} className="spin" /> 大图纸的线条还在后台完成… 可以先缩放查看
              </div>
            ) : null}
          </>
        ) : null}

        {loadState === 'loading' && !drawingBusy ? (
          <div className="canvas-loading" data-testid="cad-loading">
            <div className="loading-seal"><LoaderCircle size={28} className="spin" /></div>
            <span className="eyebrow">OPENING DRAWING</span>
            <h2>正在打开图纸</h2>
            <p>{activeDrawing?.name}</p>
            <span className="loading-sub">首次会加载图纸解析器，稍等一下就好。</span>
          </div>
        ) : null}

        {loadState === 'error' && !drawingBusy ? (
          <div className="canvas-loading is-error" data-testid="cad-error">
            <div className="loading-seal error"><AlertCircle size={28} /></div>
            <span className="eyebrow">NOT OPENED</span>
            <h2>这张图纸没打开</h2>
            <p>{loadError}</p>
            <div className="error-actions">
              <button type="button" className="btn primary" onClick={() => setReloadKey((key) => key + 1)}>
                <RefreshCw size={16} /> 重新载入
              </button>
              {role === 'edit' ? (
                <button type="button" className="btn secondary" onClick={openDrawingPicker}>
                  <UploadCloud size={16} /> 换一张图纸
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {loadState === 'empty' && !drawingBusy ? (
          <div className="empty-drawing" data-testid="empty-drawing">
            <span className="empty-art"><UploadCloud size={32} /></span>
            <span className="eyebrow">START WITH A DRAWING</span>
            <h2>{role === 'edit' ? '先放上一张图纸' : '图纸还没有准备好'}</h2>
            <p>{role === 'edit' ? '支持 DWG、DXF、PDF 和图片（PNG/JPG/WEBP/GIF/AVIF），最大 300 MB。上传后会自动铺满视野，像看地图一样缩放。' : '项目负责人还没有上传图纸，请稍后再打开看看。'}</p>
            {role === 'edit' ? (
              <button type="button" className="btn primary big" onClick={openDrawingPicker}>
                <UploadCloud size={18} /> 添加第一张图纸
              </button>
            ) : null}
          </div>
        ) : null}

        {drawingBusy ? (
          <div className="canvas-loading drawing-upload" data-testid="drawing-upload-progress">
            <div className="loading-seal"><UploadCloud size={26} /></div>
            <span className="eyebrow">UPLOADING DRAWING</span>
            <h2>正在上传图纸</h2>
            <p>{drawingBusy.fileName}</p>
            <div className="progress-track wide"><span style={{ width: `${Math.max(3, drawingBusy.percent)}%` }} /></div>
            <span className="loading-sub">{drawingBusy.percent}%</span>
          </div>
        ) : null}

        {printMode && view ? (
          <PrintSelection view={view} onCancel={() => setPrintMode(false)} onComplete={onSelectionComplete} />
        ) : null}

        {placing && view ? (
          <div
            className="placement-shield"
            data-testid="placement-shield"
            onPointerDown={(event) => {
              if ((event.target as HTMLElement).closest('button')) return
              if (event.button !== 0 && event.pointerType === 'mouse') return
              event.preventDefault()
              placeFromClient(placing, event.clientX, event.clientY)
            }}
          >
            <div className="place-banner" role="status" onPointerDown={(event) => event.stopPropagation()}>
              <span className="place-banner-icon">
                {placing.type === 'image' ? <ImagePlus size={18} /> : placing.type === 'video' ? <Video size={18} /> : placing.type === 'note' ? <StickyNote size={18} /> : <LocateFixed size={18} />}
              </span>
              <div>
                <strong>
                  在图纸上点一下，放下{placing.type === 'image' ? '图片' : placing.type === 'video' ? '视频' : placing.type === 'note' ? '便签' : '标记'}
                </strong>
                <span>{placing.file ? placing.file.name : '落点就是它在图纸上的位置'}</span>
              </div>
              <button type="button" className="banner-cancel" onClick={() => setPlacing(null)}>
                <X size={15} /> 取消
              </button>
            </div>
          </div>
        ) : null}

        {uploadingMedia ? (
          <div className="media-uploading" role="status" data-testid="media-upload-progress">
            <span className="spinner" />
            <div>
              <strong>正在上传{uploadingMedia.label}… {uploadingMedia.percent}%</strong>
              <span>{uploadingMedia.fileName}</span>
            </div>
          </div>
        ) : null}

        </div>

        <aside
          id="board-panel"
          className={`side-panel${panelOpen ? ' is-open' : ''}`}
          aria-label="批注面板"
          data-testid="side-panel"
        >
          {activeItem ? (
            <>
              <div className="panel-head detail-head">
                <button type="button" className="icon-btn back-button" aria-label="返回批注清单" onClick={() => setSelectedId(null)}>
                  <ArrowLeft size={18} />
                </button>
                <div className="panel-title">
                  <span className="eyebrow">审阅意见 · {String(activeIndex + 1).padStart(2, '0')}</span>
                  <h2>{ITEM_TYPE_LABEL[activeItem.type]} · 第 {activeIndex + 1} 条</h2>
                </div>
                <button type="button" className="icon-btn" aria-label="收起批注面板" onClick={() => setPanelOpen(false)}>
                  <X size={18} />
                </button>
              </div>

              <div className="detail-body">
                <div className="detail-preview" style={{ borderColor: PALETTES[activeItem.color ?? 'clay'].accentSoft }}>
                  {activeItem.type === 'image' && activeItem.assetId ? (
                    <button
                      type="button"
                      className="detail-image-open"
                      data-testid="detail-open-image"
                      aria-label={`查看大图：${activeItem.title || '参考图片'}`}
                      title="点击查看大图"
                      onClick={() => openImageLightbox(activeItem)}
                    >
                      <img src={assetUrlFor(activeItem.assetId)} alt={activeItem.title || '参考图片'} />
                      <span className="detail-image-zoom" aria-hidden="true"><Maximize2 size={14} /> 查看大图</span>
                    </button>
                  ) : activeItem.type === 'video' && activeItem.assetId ? (
                    <video src={assetUrlFor(activeItem.assetId)} poster={activeItem.poster} controls playsInline preload="metadata" />
                  ) : activeItem.type === 'note' ? (
                    <div
                      className="note-preview"
                      style={{
                        background: PALETTES[activeItem.color ?? 'ochre'].note,
                        color: PALETTES[activeItem.color ?? 'ochre'].text,
                        borderColor: PALETTES[activeItem.color ?? 'ochre'].noteLine
                      }}
                    >
                      <StickyNote size={18} />
                      <span>{activeItem.body || activeItem.title || '给设计方的说明会出现在这里'}</span>
                    </div>
                  ) : activeItem.type === 'region' ? (
                    <div
                      className="region-preview"
                      style={{
                        background: PALETTES[activeItem.color ?? 'clay'].accentSoft,
                        color: PALETTES[activeItem.color ?? 'clay'].text,
                        borderColor: PALETTES[activeItem.color ?? 'clay'].noteLine
                      }}
                    >
                      <PaintBucket size={18} />
                      <span>{activeItem.body || activeItem.title || `已圈出区域（${activeItem.points?.length ?? 0} 个点）`}</span>
                    </div>
                  ) : (
                    <div className="pin-preview" style={{ color: PALETTES[activeItem.color ?? 'clay'].accent }}>
                      <LocateFixed size={22} />
                      <span>{activeItem.title || activeItem.body || '重点标记'}</span>
                    </div>
                  )}
                </div>

                <label className="field-label" htmlFor="detail-title-input">标题</label>
                <input
                  id="detail-title-input"
                  data-testid="detail-title-input"
                  className="text-input"
                  value={activeItem.title}
                  maxLength={80}
                  readOnly={role === 'view'}
                  placeholder={activeItem.type === 'note' ? '例如：入口要做暖木色' : '一句话说清这里要什么'}
                  onChange={(event) => patchItem(activeItem.id, { title: event.target.value })}
                />

                <label className="field-label" htmlFor="detail-body-input">写给设计方的话</label>
                <textarea
                  id="detail-body-input"
                  className="text-area"
                  value={activeItem.body}
                  maxLength={600}
                  rows={4}
                  readOnly={role === 'view'}
                  placeholder="颜色、材质、尺寸、想要的感觉…… 说人话就好。"
                  onChange={(event) => patchItem(activeItem.id, { body: event.target.value })}
                />

                {activeItem.type !== 'pin' && activeItem.type !== 'region' ? (
                  <div className="range-row">
                    <label className="field-label" htmlFor="detail-width-input">卡片大小</label>
                    <span className="range-value">{activeItem.width ?? DEFAULT_WIDTH[activeItem.type]} px</span>
                    <input
                      id="detail-width-input"
                      type="range"
                      min={activeItem.type === 'note' ? 180 : 190}
                      max={activeItem.type === 'video' ? 420 : 380}
                      step={2}
                      value={activeItem.width ?? DEFAULT_WIDTH[activeItem.type]}
                      disabled={role === 'view'}
                      onChange={(event) => patchItem(activeItem.id, { width: Number(event.target.value) })}
                    />
                  </div>
                ) : null}

                {activeItem.type === 'region' ? (
                  <div className="range-row">
                    <label className="field-label" htmlFor="detail-opacity-input">颜色深浅</label>
                    <span className="range-value">{Math.round((activeItem.opacity ?? 0.32) * 100)}%</span>
                    <input
                      id="detail-opacity-input"
                      data-testid="detail-opacity-input"
                      type="range"
                      min={5}
                      max={80}
                      step={1}
                      value={Math.round((activeItem.opacity ?? 0.32) * 100)}
                      disabled={role === 'view'}
                      onChange={(event) => patchItem(activeItem.id, { opacity: Number(event.target.value) / 100 })}
                    />
                  </div>
                ) : null}

                <div className="field-label">颜色</div>
                <div className="swatch-row" role="group" aria-label="批注颜色">
                  {(Object.keys(PALETTES) as ItemColor[]).map((color) => (
                    <button
                      key={color}
                      type="button"
                      className={`swatch${activeItem.color === color ? ' is-active' : ''}`}
                      style={{ background: PALETTES[color].accent }}
                      title={PALETTES[color].label}
                      aria-label={PALETTES[color].label}
                      aria-pressed={activeItem.color === color}
                      disabled={role === 'view'}
                      onClick={() => patchItem(activeItem.id, { color })}
                    />
                  ))}
                </div>

                {activeItem.type !== 'note' && activeItem.type !== 'pin' && activeItem.type !== 'region' ? (
                  <a
                    className="open-original"
                    href={activeItem.assetId ? assetUrlFor(activeItem.assetId) : '#'}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <ImageIcon size={14} /> 打开原文件
                  </a>
                ) : null}

                <div className="detail-actions">
                  <button
                    type="button"
                    className="btn secondary"
                    onClick={() => {
                      if (view) centerOnPoint(view, activeItem)
                    }}
                  >
                    <Crosshair size={15} /> 定位到图纸
                  </button>
                  {canAnnotate ? (
                    <button type="button" className="btn danger-ghost" onClick={() => deleteItem(activeItem.id)}>
                      <Trash2 size={15} /> 删除
                    </button>
                  ) : null}
                </div>

                {role === 'view' ? (
                  <p className="readonly-note"><Eye size={14} /> 这是只读分享，不能修改批注。</p>
                ) : (
                  <p className="detail-hint">修改会自动保存，团队刷新后就能看到。</p>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="panel-head">
                <div className="panel-title">
                  <span className="eyebrow">批注</span>
                  <h2>审阅意见 <span className="panel-count">{drawingItems.length}</span></h2>
                </div>
                <button type="button" className="icon-btn" aria-label="收起批注面板" onClick={() => setPanelOpen(false)}>
                  <X size={18} />
                </button>
              </div>

              {canAnnotate ? (
                <div className="add-row" role="group" aria-label="添加批注">
                  <button type="button" className="add-btn" data-testid="add-image" onClick={() => pickMedia('image')} disabled={loadState !== 'ready'}>
                    <span className="add-icon image"><ImagePlus size={18} /></span>图片
                  </button>
                  <button type="button" className="add-btn" data-testid="add-video" onClick={() => pickMedia('video')} disabled={loadState !== 'ready'}>
                    <span className="add-icon video"><Video size={18} /></span>视频
                  </button>
                  <button type="button" className="add-btn" data-testid="add-note" onClick={() => addNoteOrPin('note')} disabled={loadState !== 'ready'}>
                    <span className="add-icon note"><StickyNote size={18} /></span>便签
                  </button>
                  <button type="button" className="add-btn" data-testid="add-pin" onClick={() => addNoteOrPin('pin')} disabled={loadState !== 'ready'}>
                    <span className="add-icon pin"><LocateFixed size={18} /></span>标记
                  </button>
                  <button type="button" className="add-btn" data-testid="add-region" onClick={startRegionTool} disabled={loadState !== 'ready' || !!regionTool}>
                    <span className="add-icon region"><PaintBucket size={18} /></span>圈画
                  </button>
                </div>
              ) : null}

              <div className="panel-list">
                {drawingItems.length === 0 ? (
                  <div className="empty-notes" data-testid="empty-notes">
                    <span className="empty-notes-icon"><StickyNote size={24} /></span>
                    <strong>{role === 'view' ? '设计方还没有留下批注' : '把“这里要什么”贴出来'}</strong>
                    <p>
                      {canAnnotate
                        ? '点上方的「图片 / 视频 / 便签 / 标记」，再在图纸上点一下想说的位置。'
                        : '你仍然可以放大缩小、点开已有说明，或框选一块打印。'}
                    </p>
                  </div>
                ) : (
                  <ol className="item-list" data-testid="item-list">
                    {drawingItems.map((item, index) => {
                      const palette = PALETTES[item.color ?? 'clay']
                      const label = ITEM_TYPE_LABEL[item.type]
                      const displayTitle = item.title.trim() || item.body.trim() || `未命名的${label}批注`
                      const url = item.assetId ? assetUrlFor(item.assetId) : ''
                      return (
                        <li key={item.id} className="list-item" data-testid={`list-item-${index + 1}`}>
                          <button type="button" className="list-main" onClick={() => selectItem(item.id)}>
                            <span
                              className="list-thumb"
                              style={{ background: palette.accentSoft, color: palette.text }}
                            >
                              {item.type === 'image' && url ? (
                                <img src={url} alt="" />
                              ) : item.type === 'video' ? (
                                item.poster ? <img src={item.poster} alt="" /> : <Video size={19} />
                              ) : item.type === 'note' ? (
                                <StickyNote size={19} />
                              ) : item.type === 'region' ? (
                                <PaintBucket size={19} />
                              ) : (
                                <strong>{index + 1}</strong>
                              )}
                            </span>
                            <span className="list-copy">
                              <span className="list-title">{displayTitle}</span>
                              <span className="list-meta">
                                <span style={{ color: palette.accent }}>{label}</span>
                                {item.body.trim() && item.title.trim() ? <span>· {item.body.trim()}</span> : null}
                              </span>
                            </span>
                          </button>
                          <button
                            type="button"
                            className="icon-btn list-locate"
                            aria-label={`定位第 ${index + 1} 条批注`}
                            title="在图纸上定位"
                            onClick={() => {
                              if (view) centerOnPoint(view, item)
                              notify(`已定位到第 ${index + 1} 条批注`)
                            }}
                          >
                            <Crosshair size={16} />
                          </button>
                        </li>
                      )
                    })}
                  </ol>
                )}
              </div>

              <div className="drawing-meta">
                <span className="drawing-icon"><FileText size={18} /></span>
                {activeDrawing ? (
                  <div className="drawing-copy">
                    <strong title={activeDrawing.name}>{activeDrawing.name}</strong>
                    <small>{activeDrawing.ext.toUpperCase()} · {formatBytes(activeDrawing.size)}</small>
                  </div>
                ) : (
                  <div className="drawing-copy">
                    <strong>还没有图纸</strong>
                    <small>点「添加图纸」上传 DWG、DXF、PDF 或图片</small>
                  </div>
                )}
                {role === 'edit' ? (
                  <button type="button" className="text-btn" data-testid="drawing-manager-link" onClick={() => setDrawingsOpen(true)}>
                    管理图纸
                  </button>
                ) : null}
              </div>
            </>
          )}
        </aside>

        {!panelOpen ? (
          <button
            type="button"
            className="fab-panel"
            onClick={() => setPanelOpen(true)}
            aria-label="打开批注面板"
            title="打开批注面板"
          >
            <MessageSquare size={18} /> 批注
            <span>{drawingItems.length}</span>
          </button>
        ) : null}
      </main>
      </div>

      {dragOverWorkspace && canAnnotate && view ? (
        <div className="workspace-drop-hint" role="status" data-testid="workspace-drop-hint">
          <span className="workspace-drop-icon"><ImagePlus size={28} aria-hidden="true" /></span>
          <strong>松手上传图片 / 视频为批注</strong>
          <small>落在画布内就贴在落点 · 落在顶栏、目录或审阅栏会放到画布中心</small>
          <span className="workspace-drop-formats">支持 PNG / JPG / WEBP / GIF / AVIF · MP4 / WEBM / MOV</span>
        </div>
      ) : null}

      <input
        ref={mediaInputRef}
        className="visually-hidden"
        type="file"
        data-testid="media-file-input"
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) onMediaPicked(file)
        }}
      />
      <input
        ref={drawingInputRef}
        className="visually-hidden"
        type="file"
        accept={DRAWING_ACCEPT}
        data-testid="drawing-file-input"
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void handleDrawingFile(file)
        }}
      />

      <div className="sr-only" aria-live="polite">
        {saveState === 'saving' ? '正在保存' : saveState === 'saved' ? '已自动保存' : ''}
      </div>

      {drawingsOpen ? (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => { if (event.target === event.currentTarget) setDrawingsOpen(false) }}
        >
          <section className="modal-card drawings-modal" role="dialog" aria-modal="true" aria-label="项目图纸">
            <header className="modal-head">
              <div>
                <span className="eyebrow">PROJECT FOLDER</span>
                <h2>项目图纸</h2>
              </div>
              <button type="button" className="icon-btn modal-close" aria-label="关闭" onClick={() => setDrawingsOpen(false)}>
                <X size={18} />
              </button>
            </header>
            <p className="modal-lead">一个项目可以放多张图纸。每张图纸有自己的批注和上次视图，切换后互不影响。</p>
            {project.drawings.length === 0 ? (
              <div className="drawings-empty">这个项目还没有图纸。{role === 'edit' ? '从下面添加第一张。' : '请等项目负责人上传。'}</div>
            ) : (
              <div className="drawings-list">
                {project.drawings.map((drawing, index) => {
                  const count = project.items.filter((item) => item.drawingId === drawing.id).length
                  const current = drawing.id === activeDrawing?.id
                  const removing = deletingDrawingId === drawing.id
                  return (
                    <div className={`drawing-row${current ? ' is-active' : ''}`} key={drawing.id} data-testid="drawing-row">
                      <button
                        type="button"
                        className="drawing-row-main"
                        onClick={() => void switchDrawing(drawing.id)}
                        disabled={!!deletingDrawingId || !!drawingBusy}
                        aria-current={current ? 'true' : undefined}
                      >
                        <span className="drawing-row-index">{String(index + 1).padStart(2, '0')}</span>
                        <span className="drawing-row-copy">
                          <strong>{drawing.name}</strong>
                          <small>{drawing.ext.toUpperCase()} · {formatBytes(drawing.size)} · {count} 条批注</small>
                        </span>
                        <span className="drawing-row-state">{removing ? '删除中…' : current ? '当前图纸' : '打开'}</span>
                      </button>
                      {role === 'edit' ? (
                        <button
                          type="button"
                          className="icon-btn drawing-row-delete"
                          onClick={() => void removeDrawing(drawing)}
                          disabled={removing || !!drawingBusy}
                          aria-label={`删除图纸 ${drawing.name}`}
                          title="删除图纸"
                        ><Trash2 size={16} /></button>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            )}
            {role === 'edit' ? (
              <div className="drawings-modal-foot">
                <button type="button" className="btn primary" onClick={openDrawingPicker} disabled={!!drawingBusy || !!deletingDrawingId} data-testid="add-drawing-button">
                  <Plus size={16} /> 添加图纸
                </button>
                <span>支持 DWG、DXF、PDF、图片；添加新图纸不会清空其他图纸的批注。</span>
              </div>
            ) : null}
          </section>
        </div>
      ) : null}

      {shareOpen ? (
        <ShareModal project={project} accessKey={accessKey} onClose={() => setShareOpen(false)} onToast={(message) => notify(message)} />
      ) : null}
      {helpOpen ? <HelpModal onClose={() => setHelpOpen(false)} /> : null}
      {printState ? (
        <PrintModal
          state={printState}
          itemCount={drawingItems.length}
          projectTitle={title}
          onClose={closePrint}
          onToggleInclude={toggleIncludeAnnotations}
          onRetry={retryCapture}
          onPrint={printPreview}
          onDownloadPdf={() => void downloadPdfFile()}
          onDownloadPng={downloadPng}
        />
      ) : null}

      {lightboxItem && lightboxItem.assetId ? (
        <ImageLightbox
          src={assetUrlFor(lightboxItem.assetId)}
          title={lightboxItem.title}
          body={lightboxItem.body}
          alt={lightboxItem.title || '参考图片'}
          onClose={() => setLightboxId(null)}
        />
      ) : null}

      {toast ? (
        <div key={toast.id} className={`toast${toast.tone === 'error' ? ' is-error' : ''}`} role="status" aria-live="polite" data-testid="toast">
          {toast.tone === 'error' ? <AlertCircle size={16} /> : <Check size={16} />}
          <span>{toast.message}</span>
        </div>
      ) : null}
    </div>
  )
}
