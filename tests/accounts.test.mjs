/**
 * 账号、客户权限与飞书登录回归测试。
 * 飞书接口由一个本地 mock 提供，其余全部走真实 HTTP + 临时 dataDir。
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

const ADMIN_PASSWORD = 'test-admin-password-123'
const CLIENT_PASSWORD = 'client-password-123'
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
)
const DXF_BYTES = Buffer.from('0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1027\n0\nENDSEC\n0\nEOF\n', 'utf8')

let tmpDir, dataDir, server, origin, mockServer, mockOrigin
let adminCookie = ''
let projectA, projectB
let clientId = ''
let clientCookie = ''
let clientPassword = CLIENT_PASSWORD
let accessConfigForTests = null

async function jsonFetch(pathname, { cookie, method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(`${origin}${pathname}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
      ...headers
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  })
  const text = await response.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* HTML / empty */ }
  return { response, status: response.status, json, text }
}

function sessionCookie(response) {
  const cookies = response.headers.getSetCookie?.() || []
  const value = cookies.find((entry) => entry.startsWith('tushuo_session='))
  return value ? value.split(';')[0] : ''
}

async function passwordLogin(username, password) {
  const result = await jsonFetch('/api/auth/login', { method: 'POST', body: { username, password } })
  return { ...result, cookie: sessionCookie(result.response) }
}

async function createProject(title) {
  const result = await jsonFetch('/api/projects', { method: 'POST', cookie: adminCookie, body: { title } })
  assert.equal(result.status, 201, result.text)
  return result.json.project
}

async function startFeishu() {
  const login = await fetch(`${origin}/api/auth/feishu/login?next=${encodeURIComponent('/admin')}`, { redirect: 'manual' })
  assert.equal(login.status, 302)
  const authorize = new URL(login.headers.get('location') || '')
  assert.equal(`${authorize.origin}${authorize.pathname}`, `${mockOrigin}/open-apis/authen/v1/authorize`)
  assert.equal(authorize.searchParams.get('app_id'), 'cli_test_accounts')
  const state = authorize.searchParams.get('state') || ''
  assert.ok(state)
  const stateCookie = (login.headers.getSetCookie?.() || []).find((entry) => entry.startsWith('tushuo_feishu_state='))
  assert.ok(stateCookie, 'Feishu state response should set a nonce cookie')
  return { state, cookie: stateCookie.split(';')[0] }
}

async function feishuCallback(code, state, cookie) {
  return fetch(`${origin}/api/auth/feishu/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`, {
    redirect: 'manual',
    ...(cookie ? { headers: { cookie } } : {})
  })
}

before(async () => {
  tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'tushuo-accounts-test-'))
  dataDir = path.join(tmpDir, 'data')
  await fsp.mkdir(dataDir, { recursive: true })

  mockServer = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/open-apis/authen/v2/oauth/token') {
        let body = {}
        try { body = JSON.parse(raw) } catch { /* ignore */ }
        if (!body.code || body.client_id !== 'cli_test_accounts') {
          res.statusCode = 400
          res.end(JSON.stringify({ code: 400, msg: 'bad code' }))
          return
        }
        res.end(JSON.stringify({ code: 0, access_token: `token-${body.code}` }))
        return
      }
      if (req.url === '/open-apis/authen/v1/user_info') {
        const token = String(req.headers.authorization || '')
        if (token === 'Bearer token-good') {
          res.end(JSON.stringify({
            code: 0,
            data: { open_id: 'ou_team_test_1', union_id: 'on_team_test_1', tenant_key: 'tk_test', name: '飞书同事甲' }
          }))
          return
        }
        if (token === 'Bearer token-bad-tenant') {
          res.end(JSON.stringify({
            code: 0,
            data: { open_id: 'ou_other_tenant', union_id: 'on_other', tenant_key: 'tk_other', name: '外租户' }
          }))
          return
        }
        res.statusCode = 401
        res.end(JSON.stringify({ code: 401, msg: 'bad token' }))
        return
      }
      res.statusCode = 404
      res.end(JSON.stringify({ code: 404, msg: 'not found' }))
    })
  })
  mockServer.listen(0, '127.0.0.1')
  await once(mockServer, 'listening')
  mockOrigin = `http://127.0.0.1:${mockServer.address().port}`

  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(ADMIN_PASSWORD, salt, 64)
  const accessConfig = {
    username: 'tushuo',
    passwordHash: `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`,
    sessionSecret: crypto.randomBytes(32).toString('base64url'),
    sessionDays: 7
  }
  accessConfigForTests = accessConfig
  const app = createApp({
    dataDir,
    accessConfig,
    feishuConfig: {
      appId: 'cli_test_accounts',
      appSecret: 'test-app-secret',
      redirectUri: 'http://localhost/api/auth/feishu/callback',
      apiBase: mockOrigin,
      tenantKey: 'tk_test'
    }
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

describe('账号、客户权限与飞书登录', { concurrency: false }, () => {
  test('管理员应急登录、客户账号管理与客户项目权限', async () => {
    let result = await jsonFetch('/api/auth/status')
    assert.equal(result.status, 200)
    assert.equal(result.json.authEnabled, true)
    assert.equal(result.json.authenticated, false)
    assert.equal(result.json.feishuEnabled, true)

    result = await jsonFetch('/api/projects')
    assert.equal(result.status, 401)
    assert.equal(result.response.headers.get('x-tushuo-auth'), 'required')

    const admin = await passwordLogin('tushuo', ADMIN_PASSWORD)
    assert.equal(admin.status, 200, admin.text)
    assert.equal(admin.json.account.kind, 'legacy')
    assert.equal(admin.json.account.role, 'admin')
    assert.ok(admin.cookie)
    adminCookie = admin.cookie

    projectA = await createProject('项目 A · 客户可见')
    projectB = await createProject('项目 B · 团队内部')
    result = await jsonFetch('/api/projects', { cookie: adminCookie })
    assert.equal(result.status, 200)
    assert.deepEqual(result.json.projects.map((project) => project.id).sort(), [projectA.id, projectB.id].sort())

    result = await jsonFetch('/api/admin/clients', {
      method: 'POST', cookie: adminCookie,
      body: { username: 'client-a', displayName: '合作方甲', organization: '甲设计工作室', password: CLIENT_PASSWORD, projectIds: [projectA.id] }
    })
    assert.equal(result.status, 201, result.text)
    clientId = result.json.account.id
    assert.match(clientId, /^u_[a-f0-9]{12}$/)
    assert.equal(result.json.account.username, 'client-a')
    assert.equal(result.json.account.kind, 'client')
    assert.deepEqual(result.json.account.projectIds, [projectA.id])
    assert.equal(result.json.initialPassword, CLIENT_PASSWORD)
    assert.equal('passwordHash' in result.json.account, false)

    result = await jsonFetch('/api/admin/clients', {
      method: 'POST', cookie: adminCookie,
      body: { username: 'client-a', displayName: '重复账号', password: CLIENT_PASSWORD }
    })
    assert.equal(result.status, 409)

    result = await jsonFetch('/api/admin/overview', { cookie: adminCookie })
    assert.equal(result.status, 200)
    assert.equal(result.json.clients.length, 1)
    assert.equal(result.json.team.length, 0)
    assert.deepEqual(result.json.projects.find((project) => project.id === projectA.id).assignedClientIds, [clientId])
    assert.deepEqual(result.json.projects.find((project) => project.id === projectB.id).assignedClientIds, [])

    const clientLogin = await passwordLogin('client-a', CLIENT_PASSWORD)
    assert.equal(clientLogin.status, 200, clientLogin.text)
    assert.equal(clientLogin.json.account.kind, 'client')
    assert.equal(clientLogin.json.account.role, 'client')
    clientCookie = clientLogin.cookie
    assert.ok(clientCookie)

    result = await jsonFetch('/api/projects', { cookie: clientCookie })
    assert.equal(result.status, 200)
    assert.deepEqual(result.json.projects.map((project) => project.id), [projectA.id])
    assert.equal(result.json.projects[0].role, 'comment')

    result = await jsonFetch(`/api/projects/${projectB.id}`, { cookie: clientCookie })
    assert.equal(result.status, 404)
    assert.match(result.json.message, /未分配/)

    result = await jsonFetch(`/api/projects/${projectA.id}`, { cookie: clientCookie })
    assert.equal(result.status, 200)
    assert.equal(result.json.project.role, 'comment')
    assert.equal('shareToken' in result.json.project, false)

    result = await jsonFetch('/api/projects', { method: 'POST', cookie: clientCookie, body: { title: '客户不能新建' } })
    assert.equal(result.status, 403)

    result = await jsonFetch(`/api/projects/${projectA.id}`, { method: 'PATCH', cookie: clientCookie, body: { title: '客户不能改名' } })
    assert.equal(result.status, 403)

    result = await jsonFetch(`/api/projects/${projectA.id}`, {
      method: 'PATCH', cookie: clientCookie, body: { view: { minX: 0, minY: 0, maxX: 100, maxY: 80 } }
    })
    assert.equal(result.status, 200, result.text)
    assert.equal(result.json.project.role, 'comment')
    assert.equal(result.json.project.view.maxX, 100)

    const form = new FormData()
    form.append('file', new Blob([PNG_1PX], { type: 'image/png' }), 'client-reference.png')
    let response = await fetch(`${origin}/api/projects/${projectA.id}/assets?kind=image`, {
      method: 'POST', headers: { cookie: clientCookie }, body: form
    })
    assert.equal(response.status, 201, await response.text())

    const note = { id: 'it_client_note', type: 'note', x: 12, y: 34, title: '客户意见', body: '这里做无障碍坡道', createdAt: new Date().toISOString() }
    result = await jsonFetch(`/api/projects/${projectA.id}`, { method: 'PATCH', cookie: clientCookie, body: { items: [note] } })
    assert.equal(result.status, 200, result.text)
    assert.equal(result.json.project.items.length, 1)
    assert.equal(result.json.project.items[0].body, '这里做无障碍坡道')

    const drawingForm = new FormData()
    drawingForm.append('file', new Blob([DXF_BYTES], { type: 'application/octet-stream' }), 'cannot.dxf')
    response = await fetch(`${origin}/api/projects/${projectA.id}/drawing`, {
      method: 'POST', headers: { cookie: clientCookie }, body: drawingForm
    })
    assert.equal(response.status, 403)
    assert.match((await response.json()).message, /不能更换图纸/)

    result = await jsonFetch('/api/admin/overview', { cookie: clientCookie })
    assert.equal(result.status, 403)

    result = await jsonFetch(`/api/admin/clients/${clientId}`, { method: 'PATCH', cookie: adminCookie, body: { projectIds: [] } })
    assert.equal(result.status, 200)
    result = await jsonFetch(`/api/projects/${projectA.id}`, { cookie: clientCookie })
    assert.equal(result.status, 404, '取消分配后旧会话应立即失去项目访问')

    result = await jsonFetch(`/api/admin/clients/${clientId}`, { method: 'PATCH', cookie: adminCookie, body: { projectIds: [projectA.id, projectB.id] } })
    assert.equal(result.status, 200)
    result = await jsonFetch('/api/projects', { cookie: clientCookie })
    assert.equal(result.json.projects.length, 2)

    result = await jsonFetch(`/api/admin/clients/${clientId}/reset-password`, { method: 'POST', cookie: adminCookie, body: {} })
    assert.equal(result.status, 200, result.text)
    const resetPassword = result.json.password
    assert.ok(resetPassword && resetPassword !== CLIENT_PASSWORD)
    result = await jsonFetch('/api/projects', { cookie: clientCookie })
    assert.equal(result.status, 401, '重置密码后旧会话应失效')
    result = await passwordLogin('client-a', CLIENT_PASSWORD)
    assert.equal(result.status, 401)
    result = await passwordLogin('client-a', resetPassword)
    assert.equal(result.status, 200)
    clientCookie = result.cookie
    clientPassword = resetPassword

    result = await jsonFetch(`/api/admin/clients/${clientId}`, { method: 'PATCH', cookie: adminCookie, body: { status: 'disabled' } })
    assert.equal(result.status, 200)
    result = await jsonFetch('/api/projects', { cookie: clientCookie })
    assert.equal(result.status, 401, '停用后旧会话应立即失效')
    result = await passwordLogin('client-a', clientPassword)
    assert.equal(result.status, 403)
    assert.match(result.json.message, /停用/)

    result = await jsonFetch(`/api/admin/clients/${clientId}`, { method: 'PATCH', cookie: adminCookie, body: { status: 'active' } })
    assert.equal(result.status, 200)
    result = await passwordLogin('client-a', clientPassword)
    assert.equal(result.status, 200)
    clientCookie = result.cookie

    result = await jsonFetch(`/api/admin/clients/${clientId}`, { method: 'DELETE', cookie: adminCookie })
    assert.equal(result.status, 200)
    result = await jsonFetch('/api/projects', { cookie: clientCookie })
    assert.equal(result.status, 401, '删除账号后旧会话应失效')
    result = await passwordLogin('client-a', clientPassword)
    assert.equal(result.status, 401)
  })

  test('飞书 OAuth：state/nonce 校验、自动建团队账号、管理员授权', async () => {
    let attempt = await startFeishu()
    const signatureStart = attempt.state.lastIndexOf('.') + 1
    const tampered = `${attempt.state.slice(0, signatureStart)}${attempt.state[signatureStart] === 'A' ? 'B' : 'A'}${attempt.state.slice(signatureStart + 1)}`
    assert.notEqual(tampered, attempt.state)
    let response = await feishuCallback('good', tampered, attempt.cookie)
    assert.equal(response.status, 302)
    assert.match(response.headers.get('location') || '', /loginError=feishu_state/)
    assert.equal(sessionCookie(response), '', '篡改 state 后不能签发会话')

    attempt = await startFeishu()
    response = await feishuCallback('good', attempt.state, '')
    assert.equal(response.status, 302)
    assert.match(response.headers.get('location') || '', /loginError=feishu_state/)

    attempt = await startFeishu()
    response = await feishuCallback('good', attempt.state, attempt.cookie)
    assert.equal(response.status, 302)
    assert.equal(response.headers.get('location'), '/admin')
    const teamCookie = sessionCookie(response)
    assert.ok(teamCookie, '飞书登录成功后应签发会话')
    const setCookies = response.headers.getSetCookie?.() || []
    assert.ok(setCookies.some((entry) => entry.startsWith('tushuo_feishu_state=') && entry.includes('Max-Age=0')))

    let status = await jsonFetch('/api/auth/status', { cookie: teamCookie })
    assert.equal(status.status, 200)
    assert.equal(status.json.account.kind, 'team')
    assert.equal(status.json.account.role, 'member')
    assert.equal(status.json.account.displayName, '飞书同事甲')
    const teamId = status.json.account.id

    let overview = await jsonFetch('/api/admin/overview', { cookie: adminCookie })
    assert.equal(overview.status, 200)
    assert.equal(overview.json.team.length, 1)
    assert.equal(overview.json.team[0].id, teamId)
    assert.equal(overview.json.team[0].role, 'member')

    let result = await jsonFetch('/api/admin/overview', { cookie: teamCookie })
    assert.equal(result.status, 403, '新飞书成员默认不是管理员')

    result = await jsonFetch(`/api/admin/team/${teamId}`, { method: 'PATCH', cookie: adminCookie, body: { role: 'admin' } })
    assert.equal(result.status, 200, result.text)
    assert.equal(result.json.account.role, 'admin')
    result = await jsonFetch('/api/admin/overview', { cookie: teamCookie })
    assert.equal(result.status, 200, '管理员权限应即时生效')

    attempt = await startFeishu()
    response = await feishuCallback('good', attempt.state, attempt.cookie)
    assert.equal(response.status, 302)
    status = await jsonFetch('/api/auth/status', { cookie: sessionCookie(response) })
    assert.equal(status.json.account.id, teamId, '同一个飞书账号重复登录不应创建重复成员')
    overview = await jsonFetch('/api/admin/overview', { cookie: adminCookie })
    assert.equal(overview.json.team.length, 1)

    result = await jsonFetch(`/api/admin/team/${teamId}`, { method: 'PATCH', cookie: adminCookie, body: { status: 'disabled' } })
    assert.equal(result.status, 200)
    result = await jsonFetch('/api/admin/overview', { cookie: teamCookie })
    assert.equal(result.status, 401, '停用团队成员后旧会话应立即失效')
    attempt = await startFeishu()
    response = await feishuCallback('good', attempt.state, attempt.cookie)
    assert.equal(response.status, 302)
    assert.match(response.headers.get('location') || '', /loginError=feishu_disabled/)

    result = await jsonFetch(`/api/admin/team/${teamId}`, { method: 'PATCH', cookie: adminCookie, body: { status: 'active' } })
    assert.equal(result.status, 200)

    attempt = await startFeishu()
    response = await feishuCallback('bad-tenant', attempt.state, attempt.cookie)
    assert.equal(response.status, 302)
    assert.match(response.headers.get('location') || '', /loginError=feishu_forbidden/)

    attempt = await startFeishu()
    response = await feishuCallback('good', attempt.state, attempt.cookie)
    assert.equal(response.status, 302)
    assert.equal(response.headers.get('location'), '/admin')
    assert.ok(sessionCookie(response))
  })

  test('飞书配置文件：camelCase 字段（appId / appSecret / redirectUri / apiBase / tenantKey）可被读取', async () => {
    const configFile = path.join(tmpDir, 'feishu-camel-case.json')
    await fsp.writeFile(configFile, JSON.stringify({
      appId: 'cli_file_config', appSecret: 'file-secret', redirectUri: 'http://localhost/api/auth/feishu/callback',
      apiBase: mockOrigin, tenantKey: 'tk_test'
    }), { mode: 0o600 })
    const previous = process.env.TUSHUO_FEISHU_CONFIG
    process.env.TUSHUO_FEISHU_CONFIG = configFile
    const app = createApp({ dataDir: path.join(tmpDir, 'data-file-config'), accessConfig: accessConfigForTests })
    const srv = app.listen(0, '127.0.0.1')
    await once(srv, 'listening')
    try {
      const status = await fetch(`http://127.0.0.1:${srv.address().port}/api/auth/status`).then((res) => res.json())
      assert.equal(status.feishuEnabled, true)
    } finally {
      await new Promise((resolve) => { srv.closeAllConnections?.(); srv.close(resolve) })
      if (previous === undefined) delete process.env.TUSHUO_FEISHU_CONFIG
      else process.env.TUSHUO_FEISHU_CONFIG = previous
    }
  })
})
