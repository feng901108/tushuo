/**
 * End-to-end browser verification for 图说.
 * Starts an isolated production server (random port + temp DATA_DIR) and uses
 * real Chrome to upload a DXF, zoom/pan, add note/image/video/pin, drag, print,
 * download PNG/PDF, copy a share link, and view it read-only (desktop + phone).
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ARTIFACTS = path.join(ROOT, 'tests', 'artifacts')
mkdirSync(ARTIFACTS, { recursive: true })

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function freePort() {
  return await new Promise((resolve, reject) => {
    const srv = createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address()
      const port = typeof address === 'object' && address ? address.port : 0
      srv.close(() => resolve(port))
    })
  })
}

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
  try {
    const bundled = chromium.executablePath()
    if (bundled && existsSync(bundled)) return bundled
  } catch {
    // ignore
  }
  throw new Error('找不到可用 Chrome。请设置 CHROME_PATH，或运行 npx playwright install chromium。')
}

const port = await freePort()
const base = `http://127.0.0.1:${port}`
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'tushuo-e2e-'))
let server = null
let browser = null
const consoleErrors = []

async function apiGet(id, key) {
  const response = await fetch(`${base}/api/projects/${id}?k=${encodeURIComponent(key)}`)
  assert.equal(response.status, 200, `GET project expected 200, got ${response.status}`)
  return (await response.json()).project
}

async function waitForView(id, key, differsFrom = null, timeout = 8000) {
  const deadline = Date.now() + timeout
  const starting = differsFrom === null ? null : JSON.stringify(differsFrom)
  while (Date.now() < deadline) {
    const project = await apiGet(id, key)
    const view = project.drawings?.[0]?.view
    if (view && JSON.stringify(view) !== starting) return view
    await sleep(180)
  }
  throw new Error('等待视图变化并自动保存超时')
}

async function waitSaved(page, timeout = 20000) {
  await page.waitForFunction(
    () => document.querySelector('[data-testid="save-status"]')?.textContent?.includes('已自动保存'),
    null,
    { timeout }
  )
}

async function ensurePanelOpen(page) {
  const open = await page.locator('.side-panel').evaluate((el) => el.classList.contains('is-open'))
  if (!open) {
    await page.locator('[data-testid="panel-toggle"]').click()
    await page.waitForTimeout(350)
  }
}

async function backToList(page) {
  if (await page.locator('.back-button').count()) {
    await page.locator('.back-button').click()
    await page.waitForTimeout(180)
  }
}

async function addNote(page, x, y, title, body) {
  await ensurePanelOpen(page)
  await page.locator('[data-testid="add-note"]').click()
  await page.waitForSelector('[data-testid="placement-shield"]')
  await page.mouse.click(x, y)
  await page.waitForSelector('[data-testid="detail-title-input"]')
  await page.fill('[data-testid="detail-title-input"]', title)
  await page.fill('#detail-body-input', body)
  await waitSaved(page)
}

async function addPin(page, x, y, title) {
  await ensurePanelOpen(page)
  await page.locator('[data-testid="add-pin"]').click()
  await page.waitForSelector('[data-testid="placement-shield"]')
  await page.mouse.click(x, y)
  await page.waitForSelector('[data-testid="detail-title-input"]')
  await page.fill('[data-testid="detail-title-input"]', title)
  await waitSaved(page)
}

async function addMedia(page, kind, x, y, file, title, body) {
  await ensurePanelOpen(page)
  const chooserPromise = page.waitForEvent('filechooser')
  await page.locator(`[data-testid="add-${kind}"]`).click()
  const chooser = await chooserPromise
  await chooser.setFiles(file)
  await page.waitForSelector('[data-testid="placement-shield"]')
  await page.mouse.click(x, y)
  await page.waitForSelector(`.board-item-${kind}`, { state: 'attached', timeout: 120000 })
  await page.waitForSelector('[data-testid="detail-title-input"]', { timeout: 30000 })
  await page.waitForTimeout(800)
  await page.fill('[data-testid="detail-title-input"]', title)
  await page.fill('#detail-body-input', body)
  await waitSaved(page)
  await backToList(page)
}

async function pixelStats(page, selector) {
  return await page.evaluate((sel) => {
    const img = document.querySelector(sel)
    if (!img) throw new Error('image not found')
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0)
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    let white = 0
    let colored = 0
    let dark = 0
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2]
      const max = Math.max(r, g, b), min = Math.min(r, g, b)
      if (min > 238) white++
      if (max - min > 35 && max > 70) colored++
      if (max < 120) dark++
    }
    const total = data.length / 4
    return {
      width: canvas.width,
      height: canvas.height,
      whitePct: Math.round((white / total) * 1000) / 10,
      colored,
      dark,
      src: img.src
    }
  }, selector)
}

async function pageGuard(page, label) {
  page.on('pageerror', (error) => consoleErrors.push(`${label} pageerror: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(`${label} console: ${message.text().slice(0, 300)}`)
  })
}

try {
  server = spawn(process.execPath, ['server/index.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: dataDir,
      DIST_DIR: path.join(ROOT, 'dist')
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let serverLog = ''
  server.stdout.on('data', (chunk) => { serverLog += chunk.toString() })
  server.stderr.on('data', (chunk) => { serverLog += chunk.toString() })
  let healthy = false
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const response = await fetch(`${base}/api/health`)
      if (response.ok) { healthy = true; break }
    } catch {
      // not up yet
    }
    await sleep(120)
  }
  assert.ok(healthy, `server failed to start: ${serverLog}`)
  console.log(`[e2e] server on ${base} (data: ${dataDir})`)

  browser = await chromium.launch({
    headless: true,
    executablePath: findBrowser(),
    args: ['--enable-unsafe-swiftshader']
  })
  const context = await browser.newContext({ viewport: { width: 1480, height: 960 }, acceptDownloads: true })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base }).catch(() => {})
  const page = await context.newPage()
  await pageGuard(page, 'owner')

  // 1. Landing page
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="home-dropzone"]')
  assert.ok((await page.title()).includes('图说'))
  await page.screenshot({ path: path.join(ARTIFACTS, '01-home.png') })
  console.log('[e2e] landing ok')

  // 2. Upload a real DXF through the home file input
  const fixtureDxf = path.join(ROOT, 'demo', 'tea-bar-sample.dxf')
  await page.locator('[data-testid="home-file-input"]').setInputFiles(fixtureDxf)
  await page.waitForURL(/\/p\/p_[a-f0-9]+$/, { timeout: 90000 })
  await page.waitForSelector('[data-testid="board-overlay"]', { timeout: 120000 })
  await page.waitForTimeout(900)
  assert.equal(await page.locator('.board-item').count(), 0)
  assert.equal(await page.locator('.side-panel').evaluate((el) => el.classList.contains('is-open')), false)
  const library = JSON.parse(await page.evaluate(() => localStorage.getItem('tushuo.projects.v1') ?? '[]'))
  assert.equal(library.length, 1)
  const { id: projectId, editToken } = library[0]
  assert.match(projectId, /^p_[a-f0-9]{10}$/)
  console.log('[e2e] upload + first fit ok', projectId)
  await page.screenshot({ path: path.join(ARTIFACTS, '02-workspace.png') })

  // 3. Wheel zoom -> view auto-save
  await page.mouse.move(700, 500)
  await page.mouse.wheel(0, -420)
  const viewZoom = await waitForView(projectId, editToken)
  assert.ok(viewZoom.maxX > viewZoom.minX && viewZoom.maxY > viewZoom.minY)
  console.log('[e2e] wheel zoom + view save ok')

  // 4. Left-button drag pan -> view auto-save
  await page.mouse.move(700, 760)
  await page.mouse.down()
  await page.mouse.move(750, 790, { steps: 8 })
  await page.mouse.up()
  const viewPan = await waitForView(projectId, editToken, viewZoom)
  assert.notDeepEqual(viewPan, viewZoom)
  console.log('[e2e] pan + view save ok')

  // 5. Reset to extents via toolbar
  await page.locator('.view-tools button[aria-label="适应全图"]').click()
  const viewFit = await waitForView(projectId, editToken, viewPan)
  await page.waitForTimeout(500)
  console.log('[e2e] fit to extents ok')

  // 6. Note: placement, editing, size and colour controls
  await addNote(page, 762, 632, '入口：换暖木色门头', '暖木格栅 + 奶油色雨棚，不要亮面金属。门口两侧各放一盆绿植。')
  let state = await apiGet(projectId, editToken)
  assert.equal(state.items.length, 1)
  assert.equal(state.items[0].type, 'note')
  assert.equal(state.items[0].title, '入口：换暖木色门头')
  const noteId = state.items[0].id
  assert.equal(await page.locator(`[data-testid="board-item-${noteId}"] .anchor-badge`).innerText(), '1')
  await page.locator('#detail-width-input').focus()
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  await page.locator('.swatch[title="松绿"]').click()
  await waitSaved(page)
  state = await apiGet(projectId, editToken)
  assert.equal(state.items[0].color, 'sage')
  assert.ok(state.items[0].width < 232, 'note width should change from range input')
  console.log('[e2e] note + inspector controls ok')
  await backToList(page)

  // 7. Panning moves the anchored badge by the same screen delta
  const badgeBefore = await page.locator(`[data-testid="board-item-${noteId}"] .anchor-badge`).evaluate((el) => {
    const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  await page.mouse.move(680, 790)
  await page.mouse.down()
  await page.mouse.move(720, 820, { steps: 6 })
  await page.mouse.up()
  await page.waitForTimeout(500)
  const badgeAfter = await page.locator(`[data-testid="board-item-${noteId}"] .anchor-badge`).evaluate((el) => {
    const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  assert.ok(Math.abs((badgeAfter.x - badgeBefore.x) - 40) < 2.5, `badge dx ${badgeAfter.x - badgeBefore.x}`)
  assert.ok(Math.abs((badgeAfter.y - badgeBefore.y) - 30) < 2.5, `badge dy ${badgeAfter.y - badgeBefore.y}`)
  const afterTrackView = await apiGet(projectId, editToken)
  assert.ok(afterTrackView.drawings[0]?.view, 'pan should be saved to view')
  await page.locator('.view-tools button[aria-label="适应全图"]').click()
  await page.waitForTimeout(1700)
  await page.locator('.view-tools button[aria-label="适应全图"]').click()
  await page.waitForTimeout(500)
  await waitSaved(page)
  console.log('[e2e] anchored overlay tracks pan ok')

  // 8. Image + video + pin through the file pickers
  await addMedia(page, 'image', 1028, 428, path.join(ROOT, 'demo', 'counter-moodboard.png'), '吧台：水磨石台面', '米白底，棕绿颗粒粗一点；黄铜收边 20mm，台面高 1050mm。')
  await addMedia(page, 'video', 420, 370, path.join(ROOT, 'demo', 'entrance-light.mp4'), '座位区：傍晚灯光参考', '想要暖光、木色显暖的感觉，照这个动图找灯位。')
  await addPin(page, 256, 318, '卡座换浅木色')
  await waitSaved(page)
  state = await apiGet(projectId, editToken)
  assert.equal(state.items.length, 4)
  const imageItem = state.items.find((item) => item.type === 'image')
  const videoItem = state.items.find((item) => item.type === 'video')
  assert.ok(imageItem?.assetId)
  assert.ok(videoItem?.assetId)
  assert.ok(videoItem.poster?.startsWith('data:image/'), 'video poster should be captured')
  const imageRes = await fetch(`${base}/api/projects/${projectId}/assets/${imageItem.assetId}?k=${editToken}`)
  assert.equal(imageRes.status, 200)
  assert.match(imageRes.headers.get('content-type') ?? '', /^image\//)
  assert.ok((await imageRes.arrayBuffer()).byteLength > 1000)
  const rangeRes = await fetch(`${base}/api/projects/${projectId}/assets/${videoItem.assetId}?k=${editToken}`, { headers: { Range: 'bytes=0-99' } })
  assert.equal(rangeRes.status, 206)
  assert.equal((await rangeRes.arrayBuffer()).byteLength, 100)
  console.log('[e2e] image, video (poster), pin and asset serving ok')
  await page.locator('[data-testid="panel-toggle"]').click() // close the panel for screenshots
  await page.waitForTimeout(350)
  await page.screenshot({ path: path.join(ARTIFACTS, '03-annotated.png') })

  // 9. Reload: items and fitted view persist
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="board-overlay"]', { timeout: 120000 })
  await page.waitForTimeout(950)
  assert.equal(await page.locator('.board-item').count(), 4)
  assert.equal(await page.locator('.board-item-note').count(), 1)
  const stateAfterReload = await apiGet(projectId, editToken)
  assert.ok(stateAfterReload.drawings[0]?.view, 'saved view should persist across reload')
  assert.equal(stateAfterReload.items.length, 4)
  console.log('[e2e] reload persistence ok')
  await page.screenshot({ path: path.join(ARTIFACTS, '04-reloaded.png') })

  // 10. Box-select print, white paper + coloured lines, annotations toggle, PNG/PDF/print
  await page.locator('[data-testid="print-button"]').click()
  await page.waitForSelector('[data-testid="print-selection-layer"]')
  await page.waitForTimeout(400)
  await page.screenshot({ path: path.join(ARTIFACTS, '05-print-selecting.png') })
  await page.mouse.move(250, 300)
  await page.mouse.down()
  await page.mouse.move(1120, 880, { steps: 14 })
  await page.mouse.up()
  await page.waitForSelector('.print-modal', { timeout: 20000 })
  await page.waitForSelector('[data-testid="print-preview-img"]', { timeout: 120000 })
  await page.waitForTimeout(450)
  const annotatedStats = await pixelStats(page, '[data-testid="print-preview-img"]')
  assert.ok(annotatedStats.width >= 2000 && annotatedStats.height >= 1000)
  assert.ok(annotatedStats.whitePct > 50, `print should be white paper, got ${annotatedStats.whitePct}%`)
  assert.ok(annotatedStats.colored > 4000, 'print should keep coloured layer lines')
  await page.screenshot({ path: path.join(ARTIFACTS, '06-print-preview.png') })
  await page.locator('[data-testid="print-include-label"]').click()
  await page.waitForFunction(
    (oldSrc) => {
      const img = document.querySelector('[data-testid="print-preview-img"]')
      return img && img.src !== oldSrc && !document.querySelector('.print-paper.is-updating')
    },
    annotatedStats.src,
    { timeout: 40000 }
  )
  const cadOnlyStats = await pixelStats(page, '[data-testid="print-preview-img"]')
  assert.notEqual(cadOnlyStats.src, annotatedStats.src)
  assert.ok(cadOnlyStats.whitePct > annotatedStats.whitePct, 'turning annotations off should expose more white paper')
  await page.screenshot({ path: path.join(ARTIFACTS, '07-print-cadonly.png') })
  await page.locator('[data-testid="print-include-label"]').click()
  await page.waitForFunction(
    (oldSrc) => {
      const img = document.querySelector('[data-testid="print-preview-img"]')
      return img && img.src !== oldSrc && !document.querySelector('.print-paper.is-updating')
    },
    cadOnlyStats.src,
    { timeout: 40000 }
  )

  const pngDownloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: /保存 PNG/ }).click()
  const pngDownload = await pngDownloadPromise
  const pngPath = path.join(ARTIFACTS, 'print-preview.png')
  await pngDownload.saveAs(pngPath)
  assert.ok(statSync(pngPath).size > 100_000, 'PNG download too small')
  const pdfDownloadPromise = page.waitForEvent('download', { timeout: 30000 })
  await page.getByRole('button', { name: /下载 PDF/ }).click()
  const pdfDownload = await pdfDownloadPromise
  const pdfPath = path.join(ARTIFACTS, 'print-preview.pdf')
  await pdfDownload.saveAs(pdfPath)
  const pdfBytes = readFileSync(pdfPath)
  assert.equal(pdfBytes.subarray(0, 5).toString('latin1'), '%PDF-')
  assert.ok(pdfBytes.length > 10_000)
  await page.getByRole('button', { name: /打印…/ }).click()
  await page.waitForTimeout(800)
  assert.ok((await page.locator('iframe').count()) >= 1, 'print iframe should be created')
  await page.locator('.print-modal .modal-close').click()
  await page.waitForTimeout(250)
  console.log('[e2e] print preview, annotations toggle, PNG/PDF and print ok', {
    size: `${annotatedStats.width}x${annotatedStats.height}`,
    whitePct: annotatedStats.whitePct,
    cadOnlyWhitePct: cadOnlyStats.whitePct
  })

  // 11. Rename project, share modal and clipboard copy
  await page.locator('[data-testid="project-title-input"]').fill('邻里茶铺 · 一层平面改造沟通')
  await page.locator('[data-testid="project-title-input"]').press('Tab')
  await waitSaved(page)
  state = await apiGet(projectId, editToken)
  assert.equal(state.title, '邻里茶铺 · 一层平面改造沟通')
  await page.locator('[data-testid="share-button"]').click()
  await page.waitForSelector('.share-modal')
  await page.locator('[data-testid="share-label"]').fill('E2E 公开只读分享')
  await page.locator('[data-testid="share-create-submit"]').click()
  await page.waitForSelector('[data-testid="share-row"]', { timeout: 10000 })
  const shareLink = await page.locator('.share-row .share-link-input input').first().inputValue()
  assert.match(shareLink, /\/s\/sh_[A-Za-z0-9_-]+$/)
  await page.screenshot({ path: path.join(ARTIFACTS, '08-share-modal.png') })
  await page.locator('[data-testid="share-copy"]').first().click()
  await page.waitForTimeout(300)
  const clipboard = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '')
  if (clipboard) assert.equal(clipboard, shareLink)
  await page.locator('.share-modal .modal-close').click()
  console.log('[e2e] title rename + share link copy ok')

  // 12. Read-only desktop page
  const shareContext = await browser.newContext({ viewport: { width: 1480, height: 960 } })
  const sharePage = await shareContext.newPage()
  await pageGuard(sharePage, 'share-desktop')
  await sharePage.goto(shareLink, { waitUntil: 'domcontentloaded' })
  await sharePage.waitForSelector('[data-testid="board-overlay"]', { timeout: 120000 })
  await sharePage.waitForTimeout(900)
  assert.equal(await sharePage.locator('[data-testid="add-image"]').count(), 0)
  assert.equal(await sharePage.locator('[data-testid="share-button"]').count(), 0)
  assert.equal(await sharePage.locator('[data-testid="project-title-input"]').count(), 0)
  assert.equal(await sharePage.locator('.readonly-badge').count(), 1)
  assert.equal(await sharePage.locator('.board-item').count(), 4)
  await sharePage.screenshot({ path: path.join(ARTIFACTS, '09-share-desktop.png') })
  const beforeDrag = await apiGet(projectId, editToken)
  const dragZone = await sharePage.locator('.board-item-note .item-drag-zone').first().boundingBox()
  assert.ok(dragZone)
  await sharePage.mouse.move(dragZone.x + 20, dragZone.y + 12)
  await sharePage.mouse.down()
  await sharePage.mouse.move(dragZone.x + 100, dragZone.y + 72, { steps: 6 })
  await sharePage.mouse.up()
  await sharePage.waitForTimeout(800)
  const afterDrag = await apiGet(projectId, editToken)
  assert.equal(afterDrag.items[0].x, beforeDrag.items[0].x, 'viewer must not be able to move pins')
  assert.equal(afterDrag.items[0].y, beforeDrag.items[0].y)
  // A tap selects the note and opens read-only details
  await sharePage.waitForSelector('[data-testid="detail-title-input"]')
  assert.notEqual(await sharePage.locator('[data-testid="detail-title-input"]').getAttribute('readonly'), null)
  assert.equal(await sharePage.locator('.back-button').count(), 1)
  await sharePage.locator('.back-button').click()
  await sharePage.locator('[data-testid="panel-toggle"]').click()
  await sharePage.waitForTimeout(300)
  // read-only printing is allowed; Esc cancels selection
  await sharePage.locator('[data-testid="print-button"]').click()
  await sharePage.waitForSelector('[data-testid="print-selection-layer"]')
  await sharePage.keyboard.press('Escape')
  await sharePage.waitForTimeout(250)
  assert.equal(await sharePage.locator('[data-testid="print-selection-layer"]').count(), 0)
  await shareContext.close()
  console.log('[e2e] read-only desktop ok')

  // 13. Phone-width read-only view
  const mobileContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1
  })
  const mobilePage = await mobileContext.newPage()
  await pageGuard(mobilePage, 'share-mobile')
  await mobilePage.goto(shareLink, { waitUntil: 'domcontentloaded' })
  await mobilePage.waitForSelector('[data-testid="board-overlay"]', { timeout: 120000 })
  await mobilePage.waitForTimeout(850)
  const widths = await mobilePage.evaluate(() => ({
    inner: window.innerWidth,
    doc: document.documentElement.scrollWidth,
    body: document.body.scrollWidth
  }))
  assert.ok(widths.doc <= widths.inner && widths.body <= widths.inner, 'no horizontal overflow on phone')
  assert.equal(await mobilePage.locator('.side-panel').evaluate((el) => el.classList.contains('is-open')), false)
  assert.equal(await mobilePage.locator('.board-item .anchor-badge').count(), 4)
  assert.equal(await mobilePage.locator('.board-item .item-card').first().isVisible(), false)
  assert.equal(await mobilePage.locator('.mobile-hint').isVisible(), true)
  await mobilePage.screenshot({ path: path.join(ARTIFACTS, '10-share-mobile.png') })
  await mobilePage.locator('[data-testid="panel-toggle"]').click()
  // Wait for the slide-in transition to settle instead of guessing a delay (it
  // can lag on busy machines while the CAD canvas is still drawing).
  await mobilePage.waitForFunction(() => {
    const panel = document.querySelector('.side-panel')
    if (!panel || !panel.classList.contains('is-open')) return false
    const rect = panel.getBoundingClientRect()
    return rect.width > 200 && rect.left >= 0 && rect.right <= window.innerWidth
  }, null, { timeout: 5000 })
  await mobilePage.waitForTimeout(120)
  const panelBox = await mobilePage.locator('.side-panel').boundingBox()
  assert.ok(panelBox && panelBox.x >= 0 && panelBox.x + panelBox.width <= 390, `mobile panel should sit inside 390px viewport, got ${JSON.stringify(panelBox)}`)
  await mobilePage.screenshot({ path: path.join(ARTIFACTS, '11-share-mobile-panel.png') })
  await mobilePage.locator('.list-main').first().click()
  await mobilePage.waitForSelector('[data-testid="detail-title-input"]')
  await mobilePage.waitForTimeout(250)
  await mobilePage.screenshot({ path: path.join(ARTIFACTS, '12-share-mobile-detail.png') })
  await mobileContext.close()
  console.log('[e2e] phone read-only layout ok')

  // 14. Filled region markup: mouse rectangle + lasso, palette, opacity and persistence
  await ensurePanelOpen(page)
  if (await page.locator('.back-button').count()) {
    await page.locator('.back-button').click()
    await page.waitForTimeout(200)
  }
  const beforeRegion = await apiGet(projectId, editToken)
  await page.locator('[data-testid="add-region"]').click()
  await page.waitForSelector('[data-testid="region-draw-layer"]')
  await page.screenshot({ path: path.join(ARTIFACTS, '13-region-toolbar.png') })
  await page.locator('[data-testid="region-shape-rect"]').click()
  await page.locator('[data-testid="region-color-sage"]').click()
  await page.mouse.move(500, 260)
  await page.mouse.down()
  await page.mouse.move(760, 440, { steps: 10 })
  await page.mouse.up()
  await page.waitForSelector('[data-testid="region-draw-layer"]', { state: 'detached', timeout: 10000 })
  await page.waitForSelector('[data-testid="detail-opacity-input"]', { timeout: 10000 })
  await waitSaved(page)
  let regionState = await apiGet(projectId, editToken)
  assert.equal(regionState.items.length, beforeRegion.items.length + 1)
  const rectRegion = regionState.items.at(-1)
  assert.equal(rectRegion.type, 'region')
  assert.equal(rectRegion.color, 'sage')
  assert.equal(rectRegion.points.length, 4)
  assert.equal(await page.locator('.region-shape').count(), 1)
  const rectBox = await page.locator('.region-shape').first().boundingBox()
  assert.ok(rectBox && rectBox.width > 100 && rectBox.height > 100, 'region should fill the drawn rectangle')
  await page.locator('[data-testid="detail-opacity-input"]').evaluate((el) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    set.call(el, '55')
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await waitSaved(page)
  regionState = await apiGet(projectId, editToken)
  assert.equal(regionState.items.at(-1).opacity, 0.55)
  await page.screenshot({ path: path.join(ARTIFACTS, '14-region-rect.png') })
  await backToList(page)
  await page.locator('[data-testid="add-region"]').click()
  await page.waitForSelector('[data-testid="region-draw-layer"]')
  await page.locator('[data-testid="region-color-ochre"]').click()
  const lassoPoints = [[400, 500], [480, 470], [570, 490], [610, 540], [570, 590], [480, 600], [410, 560], [400, 520]]
  await page.mouse.move(lassoPoints[0][0], lassoPoints[0][1])
  await page.mouse.down()
  for (const [x, y] of lassoPoints.slice(1)) await page.mouse.move(x, y, { steps: 5 })
  await page.mouse.up()
  await page.waitForSelector('[data-testid="region-draw-layer"]', { state: 'detached', timeout: 10000 })
  await page.waitForSelector('[data-testid="detail-opacity-input"]', { timeout: 10000 })
  await waitSaved(page)
  regionState = await apiGet(projectId, editToken)
  const lassoRegion = regionState.items.at(-1)
  assert.equal(lassoRegion.type, 'region')
  assert.equal(lassoRegion.color, 'ochre')
  assert.ok(lassoRegion.points.length >= 8, `lasso should store its outline, got ${lassoRegion.points.length}`)
  assert.equal(await page.locator('.region-shape').count(), 2)
  assert.equal(await page.locator('.board-item-region .anchor-badge').count(), 2)
  await page.screenshot({ path: path.join(ARTIFACTS, '15-region-lasso.png') })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="board-overlay"]', { timeout: 120000 })
  await page.waitForTimeout(900)
  assert.equal(await page.locator('.region-shape').count(), 2, 'regions should survive reload')
  console.log('[e2e] region markup: rectangle, lasso, opacity and reload ok')

  assert.deepEqual(consoleErrors, [], `browser errors:\n${consoleErrors.join('\n')}`)
  console.log('\n[e2e] PASS: all core flows verified. Artifacts: tests/artifacts')
} catch (error) {
  console.error('\n[e2e] FAILED:', error)
  if (browser) {
    try {
      const pages = browser.contexts().flatMap((ctx) => ctx.pages())
      for (let i = 0; i < pages.length; i++) {
        await pages[i].screenshot({ path: path.join(ARTIFACTS, `failure-${i}.png`) }).catch(() => {})
      }
    } catch { /* ignore */ }
  }
  process.exitCode = 1
} finally {
  await browser?.close().catch(() => {})
  server?.kill('SIGTERM')
  await sleep(250)
  if (!process.env.KEEP_E2E_DATA) {
    try { rmSync(dataDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}
