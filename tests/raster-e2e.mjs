/**
 * 浏览器 E2E：PDF / 图片底图 + 新建空白画板。
 *
 * 独立随机端口 + 临时 DATA_DIR，不污染本机 data/。
 * 覆盖：
 *  1. 首页「新建空白画板」→ 空画板 → 添加第一张图片 → 缩放/平移/保存视图 →
 *     便签 → 框选打印（含图片底图）→ 刷新持久化；
 *  2. 已有项目添加 2 页 PDF → 每页一张 Drawing（共享 asset）→ 切换页 →
 *     各页批注 / 视图隔离 → PDF 打印；
 *  3. 公开只读分享页打开图片与 PDF 页；
 *  4. 首页直接上传单页 PDF 新建项目；
 *  5. 损坏的 PDF / 图片在上传前报错，且不创建项目；
 *  6. DXF 旧路径冒烟（不出现 raster host）；
 *  7. 390×844 手机首页 + 空画板 + 图片底图无横向溢出。
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ARTIFACTS = path.join(ROOT, 'tests', 'artifacts')
mkdirSync(ARTIFACTS, { recursive: true })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const files = {
  image: path.join(ROOT, 'demo', 'counter-moodboard.png'),
  pdf1: path.join(ROOT, 'tests', 'fixtures', 'plan-1page.pdf'),
  pdf2: path.join(ROOT, 'tests', 'fixtures', 'plan-2pages.pdf'),
  dxf: path.join(ROOT, 'demo', 'tea-bar-sample.dxf')
}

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
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'tushuo-raster-e2e-'))
let server = null
let browser = null
const consoleErrors = []

async function getProject(id, key) {
  const response = await fetch(`${base}/api/projects/${id}?k=${encodeURIComponent(key)}`)
  assert.equal(response.status, 200, `GET project expected 200, got ${response.status}`)
  return (await response.json()).project
}

async function waitFor(check, { timeout = 30000, interval = 200, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const value = await check()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await sleep(interval)
  }
  throw new Error(`等待超时：${label}${lastError ? `（${lastError.message}）` : ''}`)
}

async function waitForView(id, key, differsFrom = null, timeout = 10000) {
  return await waitFor(async () => {
    const project = await getProject(id, key)
    const view = project.drawings?.[0]?.view
    if (!view) return null
    if (differsFrom && JSON.stringify(view) === JSON.stringify(differsFrom)) return null
    return view
  }, { timeout, label: '视图自动保存' })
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
    await page.waitForTimeout(320)
  }
}

async function backToList(page) {
  if (await page.locator('.side-panel .back-button').count()) {
    await page.locator('.side-panel .back-button').click()
    await page.waitForTimeout(180)
  }
}

function pageGuard(page, label) {
  page.on('pageerror', (error) => consoleErrors.push(`${label} pageerror: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(`${label} console: ${message.text().slice(0, 400)}`)
  })
}

async function previewStats(page) {
  return await page.evaluate(() => {
    const img = document.querySelector('[data-testid="print-preview-img"]')
    if (!img) throw new Error('print preview missing')
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0)
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    let white = 0
    let colored = 0
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2]
      if (r > 238 && g > 238 && b > 238) white++
      if (Math.max(r, g, b) - Math.min(r, g, b) > 35) colored++
    }
    const total = data.length / 4
    return {
      width: canvas.width,
      height: canvas.height,
      whitePct: Math.round((white / total) * 1000) / 10,
      coloredPct: Math.round((colored / total) * 1000) / 10
    }
  })
}

async function addNoteAt(page, x, y, title) {
  await ensurePanelOpen(page)
  await page.locator('[data-testid="add-note"]').click()
  await page.waitForSelector('[data-testid="placement-shield"]')
  await page.mouse.click(x, y)
  await page.waitForSelector('[data-testid="detail-title-input"]')
  await page.fill('[data-testid="detail-title-input"]', title)
  await page.waitForTimeout(120)
}

function localProjects(page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('tushuo.projects.v1') ?? '[]'))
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
  console.log(`[raster-e2e] server on ${base} (data: ${dataDir})`)

  browser = await chromium.launch({
    headless: true,
    executablePath: findBrowser(),
    args: ['--enable-unsafe-swiftshader']
  })
  const context = await browser.newContext({ viewport: { width: 1480, height: 960 }, acceptDownloads: true })
  const page = await context.newPage()
  pageGuard(page, 'owner')

  /* ------------------------- 1. 空白画板 → 图片 ------------------------- */
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="home-dropzone"]')
  assert.equal(await page.locator('[data-testid="home-empty-board-button"]').count(), 1, '首页应有「新建空白画板」入口')
  assert.match(await page.locator('[data-testid="home-dropzone"]').innerText(), /PDF/)
  await page.screenshot({ path: path.join(ARTIFACTS, 'raster-01-home.png') })

  await page.locator('[data-testid="home-empty-board-button"]').click()
  await page.waitForURL(/\/p\/p_[a-f0-9]+$/, { timeout: 30000 })
  await page.waitForSelector('[data-testid="empty-drawing"]', { timeout: 30000 })
  const projectUrl = page.url()
  let library = await localProjects(page)
  assert.equal(library.length, 1, '新建空白画板后应在本地项目记录里')
  const { id, editToken } = library[0]
  assert.equal(library[0].title, '未命名画板')
  assert.equal(await page.locator('[data-testid="project-title-input"]').inputValue(), '未命名画板')
  let project = await getProject(id, editToken)
  assert.deepEqual(project.drawings, [], '空白画板创建时没有图纸')
  assert.equal(await page.locator('[data-testid="print-button"]').isDisabled(), true, '空画板时打印按钮应禁用')
  assert.equal(await page.locator('.view-tools').count(), 0, '空画板不显示缩放工具')
  assert.equal(await page.locator('[data-testid="board-overlay"]').count(), 0)
  assert.equal(await page.locator('[data-testid="add-note"]').isDisabled(), true, '空画板时批注按钮应禁用')
  console.log('[raster-e2e] empty board ok', projectUrl)
  await page.screenshot({ path: path.join(ARTIFACTS, 'raster-02-empty-board.png') })

  // 空态「添加第一张图纸」→ 选图片
  const [imageChooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.locator('[data-testid="empty-drawing"] button').click()
  ])
  await imageChooser.setFiles(files.image)
  await page.waitForSelector('.raster-host canvas[data-drawing-ext="png"]', { timeout: 60000 })
  await page.waitForSelector('[data-testid="board-overlay"]', { timeout: 30000 })
  await page.waitForTimeout(700)
  project = await getProject(id, editToken)
  assert.equal(project.drawings.length, 1)
  assert.equal(project.drawings[0].ext, 'png')
  assert.equal(project.assets.find((asset) => asset.id === project.drawings[0].assetId).mime, 'image/png')
  const extents = await page.evaluate(() => {
    const box = window.__tuShuoRaster.getDrawingExtents()
    return { minX: box.min.x, minY: box.min.y, maxX: box.max.x, maxY: box.max.y }
  })
  assert.deepEqual(extents, { minX: 0, minY: 0, maxX: 1280, maxY: 800 }, '图片世界尺寸应为自然像素')

  // 初始适应：图片完整落在视野内（四周留一点空）
  const fitBox = await page.evaluate(() => {
    const v = window.__tuShuoRaster
    return { tl: v.screenToWorld({ x: 0, y: 0 }), br: v.screenToWorld({ x: v.width, y: v.height }) }
  })
  assert.ok(fitBox.tl.x < 0 && fitBox.br.x > 1280, '初始视图应完整包含图片宽度')
  assert.ok(fitBox.tl.y > 800 && fitBox.br.y < 0, '初始视图应完整包含图片高度')
  console.log('[raster-e2e] image drawing loaded + auto fit ok')
  await page.screenshot({ path: path.join(ARTIFACTS, 'raster-03-image-fit.png') })

  // 滚轮缩放 → 视图保存
  await page.mouse.move(740, 480)
  await page.mouse.wheel(0, -600)
  const viewZoom = await waitForView(id, editToken)
  assert.ok(viewZoom.maxX > viewZoom.minX && viewZoom.maxY > viewZoom.minY)
  console.log('[raster-e2e] image wheel zoom + view save ok')

  // 适应全图 → 视图变化；左键拖动平移 → 视图再变化
  await page.locator('.view-tools button[aria-label="适应全图"]').click()
  const viewFit = await waitForView(id, editToken, viewZoom)
  await page.mouse.move(700, 700)
  await page.mouse.down()
  await page.mouse.move(760, 740, { steps: 8 })
  await page.mouse.up()
  const viewPan = await waitForView(id, editToken, viewFit)
  assert.notDeepEqual(viewPan, viewFit)
  await page.locator('.view-tools button[aria-label="适应全图"]').click()
  await page.waitForTimeout(500)
  console.log('[raster-e2e] image fit + pan + view save ok')

  // 便签：以世界坐标保存
  await addNoteAt(page, 820, 480, '这里换成暖木色')
  await waitFor(async () => {
    const state = await getProject(id, editToken)
    return state.items.length === 1 && state.items[0].title === '这里换成暖木色'
  }, { label: '便签保存' })
  project = await getProject(id, editToken)
  const note = project.items[0]
  assert.equal(note.type, 'note')
  assert.ok(note.x >= 0 && note.x <= 1280 && note.y >= 0 && note.y <= 800, `便签应落在图片世界坐标内：${note.x},${note.y}`)
  assert.equal(note.drawingId, project.drawings[0].id)
  await backToList(page)
  console.log('[raster-e2e] note on image ok')
  await page.screenshot({ path: path.join(ARTIFACTS, 'raster-04-image-note.png') })

  // 框选打印：底图要进 captureWorldBox，且 2400 长边
  await page.locator('[data-testid="print-button"]').click()
  await page.waitForSelector('[data-testid="print-selection-layer"]')
  await page.mouse.move(560, 320)
  await page.mouse.down()
  await page.mouse.move(940, 640, { steps: 8 })
  await page.mouse.up()
  await page.waitForSelector('[data-testid="print-preview-img"]', { timeout: 30000 })
  await page.waitForTimeout(400)
  const imageStats = await previewStats(page)
  assert.equal(imageStats.width, 2400, '打印预览应按 2400px 长边生成')
  assert.ok(imageStats.whitePct < 80, `预览应包含图片底图（whitePct=${imageStats.whitePct}）`)
  console.log('[raster-e2e] image print capture ok', imageStats)
  await page.screenshot({ path: path.join(ARTIFACTS, 'raster-05-image-print.png') })
  await page.locator('.print-modal .modal-close').click()
  await page.waitForTimeout(250)

  // 刷新：图片、批注、视图都恢复
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.raster-host canvas[data-drawing-ext="png"]', { timeout: 60000 })
  await page.waitForSelector('[data-testid="board-overlay"]', { timeout: 30000 })
  await page.waitForTimeout(700)
  assert.equal(await page.locator('.board-item').count(), 1, '刷新后便签仍在')
  project = await getProject(id, editToken)
  assert.equal(project.drawings[0].view?.maxX > project.drawings[0].view?.minX, true, '刷新后上次视图仍在')
  console.log('[raster-e2e] image reload persistence ok')

  /* -------------------- 2. 添加 2 页 PDF → 切页 → 打印 -------------------- */
  await page.locator('[data-testid="drawings-button"]').click()
  await page.waitForSelector('.drawings-modal')
  const [pdfChooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.locator('[data-testid="add-drawing-button"]').click()
  ])
  await pdfChooser.setFiles(files.pdf2)
  project = await waitFor(async () => {
    const state = await getProject(id, editToken)
    return state.drawings.length === 3 ? state : null
  }, { timeout: 30000, label: '2 页 PDF 拆分' })
  await page.waitForSelector('.raster-host canvas[data-drawing-ext="pdf"][data-drawing-page="1"]', { timeout: 60000 })
  await page.waitForTimeout(700)
  const pageDrawings = project.drawings.filter((drawing) => drawing.ext === 'pdf')
  assert.equal(pageDrawings.length, 2)
  assert.deepEqual(pageDrawings.map((drawing) => drawing.page), [1, 2])
  assert.equal(pageDrawings[0].assetId, pageDrawings[1].assetId, '多页 PDF 共用一份 asset')
  assert.match(pageDrawings[0].name, /第 1\/2 页/)
  assert.match(pageDrawings[1].name, /第 2\/2 页/)
  assert.equal(project.assets.filter((asset) => asset.id === pageDrawings[0].assetId).length, 1)
  console.log('[raster-e2e] 2-page PDF split ok')
  await page.screenshot({ path: path.join(ARTIFACTS, 'raster-06-pdf-page1.png') })

  // 图纸弹窗 → 切到第 2 页
  await page.locator('[data-testid="drawings-button"]').click()
  await page.waitForSelector('.drawings-modal')
  await page.locator('[data-testid="drawing-row"]').filter({ hasText: '第 2/2 页' }).locator('.drawing-row-main').click()
  await page.waitForSelector('.raster-host canvas[data-drawing-ext="pdf"][data-drawing-page="2"]', { timeout: 60000 })
  await page.waitForTimeout(600)
  assert.match(await page.locator('.sheet-item.is-active').innerText(), /第 2\/2 页/)
  await page.screenshot({ path: path.join(ARTIFACTS, 'raster-07-pdf-page2.png') })

  // 第 2 页没有批注；切回第 1 页 → 加便签 → 切到第 2 页看不到它
  await page.locator('.sheet-item').filter({ hasText: '第 2/2 页' }).click()
  await page.waitForTimeout(500)
  assert.equal(await page.locator('.board-item').count(), 0, '第 2 页不应出现图片画板上的批注')
  await page.locator('.sheet-item').filter({ hasText: '第 1/2 页' }).click()
  await page.waitForSelector('.raster-host canvas[data-drawing-page="1"]', { timeout: 60000 })
  await page.waitForTimeout(500)
  await addNoteAt(page, 820, 480, 'PDF 第 1 页：这里加柜子')
  project = await waitFor(async () => {
    const state = await getProject(id, editToken)
    return state.items.some((item) => item.title === 'PDF 第 1 页：这里加柜子') ? state : null
  }, { label: 'PDF 页批注保存' })
  const page1Id = pageDrawings[0].id
  const page2Id = pageDrawings[1].id
  assert.equal(project.items.filter((item) => item.drawingId === page1Id).length, 1)
  assert.equal(project.items.filter((item) => item.drawingId === page2Id).length, 0)
  await backToList(page)
  await page.locator('.sheet-item').filter({ hasText: '第 2/2 页' }).click()
  await page.waitForSelector('.raster-host canvas[data-drawing-page="2"]', { timeout: 60000 })
  await page.waitForTimeout(500)
  assert.equal(await page.locator('.board-item').count(), 0, '每页批注应互相隔离')
  await page.locator('.sheet-item').filter({ hasText: '第 1/2 页' }).click()
  await page.waitForSelector('.raster-host canvas[data-drawing-page="1"]', { timeout: 60000 })
  await page.waitForTimeout(500)
  assert.equal(await page.locator('.board-item').count(), 1, '切回第 1 页批注仍在')
  console.log('[raster-e2e] per-page annotations isolated ok')

  // PDF 打印：白底 + 网格/文字
  await page.locator('[data-testid="print-button"]').click()
  await page.waitForSelector('[data-testid="print-selection-layer"]')
  await page.mouse.move(470, 270)
  await page.mouse.down()
  await page.mouse.move(1000, 700, { steps: 8 })
  await page.mouse.up()
  await page.waitForSelector('[data-testid="print-preview-img"]', { timeout: 30000 })
  await page.waitForTimeout(400)
  const pdfStats = await previewStats(page)
  assert.equal(pdfStats.width, 2400)
  assert.ok(pdfStats.whitePct > 55, `PDF 打印应保持白底（whitePct=${pdfStats.whitePct}）`)
  assert.ok(pdfStats.coloredPct > 0.5, `PDF 打印应包含网格 / 彩色线条（coloredPct=${pdfStats.coloredPct}）`)
  console.log('[raster-e2e] PDF print capture ok', pdfStats)
  await page.screenshot({ path: path.join(ARTIFACTS, 'raster-08-pdf-print.png') })
  await page.locator('.print-modal .modal-close').click()
  await page.waitForTimeout(200)

  /* ------------------------- 3. 公开只读分享 ------------------------- */
  const shareRes = await fetch(`${base}/api/projects/${id}/shares?k=${encodeURIComponent(editToken)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label: 'raster-e2e' })
  })
  assert.equal(shareRes.status, 201)
  const shareToken = (await shareRes.json()).share.token
  const publicContext = await browser.newContext({ viewport: { width: 1280, height: 900 } })
  const publicPage = await publicContext.newPage()
  pageGuard(publicPage, 'share')
  await publicPage.goto(`${base}/s/${shareToken}`, { waitUntil: 'domcontentloaded' })
  await publicPage.waitForSelector('.raster-host canvas[data-drawing-ext="png"]', { timeout: 60000 })
  await publicPage.waitForSelector('[data-testid="board-overlay"]', { timeout: 30000 })
  await publicPage.waitForTimeout(600)
  assert.equal(await publicPage.locator('[data-testid="print-button"]').isDisabled(), false, '公开只读也能打印')
  assert.equal(await publicPage.locator('[data-testid="add-note"]').count(), 0, '只读分享页不显示添加批注按钮')
  await publicPage.locator('.sheet-item').filter({ hasText: '第 2/2 页' }).click()
  await publicPage.waitForSelector('.raster-host canvas[data-drawing-ext="pdf"][data-drawing-page="2"]', { timeout: 60000 })
  await publicPage.waitForTimeout(500)
  await publicPage.screenshot({ path: path.join(ARTIFACTS, 'raster-09-share-pdf.png') })
  await publicContext.close()
  console.log('[raster-e2e] public share image + PDF page ok')

  /* ------------------- 4. 首页上传单页 PDF 新建项目 ------------------- */
  const singlePdfPage = await context.newPage()
  pageGuard(singlePdfPage, 'single-pdf')
  await singlePdfPage.goto(base + '/', { waitUntil: 'domcontentloaded' })
  await singlePdfPage.waitForSelector('[data-testid="home-dropzone"]')
  await singlePdfPage.locator('[data-testid="home-file-input"]').setInputFiles(files.pdf1)
  await singlePdfPage.waitForURL(/\/p\/p_[a-f0-9]+$/, { timeout: 60000 })
  await singlePdfPage.waitForSelector('.raster-host canvas[data-drawing-ext="pdf"][data-drawing-page="1"]', { timeout: 60000 })
  await singlePdfPage.waitForTimeout(700)
  const singleLib = await localProjects(singlePdfPage)
  assert.match(singleLib[0].title, /plan-1page/)
  const singleProject = await getProject(singleLib[0].id, singleLib[0].editToken)
  assert.equal(singleProject.drawings.length, 1)
  assert.equal(singleProject.drawings[0].ext, 'pdf')
  assert.equal(singleProject.drawings[0].page, undefined, '单页 PDF 不写 page 字段')
  await singlePdfPage.mouse.move(700, 470)
  await singlePdfPage.mouse.wheel(0, -450)
  await waitForView(singleLib[0].id, singleLib[0].editToken)
  await singlePdfPage.screenshot({ path: path.join(ARTIFACTS, 'raster-10-pdf-single.png') })
  await singlePdfPage.close()
  console.log('[raster-e2e] single-page PDF from home ok')

  /* ------------- 5. 损坏 PDF / 图片：上传前报错且不建项目 ------------- */
  const badDir = mkdtempSync(path.join(os.tmpdir(), 'tushuo-bad-'))
  const badPdf = path.join(badDir, 'broken.pdf')
  const badPng = path.join(badDir, 'broken.png')
  writeFileSync(badPdf, Buffer.from('%PDF-1.4\nthis file is truncated and has no pages\n%%EOF\n', 'latin1'))
  writeFileSync(badPng, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('not a real png body'.repeat(30))]))
  const badPage = await context.newPage()
  pageGuard(badPage, 'bad-upload')
  await badPage.goto(base + '/', { waitUntil: 'domcontentloaded' })
  await badPage.waitForSelector('[data-testid="home-dropzone"]')
  const badBefore = (await localProjects(badPage)).length
  await badPage.locator('[data-testid="home-file-input"]').setInputFiles(badPdf)
  await badPage.waitForSelector('.home-error', { timeout: 30000 })
  const badPdfMessage = await badPage.locator('.home-error').innerText()
  assert.match(badPdfMessage, /PDF/)
  assert.equal((await localProjects(badPage)).length, badBefore, '损坏 PDF 不应创建项目')
  assert.equal(await badPage.locator('[data-testid="home-dropzone"]').count(), 1, '失败后仍停留在首页')
  await badPage.screenshot({ path: path.join(ARTIFACTS, 'raster-11-invalid-pdf.png') })
  await badPage.locator('[data-testid="home-file-input"]').setInputFiles(badPng)
  await badPage.waitForFunction(
    () => /图片无法解码/.test(document.querySelector('.home-error')?.textContent ?? ''),
    null,
    { timeout: 30000 }
  )
  assert.equal((await localProjects(badPage)).length, badBefore, '损坏图片不应创建项目')
  await badPage.close()
  console.log('[raster-e2e] invalid PDF/image rejected without creating a project')

  /* ------------------------- 6. DXF 旧路径冒烟 ------------------------- */
  const dxfPage = await context.newPage()
  pageGuard(dxfPage, 'dxf-smoke')
  await dxfPage.goto(base + '/', { waitUntil: 'domcontentloaded' })
  await dxfPage.waitForSelector('[data-testid="home-dropzone"]')
  await dxfPage.locator('[data-testid="home-file-input"]').setInputFiles(files.dxf)
  await dxfPage.waitForURL(/\/p\/p_[a-f0-9]+$/, { timeout: 90000 })
  await dxfPage.waitForSelector('[data-testid="board-overlay"]', { timeout: 120000 })
  await dxfPage.waitForTimeout(900)
  assert.equal(await dxfPage.locator('.raster-host').count(), 0, 'DXF 不应走栅格查看器')
  assert.ok(await dxfPage.locator('[data-testid="cad-canvas"] canvas').count() > 0, 'DXF 仍由 MLightCAD 画布渲染')
  const dxfLib = await localProjects(dxfPage)
  await dxfPage.mouse.move(700, 500)
  await dxfPage.mouse.wheel(0, -300)
  await waitForView(dxfLib[0].id, dxfLib[0].editToken)
  await dxfPage.screenshot({ path: path.join(ARTIFACTS, 'raster-12-dxf-smoke.png') })
  await dxfPage.close()
  console.log('[raster-e2e] DXF smoke ok')

  /* ---------------------- 7. 390px 手机不横向溢出 ---------------------- */
  const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 2, hasTouch: true })
  const mobile = await mobileContext.newPage()
  pageGuard(mobile, 'mobile')
  await mobile.goto(base + '/', { waitUntil: 'domcontentloaded' })
  await mobile.waitForSelector('[data-testid="home-dropzone"]')
  const overflow = async () => await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  assert.ok((await overflow()) <= 1, '手机首页不应横向溢出')
  await mobile.screenshot({ path: path.join(ARTIFACTS, 'raster-13-home-mobile.png') })
  await mobile.locator('[data-testid="home-empty-board-button"]').click()
  await mobile.waitForSelector('[data-testid="empty-drawing"]', { timeout: 30000 })
  assert.ok((await overflow()) <= 1, '手机空白画板不应横向溢出')
  await mobile.locator('[data-testid="drawing-file-input"]').setInputFiles(files.image)
  await mobile.waitForSelector('.raster-host canvas[data-drawing-ext="png"]', { timeout: 60000 })
  await mobile.waitForSelector('[data-testid="board-overlay"]', { timeout: 30000 })
  await mobile.waitForTimeout(600)
  assert.ok((await overflow()) <= 1, '手机图片底图不应横向溢出')
  await mobile.screenshot({ path: path.join(ARTIFACTS, 'raster-14-image-mobile.png') })
  await mobileContext.close()
  console.log('[raster-e2e] mobile 390px ok')

  assert.deepEqual(consoleErrors, [], `浏览器 console / page 错误：\n${consoleErrors.join('\n')}`)
  console.log('[raster-e2e] PASS: empty board, image, PDF (single/multi page), print, share, invalid upload, DXF smoke, mobile.')
} catch (error) {
  console.error('[raster-e2e] FAILED:', error)
  try {
    const pages = browser?.contexts().flatMap((ctx) => ctx.pages()) ?? []
    for (const [index, openPage] of pages.entries()) {
      await openPage.screenshot({ path: path.join(ARTIFACTS, `raster-failure-${index}.png`) }).catch(() => {})
    }
  } catch { /* ignore */ }
  process.exitCode = 1
} finally {
  if (browser) await browser.close().catch(() => {})
  if (server) {
    server.kill()
    await sleep(200)
  }
}
