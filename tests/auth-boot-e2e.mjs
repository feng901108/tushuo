/**
 * 登录闪烁回归（auth boot）：
 *
 * 已登录用户刷新时，在 `/api/auth/status` 返回前不应看到登录页。AccessGate 在
 * status 未完成前只渲染中性的启动页 [data-testid="auth-boot"]（品牌 + 加载器 +
 * 正在打开工作台，无任何登录表单 / “登录”文案，保留 ThemeToggle）；status
 * 返回 authenticated=true 后直接进首页，未登录才显示登录页；失败态可重试。
 *
 * 用 Playwright route 人为延迟 /api/auth/status，并用 MutationObserver 记录整个
 * 生命周期里 login-screen / login-form 是否曾进入 DOM（不只是最终状态）。
 *
 * 运行：node tests/auth-boot-e2e.mjs（需先 pnpm build）
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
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
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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

// Records whether the login screen / login form / boot screen ever hit the DOM
// during the whole navigation (init script + MutationObserver).
const PROBE_SCRIPT = () => {
  const probe = { boot: false, loginScreen: false, loginForm: false, sawLoginText: false }
  const w = window
  w.__tushuoBootProbe = probe
  const scan = () => {
    if (document.querySelector('[data-testid="auth-boot"]')) probe.boot = true
    if (document.querySelector('.login-screen, [data-testid="access-gate"]')) probe.loginScreen = true
    if (document.querySelector('[data-testid="login-form"]')) probe.loginForm = true
    if (document.querySelector('.login-panel-title')) probe.sawLoginText = true
  }
  document.addEventListener('DOMContentLoaded', () => {
    scan()
    new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true })
  })
}

const port = await freePort()
const base = `http://127.0.0.1:${port}`
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'tushuo-auth-boot-e2e-'))
const ADMIN_PASSWORD = 'auth-boot-e2e-admin-pass'
let appServer = null
let browser = null
const consoleErrors = []

function pageGuard(page, label) {
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(`${label}: ${message.text()}`) })
  page.on('pageerror', (error) => consoleErrors.push(`${label}: ${error.stack || String(error)}`))
}

async function statusDelay(page, ms) {
  await page.route('**/api/auth/status', async (route) => {
    await sleep(ms)
    await route.continue()
  })
}

const probeOf = (page) => page.evaluate(() => window.__tushuoBootProbe)

async function assertBootClean(page, label) {
  assert.equal(await page.locator('[data-testid="auth-boot"]').count(), 1, `${label}: auth-boot should be mounted`)
  assert.equal(await page.locator('[data-testid="access-gate"]').count(), 0, `${label}: login screen must not be in the DOM during boot`)
  assert.equal(await page.locator('[data-testid="login-form"]').count(), 0, `${label}: login form must not be in the DOM during boot`)
  assert.equal(await page.locator('[data-testid="login-phone"]').count(), 0, `${label}: no phone login input during boot`)
  assert.equal(await page.locator('.login-screen').count(), 0, `${label}: no .login-screen during boot`)
  const text = await page.locator('[data-testid="auth-boot"]').innerText()
  assert.match(text, /正在打开工作台/, `${label}: boot copy should say 正在打开工作台`)
  assert.ok(!text.includes('登录'), `${label}: boot screen must not contain 登录 wording: ${JSON.stringify(text)}`)
  assert.ok(!text.includes('欢迎回来') && !text.includes('手机号'), `${label}: boot must not look like the login form`)
  const toggle = page.locator('[data-testid="auth-boot"] [data-testid="theme-toggle"]')
  assert.equal(await toggle.isVisible(), true, `${label}: ThemeToggle must stay on the boot screen`)
}

try {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(ADMIN_PASSWORD, salt, 64)
  const app = createApp({
    dataDir,
    distDir: path.join(ROOT, 'dist'),
    accessConfig: {
      username: 'tushuo',
      passwordHash: `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`,
      sessionSecret: crypto.randomBytes(32).toString('base64url'),
      sessionDays: 7
    }
  })
  appServer = app.listen(port, '127.0.0.1')
  await once(appServer, 'listening')

  // Real session cookie (same login endpoint the UI uses).
  const loginRes = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'tushuo', password: ADMIN_PASSWORD })
  })
  assert.equal(loginRes.status, 200, 'API login should succeed')
  const cookie = (loginRes.headers.getSetCookie?.() || []).find((entry) => entry.startsWith('tushuo_session='))
  assert.ok(cookie, 'login should set tushuo_session cookie')
  const [cookieName, cookieValue] = cookie.split(';')[0].split('=')

  browser = await chromium.launch({ headless: true, executablePath: findBrowser(), args: ['--no-sandbox', '--disable-dev-shm-usage'] })

  // ---------------------------------------------------------------------------
  // 1. Signed-in cookie + delayed /api/auth/status: boot first, never the login page,
  //    then the authenticated home. Also repeat on reload (the user's complaint).
  // ---------------------------------------------------------------------------
  const authed = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  await authed.addCookies([{ name: cookieName, value: cookieValue, url: base }])
  await authed.addInitScript(PROBE_SCRIPT)
  const authedPage = await authed.newPage()
  pageGuard(authedPage, 'signed-in')
  await statusDelay(authedPage, 900)

  await authedPage.goto(`${base}/`, { waitUntil: 'domcontentloaded' })
  await authedPage.waitForSelector('[data-testid="auth-boot"]', { timeout: 5000 })
  await assertBootClean(authedPage, 'signed-in first load')
  assert.equal(await authedPage.getAttribute('[data-testid="auth-boot"]', 'data-state'), 'loading')
  await authedPage.screenshot({ path: path.join(ARTIFACTS, 'auth-boot-01-loading.png') })
  await authedPage.waitForSelector('[data-testid="home-header"]', { timeout: 20000 })
  await authedPage.waitForSelector('[data-testid="home-account"]', { timeout: 10000 })
  assert.equal(await authedPage.locator('[data-testid="auth-boot"]').count(), 0, 'boot screen should be gone once status returned')
  assert.equal(await authedPage.locator('[data-testid="access-gate"]').count(), 0, 'signed-in user must never land on the login screen')
  {
    const probe = await probeOf(authedPage)
    assert.equal(probe.boot, true, 'boot screen should have been seen')
    assert.equal(probe.loginScreen, false, 'login screen must never have entered the DOM for a signed-in refresh')
    assert.equal(probe.loginForm, false, 'login form must never have entered the DOM for a signed-in refresh')
    assert.equal(probe.sawLoginText, false, 'login title must never have entered the DOM for a signed-in refresh')
  }
  console.log('[auth-boot-e2e] signed-in first load: boot → home, login page never rendered')

  // Reload (exactly what users do): same guarantee.
  await authedPage.reload({ waitUntil: 'domcontentloaded' })
  await authedPage.waitForSelector('[data-testid="auth-boot"]', { timeout: 5000 })
  await assertBootClean(authedPage, 'signed-in reload')
  await authedPage.waitForSelector('[data-testid="home-header"]', { timeout: 20000 })
  {
    const probe = await probeOf(authedPage)
    assert.equal(probe.boot, true)
    assert.equal(probe.loginScreen, false, 'login screen must not flash on a signed-in reload')
    assert.equal(probe.loginForm, false, 'login form must not flash on a signed-in reload')
  }
  console.log('[auth-boot-e2e] signed-in reload: boot → home, no login flash')
  await authed.close()

  // ---------------------------------------------------------------------------
  // 2. Signed-out (also with fake localStorage): delayed status → boot → login page;
  //    then the normal emergency-admin login still works.
  // ---------------------------------------------------------------------------
  const anon = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  await anon.addInitScript(PROBE_SCRIPT)
  // localStorage must never be able to impersonate a session.
  await anon.addInitScript(() => {
    try {
      localStorage.setItem('tushuo.account', JSON.stringify({ displayName: 'faker', id: 'fake', role: 'admin' }))
      localStorage.setItem('tushuo.authenticated', 'true')
      localStorage.setItem('tushuo.session', 'fake-session')
    } catch { /* ignore */ }
  })
  const anonPage = await anon.newPage()
  pageGuard(anonPage, 'signed-out')
  await statusDelay(anonPage, 900)

  await anonPage.goto(`${base}/`, { waitUntil: 'domcontentloaded' })
  await anonPage.waitForSelector('[data-testid="auth-boot"]', { timeout: 5000 })
  await assertBootClean(anonPage, 'signed-out boot')
  // Even with faked localStorage, no authenticated UI may appear before/without status.
  assert.equal(await anonPage.locator('[data-testid="home-header"]').count(), 0, 'localStorage must not fake an authenticated session')
  await anonPage.waitForSelector('[data-testid="login-phone"]', { timeout: 20000 })
  assert.equal(await anonPage.locator('[data-testid="auth-boot"]').count(), 0, 'boot should give way to the login page once status says signed out')
  assert.equal(await anonPage.locator('[data-testid="home-header"]').count(), 0, 'signed-out visitor must not reach the home page')
  {
    const probe = await probeOf(anonPage)
    assert.equal(probe.boot, true)
    assert.equal(probe.loginForm, true, 'login form should appear after status for signed-out visitors')
    assert.equal(probe.loginScreen, true)
  }
  await anonPage.screenshot({ path: path.join(ARTIFACTS, 'auth-boot-02-login-after-boot.png') })
  // Normal login still works (admin emergency entry → password → home).
  await anonPage.locator('[data-testid="admin-entry-toggle"]').click()
  await anonPage.locator('[data-testid="login-username"]').fill('tushuo')
  await anonPage.locator('[data-testid="login-password"]').fill(ADMIN_PASSWORD)
  await anonPage.locator('[data-testid="login-submit"]').click()
  await anonPage.waitForSelector('[data-testid="home-header"]', { timeout: 20000 })
  await anonPage.waitForSelector('[data-testid="home-account"]', { timeout: 10000 })
  console.log('[auth-boot-e2e] signed-out: boot → login page; localStorage cannot fake a session; normal login works')
  await anon.close()

  // ---------------------------------------------------------------------------
  // 3. Status failure: neutral error boot with retry; retry recovers into home.
  // ---------------------------------------------------------------------------
  const retryCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  await retryCtx.addCookies([{ name: cookieName, value: cookieValue, url: base }])
  await retryCtx.addInitScript(PROBE_SCRIPT)
  const retryPage = await retryCtx.newPage()
  // The deliberately simulated 500 shows up as a browser console resource error;
  // ignore only that one, everything else still counts as a regression.
  retryPage.on('console', (message) => {
    if (message.type() === 'error' && !/status of 500/.test(message.text())) consoleErrors.push(`retry: ${message.text()}`)
  })
  retryPage.on('pageerror', (error) => consoleErrors.push(`retry: ${error.stack || String(error)}`))
  let failuresLeft = 1
  await retryPage.route('**/api/auth/status', async (route) => {
    if (failuresLeft > 0) {
      failuresLeft -= 1
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'simulated status failure' }) })
      return
    }
    await sleep(250)
    await route.continue()
  })
  await retryPage.goto(`${base}/`, { waitUntil: 'domcontentloaded' })
  await retryPage.waitForSelector('[data-testid="auth-boot"][data-state="error"]', { timeout: 10000 })
  assert.equal(await retryPage.locator('[data-testid="access-gate"]').count(), 0, 'status error must not fall back to the login form')
  assert.equal(await retryPage.locator('[data-testid="login-form"]').count(), 0)
  assert.equal(await retryPage.locator('[data-testid="auth-boot-retry"]').isVisible(), true, 'retry button should be available on the error boot')
  await retryPage.screenshot({ path: path.join(ARTIFACTS, 'auth-boot-03-error-retry.png') })
  await retryPage.locator('[data-testid="auth-boot-retry"]').click()
  await retryPage.waitForSelector('[data-testid="home-header"]', { timeout: 20000 })
  await retryPage.waitForSelector('[data-testid="home-account"]', { timeout: 10000 })
  console.log('[auth-boot-e2e] status error: neutral error + retry recovers into home')
  await retryCtx.close()

  assert.equal(consoleErrors.length, 0, `console errors: ${consoleErrors.join('\n')}`)
  console.log('[auth-boot-e2e] PASS: no login flash while auth status is pending; boot neutral; signed-in goes straight to home; signed-out login + retry work.')
} finally {
  if (browser) await browser.close()
  if (appServer) await new Promise((resolve) => appServer.close(resolve))
  rmSync(dataDir, { recursive: true, force: true })
}
