import { PALETTES } from './types'
import type { BoardItem, ItemColor, ViewBox } from './types'

export interface PrintSession {
  baseUrl: string
  baseWidth: number
  baseHeight: number
  box: ViewBox
  /** CSS-pixel selection size; converts card size to output pixels. */
  cssWidth: number
  cssHeight: number
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('图片加载失败'))
    img.src = src
  })
}

export async function readImageSize(src: string): Promise<{ width: number; height: number }> {
  const img = await loadImage(src)
  return { width: img.naturalWidth, height: img.naturalHeight }
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const result: string[] = []
  const paragraphs = text.replace(/\r/g, '').split('\n')
  for (const paragraph of paragraphs) {
    if (!paragraph) {
      result.push('')
      continue
    }
    let line = ''
    const noLineStart = new Set(Array.from('，。；：！？、）】》”’…,.!?;:%)]'))
    for (const char of Array.from(paragraph)) {
      const candidate = line + char
      if (line && ctx.measureText(candidate).width > maxWidth) {
        if (noLineStart.has(char)) {
          // Never strand a closing punctuation mark alone on the next line.
          result.push(candidate)
          line = ''
        } else {
          result.push(line)
          line = char
        }
      } else {
        line = candidate
      }
    }
    if (line) result.push(line)
  }
  return result
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number
) {
  const iw = img.naturalWidth || img.width || 1
  const ih = img.naturalHeight || img.height || 1
  const scale = Math.max(w / iw, h / ih)
  const dw = iw * scale
  const dh = ih * scale
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh)
}

const FONT_STACK = '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif'

interface DrawContext {
  ctx: CanvasRenderingContext2D
  scale: number
  ax: number
  ay: number
  index: number
  item: BoardItem
  assetUrl: (assetId: string) => string
}

function drawAnchor(ctx: CanvasRenderingContext2D, ax: number, ay: number, s: number, index: number, color: ItemColor) {
  const r = 13 * s
  ctx.save()
  ctx.shadowColor = 'rgba(33, 28, 21, .25)'
  ctx.shadowBlur = 8 * s
  ctx.shadowOffsetY = 3 * s
  ctx.beginPath()
  ctx.arc(ax, ay, r, 0, Math.PI * 2)
  ctx.fillStyle = PALETTES[color].accent
  ctx.fill()
  ctx.shadowColor = 'transparent'
  ctx.lineWidth = 2.5 * s
  ctx.strokeStyle = '#fffdf8'
  ctx.stroke()
  ctx.fillStyle = '#fffdf8'
  ctx.font = `700 ${13 * s}px ${FONT_STACK}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(String(index), ax, ay + 0.5 * s)
  ctx.restore()
}

function hexToRgba(hex: string, alpha: number): string {
  const value = hex.replace('#', '')
  const r = parseInt(value.slice(0, 2), 16)
  const g = parseInt(value.slice(2, 4), 16)
  const b = parseInt(value.slice(4, 6), 16)
  if (![r, g, b].every(Number.isFinite)) return `rgba(182, 75, 47, ${alpha})`
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function drawRegion(
  ctx: CanvasRenderingContext2D,
  item: BoardItem,
  box: ViewBox,
  w: number,
  h: number,
  s: number,
  index: number
) {
  const points = item.points ?? []
  if (points.length < 3) return
  const palette = PALETTES[item.color ?? 'clay']
  const screen = points.map((point) => ({
    x: ((point.x - box.minX) / (box.maxX - box.minX)) * w,
    y: ((box.maxY - point.y) / (box.maxY - box.minY)) * h
  }))
  ctx.save()
  ctx.beginPath()
  screen.forEach((point, pointIndex) => {
    if (pointIndex === 0) ctx.moveTo(point.x, point.y)
    else ctx.lineTo(point.x, point.y)
  })
  ctx.closePath()
  ctx.fillStyle = hexToRgba(palette.accent, item.opacity ?? 0.32)
  ctx.fill()
  ctx.lineWidth = Math.max(1, 2 * s)
  ctx.strokeStyle = palette.accent
  ctx.lineJoin = 'round'
  ctx.stroke()
  ctx.restore()
  if (item.x >= box.minX && item.x <= box.maxX && item.y >= box.minY && item.y <= box.maxY) {
    const ax = ((item.x - box.minX) / (box.maxX - box.minX)) * w
    const ay = ((box.maxY - item.y) / (box.maxY - box.minY)) * h
    drawAnchor(ctx, ax, ay, s, index, item.color ?? 'clay')
  }
}

async function drawAnnotation(d: DrawContext, items: BoardItem[]) {
  const { ctx, scale: s, ax, ay, item, index, assetUrl } = d
  const palette = PALETTES[item.color ?? 'clay']

  drawAnchor(ctx, ax, ay, s, index, item.color ?? 'clay')

  if (item.type === 'pin') {
    const text = (item.title || item.body || '重点').trim().split('\n')[0]
    ctx.save()
    ctx.font = `700 ${13 * s}px ${FONT_STACK}`
    const maxW = 230 * s
    let label = text
    while (label.length > 1 && ctx.measureText(label).width > maxW) label = label.slice(0, -1)
    const tw = ctx.measureText(label).width
    const w = tw + 22 * s
    const h = 32 * s
    const x = ax + 18 * s
    const y = ay - h / 2
    ctx.shadowColor = 'rgba(33, 28, 21, .18)'
    ctx.shadowBlur = 12 * s
    ctx.shadowOffsetY = 4 * s
    roundRectPath(ctx, x, y, w, h, 9 * s)
    ctx.fillStyle = '#fffdf8'
    ctx.fill()
    ctx.shadowColor = 'transparent'
    ctx.lineWidth = 1.5 * s
    ctx.strokeStyle = palette.accent
    ctx.stroke()
    ctx.fillStyle = palette.accent
    ctx.font = `700 ${13 * s}px ${FONT_STACK}`
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.fillText(label, x + 11 * s, y + h / 2 + 0.5 * s)
    ctx.restore()
    return
  }

  const cw = (item.width ?? 240) * s
  const x = ax + 18 * s
  const y = ay + 14 * s
  const pad = 12 * s
  const textW = cw - pad * 2

  if (item.type === 'note') {
    ctx.save()
    ctx.font = `600 ${12 * s}px ${FONT_STACK}`
    const titleFont = `700 ${18 * s}px ${FONT_STACK}`
    const bodyFont = `400 ${14 * s}px ${FONT_STACK}`
    const smallW = 46 * s
    ctx.font = titleFont
    const titleLines = item.title ? wrapLines(ctx, item.title, textW) : []
    ctx.font = bodyFont
    const bodyLines = item.body ? wrapLines(ctx, item.body, textW) : []
    const lineH = 21 * s
    const titleH = titleLines.length ? titleLines.length * 26 * s + 5 * s : 0
    const bodyH = bodyLines.length * lineH
    const h = pad + 18 * s + 10 * s + titleH + bodyH + pad

    ctx.shadowColor = 'rgba(44, 33, 18, .18)'
    ctx.shadowBlur = 18 * s
    ctx.shadowOffsetY = 7 * s
    roundRectPath(ctx, x, y, cw, h, 12 * s)
    ctx.fillStyle = palette.note
    ctx.fill()
    ctx.shadowColor = 'transparent'
    ctx.lineWidth = 1.2 * s
    ctx.strokeStyle = palette.noteLine
    ctx.stroke()

    // small top rule / category tag
    ctx.font = `700 ${11 * s}px ${FONT_STACK}`
    ctx.fillStyle = palette.text
    ctx.globalAlpha = 0.72
    ctx.textBaseline = 'top'
    ctx.textAlign = 'left'
    ctx.fillText('便签 · 设计说明', x + pad, y + pad)
    ctx.globalAlpha = 1
    ctx.beginPath()
    ctx.moveTo(x + pad, y + pad + 18 * s)
    ctx.lineTo(x + pad + smallW, y + pad + 18 * s)
    ctx.strokeStyle = palette.accent
    ctx.lineWidth = 2 * s
    ctx.stroke()

    let cy = y + pad + 30 * s
    ctx.fillStyle = palette.text
    ctx.font = titleFont
    for (const line of titleLines) {
      ctx.fillText(line, x + pad, cy)
      cy += 26 * s
    }
    if (titleLines.length) cy += 5 * s
    ctx.font = bodyFont
    for (const line of bodyLines) {
      ctx.fillText(line, x + pad, cy)
      cy += lineH
    }
    ctx.restore()
    return
  }

  // image / video card
  ctx.save()
  const mediaH = 156 * s
  const img = await (async (): Promise<HTMLImageElement | null> => {
    const source = item.type === 'video' ? item.poster : item.assetId ? assetUrl(item.assetId) : ''
    if (!source) return null
    try {
      return await loadImage(source)
    } catch {
      return null
    }
  })()

  ctx.font = `700 ${11 * s}px ${FONT_STACK}`
  const kicker = item.type === 'video' ? '参考视频' : '设计参考图'
  const rootW = textW
  ctx.font = `700 ${18 * s}px ${FONT_STACK}`
  const titleLines = item.title ? wrapLines(ctx, item.title, rootW) : []
  ctx.font = `400 ${14 * s}px ${FONT_STACK}`
  const bodyLines = item.body ? wrapLines(ctx, item.body, rootW) : []
  const titleH = titleLines.length ? titleLines.length * 26 * s + 4 * s : 0
  const bodyH = bodyLines.length * 21 * s
  const footPadTop = 10 * s
  const footH = footPadTop + 18 * s + 7 * s + titleH + bodyH + pad
  const h = mediaH + footH

  ctx.shadowColor = 'rgba(39, 31, 20, .2)'
  ctx.shadowBlur = 20 * s
  ctx.shadowOffsetY = 8 * s
  roundRectPath(ctx, x, y, cw, h, 12 * s)
  ctx.fillStyle = '#fffdf8'
  ctx.fill()
  ctx.shadowColor = 'transparent'
  ctx.lineWidth = 1.2 * s
  ctx.strokeStyle = '#d8d0c2'
  ctx.stroke()

  // media clipped to top rounded corners
  ctx.save()
  roundRectPath(ctx, x, y, cw, h, 12 * s)
  ctx.clip()
  ctx.fillStyle = '#e8e2d6'
  ctx.fillRect(x, y, cw, mediaH)
  if (img) {
    drawCover(ctx, img, x, y, cw, mediaH)
  } else {
    ctx.fillStyle = palette.accentSoft
    ctx.fillRect(x, y, cw, mediaH)
    ctx.fillStyle = palette.accent
    ctx.font = `600 ${14 * s}px ${FONT_STACK}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(item.type === 'video' ? '视频参考' : '图片参考', x + cw / 2, y + mediaH / 2)
  }
  if (item.type === 'video') {
    const cx = x + cw / 2
    const cy = y + mediaH / 2
    ctx.beginPath()
    ctx.arc(cx, cy, 23 * s, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(28, 24, 19, .68)'
    ctx.fill()
    ctx.beginPath()
    ctx.moveTo(cx - 7 * s, cy - 10 * s)
    ctx.lineTo(cx + 11 * s, cy)
    ctx.lineTo(cx - 7 * s, cy + 10 * s)
    ctx.closePath()
    ctx.fillStyle = '#fffdf8'
    ctx.fill()
  }
  ctx.restore()

  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  let ty = y + mediaH + footPadTop
  ctx.font = `700 ${11 * s}px ${FONT_STACK}`
  ctx.fillStyle = palette.accent
  ctx.fillText(`${kicker} · 图说批注`, x + pad, ty)
  ty += 18 * s + 7 * s
  ctx.fillStyle = '#2a251e'
  ctx.font = `700 ${18 * s}px ${FONT_STACK}`
  for (const line of titleLines) {
    ctx.fillText(line, x + pad, ty)
    ty += 26 * s
  }
  if (titleLines.length) ty += 4 * s
  ctx.fillStyle = '#5c5448'
  ctx.font = `400 ${14 * s}px ${FONT_STACK}`
  for (const line of bodyLines) {
    ctx.fillText(line, x + pad, ty)
    ty += 21 * s
  }
  ctx.restore()
}

/**
 * Compose the high-resolution CAD capture (white paper, coloured layer lines)
 * with the same annotations seen on screen. The card geometry mirrors the
 * overlay CSS: anchor at world point, card starts 18px right / 14px below.
 */
export async function composePrintImage(
  session: PrintSession,
  items: BoardItem[],
  includeAnnotations: boolean,
  assetUrl: (assetId: string) => string
): Promise<string> {
  const canvas = document.createElement('canvas')
  canvas.width = session.baseWidth
  canvas.height = session.baseHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器不支持高清打印画布')

  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  const base = await loadImage(session.baseUrl)
  ctx.drawImage(base, 0, 0, canvas.width, canvas.height)

  if (includeAnnotations && items.length) {
    const s = session.baseWidth / Math.max(1, session.cssWidth)
    const { box } = session
    const w = canvas.width
    const h = canvas.height
    // Filled regions are painted first, below cards and anchors.
    for (let i = 0; i < items.length; i++) {
      if (items[i].type === 'region') drawRegion(ctx, items[i], box, w, h, s, i + 1)
    }
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (item.type === 'region') continue
      // Keep cards whose anchor sits inside the chosen area. Cards near the edge
      // may be partially clipped, exactly like the on-screen preview.
      if (item.x < box.minX || item.x > box.maxX || item.y < box.minY || item.y > box.maxY) continue
      const ax = ((item.x - box.minX) / (box.maxX - box.minX)) * w
      const ay = ((box.maxY - item.y) / (box.maxY - box.minY)) * h
      await drawAnnotation({ ctx, scale: s, ax, ay, index: i + 1, item, assetUrl }, items)
    }
  }

  return canvas.toDataURL('image/png')
}

export async function imageFromDataUrl(dataUrl: string): Promise<HTMLImageElement> {
  return loadImage(dataUrl)
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const [meta, data] = dataUrl.split(',')
  const mime = /data:([^;]+)/.exec(meta)?.[1] ?? 'application/octet-stream'
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

export function downloadDataUrl(dataUrl: string, filename: string): void {
  const a = document.createElement('a')
  a.href = dataUrl
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
}

export function printDataUrl(dataUrl: string): void {
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.style.position = 'fixed'
  frame.style.right = '0'
  frame.style.bottom = '0'
  frame.style.width = '0'
  frame.style.height = '0'
  frame.style.border = '0'
  document.body.appendChild(frame)
  const doc = frame.contentDocument
  const win = frame.contentWindow
  if (!doc || !win) {
    frame.remove()
    throw new Error('无法打开打印窗口')
  }
  doc.open()
  doc.write(
    '<!doctype html><html><head><meta charset="utf-8"><title>图说打印</title><style>' +
      '@page{margin:8mm}html,body{margin:0;padding:0;background:#fff}' +
      'img{display:block;width:100%;height:auto;max-height:calc(100vh - 16mm);object-fit:contain;margin:0 auto}' +
      '@media print{html,body{width:100%;height:100%}img{max-width:100%;max-height:calc(100vh - 16mm)}}' +
      '</style></head><body><img alt=""></body></html>'
  )
  doc.close()
  const img = doc.querySelector('img')!
  img.onload = () => {
    window.setTimeout(() => {
      try {
        win.focus()
        win.print()
      } catch (error) {
        console.error('[tushuo] print failed', error)
      }
      window.setTimeout(() => frame.remove(), 60_000)
    }, 250)
  }
  img.src = dataUrl
}

export async function downloadPdf(dataUrl: string, filename: string, landscape: boolean): Promise<void> {
  const { jsPDF } = await import('jspdf')
  const pdf = new jsPDF({ orientation: landscape ? 'landscape' : 'portrait', unit: 'mm', format: 'a4' })
  const pageW = pdf.internal.pageSize.getWidth()
  const pageH = pdf.internal.pageSize.getHeight()
  const margin = 10
  const maxW = pageW - margin * 2
  const maxH = pageH - margin * 2
  const img = await loadImage(dataUrl)
  const ratio = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight)
  const w = img.naturalWidth * ratio
  const h = img.naturalHeight * ratio
  pdf.addImage(dataUrl, 'PNG', (pageW - w) / 2, (pageH - h) / 2, w, h, undefined, 'FAST')
  pdf.save(filename)
}
