import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { ChevronUp, GripVertical, Maximize2 } from 'lucide-react'
import type { AcTrView2d } from '@mlightcad/cad-simple-viewer'
import { DEFAULT_WIDTH, ITEM_TYPE_LABEL, PALETTES } from '../types'
import type { BoardItem } from '../types'
import { worldToOverlayPoint } from './engine'

interface BoardOverlayProps {
  view: AcTrView2d
  items: BoardItem[]
  selectedId: string | null
  readOnly: boolean
  blocked: boolean
  assetUrlFor: (assetId: string) => string
  /** Locally folded annotation ids: only their numbered anchor stays on canvas. */
  collapsedIds: ReadonlySet<string>
  onSelect: (id: string | null) => void
  onMove: (id: string, x: number, y: number) => void
  onToggleCollapse: (id: string, collapsed: boolean) => void
  /** Open the big-image viewer for an image annotation. */
  onOpenImage: (item: BoardItem) => void
}

interface DragState {
  pointerId: number
  id: string
  node: HTMLElement
  handle: HTMLElement
  startX: number
  startY: number
  anchorClientX: number
  anchorClientY: number
  moved: boolean
  /** A tap (not a drag) that started on an image thumbnail opens the viewer. */
  openImageOnTap: boolean
}

function annotationScale(view: AcTrView2d): { scale: number; ratio: number } {
  try {
    const box = (view as any).getDrawingExtents?.()
    if (!box || box.isEmpty?.()) return { scale: 1, ratio: 1 }
    const extW = Math.max(1e-9, box.max.x - box.min.x)
    const extH = Math.max(1e-9, box.max.y - box.min.y)
    // Same margin factor used by fitDrawing(); ratio 1 ≈ the overview fit.
    const fitZoom = Math.min(view.width / extW, view.height / extH) * 0.91
    const ratio = view.internalCamera.zoom / Math.max(fitZoom, 1e-9)
    const scale = Math.min(1.1, Math.max(0.28, 0.45 * Math.pow(Math.max(ratio, 0.01), 0.8)))
    return { scale, ratio }
  } catch {
    return { scale: 1, ratio: 1 }
  }
}

export default function BoardOverlay({
  view,
  items,
  selectedId,
  readOnly,
  blocked,
  assetUrlFor,
  collapsedIds,
  onSelect,
  onMove,
  onToggleCollapse,
  onOpenImage
}: BoardOverlayProps) {
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const itemRefs = useRef(new Map<string, HTMLDivElement>())
  const regionRefs = useRef(new Map<string, SVGPolygonElement>())
  const itemsRef = useRef(items)
  itemsRef.current = items
  const dragRef = useRef<DragState | null>(null)

  const positionAll = useCallback(() => {
    const overlay = overlayRef.current
    if (!overlay) return
    const { scale, ratio } = annotationScale(view)
    overlay.style.setProperty('--card-scale', scale.toFixed(3))
    // At far overview zoom, cards would bury the drawing; show only badges.
    overlay.style.setProperty('--card-visibility', ratio < 0.72 ? 'hidden' : 'visible')
    for (const item of itemsRef.current) {
      const node = itemRefs.current.get(item.id)
      if (!node) continue
      const p = worldToOverlayPoint(view, overlay, item)
      node.style.transform = `translate3d(${p.x}px, ${p.y}px, 0)`
      if (item.type === 'region') {
        const polygon = regionRefs.current.get(item.id)
        if (!polygon) continue
        const points = (item.points ?? []).map((point) => {
          const q = worldToOverlayPoint(view, overlay, point)
          return `${q.x.toFixed(2)},${q.y.toFixed(2)}`
        })
        polygon.setAttribute('points', points.join(' '))
      }
    }
  }, [view])

  useLayoutEffect(() => {
    positionAll()
  }, [items, selectedId, positionAll])

  useEffect(() => {
    let raf = 0
    const schedule = () => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        positionAll()
      })
    }
    const viewEvents = view.events
    viewEvents.viewChanged.addEventListener(schedule)
    viewEvents.renderFrame.addEventListener(schedule)
    window.addEventListener('resize', schedule)
    const observer = new ResizeObserver(schedule)
    if (overlayRef.current) observer.observe(overlayRef.current)
    schedule()
    return () => {
      if (raf) cancelAnimationFrame(raf)
      viewEvents.viewChanged.removeEventListener(schedule)
      viewEvents.renderFrame.removeEventListener(schedule)
      window.removeEventListener('resize', schedule)
      observer.disconnect()
    }
  }, [view, positionAll])

  const beginDrag = (event: ReactPointerEvent<HTMLElement>, item: BoardItem) => {
    if (blocked) return
    if (readOnly) {
      // A tap (even with a slight finger movement) should still open the note.
      onSelect(item.id)
      if (item.type === 'image' && (event.target as HTMLElement).closest('.item-image-thumb')) {
        onOpenImage(item)
      }
      return
    }
    if (event.button !== 0 && event.pointerType === 'mouse') return
    event.preventDefault()
    event.stopPropagation()
    onSelect(item.id)
    const node = itemRefs.current.get(item.id)
    const overlay = overlayRef.current
    if (!node || !overlay) return
    const handle = event.currentTarget
    const overlayRect = overlay.getBoundingClientRect()
    const anchorPos = worldToOverlayPoint(view, overlay, item)
    const startAnchorClientX = overlayRect.left + anchorPos.x
    const startAnchorClientY = overlayRect.top + anchorPos.y
    dragRef.current = {
      pointerId: event.pointerId,
      id: item.id,
      node,
      handle,
      startX: event.clientX,
      startY: event.clientY,
      anchorClientX: startAnchorClientX,
      anchorClientY: startAnchorClientY,
      moved: false,
      openImageOnTap: item.type === 'image' && !!(event.target as HTMLElement).closest('.item-image-thumb')
    }
    try {
      handle.setPointerCapture(event.pointerId)
    } catch {
      // pointer capture may be unavailable for simulated events
    }

    const onMoveEvent = (ev: PointerEvent) => {
      const drag = dragRef.current
      if (!drag || ev.pointerId !== drag.pointerId) return
      const dx = ev.clientX - drag.startX
      const dy = ev.clientY - drag.startY
      if (!drag.moved && Math.hypot(dx, dy) < 3) return
      drag.moved = true
      const ov = overlayRef.current
      if (!ov) return
      const rect = ov.getBoundingClientRect()
      const targetX = drag.anchorClientX + dx - rect.left
      const targetY = drag.anchorClientY + dy - rect.top
      drag.node.style.transform = `translate3d(${targetX}px, ${targetY}px, 0)`
      drag.node.classList.add('is-dragging')
    }

    const finish = (ev: PointerEvent, cancelled = false) => {
      const drag = dragRef.current
      if (!drag || ev.pointerId !== drag.pointerId) return
      drag.handle.removeEventListener('pointermove', onMoveEvent)
      drag.handle.removeEventListener('pointerup', onUp)
      drag.handle.removeEventListener('pointercancel', onCancel)
      try {
        drag.handle.releasePointerCapture(ev.pointerId)
      } catch {
        // ignore
      }
      dragRef.current = null
      drag.node.classList.remove('is-dragging')
      if (!drag.moved || cancelled) {
        if (!drag.moved && !cancelled && drag.openImageOnTap) onOpenImage(item)
        positionAll()
        return
      }
      const anchorClientX = drag.anchorClientX + (ev.clientX - drag.startX)
      const anchorClientY = drag.anchorClientY + (ev.clientY - drag.startY)
      const canvasRect = view.canvas.getBoundingClientRect()
      const world = view.screenToWorld({
        x: anchorClientX - canvasRect.left,
        y: anchorClientY - canvasRect.top
      })
      onMove(item.id, world.x, world.y)
      requestAnimationFrame(positionAll)
    }
    const onUp = (ev: PointerEvent) => finish(ev, false)
    const onCancel = (ev: PointerEvent) => finish(ev, true)
    handle.addEventListener('pointermove', onMoveEvent)
    handle.addEventListener('pointerup', onUp)
    handle.addEventListener('pointercancel', onCancel)
  }

  const selected = useMemo(() => items.find((it) => it.id === selectedId) ?? null, [items, selectedId])

  return (
    <div
      ref={overlayRef}
      className={`board-overlay${blocked ? ' is-blocked' : ''}`}
      data-testid="board-overlay"
      aria-label="图纸批注层"
    >
      <svg className="region-layer" aria-hidden="true">
        {items.map((item) => {
          if (item.type !== 'region') return null
          const palette = PALETTES[item.color ?? 'clay']
          const isSelected = item.id === selectedId
          const isCollapsed = collapsedIds.has(item.id)
          return (
            <polygon
              key={item.id}
              ref={(node) => {
                if (node) regionRefs.current.set(item.id, node)
                else regionRefs.current.delete(item.id)
              }}
              className={`region-shape${isSelected ? ' is-selected' : ''}${isCollapsed ? ' is-collapsed' : ''}`}
              data-testid={`region-shape-${item.id}`}
              style={{ fill: palette.accent, fillOpacity: item.opacity ?? 0.32, stroke: palette.accent }}
              onPointerDown={(event) => {
                if (blocked) return
                event.preventDefault()
                event.stopPropagation()
                onSelect(item.id)
              }}
            />
          )
        })}
      </svg>
      {items.map((item, index) => {
        const palette = PALETTES[item.color ?? 'clay']
        const isSelected = item.id === selectedId
        const width = item.width ?? DEFAULT_WIDTH[item.type]
        const assetUrl = item.assetId ? assetUrlFor(item.assetId) : ''
        const isPin = item.type === 'pin'
        const isCollapsed = collapsedIds.has(item.id)
        const titleText = item.title?.trim()
        const bodyText = item.body?.trim()
        const badgeLabel = `${ITEM_TYPE_LABEL[item.type]} ${index + 1}${titleText ? `：${titleText}` : ''}${isCollapsed ? '（已收起，点击展开）' : ''}`

        if (item.type === 'region') {
          return (
            <div
              key={item.id}
              ref={(node) => {
                if (node) itemRefs.current.set(item.id, node)
                else itemRefs.current.delete(item.id)
              }}
              className={`board-item board-item-region${isSelected ? ' is-selected' : ''}${isCollapsed ? ' is-collapsed' : ''}`}
              data-testid={`board-item-${item.id}`}
              data-item-type="region"
              data-collapsed={isCollapsed ? 'true' : 'false'}
              style={{ ['--accent' as string]: palette.accent }}
              onClick={(event) => {
                event.stopPropagation()
                onSelect(item.id)
              }}
              onPointerDown={(event) => {
                if (blocked) return
                event.preventDefault()
                event.stopPropagation()
                onSelect(item.id)
              }}
            >
              <span
                className="anchor-badge"
                style={{ background: palette.accent }}
                title={badgeLabel}
                role="button"
                tabIndex={0}
                aria-expanded={!isCollapsed}
                aria-label={badgeLabel}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return
                  event.preventDefault()
                  event.stopPropagation()
                  onSelect(item.id)
                }}
              >
                {index + 1}
              </span>
              {!isCollapsed ? (
                <button
                  type="button"
                  className="item-fold-btn region-fold-btn"
                  aria-label={`收起第 ${index + 1} 条圈画`}
                  title="收起这条批注"
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation()
                    onToggleCollapse(item.id, true)
                  }}
                >
                  <ChevronUp size={13} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          )
        }

        return (
          <div
            key={item.id}
            ref={(node) => {
              if (node) itemRefs.current.set(item.id, node)
              else itemRefs.current.delete(item.id)
            }}
            className={`board-item board-item-${item.type}${isSelected ? ' is-selected' : ''}${isCollapsed ? ' is-collapsed' : ''}`}
            data-testid={`board-item-${item.id}`}
            data-item-type={item.type}
            data-collapsed={isCollapsed ? 'true' : 'false'}
            style={{ ['--accent' as string]: palette.accent }}
            onClick={(event) => {
              event.stopPropagation()
              onSelect(item.id)
            }}
            onPointerDown={(event) => {
              if (event.defaultPrevented) return
              const target = event.target as HTMLElement
              if (target.closest('video,button,a,input,select,textarea')) return
              beginDrag(event, item)
            }}
          >
            <span
              className="anchor-badge"
              style={{ background: palette.accent }}
              title={badgeLabel}
              role="button"
              tabIndex={0}
              aria-expanded={!isCollapsed}
              aria-label={badgeLabel}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return
                event.preventDefault()
                event.stopPropagation()
                onSelect(item.id)
              }}
            >
              {index + 1}
            </span>

            {isPin ? (
              <span className="pin-label-wrap">
                <button
                  type="button"
                  className="pin-label"
                  style={{
                    borderColor: palette.accent,
                    color: palette.text,
                    background: '#ffffff'
                  }}
                  onPointerDown={(event) => beginDrag(event, item)}
                  title={readOnly ? '查看标记' : '点一下查看，按住拖动'}
                >
                  <span>{titleText || bodyText || '重点标记'}</span>
                  {readOnly ? null : <GripVertical size={12} aria-hidden />}
                </button>
                <button
                  type="button"
                  className="item-fold-btn pin-fold-btn"
                  aria-label={`收起第 ${index + 1} 条标记`}
                  title="收起这条批注"
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation()
                    onToggleCollapse(item.id, true)
                  }}
                >
                  <ChevronUp size={13} aria-hidden="true" />
                </button>
              </span>
            ) : (
              <article
                className={`item-card item-card-${item.type}${isSelected ? ' is-selected' : ''}`}
                style={{
                  width,
                  ...(item.type === 'note'
                    ? {
                        background: palette.note,
                        borderColor: palette.noteLine,
                        color: palette.text
                      }
                    : {})
                }}
              >
                <div
                  className="item-drag-zone"
                  onPointerDown={(event) => {
                    if ((event.target as HTMLElement).closest('button')) return
                    beginDrag(event, item)
                  }}
                  title={readOnly ? '查看这条批注' : '按住拖动，放到更准确的位置'}
                >
                  <GripVertical size={13} aria-hidden />
                  <span className="item-type">{ITEM_TYPE_LABEL[item.type]}</span>
                  <button
                    type="button"
                    className="item-fold-btn card-fold-btn"
                    aria-label={`收起第 ${index + 1} 条${ITEM_TYPE_LABEL[item.type]}`}
                    title="收起这条批注"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation()
                      onToggleCollapse(item.id, true)
                    }}
                  >
                    <ChevronUp size={13} aria-hidden="true" />
                  </button>
                </div>

                {item.type === 'image' && (
                  <div className="item-media item-media-image">
                    {assetUrl ? (
                      <>
                        <img
                          src={assetUrl}
                          alt={titleText || '设计参考图片'}
                          draggable={false}
                          loading="lazy"
                          className="item-image-thumb"
                          data-testid={`item-image-${item.id}`}
                          role="button"
                          tabIndex={0}
                          aria-label={`查看大图：${titleText || '设计参考图片'}`}
                          title="点击查看大图（按住可拖动）"
                          onKeyDown={(event) => {
                            if (event.key !== 'Enter' && event.key !== ' ') return
                            event.preventDefault()
                            event.stopPropagation()
                            onOpenImage(item)
                          }}
                        />
                        <button
                          type="button"
                          className="item-zoom-btn"
                          data-testid={`item-zoom-${item.id}`}
                          aria-label={`查看大图：${titleText || '设计参考图片'}`}
                          title="查看大图"
                          onPointerDown={(event) => event.stopPropagation()}
                          onClick={(event) => { event.stopPropagation(); onOpenImage(item) }}
                        >
                          <Maximize2 size={14} aria-hidden="true" />
                        </button>
                      </>
                    ) : (
                      <div className="media-fallback">图片丢失</div>
                    )}
                  </div>
                )}

                {item.type === 'video' && (
                  <div className="item-media item-media-video">
                    {assetUrl ? (
                      <video
                        src={assetUrl}
                        poster={item.poster}
                        controls
                        preload="metadata"
                        playsInline
                        aria-label={titleText || '设计参考视频'}
                        onPointerDown={(event) => event.stopPropagation()}
                      />
                    ) : (
                      <div className="media-fallback">视频丢失</div>
                    )}
                  </div>
                )}

                <div className="item-copy">
                  {item.type === 'image' && (
                    <div className="item-kicker" style={{ color: palette.accent }}>
                      设计参考图
                    </div>
                  )}
                  {item.type === 'video' && (
                    <div className="item-kicker" style={{ color: palette.accent }}>
                      参考视频
                    </div>
                  )}
                  {item.type === 'note' && (
                    <div className="item-kicker note-kicker" style={{ color: palette.accent }}>
                      给设计方的说明
                    </div>
                  )}
                  {titleText ? <div className="item-title">{titleText}</div> : null}
                  {bodyText ? <div className="item-body">{bodyText}</div> : null}
                  {!titleText && !bodyText && item.type !== 'note' ? (
                    <div className="item-empty">选中后在右侧补充说明</div>
                  ) : null}
                  {!titleText && !bodyText && item.type === 'note' ? (
                    <div className="item-empty">在右侧写下这块想要什么…</div>
                  ) : null}
                </div>
              </article>
            )}
          </div>
        )
      })}

      {selected && blocked ? null : null}
    </div>
  )
}
