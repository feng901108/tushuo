/**
 * 桌面三栏 dock 回归（图说 · Graphite Ops）
 *
 * ≥1200px 时右侧「审阅意见」是真正的第三栏：它占据独立的 340px 列，画布 /
 * 批注 overlay / 视图工具缩到剩余宽度，不再覆盖图纸；<1200px 与移动端保留
 * 原来的绝对定位抽屉。
 *
 * 同时验证不动 CAD 引擎坐标换算的前提下：
 *   - 打开/关闭 dock 后，新放下的批注锚点仍落在点击处（overlay 与真实 canvas 对齐）
 *   - 从「适应全图」状态切换面板时保持整图适配；关闭再打开回到同一视图
 *   - dock 打开时拖动便签，锚点像素位移 = 手势位移，世界坐标自动保存
 *   - dock 打开时窗口 resize：面板仍在右侧独立列，overlay 仍与 canvas 等大
 *   - dock 打开时框选打印：选择层覆盖整个 canvas，预览图宽高比 = 框选宽高比
 *
 * 运行：node tests/dock-e2e.mjs（需先 pnpm build）
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { once } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createApp } from '../server/index.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ARTIFACTS = path.join(ROOT, 'tests', 'artifacts')
mkdirSync(ARTIFACTS, { recursive: true })

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ].filter(Boolean)
  for (const candidate of candidates) if (existsSync(candidate)) return candidate
  throw new Error('找不到可用 Chrome。请设置 CHROME_PATH。')
}

async function freePort() {
  return await new Promise((resolve, reject) => {
    const srv = createNetServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address()
      const port = typeof address === 'object' && address ? address.port : 0
      srv.close(() => resolve(port))
    })
  })
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const near = (a, b, tolerance, label) => assert.ok(Math.abs(a - b) <= tolerance, `${label}: expected ${b}, got ${a} (Δ ${(a - b).toFixed(2)} > ${tolerance})`)

const port = await freePort()
const base = `http://127.0.0.1:${port}`
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'tushuo-dock-e2e-'))
let appServer = null
let browser = null
const consoleErrors = []

try {
  // Local (auth-less) mode: the home upload flow is the real entry used by core e2e.
  const app = createApp({ dataDir, distDir: path.join(ROOT, 'dist') })
  appServer = app.listen(port, '127.0.0.1')
  await once(appServer, 'listening')

  browser = await chromium.launch({ headless: true, executablePath: findBrowser(), args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  const page = await context.newPage()
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()) })
  page.on('pageerror', (error) => consoleErrors.push(error.stack || String(error)))

  const layout = () => page.evaluate(() => {
    const box = (selector) => {
      const el = document.querySelector(selector)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
    }
    return {
      stage: box('[data-testid="stage"]'),
      main: box('.stage-main'),
      canvas: box('[data-testid="cad-canvas"]'),
      overlay: box('.board-overlay'),
      panel: box('.side-panel'),
      layer: box('.print-selection-layer'),
      tools: box('.stage-main .view-tools'),
      panelOpen: !!document.querySelector('.side-panel')?.classList.contains('is-open'),
      panelPosition: getComputedStyle(document.querySelector('.side-panel')).position,
      panelDisplay: getComputedStyle(document.querySelector('.side-panel')).display
    }
  })
  const anchorCenter = () => page.evaluate(() => {
    const el = document.querySelector('.board-item .anchor-badge')
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })
  const assertOverlayMatchesCanvas = (m, label) => {
    near(m.overlay.left, m.canvas.left, 1.5, `${label}: overlay.left == canvas.left`)
    near(m.overlay.top, m.canvas.top, 1.5, `${label}: overlay.top == canvas.top`)
    near(m.overlay.width, m.canvas.width, 1.5, `${label}: overlay.width == canvas.width`)
    near(m.overlay.height, m.canvas.height, 1.5, `${label}: overlay.height == canvas.height`)
  }
  const assertDock = (m, label) => {
    assert.ok(m.panelOpen, `${label}: panel should be open`)
    near(m.panel.width, 340, 1, `${label}: docked inspector width`)
    near(m.panel.left, m.main.right, 1.5, `${label}: inspector starts at stage-main right edge`)
    assert.ok(m.panel.left >= m.main.right - 1.5, `${label}: inspector must not cover the canvas column`)
    near(m.stage.left + m.stage.width, m.panel.right, 1.5, `${label}: inspector ends at stage right edge`)
    near(m.stage.width, m.main.width + m.panel.width, 2, `${label}: stage = canvas column + inspector column`)
    near(m.canvas.left, m.main.left, 1.5, `${label}: canvas starts at stage-main left`)
    near(m.canvas.width, m.main.width, 1.5, `${label}: canvas width == stage-main width`)
    near(m.canvas.height, m.main.height, 1.5, `${label}: canvas height == stage-main height`)
  }

  // ---------- open project (local upload → /p/<id>) ----------
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="home-dropzone"]', { timeout: 20000 })
  await page.locator('[data-testid="home-file-input"]').setInputFiles(path.join(ROOT, 'demo', 'tea-bar-sample.dxf'))
  await page.waitForURL(/\/p\/p_[a-f0-9]+$/, { timeout: 90000 })
  await page.waitForSelector('[data-testid="board-overlay"]', { timeout: 120000 })
  await page.waitForTimeout(1100)
  const library = JSON.parse(await page.evaluate(() => localStorage.getItem('tushuo.projects.v1') ?? '[]'))
  assert.equal(library.length, 1)
  const { id: projectId, editToken } = library[0]
  const getProject = async () => {
    const response = await fetch(`${base}/api/projects/${projectId}?k=${encodeURIComponent(editToken)}`)
    assert.equal(response.status, 200)
    return (await response.json()).project
  }

  // Fitted full-width baseline: dock closed, stage-main fills the whole stage.
  const mClosed0 = await layout()
  assert.equal(mClosed0.panelOpen, false)
  near(mClosed0.main.width, mClosed0.stage.width, 1.5, 'closed baseline: stage-main fills stage')
  near(mClosed0.canvas.width, mClosed0.stage.width, 1.5, 'closed baseline: canvas fills stage')
  assertOverlayMatchesCanvas(mClosed0, 'closed baseline')

  // ---------- open dock ----------
  await page.locator('[data-testid="panel-toggle"]').click()
  await page.waitForTimeout(1000)
  const mOpen0 = await layout()
  assertDock(mOpen0, 'dock open')
  assertOverlayMatchesCanvas(mOpen0, 'dock open')
  assert.ok(mOpen0.tools && mOpen0.tools.right <= mOpen0.main.right + 1, 'view tools live inside the narrowed canvas column')

  // ---------- place a note while docked ----------
  await page.locator('[data-testid="add-note"]').click()
  await page.waitForSelector('[data-testid="placement-shield"]')
  const clickX = mOpen0.canvas.left + mOpen0.canvas.width * 0.42
  const clickY = mOpen0.canvas.top + mOpen0.canvas.height * 0.55
  await page.mouse.click(clickX, clickY)
  await page.waitForSelector('[data-testid="detail-title-input"]', { timeout: 15000 })
  await page.locator('[data-testid="detail-title-input"]').fill('Dock 定位回归：入口换暖木色')
  await page.locator('#detail-body-input').fill('切换右栏 / 缩放窗口后，批注仍应贴在图纸的同一位置。')
  await page.waitForFunction(() => document.querySelector('[data-testid="save-status"]')?.textContent?.includes('已自动保存'), null, { timeout: 20000 })
  await page.waitForTimeout(400)
  const anchorOpen = await anchorCenter()
  assert.ok(anchorOpen, 'note anchor should exist')
  // world point was derived from this click at placement time → badge must render at the click point.
  near(anchorOpen.x, clickX, 1.5, 'anchor x after placement while docked')
  near(anchorOpen.y, clickY, 1.5, 'anchor y after placement while docked')
  const stateAfterPlace = await getProject()
  assert.equal(stateAfterPlace.items.length, 1)
  const noteId = stateAfterPlace.items[0].id
  assert.equal(stateAfterPlace.items[0].title, 'Dock 定位回归：入口换暖木色')
  console.log('[dock-e2e] placed note while docked: anchor lands on click point')

  await page.locator('.back-button').click()
  await page.waitForTimeout(250)
  await page.screenshot({ path: path.join(ARTIFACTS, 'dock-01-open.png') })

  // ---------- close dock: canvas expands, fitted view is re-fitted, anchor scales with it ----------
  const beforeClose = await layout()
  await page.locator('[data-testid="panel-toggle"]').click()
  await page.waitForTimeout(1100)
  const mClosed = await layout()
  assert.equal(mClosed.panelOpen, false)
  assert.equal(mClosed.panelDisplay, 'none')
  near(mClosed.main.width, mClosed.stage.width, 1.5, 'dock closed: stage-main expands to full stage')
  near(mClosed.canvas.width, mClosed.main.width, 1.5, 'dock closed: canvas expands too')
  assertOverlayMatchesCanvas(mClosed, 'dock closed')
  const anchorClosed = await anchorCenter()
  assert.ok(anchorClosed, 'note anchor after close')
  assert.ok(anchorClosed.x >= mClosed.canvas.left && anchorClosed.x <= mClosed.canvas.right && anchorClosed.y >= mClosed.canvas.top && anchorClosed.y <= mClosed.canvas.bottom, 'anchor stays inside expanded canvas')
  // Fit-to-extents was active before resizing, so the drawing must be re-fitted to the new width:
  // the anchor's pixel offset from the canvas centre scales by width_closed / width_open.
  {
    const scale = mClosed.canvas.width / beforeClose.canvas.width
    const dxOpen = anchorOpen.x - (beforeClose.canvas.left + beforeClose.canvas.width / 2)
    const dyOpen = anchorOpen.y - (beforeClose.canvas.top + beforeClose.canvas.height / 2)
    const dxClosed = anchorClosed.x - (mClosed.canvas.left + mClosed.canvas.width / 2)
    const dyClosed = anchorClosed.y - (mClosed.canvas.top + mClosed.canvas.height / 2)
    near(dxClosed, dxOpen * scale, 3, 'closed: anchored offset x scales with refit')
    near(dyClosed, dyOpen * scale, 3, 'closed: anchored offset y scales with refit')
  }
  console.log('[dock-e2e] close dock: layout expands, fitted view re-fits, anchor stays on drawing')

  // ---------- reopen: back to the same docked geometry & same world anchor ----------
  await page.locator('[data-testid="panel-toggle"]').click()
  await page.waitForTimeout(1100)
  const mOpen1 = await layout()
  assertDock(mOpen1, 'dock reopened')
  assertOverlayMatchesCanvas(mOpen1, 'dock reopened')
  const anchorReopen = await anchorCenter()
  near(anchorReopen.x, anchorOpen.x, 2, 'reopened: anchor returns to same screen point')
  near(anchorReopen.y, anchorOpen.y, 2, 'reopened: anchor returns to same screen point')
  console.log('[dock-e2e] reopen dock: same geometry / same anchor')

  // ---------- drag while docked: badge follows the pointer 1:1 and world coords save ----------
  const itemBefore = (await getProject()).items[0]
  const dragZone = page.locator('.board-item-note .item-drag-zone').first()
  const dragBox = await dragZone.boundingBox()
  assert.ok(dragBox, 'note drag zone should be present')
  await page.mouse.move(dragBox.x + dragBox.width / 2, dragBox.y + dragBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(dragBox.x + dragBox.width / 2 + 60, dragBox.y + dragBox.height / 2 + 40, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(500)
  const anchorAfterDrag = await anchorCenter()
  near(anchorAfterDrag.x - anchorReopen.x, 60, 2.5, 'dock drag: anchor dx')
  near(anchorAfterDrag.y - anchorReopen.y, 40, 2.5, 'dock drag: anchor dy')
  let itemAfter = null
  for (let i = 0; i < 40; i++) {
    itemAfter = (await getProject()).items[0]
    if (Math.abs(itemAfter.x - itemBefore.x) > 1e-6 || Math.abs(itemAfter.y - itemBefore.y) > 1e-6) break
    await sleep(150)
  }
  assert.ok(itemAfter && (Math.abs(itemAfter.x - itemBefore.x) > 1e-6 || Math.abs(itemAfter.y - itemBefore.y) > 1e-6), 'drag should persist a new world position')
  console.log('[dock-e2e] drag while docked: badge delta == pointer delta, world pos saved')
  await page.screenshot({ path: path.join(ARTIFACTS, 'dock-02-dragged.png') })

  // ---------- resize the window while docked ----------
  const preResize = await layout()
  const preResizeAnchor = await anchorCenter()
  await page.setViewportSize({ width: 1320, height: 860 })
  await page.waitForTimeout(1200)
  const mResized = await layout()
  assertDock(mResized, 'window resized while docked')
  assertOverlayMatchesCanvas(mResized, 'window resized while docked')
  assert.ok(Math.abs(mResized.stage.right - 1320) <= 1, 'stage follows the new viewport width')
  const anchorResized = await anchorCenter()
  assert.ok(anchorResized.x >= mResized.canvas.left && anchorResized.x <= mResized.canvas.right, 'anchor stays inside canvas after window resize')
  {
    // still fitted → offset from canvas centre scales with canvas width ratio
    const scale = mResized.canvas.width / preResize.canvas.width
    const dxBefore = preResizeAnchor.x - (preResize.canvas.left + preResize.canvas.width / 2)
    const dxAfter = anchorResized.x - (mResized.canvas.left + mResized.canvas.width / 2)
    near(dxAfter, dxBefore * scale, 3, 'window resize while docked: fitted view scales')
  }
  console.log('[dock-e2e] window resize while docked: still three-column, overlay aligned, fitted view rescaled')

  // ---------- box-select print while docked ----------
  await page.locator('[data-testid="print-button"]').click()
  await page.waitForSelector('[data-testid="print-selection-layer"]', { timeout: 10000 })
  await page.waitForTimeout(400)
  const mSelecting = await layout()
  assert.ok(mSelecting.layer, 'print selection layer should exist')
  near(mSelecting.layer.left, mSelecting.canvas.left, 1.5, 'print layer left == canvas left')
  near(mSelecting.layer.top, mSelecting.canvas.top, 1.5, 'print layer top == canvas top')
  near(mSelecting.layer.width, mSelecting.canvas.width, 1.5, 'print layer width == canvas width while docked')
  near(mSelecting.layer.height, mSelecting.canvas.height, 1.5, 'print layer height == canvas height while docked')
  const sx0 = mSelecting.canvas.left + 36
  const sy0 = mSelecting.canvas.top + 54
  const sx1 = mSelecting.canvas.right - 36
  const sy1 = mSelecting.canvas.bottom - 54
  await page.mouse.move(sx0, sy0)
  await page.mouse.down()
  await page.mouse.move(sx1, sy1, { steps: 12 })
  await page.mouse.up()
  await page.waitForSelector('.print-modal', { timeout: 20000 })
  await page.waitForSelector('[data-testid="print-preview-img"]', { timeout: 120000 })
  await page.waitForTimeout(600)
  const preview = await page.locator('[data-testid="print-preview-img"]').evaluate((el) => ({ w: el.naturalWidth, h: el.naturalHeight }))
  const selectionRatio = (sx1 - sx0) / (sy1 - sy0)
  const imageRatio = preview.w / preview.h
  assert.ok(Math.abs(imageRatio / selectionRatio - 1) < 0.02, `print world box aspect should match the dragged rectangle: image ${imageRatio.toFixed(4)} vs drag ${selectionRatio.toFixed(4)}`)
  assert.ok(preview.w >= 2000 && preview.h >= 2000, 'print preview should stay high-resolution')
  await page.screenshot({ path: path.join(ARTIFACTS, 'dock-03-print-preview.png') })
  await page.locator('.print-modal .modal-close').click()
  await page.waitForTimeout(500)
  const mAfterPrint = await layout()
  assertDock(mAfterPrint, 'after print preview')
  console.log('[dock-e2e] print selection while docked: layer == canvas, world box aspect matches drag rectangle')

  // ---------- below 1200px: the inspector falls back to an absolute drawer ----------
  await page.setViewportSize({ width: 1100, height: 860 })
  await page.waitForTimeout(800)
  const mNarrow = await layout()
  assert.equal(mNarrow.panelPosition, 'absolute', 'below 1200px panel should be an absolute drawer again')
  near(mNarrow.main.width, mNarrow.stage.width, 1.5, 'below 1200px: stage-main keeps the full stage width')
  assert.ok(mNarrow.panel.left < mNarrow.main.right, 'below 1200px: drawer overlays the canvas edge (old behaviour)')
  // back to wide: dock again
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForTimeout(1100)
  const mWideAgain = await layout()
  assertDock(mWideAgain, 'back to desktop width')
  console.log('[dock-e2e] breakpoint: <1200px drawer, >=1200px real dock')

  assert.equal(consoleErrors.length, 0, `console errors: ${consoleErrors.join('\n')}`)
  console.log('[dock-e2e] PASS: desktop three-column dock, overlay/canvas alignment, anchor/run/print coordinates and drawer fallback verified.')
} finally {
  if (browser) await browser.close()
  if (appServer) await new Promise((resolve) => appServer.close(resolve))
  rmSync(dataDir, { recursive: true, force: true })
}
