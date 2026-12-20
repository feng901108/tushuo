import { useEffect, useRef, useState } from 'react'
import type { AcTrView2d } from '@mlightcad/cad-simple-viewer'

/**
 * The image-underlay DXF's world rectangle. The normalised vector SVG is
 * exported with exactly this 4200 × 2754 viewBox, so both share one coordinate
 * system with the annotations.
 */
const VECTOR_WORLD = { minX: 0, minY: 0, maxX: 4200, maxY: 2754 }

interface VectorSvgOverlayProps {
  view: AcTrView2d
  url: string
}

interface ScreenRect { left: number; top: number; width: number; height: number }

/**
 * Crisp vector underlay for the high-resolution "image version" projects.
 *
 * The CAD viewer still owns pan/zoom/selection; this layer only paints the
 * official MLightCAD SVG export in the same world rectangle. During a wheel
 * gesture we scale the existing raster quickly; ~180ms after the gesture ends
 * we re-rasterise the SVG at the new screen size so the final image is crisp.
 */
export default function VectorSvgOverlay({ view, url }: VectorSvgOverlayProps) {
  const imgRef = useRef<HTMLImageElement | null>(null)
  const [loaded, setLoaded] = useState(false)
  const rasterRef = useRef({ w: 0, h: 0 })

  useEffect(() => setLoaded(false), [url])

  useEffect(() => {
    const img = imgRef.current
    if (!img) return
    let raf = 0
    let commitTimer: number | null = null

    const screenRect = (): ScreenRect => {
      const a = view.worldToScreen({ x: VECTOR_WORLD.minX, y: VECTOR_WORLD.maxY })
      const b = view.worldToScreen({ x: VECTOR_WORLD.maxX, y: VECTOR_WORLD.minY })
      return {
        left: Math.min(a.x, b.x),
        top: Math.min(a.y, b.y),
        width: Math.max(1, Math.abs(b.x - a.x)),
        height: Math.max(1, Math.abs(b.y - a.y))
      }
    }

    const applyFast = () => {
      const rect = screenRect()
      if (!rasterRef.current.w) {
        // First paint: rasterise at 1.25× the current screen size so a small
        // zoom-in is still crisp before the first debounced re-render.
        const w = rect.width * 1.25
        const h = rect.height * 1.25
        img.style.width = `${w}px`
        img.style.height = `${h}px`
        rasterRef.current = { w, h }
        img.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`
        return
      }
      const sx = rect.width / rasterRef.current.w
      const sy = rect.height / rasterRef.current.h
      img.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0) scale(${sx}, ${sy})`
    }

    const commitRaster = () => {
      commitTimer = null
      const rect = screenRect()
      const targetW = rect.width * 1.25
      const targetH = rect.height * 1.25
      if (Math.abs(targetW - rasterRef.current.w) < 2) {
        // Pan only: the raster already matches the zoom level.
        img.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`
        return
      }
      // Setting width/height forces the browser to re-rasterise the SVG at the
      // new display size (this is what removes bitmap upscaling blur).
      img.style.width = `${targetW}px`
      img.style.height = `${targetH}px`
      rasterRef.current = { w: targetW, h: targetH }
      img.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`
    }

    const schedule = () => {
      if (raf) return
      raf = window.requestAnimationFrame(() => {
        raf = 0
        applyFast()
        if (commitTimer !== null) window.clearTimeout(commitTimer)
        commitTimer = window.setTimeout(commitRaster, 180)
      })
    }

    applyFast()
    view.events.viewChanged.addEventListener(schedule)
    view.events.renderFrame.addEventListener(schedule)
    window.addEventListener('resize', schedule)
    schedule()
    return () => {
      if (raf) window.cancelAnimationFrame(raf)
      if (commitTimer !== null) window.clearTimeout(commitTimer)
      view.events.viewChanged.removeEventListener(schedule)
      view.events.renderFrame.removeEventListener(schedule)
      window.removeEventListener('resize', schedule)
    }
  }, [view])

  return (
    <div className="vector-underlay" aria-hidden="true">
      <img
        ref={imgRef}
        src={url}
        alt=""
        draggable={false}
        decoding="async"
        onLoad={() => setLoaded(true)}
        style={{ opacity: loaded ? 1 : 0 }}
      />
    </div>
  )
}
