/**
 * 聚光账户中心一次性 SSO 回调测试（2026-12-24）
 *
 * 主平台 exchange 用本地 mock（真实 HTTP）；图说侧走真实 createApp + 临时 dataDir。
 * 覆盖：team 按飞书 unionId 匹配、client 按 phone 匹配、显式 identityId 链接优先、
 * 只用身份允许的 kind、停用 / 无匹配 / 多匹配 / 类型不符都拒绝且不建号、
 * cookie 属性与 sessionVersion、失败不写 accounts.json、旧手机号 / 密码登录回归。
 */
import { describe, test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createApp } from '../server/index.mjs'

const ADMIN_PASSWORD = 'sso-admin-password-123'
const CLIENT_PASSWORD = 'sso-client-password-123'
const TEAM_ID = 'u_aaaaaaaaaaaa'
const CLIENT_ID = 'u_bbbbbbbbbbbb'
const CLIENT_B_ID = 'u_cccccccccccc'
const DISABLED_TEAM_ID = 'u_dddddddddddd'
const LINKED_CLIENT_ID = 'u_eeeeeeeeeeee'

let tmpDir, dataDir, accountsFile, server, origin, mockServer, mockOrigin
let accessConfig
let accountsStoreBefore
let exchangeCalls = []
let exchangeMode = 'ok'
let exchangeClaim = null

function hashPassword(password) {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(password, salt, 64)
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`
}

function claim(over = {}) {
  return {
    identityId: 'idn_team_1',
    appKey: 'tushuo',
    displayName: '测试身份',
    allowedKinds: ['team'],
    unionId: 'on_team_union_1',
    phone: null,
    ...over,
  }
}

async function ssoCallback(ticket, { next, headers = {} } = {}) {
  const params = new URLSearchParams()
  if (ticket !== undefined) params.set('ticket', ticket)
  if (next !== undefined) params.set('next', next)
  const response = await fetch(`${origin}/api/auth/sso/callback?${params}`, {
    redirect: 'manual',
    headers,
  })
  const setCookies = response.headers.getSetCookie?.() || []
  const session = setCookies.find((entry) => entry.startsWith('tushuo_session='))
  return {
    response,
    location: response.headers.get('location') || '',
    setCookies,
    cookie: session ? session.split(';')[0] : '',
    sessionCookieHeader: session || '',
  }
}

function decodeSessionCookie(cookie) {
  const value = cookie.split('=')[1]
  const payload = value.split('.')[0]
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
}

async function authStatus(cookie) {
  const response = await fetch(`${origin}/api/auth/status`, {
    headers: cookie ? { cookie } : {},
  })
  return { response, json: await response.json() }
}

before(async () => {
  tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'tushuo-sso-test-'))
  dataDir = path.join(tmpDir, 'data')
  await fsp.mkdir(dataDir, { recursive: true })
  accountsFile = path.join(dataDir, 'accounts.json')

  const now = new Date().toISOString()
  accountsStoreBefore = {
    version: 1,
    sessionSecret: crypto.randomBytes(32).toString('base64url'),
    sessionDays: 7,
    accounts: [
      {
        id: TEAM_ID, kind: 'team', role: 'member', status: 'active', displayName: '冯京',
        feishuOpenId: 'ou_team_1', feishuUnionId: 'on_team_union_1', feishuTenantKey: 'tk_test',
        createdAt: now, updatedAt: now, lastLoginAt: null, sessionVersion: 2,
      },
      {
        id: CLIENT_ID, kind: 'client', role: 'client', status: 'active', username: 'client-a',
        displayName: '金亮', phone: '17717150175', passwordHash: hashPassword(CLIENT_PASSWORD),
        projectIds: [], createdAt: now, updatedAt: now, lastLoginAt: null, sessionVersion: 1,
      },
      {
        id: CLIENT_B_ID, kind: 'client', role: 'client', status: 'active', username: 'client-b',
        displayName: '吕庆', phone: '15227292944',
        projectIds: [], createdAt: now, updatedAt: now, lastLoginAt: null, sessionVersion: 1,
      },
      {
        id: DISABLED_TEAM_ID, kind: 'team', role: 'member', status: 'disabled', displayName: '已停用团队',
        feishuUnionId: 'on_disabled_union',
        createdAt: now, updatedAt: now, lastLoginAt: null, sessionVersion: 1,
      },
      {
        id: LINKED_CLIENT_ID, kind: 'client', role: 'client', status: 'active', username: 'linked-client',
        displayName: '显式链接客户', phone: '13800009999', identityId: 'idn_linked_client',
        projectIds: [], createdAt: now, updatedAt: now, lastLoginAt: null, sessionVersion: 1,
      },
    ],
  }
  await fsp.writeFile(accountsFile, `${JSON.stringify(accountsStoreBefore, null, 2)}\n`, { mode: 0o600 })

  accessConfig = {
    username: 'tushuo',
    passwordHash: hashPassword(ADMIN_PASSWORD),
    sessionSecret: accountsStoreBefore.sessionSecret,
    sessionDays: 7,
  }

  // mock 主平台：POST /api/account/sso/exchange
  mockServer = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json')
      if (req.url !== '/api/account/sso/exchange' || req.method !== 'POST') {
        res.statusCode = 404
        res.end(JSON.stringify({ code: 404, message: 'not found' }))
        return
      }
      let body = null
      try { body = JSON.parse(raw) } catch { /* invalid */ }
      exchangeCalls.push(body)
      if (exchangeMode === 'error') {
        res.statusCode = 500
        res.end(JSON.stringify({ code: 500, message: 'upstream error' }))
        return
      }
      if (exchangeMode === 'reject' || !body || body.appKey !== 'tushuo' || !exchangeClaim) {
        res.statusCode = 401
        res.end(JSON.stringify({ code: 1159, message: '登录票据无效或已过期' }))
        return
      }
      res.end(JSON.stringify({ code: 0, message: 'success', data: exchangeClaim }))
    })
  })
  mockServer.listen(0, '127.0.0.1')
  await once(mockServer, 'listening')
  mockOrigin = `http://127.0.0.1:${mockServer.address().port}`

  const app = createApp({
    dataDir,
    accessConfig,
    accountsFile,
    ssoConfig: { exchangeUrl: `${mockOrigin}/api/account/sso/exchange` },
  })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  if (server) await new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve) })
  if (mockServer) await new Promise((resolve) => { mockServer.closeAllConnections?.(); mockServer.close(resolve) })
  if (tmpDir) await fsp.rm(tmpDir, { recursive: true, force: true })
})

describe('图说 · 聚光账户中心一次性 SSO', { concurrency: false }, () => {
  function setClaim(over = {}) {
    exchangeMode = 'ok'
    exchangeClaim = claim(over)
  }

  test('未登录仍为未认证；/api/auth/status 既有字段保持不变', async () => {
    const { json } = await authStatus()
    assert.deepEqual(json, {
      authEnabled: true,
      authenticated: false,
      account: null,
      feishuEnabled: false,
      smsEnabled: false,
    })
  })

  test('team：服务端兑换 ticket（appKey=tushuo）→ 按 feishuUnionId 匹配 → 既有 tushuo_session cookie', async () => {
    exchangeCalls = []
    setClaim({ identityId: 'idn_team_1', allowedKinds: ['team'], unionId: 'on_team_union_1', phone: null })
    const result = await ssoCallback('ticket-team-1', { next: '/admin' })
    assert.equal(result.response.status, 302)
    assert.equal(result.location, '/admin')
    assert.ok(result.cookie.startsWith('tushuo_session='))
    assert.match(result.sessionCookieHeader, /HttpOnly/)
    assert.match(result.sessionCookieHeader, /SameSite=Lax/)
    assert.match(result.sessionCookieHeader, /Path=\//)
    assert.match(result.sessionCookieHeader, /Max-Age=604800/)
    assert.equal(result.sessionCookieHeader.includes('Secure'), false, 'HTTP 本地请求不加 Secure')

    // 服务端拿 ticket 去主平台兑换，appKey 固定 tushuo；客户端没有传 identityId
    assert.deepEqual(exchangeCalls, [{ ticket: 'ticket-team-1', appKey: 'tushuo' }])

    // sessionVersion 沿用本地账号（2），不是重设
    const payload = decodeSessionCookie(result.cookie)
    assert.equal(payload.uid, TEAM_ID)
    assert.equal(payload.sv, 2)
    assert.ok(payload.exp > Date.now())

    const status = await authStatus(result.cookie)
    assert.equal(status.json.authenticated, true)
    assert.equal(status.json.account.id, TEAM_ID)
    assert.equal(status.json.account.kind, 'team')
  })

  test('client：按平台返回的 phone 匹配本地 client 账号（allowedKinds 只允许 client）', async () => {
    setClaim({
      identityId: 'idn_client_1',
      allowedKinds: ['client'],
      unionId: null,
      phone: '17717150175',
    })
    const result = await ssoCallback('ticket-client-1')
    assert.equal(result.response.status, 302)
    assert.equal(result.location, '/')
    assert.ok(result.cookie)
    const status = await authStatus(result.cookie)
    assert.equal(status.json.account.id, CLIENT_ID)
    assert.equal(status.json.account.kind, 'client')
    assert.equal(status.json.account.phone, '17717150175')
  })

  test('显式 identityId 链接优先（没有 unionId / phone 也能匹配）；仍校验 allowedKinds', async () => {
    setClaim({
      identityId: 'idn_linked_client',
      allowedKinds: ['client'],
      unionId: null,
      phone: null,
    })
    let result = await ssoCallback('ticket-linked-1')
    assert.equal(result.location, '/')
    assert.ok(result.cookie)
    const status = await authStatus(result.cookie)
    assert.equal(status.json.account.id, LINKED_CLIENT_ID)

    // 链接到的账号 kind=client，但平台身份只允许 team → 拒绝
    setClaim({ identityId: 'idn_linked_client', allowedKinds: ['team'], unionId: null, phone: null })
    result = await ssoCallback('ticket-linked-2')
    assert.equal(result.location, '/?loginError=sso_mismatch')
    assert.equal(result.cookie, '')
  })

  test('无匹配 → sso_unlinked；停用本地账号 → sso_disabled；不建号、不写 lastLoginAt', async () => {
    const before = await fsp.readFile(accountsFile, 'utf8')

    setClaim({ identityId: 'idn_unknown', allowedKinds: ['team'], unionId: 'on_unknown_union', phone: null })
    let result = await ssoCallback('ticket-unlinked')
    assert.equal(result.location, '/?loginError=sso_unlinked')
    assert.equal(result.cookie, '')

    setClaim({ identityId: 'idn_disabled', allowedKinds: ['team'], unionId: 'on_disabled_union', phone: null })
    result = await ssoCallback('ticket-disabled')
    assert.equal(result.location, '/?loginError=sso_disabled')
    assert.equal(result.cookie, '')

    const afterText = await fsp.readFile(accountsFile, 'utf8')
    const beforeStore = JSON.parse(before)
    const afterStore = JSON.parse(afterText)
    assert.equal(afterStore.accounts.length, beforeStore.accounts.length, '不得自动新建图说账号')
    assert.equal(afterStore.accounts.some((a) => a.id === 'idn_unknown'), false)
    assert.equal(
      afterStore.accounts.find((a) => a.id === DISABLED_TEAM_ID).lastLoginAt,
      null,
      '停用账号不应被登录',
    )
  })

  test('同时匹配到 team 与 client 两个本地账号 → sso_ambiguous，不猜、不登录', async () => {
    setClaim({
      identityId: 'idn_both_1',
      allowedKinds: ['team', 'client'],
      unionId: 'on_team_union_1',
      phone: '17717150175',
    })
    const result = await ssoCallback('ticket-ambiguous')
    assert.equal(result.location, '/?loginError=sso_ambiguous')
    assert.equal(result.cookie, '')
  })

  test('平台拒绝 / 上游错误 / 缺 ticket → sso_invalid；不签发 cookie', async () => {
    exchangeMode = 'reject'
    exchangeClaim = null
    let result = await ssoCallback('ticket-rejected')
    assert.equal(result.location, '/?loginError=sso_invalid')
    assert.equal(result.cookie, '')

    exchangeMode = 'error'
    result = await ssoCallback('ticket-upstream-error')
    assert.equal(result.location, '/?loginError=sso_invalid')
    assert.equal(result.cookie, '')

    exchangeMode = 'ok'
    result = await ssoCallback(undefined)
    assert.equal(result.location, '/?loginError=sso_invalid')
    assert.equal(result.cookie, '')
  })

  test('next 只允许站内安全路径（防开放重定向）；HTTPS 转发时 cookie 加 Secure', async () => {
    setClaim({ identityId: 'idn_team_1', allowedKinds: ['team'], unionId: 'on_team_union_1', phone: null })
    let result = await ssoCallback('ticket-next-1', { next: 'https://evil.example/steal' })
    assert.equal(result.location, '/')
    result = await ssoCallback('ticket-next-2', { next: '//evil.example/steal' })
    assert.equal(result.location, '/')
    result = await ssoCallback('ticket-next-3', { next: '/admin', headers: { 'x-forwarded-proto': 'https' } })
    assert.equal(result.location, '/admin')
    assert.match(result.sessionCookieHeader, /; Secure/)
  })

  test('SSO 未配置（ssoConfig=null）：回 sso_unavailable，不影响旧登录', async () => {
    const app = createApp({ dataDir, accessConfig, accountsFile, ssoConfig: null })
    const unconfigured = app.listen(0, '127.0.0.1')
    await once(unconfigured, 'listening')
    try {
      const base = `http://127.0.0.1:${unconfigured.address().port}`
      const response = await fetch(`${base}/api/auth/sso/callback?ticket=ticket-any`, { redirect: 'manual' })
      assert.equal(response.status, 302)
      assert.equal(response.headers.get('location'), '/?loginError=sso_unavailable')
      // 旧登录状态接口不受 SSO 开关影响
      const status = await fetch(`${base}/api/auth/status`).then((r) => r.json())
      assert.equal(status.authEnabled, true)
      assert.equal(status.authenticated, false)
    } finally {
      await new Promise((resolve) => { unconfigured.closeAllConnections?.(); unconfigured.close(resolve) })
    }
  })

  test('旧登录回归：客户手机号直登 / 客户密码登录 / 管理员应急密码登录仍可用', async () => {
    // 客户手机号直登（2026-12-21 现行入口）
    let response = await fetch(`${origin}/api/auth/phone/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '17717150175' }),
    })
    assert.equal(response.status, 200)
    let body = await response.json()
    assert.equal(body.account.id, CLIENT_ID)
    assert.ok((response.headers.getSetCookie?.() || []).some((c) => c.startsWith('tushuo_session=')))

    // 客户账号密码登录
    response = await fetch(`${origin}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'client-a', password: CLIENT_PASSWORD }),
    })
    assert.equal(response.status, 200)
    body = await response.json()
    assert.equal(body.account.id, CLIENT_ID)

    // 管理员应急密码登录
    response = await fetch(`${origin}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'tushuo', password: ADMIN_PASSWORD }),
    })
    assert.equal(response.status, 200)
    body = await response.json()
    assert.equal(body.account.kind, 'legacy')
    assert.equal(body.account.role, 'admin')
  })
})
