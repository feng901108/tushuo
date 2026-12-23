import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

interface ImageLightboxProps {
  src: string
  title?: string
  body?: string
  alt?: string
  onClose: () => void
}

/**
 * Lightweight image viewer for image annotations (canvas thumbnail, detail
 * preview). Rendered in a portal so it is not clipped by the workspace's
 * stacking contexts; Escape, the close button and a click on the dark backdrop
 * all close it, and focus is moved in on open and restored on close.
 */
export default function ImageLightbox({ src, title, body, alt, onClose }: ImageLightboxProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const closeRef = useRef<HTMLButtonElement | null>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previousOverflow
      const previous = previousFocusRef.current
      if (previous && previous.isConnected) {
        try { previous.focus() } catch { /* the element may no longer be focusable */ }
      }
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
        return
      }
      if (event.key !== 'Tab') return
      const root = dialogRef.current
      if (!root) return
      const focusable = Array.from(root.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )).filter((el) => el.offsetParent !== null)
      if (focusable.length === 0) {
        event.preventDefault()
        root.focus()
        return
      }
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement
      if (event.shiftKey && (active === first || !root.contains(active))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || !root.contains(active))) {
        event.preventDefault()
        first.focus()
      }
    }
    // Capture phase: Escape closes only the lightbox and does not also clear
    // the current annotation selection behind it.
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onClose])

  const heading = (title || '').trim() || '参考图片'
  const description = (body || '').trim()

  return createPortal(
    <div
      className="image-lightbox"
      data-testid="image-lightbox"
      role="dialog"
      aria-modal="true"
      aria-labelledby="image-lightbox-title"
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}
    >
      <figure className="lightbox-frame" ref={dialogRef} tabIndex={-1}>
        <figcaption className="lightbox-bar">
          <div className="lightbox-titles">
            <span className="lightbox-kicker">图片批注 · 查看大图</span>
            <h2 id="image-lightbox-title">{heading}</h2>
            {description ? <p>{description}</p> : null}
          </div>
          <button
            ref={closeRef}
            type="button"
            className="icon-btn lightbox-close"
            data-testid="image-lightbox-close"
            aria-label="关闭大图"
            title="关闭（Esc）"
            onClick={onClose}
          >
            <X size={20} aria-hidden="true" />
          </button>
        </figcaption>
        <div className="lightbox-stage">
          <img className="lightbox-image" src={src} alt={alt || heading} draggable={false} />
        </div>
        <p className="lightbox-hint">按 Esc、点关闭按钮，或点击空白遮罩关闭</p>
      </figure>
    </div>,
    document.body
  )
}
