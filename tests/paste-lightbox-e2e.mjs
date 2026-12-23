/**
 * 粘贴 / 整页拖拽快速上传批注附件 + 图片批注大图查看回归
 *
 * 覆盖：
 *  - 工作区 Ctrl/Cmd+V（合成 ClipboardEvent + DataTransfer/File）粘贴图片 → 新图片批注 + 真实 asset
 *  - 文本域里纯文本粘贴不拦截（defaultPrevented=false）；文本域里粘贴图片文件仍上传并 preventDefault
 *  - 多文件粘贴错位、仍在可视区域内
 *  - 整页拖拽：topbar / 左图纸目录 / 右审阅栏（画布外）落下 → 画布中心；画布内 → 真实落点
 *  - 拖入提示出现 / dragleave 消失 / drop 后消失；无效类型 toast；帮助弹窗打开时拖拽不误触
 *  - 图片缩略图点击 → lightbox；拖动缩略图只移动批注、不弹 lightbox
 *  - 右栏 detail preview 点击 / 「查看大图」按钮 → lightbox；Esc、关闭按钮、点遮罩关闭；焦点合理
 *  - 只读公开分享可看大图；390×844 手机打开大图不溢出
 *
 * 运行：node tests/paste-lightbox-e2e.mjs（需先 pnpm build）
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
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
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const PNG_B64 = readFileSync(path.join(ROOT, 'demo', 'counter-moodboard.png')).toString('base64')
const PNG_BYTES = readFileSync(path.join(ROOT, 'demo', 'counter-moodboard.png')).length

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

const port = await freePort()
const base = `http://127.0.0.1:${port}`
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'tushuo-paste-lightbox-e2e-'))
let appServer = null
let browser = null
const consoleErrors = []

function pageGuard(page, label) {
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(`${label}: ${message.text()}`) })
  page.on('pageerror', (error) => consoleErrors.push(`${label}: ${error.stack || String(error)}`))
}

try {
  const app = createApp({ dataDir, distDir: path.join(ROOT, 'dist') })
  appServer = app.listen(port, '127.0.0.1')
  await once(appServer, 'listening')

  browser = await chromium.launch({ headless: true, executablePath: findBrowser(), args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  const page = await context.newPage()
  pageGuard(page, 'editor')

  const getProject = async () => {
    const response = await fetch(`${base}/api/projects/${projectId}?k=${encodeURIComponent(editToken)}`)
    assert.equal(response.status, 200)
    return (await response.json()).project
  }
  const waitForItemCount = async (expected, timeout = 25000) => {
    const deadline = Date.now() + timeout
    let last = 0
    while (Date.now() < deadline) {
      const project = await getProject()
      last = project.items.length
      if (last === expected) return project
      await sleep(160)
    }
    throw new Error(`timed out waiting for ${expected} items (last ${last})`)
  }
  const prepareFiles = (specs) => specs.map((spec) => {
    if (spec.text !== undefined) return { name: spec.name, type: spec.type, text: spec.text }
    return { name: spec.name, type: spec.type, b64: spec.b64 }
  })
  const PNG1 = { name: 'clipboard-shot.png', type: 'image/png', b64: PNG_B64 }

  // Create a DataTransfer with files in the page and keep it on window for drag events.
  const installDragData = (specs) => page.evaluate((files) => {
    const dt = new DataTransfer()
    for (const spec of files) {
      if (spec.text !== undefined) { dt.setData(spec.type, spec.text); continue }
      const bin = atob(spec.b64)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      dt.items.add(new File([bytes], spec.name, { type: spec.type }))
    }
    window.__tushuoTestDt = dt
  }, prepareFiles(specs))
  const fireDrag = (selector, type, x = 0, y = 0) => page.evaluate(({ selector, type, x, y }) => {
    const el = document.querySelector(selector)
    if (!el) throw new Error(`missing drag target: ${selector}`)
    const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: window.__tushuoTestDt, clientX: x, clientY: y })
    el.dispatchEvent(event)
    return event.defaultPrevented
  }, { selector, type, x, y })

  const pasteFiles = (focusSelector, specs) => page.evaluate(({ focusSelector, files }) => {
    const dt = new DataTransfer()
    for (const spec of files) {
      const bin = atob(spec.b64)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      dt.items.add(new File([bytes], spec.name, { type: spec.type }))
    }
    const target = focusSelector ? document.querySelector(focusSelector) : document.body
    if (!target) throw new Error(`missing paste target: ${focusSelector}`)
    target.focus()
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt })
    target.dispatchEvent(event)
    return event.defaultPrevented
  }, { focusSelector, files: prepareFiles(specs) })

  const pasteText = (focusSelector, text) => page.evaluate(({ focusSelector, text }) => {
    const target = document.querySelector(focusSelector)
    target.focus()
    const dt = new DataTransfer()
    dt.setData('text/plain', text)
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt })
    target.dispatchEvent(event)
    return event.defaultPrevented
  }, { focusSelector, text })

  const hintVisible = async () => page.locator('[data-testid="workspace-drop-hint"]').isVisible().catch(() => false)
  const assertNoOverflow = async (label) => {
    const sizes = await page.evaluate(() => ({ inner: window.innerWidth, doc: document.documentElement.scrollWidth }))
    assert.ok(sizes.doc <= sizes.inner, `${label}: horizontal overflow ${JSON.stringify(sizes)}`)
  }

  // ---------- upload a drawing → workspace ----------
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="home-dropzone"]', { timeout: 20000 })
  await page.locator('[data-testid="home-file-input"]').setInputFiles(path.join(ROOT, 'demo', 'tea-bar-sample.dxf'))
  await page.waitForURL(/\/p\/p_[a-f0-9]{10}$/, { timeout: 90000 })
  await page.waitForSelector('[data-testid="board-overlay"]', { timeout: 120000 })
  await page.waitForTimeout(1100)
  const library = JSON.parse(await page.evaluate(() => localStorage.getItem('tushuo.projects.v1') ?? '[]'))
  const { id: projectId, editToken } = library[0]
  assert.ok(projectId && editToken, 'local project record should exist')
  const drawingId = (await getProject()).drawings[0].id

  // Open the docked review panel, then add one note via UI so a textarea exists.
  await page.locator('[data-testid="panel-toggle"]').click()
  await page.waitForTimeout(350)
  await page.locator('[data-testid="add-note"]').click()
  await page.waitForSelector('[data-testid="placement-shield"]')
  const canvasBox0 = await page.locator('[data-testid="cad-canvas"]').boundingBox()
  await page.mouse.click(canvasBox0.x + canvasBox0.width * 0.3, canvasBox0.y + canvasBox0.height * 0.35)
  await page.waitForSelector('[data-testid="detail-title-input"]', { timeout: 15000 })
  await page.locator('[data-testid="detail-title-input"]').fill('粘贴/大图回归便签')
  await page.waitForFunction(() => document.querySelector('[data-testid="save-status"]')?.textContent?.includes('已自动保存'), null, { timeout: 20000 })
  await page.locator('.back-button').click()
  await page.waitForTimeout(200)
  await page.locator('[data-testid="item-list"] .list-main').first().click()
  await page.waitForSelector('#detail-body-input', { timeout: 10000 })

  // ---------- 1. text-only paste in the textarea is NOT intercepted ----------
  await page.locator('#detail-body-input').fill('原有说明')
  const textPrevented = await pasteText('#detail-body-input', '普通文本粘贴')
  assert.equal(textPrevented, false, 'text-only paste must not be prevented (inputs keep normal paste behaviour)')
  assert.equal(await page.locator('#detail-body-input').inputValue(), '原有说明', 'synthetic text paste should leave the textarea unchanged / not trigger an upload')
  console.log('[paste-e2e] text-only paste in textarea is not intercepted')

  // ---------- 2. image paste even while textarea is focused → new image item + real asset ----------
  const beforePaste = await getProject()
  const pastePrevented = await pasteFiles('#detail-body-input', [PNG1])
  assert.equal(pastePrevented, true, 'image-file paste must call preventDefault')
  let project = await waitForItemCount(beforePaste.items.length + 1)
  const pasted = project.items.find((item) => item.type === 'image')
  assert.ok(pasted, 'pasted image annotation should exist')
  assert.ok(pasted.assetId, 'pasted image annotation should reference an uploaded asset')
  assert.ok(pasted.createdAt && !Number.isNaN(Date.parse(pasted.createdAt)), 'createdAt preserved')
  const assetResponse = await fetch(`${base}/api/projects/${projectId}/assets/${pasted.assetId}?k=${encodeURIComponent(editToken)}`)
  assert.equal(assetResponse.status, 200, 'stored asset should be downloadable')
  assert.match(assetResponse.headers.get('content-type') ?? '', /^image\//)
  assert.ok((await assetResponse.arrayBuffer()).byteLength > 1000, 'stored asset should be a real image')
  await page.waitForSelector(`[data-testid="board-item-${pasted.id}"] .item-media-image`, { state: 'visible', timeout: 10000 })
  await page.waitForSelector('[data-testid="detail-title-input"]', { timeout: 10000 })
  await page.locator('[data-testid="detail-title-input"]').fill('粘贴上传 · 柜台参考')
  await page.waitForFunction(() => document.querySelector('[data-testid="save-status"]')?.textContent?.includes('已自动保存'), null, { timeout: 20000 })
  await page.waitForTimeout(300)
  assert.equal(await page.locator('[data-testid="media-upload-progress"]').count(), 0, 'upload progress state should be cleared after paste upload')
  console.log('[paste-e2e] clipboard image paste → image annotation + real asset; textarea-focused paste prevented')
  await page.screenshot({ path: path.join(ARTIFACTS, 'paste-02-after-paste.png') })

  // ---------- 3. multi-file paste: staggered, inside the visible canvas ----------
  const beforeBatch = await getProject()
  const batchPrevented = await pasteFiles(null, [
    { name: 'clipboard-a.png', type: 'image/png', b64: PNG_B64 },
    { name: 'clipboard-b.png', type: 'image/png', b64: PNG_B64 }
  ])
  assert.equal(batchPrevented, true)
  project = await waitForItemCount(beforeBatch.items.length + 2)
  const batchItems = project.items.slice(-2)
  assert.equal(batchItems.length, 2)
  assert.ok(batchItems.every((item) => item.type === 'image'))
  assert.notDeepEqual([batchItems[0].x, batchItems[0].y], [batchItems[1].x, batchItems[1].y], 'multi-file paste should stagger anchors')
  await page.waitForTimeout(600)
  for (const item of batchItems) {
    const box = await page.locator(`[data-testid="board-item-${item.id}"] .anchor-badge`).evaluate((el) => {
      const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    })
    const canvas = await page.locator('[data-testid="cad-canvas"]').boundingBox()
    assert.ok(box.x >= canvas.x && box.x <= canvas.x + canvas.width && box.y >= canvas.y && box.y <= canvas.y + canvas.height, 'pasted batch anchors must stay inside the visible canvas')
  }
  console.log('[paste-e2e] multi-file paste staggered inside the visible canvas')

  // ---------- 4. invalid type drop → clear error toast, no new item ----------
  const countBeforeInvalid = (await getProject()).items.length
  await installDragData([{ name: 'note.txt', type: 'text/plain', b64: Buffer.from('this is not an image').toString('base64') }])
  await fireDrag('.topbar', 'dragenter', 300, 30)
  await fireDrag('.topbar', 'dragover', 300, 30)
  await fireDrag('.topbar', 'drop', 300, 30)
  await page.waitForFunction(() => (document.querySelector('[data-testid="toast"]')?.textContent ?? '').includes('只接收参考图片和视频'), null, { timeout: 8000 })
  await page.waitForTimeout(600)
  assert.equal((await getProject()).items.length, countBeforeInvalid, 'invalid drop must not create an item')
  assert.equal(await hintVisible(), false, 'drop hint hides after invalid drop')
  console.log('[paste-e2e] unsupported drop type → clear toast, nothing uploaded')

  // ---------- 5. whole-workspace drag: hint on / off, drop on topbar → center, left rail, side panel ----------
  // dragleave hides the hint
  await installDragData([PNG1])
  await fireDrag('.topbar', 'dragenter', 260, 24)
  await fireDrag('.topbar', 'dragover', 260, 24)
  await page.waitForSelector('[data-testid="workspace-drop-hint"]', { state: 'visible', timeout: 4000 })
  assert.match(await page.locator('[data-testid="workspace-drop-hint"]').innerText(), /松手上传图片 \/ 视频为批注/)
  await fireDrag('.topbar', 'dragleave', 260, 24)
  await page.waitForSelector('[data-testid="workspace-drop-hint"]', { state: 'detached', timeout: 4000 })
  assert.equal((await getProject()).items.length, countBeforeInvalid, 'dragleave should not upload')

  // drop on the topbar (outside the canvas)
  const beforeTopbarDrop = await getProject()
  await installDragData([PNG1])
  await fireDrag('.topbar', 'dragenter', 300, 30)
  await fireDrag('.topbar', 'dragover', 300, 30)
  await page.waitForSelector('[data-testid="workspace-drop-hint"]', { state: 'visible', timeout: 4000 })
  await page.screenshot({ path: path.join(ARTIFACTS, 'paste-01-drop-hint.png') })
  await fireDrag('.topbar', 'drop', 300, 30)
  await page.waitForSelector('[data-testid="workspace-drop-hint"]', { state: 'detached', timeout: 4000 })
  project = await waitForItemCount(beforeTopbarDrop.items.length + 1)
  const topbarItem = project.items.at(-1)
  assert.equal(topbarItem.type, 'image')
  await page.waitForSelector(`[data-testid="board-item-${topbarItem.id}"] .anchor-badge`, { state: 'visible', timeout: 10000 })
  {
    const canvas = await page.locator('[data-testid="cad-canvas"]').boundingBox()
    const badge = await page.locator(`[data-testid="board-item-${topbarItem.id}"] .anchor-badge`).evaluate((el) => {
      const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    })
    assert.ok(badge.x >= canvas.x && badge.x <= canvas.x + canvas.width && badge.y >= canvas.y && badge.y <= canvas.y + canvas.height, 'drop outside canvas should land inside the visible canvas (center)')
  }
  console.log('[paste-e2e] drop on topbar → hint shown/hidden, annotation lands inside canvas')

  // drop on the left drawing rail
  const beforeRailDrop = await getProject()
  await installDragData([PNG1])
  await fireDrag('.ws-left', 'dragenter', 90, 300)
  await fireDrag('.ws-left', 'dragover', 90, 300)
  await page.waitForSelector('[data-testid="workspace-drop-hint"]', { state: 'visible', timeout: 4000 })
  await fireDrag('.ws-left', 'drop', 90, 300)
  await page.waitForSelector('[data-testid="workspace-drop-hint"]', { state: 'detached', timeout: 4000 })
  project = await waitForItemCount(beforeRailDrop.items.length + 1)
  const railItem = project.items.at(-1)
  assert.equal(railItem.type, 'image')
  console.log('[paste-e2e] drop on left drawing rail → uploaded')

  // drop on the review panel
  const beforePanelDrop = await getProject()
  await installDragData([PNG1])
  await fireDrag('.side-panel', 'dragenter', 1200, 400)
  await fireDrag('.side-panel', 'dragover', 1200, 400)
  await page.waitForSelector('[data-testid="workspace-drop-hint"]', { state: 'visible', timeout: 4000 })
  await fireDrag('.side-panel', 'drop', 1200, 400)
  await page.waitForSelector('[data-testid="workspace-drop-hint"]', { state: 'detached', timeout: 4000 })
  project = await waitForItemCount(beforePanelDrop.items.length + 1)
  const panelItem = project.items.at(-1)
  assert.equal(panelItem.type, 'image')
  console.log('[paste-e2e] drop on review inspector → uploaded')

  // drop inside the canvas uses the real pointer location
  const beforeCanvasDrop = await getProject()
  const cb = await page.locator('[data-testid="cad-canvas"]').boundingBox()
  const dropX = cb.x + cb.width * 0.62
  const dropY = cb.y + cb.height * 0.6
  await installDragData([PNG1])
  await fireDrag('[data-testid="cad-canvas"]', 'dragenter', dropX, dropY)
  await fireDrag('[data-testid="cad-canvas"]', 'dragover', dropX, dropY)
  await page.waitForSelector('[data-testid="workspace-drop-hint"]', { state: 'visible', timeout: 4000 })
  await fireDrag('[data-testid="cad-canvas"]', 'drop', dropX, dropY)
  await page.waitForSelector('[data-testid="workspace-drop-hint"]', { state: 'detached', timeout: 4000 })
  project = await waitForItemCount(beforeCanvasDrop.items.length + 1)
  const canvasDropItem = project.items.at(-1)
  await page.waitForTimeout(500)
  {
    const badge = await page.locator(`[data-testid="board-item-${canvasDropItem.id}"] .anchor-badge`).evaluate((el) => {
      const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    })
    assert.ok(Math.abs(badge.x - dropX) < 2.5 && Math.abs(badge.y - dropY) < 2.5, `canvas drop should keep the real pointer position: badge ${badge.x},${badge.y} vs drop ${dropX},${dropY}`)
  }
  // the new item is selected with its detail open — give it a title for the lightbox caption assertion
  await page.locator('[data-testid="detail-title-input"]').fill('画布落点 · 大图测试')
  await page.waitForFunction(() => document.querySelector('[data-testid="save-status"]')?.textContent?.includes('已自动保存'), null, { timeout: 20000 })
  console.log('[paste-e2e] drop inside canvas → annotation lands at the real pointer')

  // non-file drags (e.g. selected text) show nothing
  await installDragData([{ name: 'drag', type: 'text/plain', text: 'dragging text' }])
  await fireDrag('.topbar', 'dragenter', 300, 30)
  await page.waitForTimeout(250)
  assert.equal(await hintVisible(), false, 'text drags must not show the file drop hint')
  await fireDrag('.topbar', 'dragleave', 300, 30)

  // dialog open → workspace drag/paste is not active
  const countBeforeHelp = (await getProject()).items.length
  await page.locator('.help-button').click()
  await page.waitForSelector('.help-modal', { timeout: 5000 })
  await installDragData([PNG1])
  await fireDrag('.help-modal', 'dragenter', 500, 300)
  await fireDrag('.help-modal', 'dragover', 500, 300)
  await fireDrag('.help-modal', 'drop', 500, 300)
  await page.waitForTimeout(700)
  assert.equal(await hintVisible(), false, 'no drop hint while a dialog is open')
  assert.equal((await getProject()).items.length, countBeforeHelp, 'drop while a dialog is open must not upload')
  await page.locator('.help-modal .modal-close').click()
  await page.waitForTimeout(250)
  console.log('[paste-e2e] text drags + dialogs do not trigger the drop upload')

  // ---------- 6. lightbox: thumbnail click, close button, detail preview, Esc, backdrop ----------
  // Latest item (canvas drop) is the topmost card.
  const imageItem = project.items.at(-1)
  assert.equal(imageItem.type, 'image')
  await page.waitForSelector(`[data-testid="item-image-${imageItem.id}"]`, { state: 'visible', timeout: 10000 })

  // The review panel may have been in list or detail view; selecting an image opens its detail.
  await page.locator(`[data-testid="item-image-${imageItem.id}"]`).click()
  await page.waitForSelector('[data-testid="image-lightbox"]', { state: 'visible', timeout: 10000 })
  {
    const dialog = page.locator('[data-testid="image-lightbox"]')
    assert.equal(await dialog.getAttribute('role'), 'dialog')
    assert.equal(await dialog.getAttribute('aria-modal'), 'true')
    const meta = await page.evaluate(() => {
      const dialog = document.querySelector('[data-testid="image-lightbox"]')
      const img = dialog.querySelector('.lightbox-image')
      const r = img.getBoundingClientRect()
      const labelledby = dialog.getAttribute('aria-labelledby')
      return {
        heading: labelledby ? document.getElementById(labelledby)?.textContent : null,
        w: r.width, h: r.height,
        naturalW: img.naturalWidth, naturalH: img.naturalHeight,
        src: img.getAttribute('src'),
        inner: innerWidth, doc: document.documentElement.scrollWidth,
        activeInDialog: dialog.contains(document.activeElement)
      }
    })
    assert.equal(meta.heading, '画布落点 · 大图测试', 'lightbox title should show the annotation title')
    assert.ok(String(meta.src).includes(imageItem.assetId), 'lightbox image should be the annotation asset')
    assert.ok(meta.naturalW > 0 && meta.naturalH > 0, 'lightbox image should load')
    assert.ok(meta.w <= 0.92 * 1440 + 1 && meta.h <= 0.84 * 900 + 1, `lightbox image should respect 92vw×84vh: ${meta.w}×${meta.h}`)
    assert.ok(meta.doc <= meta.inner, 'no horizontal overflow with lightbox open')
    assert.equal(meta.activeInDialog, true, 'focus should be inside the dialog')
  }

  await page.screenshot({ path: path.join(ARTIFACTS, 'lightbox-01-desktop.png') })
  await page.locator('[data-testid="image-lightbox-close"]').click()
  await page.waitForSelector('[data-testid="image-lightbox"]', { state: 'detached', timeout: 5000 })

  // detail preview → lightbox; Escape closes it and keeps the selection
  await page.locator('[data-testid="detail-open-image"]').waitFor({ state: 'visible', timeout: 5000 })
  await page.locator('[data-testid="detail-open-image"]').click()
  await page.waitForSelector('[data-testid="image-lightbox"]', { state: 'visible', timeout: 5000 })
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid="image-lightbox"]', { state: 'detached', timeout: 5000 })
  assert.equal(await page.locator('[data-testid="detail-title-input"]').count(), 1, 'Escape should close only the lightbox, keeping the annotation selected')

  // detail preview → lightbox; click the dark backdrop closes it
  await page.locator('[data-testid="detail-open-image"]').click()
  await page.waitForSelector('[data-testid="image-lightbox"]', { state: 'visible', timeout: 5000 })
  await page.locator('[data-testid="image-lightbox"]').click({ position: { x: 8, y: 8 } })
  await page.waitForSelector('[data-testid="image-lightbox"]', { state: 'detached', timeout: 5000 })
  console.log('[paste-e2e] lightbox opens from thumbnail + detail preview; closes by button / Esc / backdrop')

  // ---------- 7. dragging the image thumbnail moves the annotation and must NOT open the lightbox ----------
  await page.locator('.back-button').click().catch(() => {})
  await page.waitForTimeout(250)
  const beforeDrag = (await getProject()).items.find((item) => item.id === imageItem.id)
  const thumbBox = await page.locator(`[data-testid="item-image-${imageItem.id}"]`).boundingBox()
  assert.ok(thumbBox, 'image thumbnail should have a box')
  const thumbCenter = { x: thumbBox.x + thumbBox.width / 2, y: thumbBox.y + thumbBox.height / 2 }
  // If the panel got closed somehow, reopen via list select to keep layout stable — but drag itself should work either way.
  await page.mouse.move(thumbCenter.x, thumbCenter.y)
  await page.mouse.down()
  await page.mouse.move(thumbCenter.x + 42, thumbCenter.y + 28, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(500)
  assert.equal(await page.locator('[data-testid="image-lightbox"]').count(), 0, 'dragging an image thumbnail must not open the lightbox')
  let afterDrag = null
  for (let i = 0; i < 50; i++) {
    afterDrag = (await getProject()).items.find((item) => item.id === imageItem.id)
    if (Math.abs(afterDrag.x - beforeDrag.x) > 1e-6 || Math.abs(afterDrag.y - beforeDrag.y) > 1e-6) break
    await sleep(150)
  }
  assert.ok(afterDrag && (Math.abs(afterDrag.x - beforeDrag.x) > 1e-6 || Math.abs(afterDrag.y - beforeDrag.y) > 1e-6), 'dragging from the image must still move/save the annotation')
  console.log('[paste-e2e] dragging image thumbnail moves annotation, does not open the lightbox')
  await page.screenshot({ path: path.join(ARTIFACTS, 'paste-03-after-image-drag.png') })

  // ---------- 8. mobile 390×844: open lightbox via detail preview, no overflow ----------
  // After the drag the dragged image is selected (detail view open); fall back to
  // selecting it from the list if the panel happens to be on the list view.
  if ((await page.locator('[data-testid="detail-open-image"]').count()) === 0) {
    if (await page.locator('.back-button').count()) await page.locator('.back-button').click()
    await page.locator(`[data-testid="item-list"] .list-main`).filter({ hasText: '画布落点 · 大图测试' }).first().click()
  }
  await page.waitForSelector('[data-testid="detail-open-image"]', { state: 'visible', timeout: 8000 })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(600)
  await assertNoOverflow('mobile workspace before lightbox')
  await page.locator('[data-testid="detail-open-image"]').click()
  await page.waitForSelector('[data-testid="image-lightbox"]', { state: 'visible', timeout: 5000 })
  {
    const mobileMeta = await page.evaluate(() => {
      const img = document.querySelector('.lightbox-image').getBoundingClientRect()
      const dialog = document.querySelector('[data-testid="image-lightbox"]').getBoundingClientRect()
      return { w: img.width, h: img.height, x: img.x, y: img.y, inner: innerWidth, doc: document.documentElement.scrollWidth, dialogW: dialog.width }
    })
    assert.ok(mobileMeta.w <= 0.92 * 390 + 1, `mobile lightbox image width ≤ 92vw: ${mobileMeta.w}`)
    assert.ok(mobileMeta.h <= 0.84 * 844 + 1, `mobile lightbox image height ≤ 84vh: ${mobileMeta.h}`)
    assert.ok(mobileMeta.x >= 0 && mobileMeta.x + mobileMeta.w <= 390 + 0.5, 'mobile lightbox image stays within viewport')
    assert.ok(mobileMeta.doc <= mobileMeta.inner, `mobile lightbox has no horizontal overflow: ${JSON.stringify(mobileMeta)}`)
  }
  await page.screenshot({ path: path.join(ARTIFACTS, 'lightbox-02-mobile.png') })
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid="image-lightbox"]', { state: 'detached', timeout: 5000 })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForTimeout(500)
  console.log('[paste-e2e] mobile 390×844 lightbox fits without horizontal overflow')

  // ---------- 9. read-only public share can open the big image ----------
  const shareRes = await fetch(`${base}/api/projects/${projectId}/shares?k=${encodeURIComponent(editToken)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label: '大图/粘贴回归分享', expiresAt: null })
  })
  if (shareRes.status !== 201) throw new Error(`share create failed: ${shareRes.status} ${await shareRes.text()}`)
  const shareToken = (await shareRes.json()).share.token
  const shareContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  const sharePage = await shareContext.newPage()
  pageGuard(sharePage, 'share')
  await sharePage.goto(`${base}/s/${shareToken}`, { waitUntil: 'domcontentloaded' })
  await sharePage.waitForSelector('[data-testid="board-overlay"]', { timeout: 120000 })
  await sharePage.waitForFunction(() => document.querySelectorAll('.board-item').length > 0, null, { timeout: 30000 })
  await sharePage.waitForTimeout(900)
  // fit to extents so the overview card-visibility gate is satisfied
  await sharePage.locator('.view-tools button[aria-label="适应全图"]').click()
  await sharePage.waitForTimeout(900)
  const shareThumb = sharePage.locator(`[data-testid="item-image-${imageItem.id}"]`)
  await shareThumb.waitFor({ state: 'visible', timeout: 15000 })
  await shareThumb.click()
  await sharePage.waitForSelector('[data-testid="image-lightbox"]', { state: 'visible', timeout: 10000 })
  await sharePage.screenshot({ path: path.join(ARTIFACTS, 'lightbox-03-readonly.png') })
  await sharePage.locator('[data-testid="image-lightbox-close"]').click()
  await sharePage.waitForSelector('[data-testid="image-lightbox"]', { state: 'detached', timeout: 5000 })
  await shareContext.close()
  console.log('[paste-e2e] read-only public share can open the lightbox')

  assert.equal(consoleErrors.length, 0, `console errors: ${consoleErrors.join('\n')}`)
  console.log('[paste-e2e] PASS: clipboard paste, whole-workspace drag/drop, hint, invalid toast, lightbox and mobile/read-only coverage.')
} finally {
  if (browser) await browser.close()
  if (appServer) await new Promise((resolve) => appServer.close(resolve))
  rmSync(dataDir, { recursive: true, force: true })
}
