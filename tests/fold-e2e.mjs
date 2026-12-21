/**
 * 画布批注卡片折叠回归（全部展开 / 全部收起 / 单条展开 / 持久化 / 切换图纸 / 只读分享）
 *
 * 用 API 给第一张图纸种 5 种批注（便签 / 标记 / 图片 / 视频 / 圈画），再用真实 UI
 * 验证：默认全部展开、全部收起后只剩编号、点编号只展开那一条并选中、卡片上的
 * 折叠按钮、刷新保持、切换图纸各自保持、"全部收起"后新加的批注可见可填、只读分享页
 * 也能折叠并持久化、390×844 手机可点到控制条。
 *
 * 运行：node tests/fold-e2e.mjs（需先 pnpm build）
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
const FOLD_KEY = 'tushuo.annotations.folded.v1'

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

const IDS = {
  note: 'it_foldnote01',
  pin: 'it_foldpin01',
  image: 'it_foldimage01',
  video: 'it_foldvideo01',
  region: 'it_foldregion01'
}

const port = await freePort()
const base = `http://127.0.0.1:${port}`
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'tushuo-fold-e2e-'))
let appServer = null
let browser = null
const consoleErrors = []

function pageGuard(page, label) {
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(`${label}: ${message.text()}`) })
  page.on('pageerror', (error) => consoleErrors.push(`${label}: ${error.stack || String(error)}`))
}

async function uploadAsset(projectId, token, kind, fileName, mimeType) {
  const form = new FormData()
  form.append('file', new Blob([readFileSync(path.join(ROOT, 'demo', fileName))], { type: mimeType }), fileName)
  const response = await fetch(`${base}/api/projects/${projectId}/assets?k=${encodeURIComponent(token)}&kind=${kind}`, { method: 'POST', body: form })
  if (response.status !== 201) throw new Error(`asset upload (${kind}) failed: ${response.status} ${await response.text()}`)
  return (await response.json()).asset.id
}

try {
  // Auth-less local mode (same entry as core e2e): upload from home → /p/<id>.
  const app = createApp({ dataDir, distDir: path.join(ROOT, 'dist') })
  appServer = app.listen(port, '127.0.0.1')
  await once(appServer, 'listening')

  browser = await chromium.launch({ headless: true, executablePath: findBrowser(), args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  const page = await context.newPage()
  pageGuard(page, 'editor')

  const getProject = async (id, token) => {
    const response = await fetch(`${base}/api/projects/${id}?k=${encodeURIComponent(token)}`)
    assert.equal(response.status, 200)
    return (await response.json()).project
  }
  const foldState = () => page.evaluate(() => {
    const visible = (el) => {
      const r = el.getBoundingClientRect()
      const cs = getComputedStyle(el)
      return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0'
    }
    const items = [...document.querySelectorAll('.board-item')]
    const collapsed = items.filter((el) => el.classList.contains('is-collapsed'))
    return {
      itemCount: items.length,
      badges: document.querySelectorAll('.board-item .anchor-badge').length,
      badgesVisible: items.filter((el) => visible(el.querySelector('.anchor-badge'))).length,
      cardCount: document.querySelectorAll('.board-item .item-card').length,
      cardsVisible: [...document.querySelectorAll('.board-item .item-card')].filter(visible).length,
      pinLabels: document.querySelectorAll('.pin-label').length,
      pinsVisible: [...document.querySelectorAll('.pin-label')].filter(visible).length,
      regionShapes: document.querySelectorAll('.region-shape').length,
      regionsVisible: [...document.querySelectorAll('.region-shape')].filter(visible).length,
      collapsedIds: collapsed.map((el) => (el.getAttribute('data-testid') || '').replace('board-item-', '')),
      foldCount: document.querySelector('[data-testid="fold-count"]')?.textContent ?? null,
      storage: localStorage.getItem('tushuo.annotations.folded.v1')
    }
  })
  const storedFolded = (projectId) => page.evaluate(({ key, id }) => {
    try { return JSON.parse(localStorage.getItem(key) || '{}')[id] || [] } catch { return [] }
  }, { key: FOLD_KEY, id: projectId })
  const waitForItems = async (count, timeout = 30000) => {
    await page.waitForFunction((n) => document.querySelectorAll('.board-item').length === n, count, { timeout })
    await page.waitForTimeout(700)
  }

  // ---------- 1. upload a drawing, fit it, seed all five annotation types ----------
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="home-dropzone"]', { timeout: 20000 })
  await page.locator('[data-testid="home-file-input"]').setInputFiles(path.join(ROOT, 'demo', 'tea-bar-sample.dxf'))
  await page.waitForURL(/\/p\/p_[a-f0-9]{10}$/, { timeout: 90000 })
  await page.waitForSelector('[data-testid="board-overlay"]', { timeout: 120000 })
  await page.waitForTimeout(1100)
  const library = JSON.parse(await page.evaluate(() => localStorage.getItem('tushuo.projects.v1') ?? '[]'))
  const { id: projectId, editToken } = library[0]
  assert.ok(projectId && editToken, 'local project record should exist')

  // The initial fit is not re-saved by itself: zoom once, then 「适应全图」 so the
  // fitted view box is persisted. We need that box for seeding world coordinates.
  const waitForView = async (differsFrom = null, timeout = 10000) => {
    const deadline = Date.now() + timeout
    const before = differsFrom === null ? null : JSON.stringify(differsFrom)
    while (Date.now() < deadline) {
      const current = (await getProject(projectId, editToken)).drawings[0].view
      if (current && current.maxX > current.minX && JSON.stringify(current) !== before) return current
      await sleep(180)
    }
    return null
  }
  await page.mouse.move(700, 450)
  await page.mouse.wheel(0, -320)
  const zoomedView = await waitForView()
  assert.ok(zoomedView, 'wheel zoom should save a view box')
  await page.locator('.view-tools button[aria-label="适应全图"]').click()
  const seededView = await waitForView(zoomedView)
  assert.ok(seededView, 'fitted view box should be saved after 适应全图')
  const drawing1 = (await getProject(projectId, editToken)).drawings[0]
  const imageAsset = await uploadAsset(projectId, editToken, 'image', 'counter-moodboard.png', 'image/png')
  const videoAsset = await uploadAsset(projectId, editToken, 'video', 'entrance-light.mp4', 'video/mp4')
  const pt = (fx, fy) => ({ x: seededView.minX + (seededView.maxX - seededView.minX) * fx, y: seededView.minY + (seededView.maxY - seededView.minY) * fy })
  const now = new Date().toISOString()
  const seeded = [
    { id: IDS.note, type: 'note', drawingId: drawing1.id, ...pt(0.28, 0.34), title: '折叠测试 · 便签', body: '全部收起后应只剩编号，点编号再展开。', width: 232, color: 'clay', createdAt: now },
    { id: IDS.pin, type: 'pin', drawingId: drawing1.id, ...pt(0.52, 0.68), title: '折叠测试 · 标记', body: '', color: 'ochre', createdAt: now },
    { id: IDS.image, type: 'image', drawingId: drawing1.id, ...pt(0.74, 0.31), title: '折叠测试 · 图片', body: '图片批注也只留编号。', assetId: imageAsset, width: 230, color: 'sage', createdAt: now },
    { id: IDS.video, type: 'video', drawingId: drawing1.id, ...pt(0.45, 0.2), title: '折叠测试 · 视频', body: '', assetId: videoAsset, width: 230, color: 'ink', createdAt: now },
    { id: IDS.region, type: 'region', drawingId: drawing1.id, ...pt(0.63, 0.47), points: [pt(0.55, 0.38), pt(0.7, 0.38), pt(0.7, 0.56), pt(0.55, 0.56)], opacity: 0.32, color: 'sage', width: 200, title: '折叠测试 · 圈画', body: '', createdAt: now }
  ]
  const seedRes = await fetch(`${base}/api/projects/${projectId}/drawings/${drawing1.id}?k=${encodeURIComponent(editToken)}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: seeded })
  })
  if (seedRes.status !== 200) throw new Error(`seed items failed: ${seedRes.status} ${await seedRes.text()}`)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="board-overlay"]', { timeout: 120000 })
  await waitForItems(5)
  const drawingId1 = drawing1.id

  // ---------- 2. default (no record) = everything expanded (legacy behaviour) ----------
  let st = await foldState()
  assert.deepEqual({ cards: st.cardsVisible, pins: st.pinsVisible, regions: st.regionsVisible, badges: st.badgesVisible, items: st.itemCount }, { cards: 3, pins: 1, regions: 1, badges: 5, items: 5 }, `default should be fully expanded: ${JSON.stringify(st)}`)
  assert.equal(st.cardCount, 3, 'note + image + video use cards; pin and region have their own surfaces')
  assert.equal(st.collapsedIds.length, 0)
  assert.equal(st.foldCount, '0/5 已收起')
  assert.equal(await page.locator('[data-testid="fold-expand-all"]').isDisabled(), true, 'expand-all should be disabled when nothing is folded')
  assert.equal(await page.locator('[data-testid="fold-collapse-all"]').isDisabled(), false)
  await page.screenshot({ path: path.join(ARTIFACTS, 'fold-01-expanded.png') })
  console.log('[fold-e2e] default: all 5 annotation types visible, fold bar present')

  // ---------- 3. 全部收起: cards/pin/region disappear, all 5 numbered anchors stay ----------
  await page.locator('[data-testid="fold-collapse-all"]').click()
  await page.waitForTimeout(400)
  st = await foldState()
  assert.equal(st.cardsVisible, 0, 'all cards should be hidden after 全部收起')
  assert.equal(st.pinsVisible, 0, 'pin labels should be hidden after 全部收起')
  assert.equal(st.regionsVisible, 0, 'region fills should be hidden after 全部收起')
  assert.equal(st.badges, 5)
  assert.equal(st.badgesVisible, 5, 'all numbered anchors remain visible')
  assert.equal(st.collapsedIds.length, 5)
  assert.equal(st.foldCount, '5/5 已收起')
  assert.equal(await page.locator('[data-testid="fold-collapse-all"]').isDisabled(), true)
  assert.equal(await page.locator('[data-testid="fold-expand-all"]').isDisabled(), false)
  assert.equal(await page.locator('[data-testid="board-item-it_foldnote01"] .anchor-badge').isVisible(), true, 'note badge stays visible')
  assert.equal(await page.locator('[data-testid="board-item-it_foldpin01"] .anchor-badge').isVisible(), true, 'pin badge stays visible')
  assert.equal(await page.locator('[data-testid="board-item-it_foldregion01"] .anchor-badge').isVisible(), true, 'region badge stays visible')
  assert.deepEqual((await storedFolded(projectId)).sort(), Object.values(IDS).sort(), 'folded ids persisted to localStorage')
  await page.screenshot({ path: path.join(ARTIFACTS, 'fold-02-collapsed.png') })
  console.log('[fold-e2e] 全部收起: no cards/pins/regions, 5 anchors remain, state saved')

  // ---------- 4. click one badge: only that annotation expands and gets selected ----------
  await page.locator('[data-testid="board-item-it_foldnote01"] .anchor-badge').click()
  await page.waitForSelector('[data-testid="detail-title-input"]', { timeout: 10000 })
  assert.equal(await page.locator('[data-testid="detail-title-input"]').inputValue(), '折叠测试 · 便签', 'clicked badge should select the note')
  await page.waitForSelector('[data-testid="board-item-it_foldnote01"] .item-card', { state: 'visible', timeout: 5000 })
  st = await foldState()
  assert.equal(st.cardsVisible, 1, 'only the clicked annotation should be expanded')
  assert.equal(st.pinsVisible, 0)
  assert.equal(st.regionsVisible, 0)
  assert.equal(st.collapsedIds.length, 4)
  assert.equal(st.collapsedIds.includes(IDS.note), false)
  assert.equal(await page.locator('[data-testid="board-item-it_foldnote01"] .anchor-badge').getAttribute('aria-expanded'), 'true')
  assert.equal(await page.locator('[data-testid="board-item-it_foldpin01"] .anchor-badge').getAttribute('aria-expanded'), 'false')
  assert.ok(await page.locator('[data-testid="board-item-it_foldnote01"] .item-fold-btn').isVisible(), 'expanded card must expose its fold button')
  await page.screenshot({ path: path.join(ARTIFACTS, 'fold-03-one-expanded.png') })
  console.log('[fold-e2e] click one badge: only that card expands and is selected')

  // card fold button collapses that card again; badge re-expands it
  await page.locator('[data-testid="board-item-it_foldnote01"] .item-fold-btn').click()
  await page.waitForTimeout(250)
  st = await foldState()
  assert.equal(st.cardsVisible, 0, 'card fold button hides the card')
  assert.equal(st.badgesVisible, 5)
  await page.locator('[data-testid="board-item-it_foldnote01"] .anchor-badge').click()
  await page.waitForSelector('[data-testid="board-item-it_foldnote01"] .item-card', { state: 'visible', timeout: 5000 })
  // the other types' expanded controls: pin label + region fold button exist while expanded
  await page.locator('[data-testid="fold-expand-all"]').click()
  await page.waitForTimeout(300)
  assert.ok(await page.locator('[data-testid="board-item-it_foldpin01"] .pin-label-wrap .item-fold-btn').isVisible(), 'expanded pin must expose its fold button')
  assert.ok(await page.locator('[data-testid="board-item-it_foldregion01"] .region-fold-btn').isVisible(), 'expanded region must expose its fold button')
  await page.locator('[data-testid="fold-collapse-all"]').click()
  await page.waitForTimeout(300)
  // leave only the note expanded, then reload to prove persistence
  await page.locator('[data-testid="board-item-it_foldnote01"] .anchor-badge').click()
  await page.waitForSelector('[data-testid="board-item-it_foldnote01"] .item-card', { state: 'visible', timeout: 5000 })
  await page.waitForTimeout(350)
  {
    const stored = await storedFolded(projectId)
    assert.equal(stored.includes(IDS.note), false, 'badge expand should be persisted (note removed from folded ids)')
    assert.equal(stored.length, 4)
  }
  console.log('[fold-e2e] card/pin/region fold buttons exist; per-item collapse works')

  // ---------- 5. reload: folded state persists ----------
  // Close the dock first so the fitted view is saved at the full canvas width;
  // on reload the panel starts closed and the overview card-visibility gate
  // (ratio >= 0.72) is satisfied. Fold state itself is independent of the view.
  await page.locator('[data-testid="panel-toggle"]').click()
  {
    // Closing the dock triggers the fitted-view re-fit; wait until that wider
    // view box has actually been auto-saved (900ms camera debounce + 650ms save
    // queue) before reloading.
    const deadline = Date.now() + 10000
    const seededHeight = seededView.maxY - seededView.minY
    let savedWide = null
    while (Date.now() < deadline) {
      savedWide = (await getProject(projectId, editToken)).drawings.find((d) => d.id === drawingId1)?.view
      if (savedWide && Math.abs((savedWide.maxY - savedWide.minY) - seededHeight) < seededHeight * 0.05) break
      await sleep(200)
    }
    assert.ok(savedWide && Math.abs((savedWide.maxY - savedWide.minY) - seededHeight) < seededHeight * 0.05, 'closing the dock should refit + save the wide view before reload')
  }
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="board-overlay"]', { timeout: 120000 })
  await waitForItems(5)
  st = await foldState()
  if (st.cardsVisible !== 1) {
    console.log('DEBUG after reload', JSON.stringify(st))
    console.log('DEBUG details', JSON.stringify(await page.evaluate(() => {
      const el = document.querySelector('[data-testid="board-item-it_foldnote01"] .item-card')
      const ov = document.querySelector('.board-overlay')
      const cs = el ? getComputedStyle(el) : null
      return {
        hasEl: !!el,
        visibility: cs?.visibility, display: cs?.display,
        cardVisVar: ov ? getComputedStyle(ov).getPropertyValue('--card-visibility') : null,
        cardScale: ov ? getComputedStyle(ov).getPropertyValue('--card-scale') : null,
        cls: document.querySelector('[data-testid="board-item-it_foldnote01"]')?.className
      }
    })))
  }
  assert.equal(st.cardsVisible, 1, 'after reload only the previously expanded note card is visible')
  assert.equal(st.pinsVisible, 0)
  assert.equal(st.regionsVisible, 0)
  assert.equal(st.badgesVisible, 5)
  assert.equal(st.collapsedIds.length, 4)
  assert.equal(st.collapsedIds.includes(IDS.note), false)
  console.log('[fold-e2e] reload: collapsed state persisted')

  // ---------- 6. second drawing: independent fold state, new items stay visible after 全部收起 ----------
  await page.locator('[data-testid="drawing-file-input"]').setInputFiles({
    name: 'tea-bar-second-floor.dxf',
    mimeType: 'application/octet-stream',
    buffer: readFileSync(path.join(ROOT, 'demo', 'tea-bar-sample.dxf'))
  })
  await page.waitForFunction(() => document.querySelector('.drawing-copy strong')?.textContent?.includes('tea-bar-second-floor.dxf'), null, { timeout: 120000 })
  await page.waitForSelector('[data-testid="board-overlay"]', { timeout: 120000 })
  await page.waitForTimeout(900)
  assert.equal(await page.locator('.board-item').count(), 0, 'second drawing starts without annotations')
  assert.equal(await page.locator('[data-testid="fold-bar"]').count(), 0, 'fold bar is hidden on an empty drawing')
  let projectNow = await getProject(projectId, editToken)
  const drawing2 = projectNow.drawings.find((entry) => entry.name === 'tea-bar-second-floor.dxf')
  assert.ok(drawing2, 'second drawing should exist')

  // open panel if needed, add a note on drawing 2 via the real UI
  const ensurePanel = async () => {
    const open = await page.locator('.side-panel').evaluate((el) => el.classList.contains('is-open'))
    if (!open) { await page.locator('[data-testid="panel-toggle"]').click(); await page.waitForTimeout(350) }
  }
  await ensurePanel()
  await page.locator('[data-testid="add-note"]').click()
  await page.waitForSelector('[data-testid="placement-shield"]')
  let canvasBox = await page.locator('[data-testid="cad-canvas"]').boundingBox()
  await page.mouse.click(canvasBox.x + canvasBox.width * 0.42, canvasBox.y + canvasBox.height * 0.38)
  await page.waitForSelector('[data-testid="detail-title-input"]', { timeout: 15000 })
  await page.locator('[data-testid="detail-title-input"]').fill('第二图纸 · 折叠测试便签')
  await page.waitForFunction(() => document.querySelector('[data-testid="save-status"]')?.textContent?.includes('已自动保存'), null, { timeout: 20000 })
  projectNow = await getProject(projectId, editToken)
  const note2 = projectNow.items.find((item) => item.title === '第二图纸 · 折叠测试便签')
  assert.ok(note2, 'note on drawing 2 should be saved')
  await page.waitForTimeout(300)
  st = await foldState()
  assert.equal(st.cardsVisible, 1, 'new note on drawing 2 is visibly expanded')
  assert.equal(st.collapsedIds.includes(note2.id), false)
  await page.locator('.back-button').click()
  await page.waitForTimeout(200)

  // collapse all on drawing 2, then add another new note — it must be visible/editable
  await page.locator('[data-testid="fold-collapse-all"]').click()
  await page.waitForTimeout(300)
  assert.equal((await foldState()).cardsVisible, 0, 'drawing 2 all collapsed')
  await page.locator('[data-testid="add-note"]').click()
  await page.waitForSelector('[data-testid="placement-shield"]')
  canvasBox = await page.locator('[data-testid="cad-canvas"]').boundingBox()
  await page.mouse.click(canvasBox.x + canvasBox.width * 0.6, canvasBox.y + canvasBox.height * 0.55)
  await page.waitForSelector('[data-testid="detail-title-input"]', { timeout: 15000 })
  assert.equal(await page.locator('[data-testid="detail-title-input"]').getAttribute('readonly'), null, 'new annotation title must be editable')
  await page.locator('[data-testid="detail-title-input"]').fill('全部收起后新加 · 应可见')
  await page.locator('#detail-body-input').fill('新批注默认展开，可正常看见并填写。')
  await page.waitForFunction(() => document.querySelector('[data-testid="save-status"]')?.textContent?.includes('已自动保存'), null, { timeout: 20000 })
  await page.waitForTimeout(400)
  projectNow = await getProject(projectId, editToken)
  const note3 = projectNow.items.find((item) => item.title === '全部收起后新加 · 应可见')
  assert.ok(note3, 'note added after 全部收起 should save')
  st = await foldState()
  assert.equal(st.cardsVisible, 1, 'the newly added note is visible even though the drawing was all folded')
  assert.equal(st.collapsedIds.includes(note3.id), false)
  assert.equal(st.collapsedIds.includes(note2.id), true, 'older note stays folded')
  assert.equal(st.badgesVisible, 2)
  await page.screenshot({ path: path.join(ARTIFACTS, 'fold-04-new-note-after-collapse.png') })
  console.log('[fold-e2e] drawing 2: new annotations stay visible after 全部收起; per-drawing state works')

  // ---------- 7. switch drawing: each drawing keeps its own fold state ----------
  await page.locator('.sheet-item').filter({ hasText: 'tea-bar-sample.dxf' }).first().click()
  await page.waitForFunction(() => document.querySelector('.drawing-copy strong')?.textContent?.includes('tea-bar-sample.dxf'), null, { timeout: 120000 })
  await page.waitForSelector('[data-testid="board-overlay"]', { timeout: 120000 })
  await page.waitForSelector('[data-testid="board-item-it_foldnote01"] .anchor-badge', { state: 'visible', timeout: 120000 })
  await page.waitForTimeout(800)
  st = await foldState()
  assert.equal(st.itemCount, 5, 'back on drawing 1: its five annotations are loaded')
  assert.equal(st.cardsVisible, 1, 'drawing 1 keeps only the note expanded')
  assert.equal(st.collapsedIds.includes(IDS.note), false)
  assert.equal(st.collapsedIds.length, 4)

  // 全部展开 on drawing 1 restores all 5; drawing 2 state must stay untouched
  await page.locator('[data-testid="fold-expand-all"]').click()
  await page.waitForTimeout(350)
  st = await foldState()
  assert.equal(st.cardsVisible, 3)
  assert.equal(st.pinsVisible, 1)
  assert.equal(st.regionsVisible, 1)
  assert.equal(st.collapsedIds.length, 0)
  assert.equal(st.foldCount, '0/5 已收起')
  const afterExpandAll = await storedFolded(projectId)
  assert.equal(afterExpandAll.includes(note2.id), true, 'drawing 2 folded ids survive 全部展开 on drawing 1')
  for (const id of Object.values(IDS)) assert.equal(afterExpandAll.includes(id), false, `drawing 1 id ${id} should be unfolded now`)

  // switch back to drawing 2: its own state (note2 folded, note3 expanded) is intact
  await page.locator('.sheet-item').filter({ hasText: 'tea-bar-second-floor.dxf' }).first().click()
  await page.waitForFunction(() => document.querySelector('.drawing-copy strong')?.textContent?.includes('tea-bar-second-floor.dxf'), null, { timeout: 120000 })
  await page.waitForSelector('[data-testid="board-overlay"]', { timeout: 120000 })
  await page.waitForTimeout(900)
  st = await foldState()
  assert.equal(st.itemCount, 2, 'drawing 2 still has its two notes')
  assert.equal(st.cardsVisible, 1, 'drawing 2 keeps note2 folded and note3 expanded')
  assert.equal(st.collapsedIds.includes(note2.id), true)
  assert.equal(st.collapsedIds.includes(note3.id), false)
  console.log('[fold-e2e] switching drawings preserves independent fold state per item')

  // ---------- 8. mobile 390×844: fold bar is reachable and clickable ----------
  // Close the review drawer first — at phone width it overlays the whole canvas.
  if (await page.locator('.side-panel').evaluate((el) => el.classList.contains('is-open'))) {
    await page.locator('[data-testid="panel-toggle"]').click()
    await page.waitForTimeout(400)
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(700)
  const foldBar = page.locator('[data-testid="fold-bar"]')
  assert.equal(await foldBar.isVisible(), true, 'fold bar should be visible on a 390px phone')
  const barBox = await foldBar.boundingBox()
  assert.ok(barBox && barBox.x >= 0 && barBox.x + barBox.width <= 390, `fold bar should fit the phone viewport: ${JSON.stringify(barBox)}`)
  await page.locator('[data-testid="fold-collapse-all"]').click()
  await page.waitForTimeout(300)
  st = await foldState()
  assert.equal(st.badgesVisible, 2, 'phone keeps numbered anchors after collapse')
  assert.equal(st.collapsedIds.includes(note3.id), true, 'phone 全部收起 also updates fold state')
  const phoneOverflow = await page.evaluate(() => ({ inner: innerWidth, doc: document.documentElement.scrollWidth }))
  assert.ok(phoneOverflow.doc <= phoneOverflow.inner, `no horizontal overflow on phone: ${JSON.stringify(phoneOverflow)}`)
  await page.locator('[data-testid="fold-expand-all"]').click()
  await page.waitForTimeout(300)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForTimeout(700)
  console.log('[fold-e2e] mobile 390×844: fold bar reachable, clickable, no overflow')

  // ---------- 9. read-only public share: local fold state works there too ----------
  const shareRes = await fetch(`${base}/api/projects/${projectId}/shares?k=${encodeURIComponent(editToken)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label: '折叠回归分享', expiresAt: null })
  })
  if (shareRes.status !== 201) throw new Error(`share create failed: ${shareRes.status} ${await shareRes.text()}`)
  const shareToken = (await shareRes.json()).share.token
  const shareContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  const sharePage = await shareContext.newPage()
  pageGuard(sharePage, 'share')
  await sharePage.goto(`${base}/s/${shareToken}`, { waitUntil: 'domcontentloaded' })
  await sharePage.waitForSelector('[data-testid="board-overlay"]', { timeout: 120000 })
  await sharePage.waitForFunction(() => document.querySelectorAll('.board-item').length === 5, null, { timeout: 30000 })
  await sharePage.waitForTimeout(800)
  const shareState = () => sharePage.evaluate(() => {
    const visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' }
    return {
      badges: document.querySelectorAll('.board-item .anchor-badge').length,
      badgesVisible: [...document.querySelectorAll('.board-item .anchor-badge')].filter(visible).length,
      cardsVisible: [...document.querySelectorAll('.board-item .item-card')].filter(visible).length,
      pinsVisible: [...document.querySelectorAll('.pin-label')].filter(visible).length,
      regionsVisible: [...document.querySelectorAll('.region-shape')].filter(visible).length,
      foldBar: !!document.querySelector('[data-testid="fold-bar"]')
    }
  })
  let ss = await shareState()
  assert.deepEqual(ss, { badges: 5, badgesVisible: 5, cardsVisible: 3, pinsVisible: 1, regionsVisible: 1, foldBar: true }, 'read-only share starts fully expanded in a fresh context')
  await sharePage.locator('[data-testid="fold-collapse-all"]').click()
  await sharePage.waitForTimeout(350)
  ss = await shareState()
  assert.equal(ss.cardsVisible, 0)
  assert.equal(ss.pinsVisible, 0)
  assert.equal(ss.regionsVisible, 0)
  assert.equal(ss.badgesVisible, 5, 'read-only share keeps all numbered anchors after 全部收起')
  await sharePage.reload({ waitUntil: 'domcontentloaded' })
  await sharePage.waitForSelector('[data-testid="board-overlay"]', { timeout: 120000 })
  await sharePage.waitForFunction(() => document.querySelectorAll('.board-item .anchor-badge').length === 5, null, { timeout: 30000 })
  await sharePage.waitForTimeout(800)
  ss = await shareState()
  assert.equal(ss.cardsVisible, 0, 'read-only fold state persists across reload')
  assert.equal(ss.badgesVisible, 5)
  await sharePage.screenshot({ path: path.join(ARTIFACTS, 'fold-05-readonly-collapsed.png') })
  await sharePage.locator('[data-testid="fold-expand-all"]').click()
  await sharePage.waitForTimeout(350)
  ss = await shareState()
  assert.equal(ss.cardsVisible, 3, 'read-only 全部展开 restores the cards')
  assert.equal(ss.pinsVisible, 1)
  assert.equal(ss.regionsVisible, 1)
  await shareContext.close()
  console.log('[fold-e2e] read-only share: local fold state works and persists')

  // ---------- 10. final: the editor state is still coherent after all the toggling ----------
  // (step 8 ended with 全部展开 on drawing 2, so expand-all is disabled again.)
  st = await foldState()
  assert.equal(st.cardsVisible, 2, 'drawing 2 is fully expanded after the mobile 全部展开')
  assert.equal(st.collapsedIds.length, 0)
  assert.equal(await page.locator('[data-testid="fold-expand-all"]').isDisabled(), true, 'expand-all is disabled when nothing is folded')

  assert.equal(consoleErrors.length, 0, `console errors: ${consoleErrors.join('\n')}`)
  console.log('[fold-e2e] PASS: canvas annotation fold (all / single / persisted / per drawing / new items / read-only / phone).')
} finally {
  if (browser) await browser.close()
  if (appServer) await new Promise((resolve) => appServer.close(resolve))
  rmSync(dataDir, { recursive: true, force: true })
}
