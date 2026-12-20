import { useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { LassoSelect, PaintBucket, SquareDashed, X } from 'lucide-react'
import type { AcTrView2d } from '@mlightcad/cad-simple-viewer'
import { clientPointToWorld } from './engine'
import { PALETTES } from '../types'
import type { BoardPoint, ItemColor } from '../types'

export type RegionShape = 'lasso' | 'rect'

interface RegionDrawLayerProps {
  view: AcTrView2d
  color: ItemColor
  shape: RegionShape
  onColorChange: (color: ItemColor) => void
  onShapeChange: (shape: RegionShape) => void
  onCreate: (points: BoardPoint[], centroid: BoardPoint) => void
  onCancel: () => void
  onInvalid: () => void
}

interface DrawState {
  pointerId: number
  start: BoardPoint
  startClient: { x: number; y: number }
  lastClient: { x: number; y: number }
  points: BoardPoint[]
}

const COLORS: ItemColor[] = ['clay', 'sage', 'ochre', 'ink']
const MAX_POINTS = 400

function screenArea(points: Array<{ x: number; y: number }>): number {
  let area = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    area += a.x * b.y - b.x * a.y
  }
  return Math.abs(area) / 2
}

function worldCentroid(points: BoardPoint[]): BoardPoint {
  let twiceArea = 0
  let cx = 0
  let cy = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    const cross = a.x * b.y - b.x * a.y
    twiceArea += cross
    cx += (a.x + b.x) * cross
    cy += (a.y + b.y) * cross
  }
  if (Math.abs(twiceArea) > 1e-12) {
    return { x: cx / (3 * twiceArea), y: cy / (3 * twiceArea) }
  }
  return {
    x: points.reduce((sum, point) => sum + point.x, 0) / points.length,
    y: points.reduce((sum, point) => sum + point.y, 0) / points.length
  }
}

function downsample(points: BoardPoint[], max: number): BoardPoint[] {
  if (points.length <= max) return points
  const step = points.length / max
  const next: BoardPoint[] = []
  for (let i = 0; i < max; i++) next.push(points[Math.min(points.length - 1, Math.floor(i * step))])
  return next
}

/** Full-stage drawing surface used only while the "圈画" tool is active. */
export default function RegionDrawLayer({
  view,
  color,
  shape,
  onColorChange,
  onShapeChange,
  onCreate,
  onCancel,
  onInvalid
}: RegionDrawLayerProps) {
  const layerRef = useRef<HTMLDivElement | null>(null)
  const drawRef = useRef<DrawState | null>(null)
  const [preview, setPreview] = useState<BoardPoint[]>([])
  const palette = PALETTES[color]

  const toScreen = (points: BoardPoint[]) => {
    const layer = layerRef.current
    const canvasRect = view.canvas.getBoundingClientRect()
    const layerRect = layer?.getBoundingClientRect()
    const dx = layerRect ? canvasRect.left - layerRect.left : 0
    const dy = layerRect ? canvasRect.top - layerRect.top : 0
    return points.map((point) => {
      const p = view.worldToScreen(point)
      return { x: p.x + dx, y: p.y + dy }
    })
  }

  const localPoint = (clientX: number, clientY: number) => {
    const layer = layerRef.current
    if (!layer) return { x: clientX, y: clientY }
    const rect = layer.getBoundingClientRect()
    return { x: clientX - rect.left, y: clientY - rect.top }
  }

  const begin = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    if ((event.target as HTMLElement).closest('.region-toolbar')) return
    if (drawRef.current) return
    event.preventDefault()
    event.stopPropagation()
    const start = clientPointToWorld(view, event.clientX, event.clientY)
    drawRef.current = {
      pointerId: event.pointerId,
      start,
      startClient: { x: event.clientX, y: event.clientY },
      lastClient: { x: event.clientX, y: event.clientY },
      points: shape === 'lasso' ? [start] : [start, { x: start.x, y: start.y }, { x: start.x, y: start.y }, { x: start.x, y: start.y }]
    }
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* ignore */ }
    setPreview(drawRef.current.points)
  }

  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const draw = drawRef.current
    if (!draw || draw.pointerId !== event.pointerId) return
    event.preventDefault()
    const point = clientPointToWorld(view, event.clientX, event.clientY)
    if (shape === 'rect') {
      draw.points = [
        draw.start,
        { x: point.x, y: draw.start.y },
        point,
        { x: draw.start.x, y: point.y }
      ]
    } else {
      const dx = event.clientX - draw.lastClient.x
      const dy = event.clientY - draw.lastClient.y
      if (Math.hypot(dx, dy) >= 4 && draw.points.length < MAX_POINTS) {
        draw.points = [...draw.points, point]
        draw.lastClient = { x: event.clientX, y: event.clientY }
      }
    }
    setPreview(draw.points)
  }

  const finish = (event: ReactPointerEvent<HTMLDivElement>, cancelled = false) => {
    const draw = drawRef.current
    if (!draw || draw.pointerId !== event.pointerId) return
    drawRef.current = null
    try { event.currentTarget.releasePointerCapture(event.pointerId) } catch { /* ignore */ }
    if (cancelled) {
      setPreview([])
      return
    }
    const raw = draw.points
    const screen = toScreen(raw)
    const valid = raw.length >= 3 && screenArea(screen) >= 120
    if (!valid) {
      setPreview([])
      onInvalid()
      return
    }
    const points = downsample(raw, MAX_POINTS)
    setPreview([])
    onCreate(points, worldCentroid(points))
  }

  const polygon = toScreen(preview)
    .map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`)
    .join(' ')

  return (
    <div
      ref={layerRef}
      className="region-draw-layer"
      data-testid="region-draw-layer"
      onPointerDown={begin}
      onPointerMove={move}
      onPointerUp={(event) => finish(event)}
      onPointerCancel={(event) => finish(event, true)}
      aria-label="圈画区域"
    >
      <svg className="region-draw-svg" aria-hidden="true">
        {polygon ? (
          <polygon
            points={polygon}
            fill={palette.accent}
            fillOpacity={0.22}
            stroke={palette.accent}
            strokeWidth={2}
            strokeDasharray="7 5"
            strokeLinejoin="round"
          />
        ) : null}
      </svg>
      <div className="region-toolbar" role="toolbar" aria-label="圈画工具" data-testid="region-toolbar" onPointerDown={(event) => event.stopPropagation()}>
        <span className="region-toolbar-title"><PaintBucket size={15} /> 圈画区域</span>
        <span className="region-shape-buttons" role="group" aria-label="圈画形状">
          <button
            type="button"
            className={shape === 'lasso' ? 'is-active' : ''}
            data-testid="region-shape-lasso"
            title="自由套索：按住鼠标绕一圈"
            aria-pressed={shape === 'lasso'}
            onClick={() => onShapeChange('lasso')}
          >
            <LassoSelect size={14} /> 套索
          </button>
          <button
            type="button"
            className={shape === 'rect' ? 'is-active' : ''}
            data-testid="region-shape-rect"
            title="矩形：拖出一个矩形范围"
            aria-pressed={shape === 'rect'}
            onClick={() => onShapeChange('rect')}
          >
            <SquareDashed size={14} /> 矩形
          </button>
        </span>
        <span className="region-color-buttons" role="group" aria-label="区域颜色">
          {COLORS.map((entry) => (
            <button
              key={entry}
              type="button"
              className={`region-color${color === entry ? ' is-active' : ''}`}
              data-testid={`region-color-${entry}`}
              style={{ background: PALETTES[entry].accent }}
              title={PALETTES[entry].label}
              aria-label={PALETTES[entry].label}
              aria-pressed={color === entry}
              onClick={() => onColorChange(entry)}
            />
          ))}
        </span>
        <span className="region-toolbar-hint">按住鼠标圈出区域，松开完成</span>
        <button type="button" className="region-toolbar-cancel" data-testid="region-cancel" onClick={onCancel} aria-label="取消圈画">
          <X size={15} />
        </button>
      </div>
    </div>
  )
}
