/**
 * 账号体系浏览器回归：管理员应急登录 → 新建客户并分配项目 →
 * 客户密码登录/批注 → 管理员权限被拒 → 飞书登录（本地 mock OAuth）→ 团队成员。
 * 需要真实 Chrome；运行：node tests/accounts-e2e.mjs
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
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
  try {
    const bundled = chromium.executablePath()
    if (bundled && existsSync(bundled)) return bundled
  } catch { /* ignore */ }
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
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'tushuo-accounts-e2e-'))
const ADMIN_PASSWORD = 'accounts-e2e-admin-pass'
let appServer = null
let mockServer = null
let browser = null
const consoleErrors = []
let adminCookie = ''
let projectId = ''
let clientUsername = 'client-e2e'
let clientPassword = ''

async function json(pathname, { cookie, method = 'GET', body } = {}) {
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  })
  const text = await response.text()
  let data = null
  try { data = JSON.parse(text) } catch { /* ignore */ }
  return { response, status: response.status, data, text }
}

async function loginApi(username, password) {
  const response = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  })
  assert.equal(response.status, 200, `API login for ${username} failed: ${await response.text()}`)
  return (response.headers.getSetCookie?.() || []).find((entry) => entry.startsWith('tushuo_session=')).split(';')[0]
}

async function waitSaved(page, timeout = 20000) {
  await page.waitForFunction(
    () => document.querySelector('[data-testid="save-status"]')?.textContent?.includes('已自动保存'),
    null,
    { timeout }
  )
}

async function loginThroughUi(page, { admin = false, username, password }) {
  await page.waitForSelector('[data-testid="login-username"]')
  if (admin) await page.locator('[data-testid="admin-entry-toggle"]').click()
  await page.locator('[data-testid="login-username"]').fill(username)
  await page.locator('[data-testid="login-password"]').fill(password)
  await page.locator('[data-testid="login-submit"]').click()
  await page.waitForSelector('[data-testid="home-header"], .home-header', { timeout: 20000 })
}

try {
  // 本地飞书 OAuth mock：授权页直接带 code 回跳，token/user_info 返回本租户同事。
  mockServer = createHttpServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      const u = new URL(req.url, 'http://mock.local')
      res.setHeader('Content-Type', 'application/json')
      if (u.pathname === '/open-apis/authen/v1/authorize') {
        const redirect = u.searchParams.get('redirect_uri') || ''
        const state = u.searchParams.get('state') || ''
        const target = new URL(redirect)
        target.searchParams.set('code', 'good')
        target.searchParams.set('state', state)
        res.writeHead(302, { Location: target.toString() })
        res.end()
        return
      }
      if (u.pathname === '/open-apis/authen/v2/oauth/token') {
        let body = {}
        try { body = JSON.parse(raw) } catch { /* ignore */ }
        res.end(JSON.stringify({ code: 0, access_token: `token-${body.code || 'good'}` }))
        return
      }
      if (u.pathname === '/open-apis/authen/v1/user_info') {
        if (req.headers.authorization !== 'Bearer token-good') {
          res.statusCode = 401
          res.end(JSON.stringify({ code: 401 }))
          return
        }
        res.end(JSON.stringify({
          code: 0,
          data: { open_id: 'ou_e2e_team', union_id: 'on_e2e_team', tenant_key: 'tk_e2e', name: '飞书同事乙' }
        }))
        return
      }
      res.statusCode = 404
      res.end(JSON.stringify({ code: 404 }))
    })
  })
  mockServer.listen(0, '127.0.0.1')
  await once(mockServer, 'listening')
  const mockOrigin = `http://127.0.0.1:${mockServer.address().port}`

  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(ADMIN_PASSWORD, salt, 64)
  const app = createApp({
    dataDir,
    distDir: path.join(ROOT, 'dist'),
    accessConfig: {
      username: 'tushuo', passwordHash: `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`,
      sessionSecret: crypto.randomBytes(32).toString('base64url'), sessionDays: 7
    },
    feishuConfig: {
      appId: 'cli_e2e_accounts', appSecret: 'secret', redirectUri: `${base}/api/auth/feishu/callback`,
      apiBase: mockOrigin, tenantKey: 'tk_e2e'
    }
  })
  appServer = app.listen(port, '127.0.0.1')
  await once(appServer, 'listening')

  // 先用 API 种一个带图纸的项目，后面通过界面验证管理员和客户视角。
  adminCookie = await loginApi('tushuo', ADMIN_PASSWORD)
  let result = await json('/api/projects', { cookie: adminCookie, method: 'POST', body: { title: '客户方案 · E2E' } })
  assert.equal(result.status, 201, result.text)
  projectId = result.data.project.id
  const drawing = new FormData()
  drawing.append('file', new Blob([await (await import('node:fs/promises')).readFile(path.join(ROOT, 'demo', 'tea-bar-sample.dxf'))], { type: 'application/octet-stream' }), 'tea-bar-sample.dxf')
  let uploaded = await fetch(`${base}/api/projects/${projectId}/drawing`, { method: 'POST', headers: { cookie: adminCookie }, body: drawing })
  assert.equal(uploaded.status, 200, await uploaded.text())

  browser = await chromium.launch({ headless: true, executablePath: findBrowser(), args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' })
  const page = await context.newPage()
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()) })
  page.on('pageerror', (error) => consoleErrors.push(error.stack || String(error)))

  // 1. 登录页：客户密码 + 飞书入口 + 管理员应急入口。
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="feishu-login"]', { timeout: 20000 })
  assert.equal(await page.locator('[data-testid="feishu-login"]').isEnabled(), true)
  assert.match(await page.locator('.access-gate-method').innerText(), /内部团队/)
  await page.screenshot({ path: path.join(ARTIFACTS, 'auth-01-login.png'), fullPage: true })
  console.log('[accounts-e2e] login screen ok')

  // 2. 管理员应急入口登录 → 首页 → 管理后台。
  await loginThroughUi(page, { admin: true, username: 'tushuo', password: ADMIN_PASSWORD })
  await page.waitForSelector('[data-testid="admin-link"]', { timeout: 20000 })
  await page.waitForSelector('[data-testid="project-card"]', { timeout: 20000 })
  await page.screenshot({ path: path.join(ARTIFACTS, 'auth-02-team-home.png'), fullPage: true })
  await page.locator('[data-testid="admin-link"]').click()
  await page.waitForSelector('[data-testid="admin-page"]')
  await page.waitForSelector('.admin-empty, .client-card', { timeout: 20000 })
  await page.screenshot({ path: path.join(ARTIFACTS, 'auth-03-admin-clients-empty.png'), fullPage: true })

  // 3. 新建客户账号并分配项目；密码由服务器生成。
  await page.locator('[data-testid="admin-create-client"]').click()
  await page.waitForSelector('.admin-client-modal')
  await page.locator('[data-testid="client-display-name"]').fill('合作方 · 李工')
  await page.locator('[data-testid="client-username"]').fill(clientUsername)
  await page.locator('.admin-field').filter({ hasText: '单位 / 备注' }).locator('input').fill('景观合作工作室')
  await page.locator('.admin-project-option input').first().check()
  await page.screenshot({ path: path.join(ARTIFACTS, 'auth-04-admin-create-client.png'), fullPage: true })
  await page.locator('[data-testid="client-save"]').click()
  await page.waitForSelector('.admin-credentials-modal', { timeout: 20000 })
  clientPassword = (await page.locator('.credential-password').innerText()).trim()
  assert.ok(clientPassword.length >= 10)
  await page.screenshot({ path: path.join(ARTIFACTS, 'auth-05-admin-credentials.png'), fullPage: true })
  await page.locator('.admin-credentials-modal .modal-close').click()
  await page.waitForSelector('[data-testid="client-card"]', { timeout: 20000 })
  await page.waitForFunction(() => document.querySelector('.admin-toast') === null, null, { timeout: 5000 }).catch(() => {})
  await page.screenshot({ path: path.join(ARTIFACTS, 'auth-06-admin-clients.png'), fullPage: true })
  assert.match(await page.locator('[data-testid="client-card"]').innerText(), /合作方 · 李工/)
  assert.match(await page.locator('[data-testid="client-card"]').innerText(), /客户方案 · E2E/)
  console.log('[accounts-e2e] admin create client + assignment ok')

  // 4. 退出管理员，客户账号登录：只看分配项目、能加批注、不能改图/进后台。
  await page.locator('.admin-header a.btn').click()
  await page.waitForSelector('[data-testid="home-logout"]', { timeout: 20000 })
  await page.locator('[data-testid="home-logout"]').click()
  await page.waitForSelector('[data-testid="login-username"]', { timeout: 20000 })
  await page.locator('[data-testid="login-username"]').fill(clientUsername)
  await page.locator('[data-testid="login-password"]').fill(clientPassword)
  await page.locator('[data-testid="login-submit"]').click()
  await page.waitForSelector('[data-testid="project-card"]', { timeout: 20000 })
  assert.equal(await page.locator('[data-testid="home-upload-button"]').count(), 0, '客户首页不能上传新项目')
  assert.equal(await page.locator('[data-testid="admin-link"]').count(), 0, '客户首页不能看到后台入口')
  assert.match(await page.locator('.client-pass').innerText(), /合作方 · 李工/)
  await page.screenshot({ path: path.join(ARTIFACTS, 'auth-07-client-home.png'), fullPage: true })

  await page.locator('[data-testid="project-card"]').click()
  await page.waitForSelector('[data-testid="workspace"]', { timeout: 20000 })
  await page.waitForSelector('[data-testid="board-overlay"]', { timeout: 120000 })
  await page.waitForTimeout(500)
  assert.equal(await page.locator('[data-testid="project-title-input"]').count(), 0, '客户不能改项目名')
  assert.equal(await page.locator('[data-testid="share-button"]').count(), 0, '客户没有分享按钮')
  assert.equal(await page.locator('.commenter-badge').count(), 1)
  if (!(await page.locator('.side-panel').evaluate((el) => el.classList.contains('is-open')))) {
    await page.locator('[data-testid="panel-toggle"]').click()
    await page.waitForTimeout(350)
  }
  assert.equal(await page.locator('[data-testid="add-note"]').count(), 1, '客户可以添加批注')
  assert.equal(await page.locator('[data-testid="replace-drawing"]').count(), 0, '客户不能更换图纸')
  await page.locator('[data-testid="add-note"]').click()
  await page.waitForSelector('[data-testid="placement-shield"]')
  const stage = await page.locator('[data-testid="stage"]').boundingBox()
  assert.ok(stage)
  await page.mouse.click(stage.x + stage.width * 0.35, stage.y + stage.height * 0.42)
  await page.waitForSelector('[data-testid="detail-title-input"]', { timeout: 15000 })
  await page.locator('[data-testid="detail-title-input"]').fill('客户意见：入口坡道')
  await page.locator('#detail-body-input').fill('这里需要无障碍坡道，请确认坡度。')
  await waitSaved(page)
  await page.screenshot({ path: path.join(ARTIFACTS, 'auth-08-client-annotate.png'), fullPage: true })

  const afterNote = await json(`/api/projects/${projectId}`, { cookie: adminCookie })
  assert.equal(afterNote.status, 200)
  assert.ok(afterNote.data.project.items.some((item) => item.title === '客户意见：入口坡道'))
  console.log('[accounts-e2e] client project scope + annotation ok')

  await page.goto(`${base}/admin`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.admin-denied', { timeout: 20000 })
  assert.match(await page.locator('.admin-denied').innerText(), /需要管理员权限/)
  console.log('[accounts-e2e] client admin page denied ok')

  // 5. 飞书登录（mock OAuth）：首次登录自动成为普通团队成员。
  await context.clearCookies()
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="feishu-login"]', { timeout: 20000 })
  await page.locator('[data-testid="feishu-login"]').click()
  await page.waitForSelector('[data-testid="home-account"]', { timeout: 30000 })
  await page.waitForSelector('[data-testid="project-card"]', { timeout: 20000 })
  assert.match(await page.locator('[data-testid="home-account"]').innerText(), /飞书同事乙/)
  assert.equal(await page.locator('[data-testid="admin-link"]').count(), 0, '新飞书成员默认不是管理员')
  await page.screenshot({ path: path.join(ARTIFACTS, 'auth-09-feishu-team-home.png'), fullPage: true })
  const overview = await json('/api/admin/overview', { cookie: adminCookie })
  assert.equal(overview.status, 200)
  assert.equal(overview.data.team.length, 1)
  assert.equal(overview.data.team[0].displayName, '飞书同事乙')
  console.log('[accounts-e2e] Feishu OAuth mock login ok')

  // 6. 管理员在团队成员 tab 看到字段；把飞书同事设为管理员后，后台入口出现。
  await context.clearCookies()
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' })
  await loginThroughUi(page, { admin: true, username: 'tushuo', password: ADMIN_PASSWORD })
  await page.locator('[data-testid="admin-link"]').click()
  await page.waitForSelector('[data-testid="admin-page"]')
  await page.locator('[data-testid="admin-tab-team"]').click()
  await page.waitForSelector('[data-testid="team-card"]', { timeout: 20000 })
  assert.match(await page.locator('[data-testid="team-card"]').innerText(), /飞书同事乙/)
  await page.locator('[data-testid="team-card"] select').selectOption('admin')
  await page.waitForSelector('.admin-toast', { timeout: 20000 })
  await page.screenshot({ path: path.join(ARTIFACTS, 'auth-10-admin-team.png'), fullPage: true })
  console.log('[accounts-e2e] admin team role control ok')

  assert.deepEqual(consoleErrors, [], `browser errors:\n${consoleErrors.join('\n')}`)
  console.log('\n[accounts-e2e] PASS: login, admin client management, client annotation and Feishu OAuth verified.')
} catch (error) {
  console.error('\n[accounts-e2e] FAILED:', error)
  if (browser) {
    try {
      const pages = browser.contexts().flatMap((ctx) => ctx.pages())
      for (let i = 0; i < pages.length; i += 1) {
        await pages[i].screenshot({ path: path.join(ARTIFACTS, `auth-failure-${i}.png`) }).catch(() => {})
      }
    } catch { /* ignore */ }
  }
  process.exitCode = 1
} finally {
  await browser?.close().catch(() => {})
  if (appServer) await new Promise((resolve) => { appServer.closeAllConnections?.(); appServer.close(resolve) })
  if (mockServer) await new Promise((resolve) => { mockServer.closeAllConnections?.(); mockServer.close(resolve) })
  await sleep(150)
  try { rmSync(dataDir, { recursive: true, force: true }) } catch { /* ignore */ }
}
