import { useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { ScanLine, X } from 'lucide-react'
import type { AcTrView2d } from '@mlightcad/cad-simple-viewer'
import { clientPointToWorld } from '../cad/engine'
import type { ViewBox } from '../types'

export interface PrintSelectionResult {
  box: ViewBox
  cssWidth: number
  cssHeight: number
}

interface PrintSelectionProps {
  view: AcTrView2d
  onCancel: () => void
  onComplete: (result: PrintSelectionResult) => void
}

type Point = { x: number; y: number }

function normalizeRect(a: Point, b: Point) {
  return {
    left: Math.min(a.x, b.x),
    top: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y)
  }
}

export default function PrintSelection({ view, onCancel, onComplete }: PrintSelectionProps) {
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const startRef = useRef<Point | null>(null)
  const [selection, setSelection] = useState<{ left: number; top: number; width: number; height: number } | null>(null)
  const [tooSmall, setTooSmall] = useState(false)

  const localPoint = (event: ReactPointerEvent<HTMLDivElement>): Point => {
    const rect = overlayRef.current!.getBoundingClientRect()
    return {
      x: Math.max(0, Math.min(rect.width, event.clientX - rect.left)),
      y: Math.max(0, Math.min(rect.height, event.clientY - rect.top))
    }
  }

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    if ((event.target as HTMLElement).closest('button')) return
    event.preventDefault()
    setTooSmall(false)
    const p = localPoint(event)
    startRef.current = p
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // ignore
    }
    setSelection({ left: p.x, top: p.y, width: 0, height: 0 })
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!startRef.current) return
    const p = localPoint(event)
    setSelection(normalizeRect(startRef.current, p))
  }

  const finish = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = startRef.current
    if (!start) return
    startRef.current = null
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      // ignore
    }
    const p = localPoint(event)
    const rect = normalizeRect(start, p)
    setSelection(null)
    if (rect.width < 36 || rect.height < 36) {
      setTooSmall(true)
      return
    }
    const overlayRect = overlayRef.current!.getBoundingClientRect()
    const a = clientPointToWorld(view, overlayRect.left + start.x, overlayRect.top + start.y)
    const b = clientPointToWorld(view, overlayRect.left + p.x, overlayRect.top + p.y)
    onComplete({
      box: {
        minX: Math.min(a.x, b.x),
        minY: Math.min(a.y, b.y),
        maxX: Math.max(a.x, b.x),
        maxY: Math.max(a.y, b.y)
      },
      cssWidth: rect.width,
      cssHeight: rect.height
    })
  }

  return (
    <div
      ref={overlayRef}
      className="print-selection-layer"
      data-testid="print-selection-layer"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={() => {
        startRef.current = null
        setSelection(null)
      }}
    >
      <div className="print-banner" role="status" onPointerDown={(event) => event.stopPropagation()}>
        <span className="print-banner-icon"><ScanLine size={18} /></span>
        <div>
          <strong>拖拽，框出要打印的区域</strong>
          <span>{tooSmall ? '范围太小了，请拖得大一点' : '白底彩线 · 可以只打印一块局部'}</span>
        </div>
        <button type="button" className="banner-cancel" onClick={onCancel}>
          <X size={15} /> 取消
        </button>
      </div>

      {selection && selection.width > 0 && selection.height > 0 ? (
        <div
          className="selection-rect"
          style={{
            left: selection.left,
            top: selection.top,
            width: selection.width,
            height: selection.height
          }}
        >
          <span className="selection-size">
            {Math.round(selection.width)} × {Math.round(selection.height)}
          </span>
        </div>
      ) : (
        <div className="selection-cursor-hint">按住鼠标拖动 · Esc 取消</div>
      )}
    </div>
  )
}
