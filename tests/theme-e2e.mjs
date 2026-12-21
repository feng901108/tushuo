/**
 * 主题回归：默认深色（不跟随系统）→ 手动切浅色 → 刷新保持 → 切回深色；
 * 登录 / 首页 / 工作区 / 管理后台 / 公开分享 均有 theme-toggle；
 * 浅色与深色应用后的 <html data-theme>、color-scheme、主题色正确；
 * 390×844 移动端两个主题可用且无横向溢出。
 *
 * 运行：node tests/theme-e2e.mjs（需先 pnpm build）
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

const port = await freePort()
const base = `http://127.0.0.1:${port}`
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'tushuo-theme-e2e-'))
const ADMIN_PASSWORD = 'theme-e2e-admin-pass'
const SHARE_PASSWORD = 'theme-share-pass'
let appServer = null
let browser = null
const consoleErrors = []

function pageGuard(page, label) {
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(`${label}: ${message.text()}`) })
  page.on('pageerror', (error) => consoleErrors.push(`${label}: ${error.stack || String(error)}`))
}

const themeOf = (page) => page.evaluate(() => document.documentElement.getAttribute('data-theme'))
const storedTheme = (page) => page.evaluate(() => { try { return localStorage.getItem('tushuo.theme') } catch { return null } })

async function expectTheme(page, expected, label) {
  assert.equal(await themeOf(page), expected, `${label}: data-theme should be ${expected}`)
  const scheme = await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme || document.documentElement.style.colorScheme)
  assert.ok(String(scheme).includes(expected), `${label}: color-scheme should include ${expected}, got ${scheme}`)
}

async function assertNoHorizontalOverflow(page, label) {
  const widths = await page.evaluate(() => ({
    inner: window.innerWidth,
    doc: document.documentElement.scrollWidth,
    body: document.body.scrollWidth
  }))
  assert.ok(widths.doc <= widths.inner && widths.body <= widths.inner, `${label}: horizontal overflow ${JSON.stringify(widths)}`)
}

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

  // Seed one project with one drawing + password-protected share link.
  const loginRes = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'tushuo', password: ADMIN_PASSWORD })
  })
  assert.equal(loginRes.status, 200)
  const cookie = (loginRes.headers.getSetCookie?.() || []).find((entry) => entry.startsWith('tushuo_session=')).split(';')[0]
  const created = await (await fetch(`${base}/api/projects`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify({ title: '主题回归 · 项目' })
  })).json()
  const projectId = created.project.id
  const form = new FormData()
  form.append('file', new Blob([readFileSync(path.join(ROOT, 'demo', 'tea-bar-sample.dxf'))], { type: 'application/octet-stream' }), 'tea-bar-sample.dxf')
  const uploaded = await fetch(`${base}/api/projects/${projectId}/drawings`, { method: 'POST', headers: { cookie }, body: form })
  assert.equal(uploaded.status, 201, await uploaded.text())
  const shareRes = await (await fetch(`${base}/api/projects/${projectId}/shares`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify({ label: '主题回归分享', password: SHARE_PASSWORD, expiresAt: new Date(Date.now() + 7 * 86400 * 1000).toISOString() })
  })).json()
  const shareToken = shareRes.share.token

  browser = await chromium.launch({ headless: true, executablePath: findBrowser(), args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  // colorScheme: 'light' proves the first-visit default is dark and does NOT follow the system.
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN', colorScheme: 'light' })
  const page = await context.newPage()
  pageGuard(page, 'desktop')

  // 1. Login page: first visit is dark even though the OS prefers light.
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="login-username"]', { timeout: 20000 })
  await expectTheme(page, 'dark', 'login first visit')
  assert.equal(await storedTheme(page), null, 'first visit must not force-write a theme choice')
  const toggle = page.locator('[data-testid="theme-toggle"]').first()
  await toggle.waitFor({ state: 'visible' })
  assert.ok((await toggle.getAttribute('aria-label') || '').includes('浅色'), 'dark mode toggle should offer switching to light')
  const box = await toggle.boundingBox()
  assert.ok(box && box.width >= 44 && box.height >= 44, `theme toggle must be at least 44px, got ${JSON.stringify(box)}`)
  await page.screenshot({ path: path.join(ARTIFACTS, 'theme-01-login-dark.png') })

  // 2. Light switch persists the choice across reload; switching back to dark also works.
  await toggle.click()
  await expectTheme(page, 'light', 'login after switch')
  assert.equal(await storedTheme(page), 'light')
  assert.ok((await page.locator('[data-testid="theme-toggle"]').first().getAttribute('aria-label') || '').includes('深色'))
  await page.screenshot({ path: path.join(ARTIFACTS, 'theme-02-login-light.png') })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="login-username"]', { timeout: 20000 })
  await expectTheme(page, 'light', 'login after reload')
  await page.locator('[data-testid="theme-toggle"]').first().click()
  await expectTheme(page, 'dark', 'login switched back')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="login-username"]', { timeout: 20000 })
  await expectTheme(page, 'dark', 'login dark after reload')

  // 3. Login, home theme toggle works and switches both ways.
  await page.locator('[data-testid="admin-entry-toggle"]').click()
  await page.locator('[data-testid="login-username"]').fill('tushuo')
  await page.locator('[data-testid="login-password"]').fill(ADMIN_PASSWORD)
  await page.locator('[data-testid="login-submit"]').click()
  await page.waitForSelector('[data-testid="home-header"]', { timeout: 20000 })
  await page.waitForSelector('[data-testid="project-card"]', { timeout: 20000 })
  await page.waitForSelector('[data-testid="theme-toggle"]')
  await expectTheme(page, 'dark', 'home after login')
  assert.equal(await page.locator('.home-how').count(), 0, 'account home must not show the old HOW IT WORKS marketing block')
  assert.equal(await page.getByText('三步，不讲 CAD 术语。').count(), 0, 'account home must not show the old three-card copy')
  await page.locator('[data-testid="home-header"] [data-testid="theme-toggle"]').click()
  await expectTheme(page, 'light', 'home after switch')
  assert.equal(await storedTheme(page), 'light')
  await page.screenshot({ path: path.join(ARTIFACTS, 'theme-03-home-light.png') })
  // The light theme is graphite-light, not the dark palette: body background is cold grey-white.
  const lightBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  assert.equal(lightBg, 'rgb(242, 244, 247)', `light theme body should be graphite light, got ${lightBg}`)
  await page.locator('[data-testid="home-header"] [data-testid="theme-toggle"]').click()
  await expectTheme(page, 'dark', 'home back to dark')
  await page.screenshot({ path: path.join(ARTIFACTS, 'theme-04-home-dark.png') })

  // 4. Workspace: toggle reachable; reload keeps dark; switch to light persists.
  await page.locator('[data-testid="project-card"] .project-card-main').click()
  await page.waitForSelector('[data-testid="workspace"]', { timeout: 30000 })
  const wsToggle = page.locator('[data-testid="workspace"] [data-testid="theme-toggle"]')
  await wsToggle.waitFor({ state: 'visible' })
  await expectTheme(page, 'dark', 'workspace default')
  {
    const reviewTitle = await page.locator('.side-panel .panel-title h2').innerText()
    assert.ok(reviewTitle.includes('审阅意见'), `review inspector should be titled 审阅意见, got: ${reviewTitle}`)
    assert.equal(await page.getByText('WHITEBOARD').count(), 0, 'legacy WHITEBOARD eyebrow must be gone')
  }
  await wsToggle.click()
  await expectTheme(page, 'light', 'workspace light')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="workspace"]', { timeout: 30000 })
  await expectTheme(page, 'light', 'workspace reload keeps light')
  await page.locator('[data-testid="workspace"] [data-testid="theme-toggle"]').click()
  await expectTheme(page, 'dark', 'workspace back to dark')
  await page.screenshot({ path: path.join(ARTIFACTS, 'theme-05-workspace-dark.png') })

  // 5. Admin console has the toggle and respects the stored theme.
  await page.goto(`${base}/admin`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="admin-page"]', { timeout: 20000 })
  await expectTheme(page, 'dark', 'admin default from storage')
  const adminToggle = page.locator('[data-testid="theme-toggle"]').first()
  await adminToggle.waitFor({ state: 'visible' })
  await adminToggle.click()
  await expectTheme(page, 'light', 'admin light')
  await page.screenshot({ path: path.join(ARTIFACTS, 'theme-06-admin-light.png') })
  await adminToggle.click()
  await expectTheme(page, 'dark', 'admin back to dark')

  // 6. Public share password gate (fresh browser context has no session / storage).
  const shareContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  const sharePage = await shareContext.newPage()
  pageGuard(sharePage, 'public-share')
  await sharePage.goto(`${base}/s/${shareToken}`, { waitUntil: 'domcontentloaded' })
  await sharePage.waitForSelector('[data-testid="public-share-gate"]', { timeout: 20000 })
  await expectTheme(sharePage, 'dark', 'share gate first visit')
  const shareToggle = sharePage.locator('[data-testid="public-share-gate"] [data-testid="theme-toggle"]')
  await shareToggle.click()
  await expectTheme(sharePage, 'light', 'share gate light')
  await sharePage.screenshot({ path: path.join(ARTIFACTS, 'theme-07-public-share-light.png') })
  await sharePage.locator('[data-testid="share-password"]').fill(SHARE_PASSWORD)
  await sharePage.locator('[data-testid="share-unlock-submit"]').click()
  await sharePage.waitForSelector('[data-testid="workspace"]', { timeout: 30000 })
  await expectTheme(sharePage, 'light', 'public workspace inherits light')
  await sharePage.waitForSelector('[data-testid="workspace"] [data-testid="theme-toggle"]', { state: 'visible' })
  await shareContext.close()

  // 7. Mobile 390×844: both themes reachable, no horizontal overflow.
  const storage = await context.storageState()
  const mobileContext = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1,
    locale: 'zh-CN', storageState: storage
  })
  await mobileContext.addInitScript(() => { try { localStorage.setItem('tushuo.theme', 'light') } catch { /* ignore */ } })
  const mobilePage = await mobileContext.newPage()
  pageGuard(mobilePage, 'mobile')
  await mobilePage.goto(`${base}/`, { waitUntil: 'domcontentloaded' })
  await mobilePage.waitForSelector('[data-testid="home-header"]', { timeout: 20000 })
  await mobilePage.waitForSelector('[data-testid="project-card"]', { timeout: 20000 })
  await expectTheme(mobilePage, 'light', 'mobile home light')
  await assertNoHorizontalOverflow(mobilePage, 'mobile home light')
  await mobilePage.screenshot({ path: path.join(ARTIFACTS, 'theme-08-mobile-home-light.png') })
  await mobilePage.locator('[data-testid="project-card"] .project-card-main').click()
  await mobilePage.waitForSelector('[data-testid="workspace"]', { timeout: 30000 })
  await expectTheme(mobilePage, 'light', 'mobile workspace light')
  const mobileToggle = mobilePage.locator('[data-testid="workspace"] [data-testid="theme-toggle"]')
  await mobileToggle.waitFor({ state: 'visible' })
  const mobileBox = await mobileToggle.boundingBox()
  assert.ok(mobileBox && mobileBox.width >= 44 && mobileBox.height >= 44, `mobile theme toggle should be 44px, got ${JSON.stringify(mobileBox)}`)
  await assertNoHorizontalOverflow(mobilePage, 'mobile workspace light')
  await mobilePage.screenshot({ path: path.join(ARTIFACTS, 'theme-09-mobile-workspace-light.png') })
  await mobileToggle.click()
  await expectTheme(mobilePage, 'dark', 'mobile workspace dark')
  await assertNoHorizontalOverflow(mobilePage, 'mobile workspace dark')
  await mobilePage.screenshot({ path: path.join(ARTIFACTS, 'theme-10-mobile-workspace-dark.png') })
  await mobileContext.close()

  assert.equal(consoleErrors.length, 0, `console errors: ${consoleErrors.join('\n')}`)
  console.log('[theme-e2e] PASS: dark default, manual light/dark persistence, all surfaces reachable, mobile no overflow.')
} finally {
  if (browser) await browser.close()
  if (appServer) await new Promise((resolve) => appServer.close(resolve))
  rmSync(dataDir, { recursive: true, force: true })
}
