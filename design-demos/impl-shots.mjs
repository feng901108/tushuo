/**
 * 石墨工作台 · 深/浅主题实现截图（自检用，不是验收测试）
 * 运行：node design-demos/impl-shots.mjs
 * 产出：design-demos/shots/impl-*.png
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { once } from 'node:events'
import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createApp } from '../server/index.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(ROOT, 'design-demos', 'shots')
mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium'
  ].filter(Boolean)
  for (const candidate of candidates) if (existsSync(candidate)) return candidate
  throw new Error('找不到 Chrome')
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
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'tushuo-impl-shots-'))
const ADMIN_PASSWORD = 'impl-shots-pass'
let appServer = null
let browser = null
const consoleErrors = []

const setTheme = (page, theme) => page.evaluate((value) => {
  const root = document.documentElement
  root.setAttribute('data-theme', value)
  root.style.colorScheme = value
  try { localStorage.setItem('tushuo.theme', value) } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent('tushuo:theme-change', { detail: value }))
}, theme)

try {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(ADMIN_PASSWORD, salt, 64)
  const app = createApp({
    dataDir,
    distDir: path.join(ROOT, 'dist'),
    accessConfig: {
      username: 'tushuo', passwordHash: `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`,
      sessionSecret: crypto.randomBytes(32).toString('base64url'), sessionDays: 7
    }
  })
  appServer = app.listen(port, '127.0.0.1')
  await once(appServer, 'listening')

  // Seed one project with two drawings, via the API with a real admin session.
  const loginRes = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'tushuo', password: ADMIN_PASSWORD })
  })
  assert.equal(loginRes.status, 200)
  const cookie = (loginRes.headers.getSetCookie?.() || []).find((entry) => entry.startsWith('tushuo_session=')).split(';')[0]
  const created = await (await fetch(`${base}/api/projects`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify({ title: '邻里茶铺 · 一层平面改造沟通' })
  })).json()
  const projectId = created.project.id
  for (const name of ['tea-bar-sample.dxf', 'tea-bar-second-floor.dxf']) {
    const form = new FormData()
    form.append('file', new Blob([readFileSync(path.join(ROOT, 'demo', 'tea-bar-sample.dxf'))], { type: 'application/octet-stream' }), name)
    const uploaded = await fetch(`${base}/api/projects/${projectId}/drawings`, { method: 'POST', headers: { cookie }, body: form })
    assert.equal(uploaded.status, 201, await uploaded.text())
  }
  const shareRes = await (await fetch(`${base}/api/projects/${projectId}/shares`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify({ label: '给景观设计', password: 'demo-pass', expiresAt: new Date(Date.now() + 7 * 86400 * 1000).toISOString() })
  })).json()
  const shareToken = shareRes.share.token

  browser = await chromium.launch({ headless: true, executablePath: findBrowser(), args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  const page = await context.newPage()
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()) })
  page.on('pageerror', (error) => consoleErrors.push(error.stack || String(error)))

  const shot = async (name) => { await page.waitForTimeout(450); await page.screenshot({ path: path.join(OUT, `impl-${name}.png`) }) }

  // Login (dark default, then light)
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="feishu-login"]', { timeout: 20000 })
  assert.equal(await page.getAttribute('html', 'data-theme'), 'dark')
  await shot('login-dark')
  await page.locator('[data-testid="theme-toggle"]').click()
  assert.equal(await page.getAttribute('html', 'data-theme'), 'light')
  await shot('login-light')
  await page.locator('[data-testid="theme-toggle"]').click()
  assert.equal(await page.getAttribute('html', 'data-theme'), 'dark')

  // Admin login through the emergency entry
  await page.locator('[data-testid="admin-entry-toggle"]').click()
  await page.locator('[data-testid="login-username"]').fill('tushuo')
  await page.locator('[data-testid="login-password"]').fill(ADMIN_PASSWORD)
  await page.locator('[data-testid="login-submit"]').click()
  await page.waitForSelector('[data-testid="home-header"]', { timeout: 20000 })
  await page.waitForSelector('[data-testid="project-card"]', { timeout: 20000 })
  await shot('home-dark')
  await page.locator('[data-testid="theme-toggle"]').click()
  await shot('home-light')
  await page.locator('[data-testid="theme-toggle"]').click()

  // Workspace dark → add one note → toggle to light
  await page.locator('[data-testid="project-card"] .project-card-main').click()
  await page.waitForSelector('[data-testid="board-overlay"]', { timeout: 120000 })
  await page.waitForTimeout(1200)
  await shot('workspace-dark')

  // add a note with the real UI flow so the review inspector has content
  await page.locator('[data-testid="panel-toggle"]').click()
  await page.waitForTimeout(400)
  await page.locator('[data-testid="add-note"]').click()
  await page.waitForSelector('[data-testid="placement-shield"]')
  await page.mouse.click(640, 520)
  await page.waitForSelector('[data-testid="detail-title-input"]')
  await page.locator('[data-testid="detail-title-input"]').fill('入口：换暖木色门头')
  await page.locator('#detail-body-input').fill('暖木格栅 + 奶油色雨棚，不要亮面金属。门口两侧各放一盆绿植。')
  await page.waitForFunction(() => document.querySelector('[data-testid="save-status"]')?.textContent?.includes('已自动保存'), null, { timeout: 20000 })
  await page.locator('.back-button').click()
  await page.waitForTimeout(300)
  await shot('workspace-dark-panel')
  await page.locator('[data-testid="theme-toggle"]').click()
  await page.waitForTimeout(300)
  await shot('workspace-light-panel')
  await page.locator('[data-testid="panel-toggle"]').click()
  await page.waitForTimeout(500)
  await shot('workspace-light')
  await page.locator('[data-testid="theme-toggle"]').click()

  // Admin console
  await page.goto(`${base}/admin`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="admin-page"]')
  await shot('admin-dark')
  await page.locator('[data-testid="theme-toggle"]').click()
  await shot('admin-light')
  await page.locator('[data-testid="theme-toggle"]').click()

  // Public share gate (fresh context, no session)
  const shareContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  const sharePage = await shareContext.newPage()
  sharePage.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()) })
  sharePage.on('pageerror', (error) => consoleErrors.push(error.stack || String(error)))
  await sharePage.goto(`${base}/s/${shareToken}`, { waitUntil: 'domcontentloaded' })
  await sharePage.waitForSelector('[data-testid="public-share-gate"]', { timeout: 20000 })
  await sharePage.waitForTimeout(400)
  await sharePage.screenshot({ path: path.join(OUT, 'impl-share-gate-dark.png') })
  await sharePage.locator('[data-testid="theme-toggle"]').click()
  await sharePage.waitForTimeout(300)
  await sharePage.screenshot({ path: path.join(OUT, 'impl-share-gate-light.png') })
  await sharePage.locator('[data-testid="share-password"]').fill('demo-pass')
  await sharePage.locator('[data-testid="share-unlock-submit"]').click()
  await sharePage.waitForSelector('[data-testid="board-overlay"]', { timeout: 120000 })
  await sharePage.waitForTimeout(1000)
  await sharePage.screenshot({ path: path.join(OUT, 'impl-share-workspace-light.png') })
  await shareContext.close()

  // Mobile (390×844) with the admin session and light theme
  const storage = await context.storageState()
  const mobileContext = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1,
    locale: 'zh-CN', storageState: storage
  })
  await mobileContext.addInitScript(() => { try { localStorage.setItem('tushuo.theme', 'light') } catch { /* ignore */ } })
  const mobilePage = await mobileContext.newPage()
  mobilePage.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(`mobile: ${message.text()}`) })
  mobilePage.on('pageerror', (error) => consoleErrors.push(`mobile: ${error.stack || String(error)}`))
  await mobilePage.goto(`${base}/`, { waitUntil: 'domcontentloaded' })
  await mobilePage.waitForSelector('[data-testid="home-header"]', { timeout: 20000 })
  await mobilePage.waitForTimeout(500)
  await mobilePage.screenshot({ path: path.join(OUT, 'impl-home-mobile-light.png') })
  const homeWidths = await mobilePage.evaluate(() => ({ inner: innerWidth, doc: document.documentElement.scrollWidth }))
  console.log('mobile home widths', homeWidths)
  await mobilePage.locator('[data-testid="project-card"] .project-card-main').click()
  await mobilePage.waitForSelector('[data-testid="board-overlay"]', { timeout: 120000 })
  await mobilePage.waitForTimeout(1200)
  await mobilePage.screenshot({ path: path.join(OUT, 'impl-workspace-mobile-light.png') })
  const wsWidths = await mobilePage.evaluate(() => ({ inner: innerWidth, doc: document.documentElement.scrollWidth }))
  console.log('mobile workspace widths', wsWidths)
  await mobilePage.locator('[data-testid="panel-toggle"]').click()
  await mobilePage.waitForTimeout(500)
  await mobilePage.screenshot({ path: path.join(OUT, 'impl-workspace-mobile-light-panel.png') })
  await mobileContext.close()

  console.log('console errors:', consoleErrors.length ? consoleErrors : 'none')
  assert.equal(consoleErrors.length, 0, 'console errors found')
  console.log('shots written to', OUT)
} finally {
  if (browser) await browser.close()
  if (appServer) await new Promise((resolve) => appServer.close(resolve))
  rmSync(dataDir, { recursive: true, force: true })
}
