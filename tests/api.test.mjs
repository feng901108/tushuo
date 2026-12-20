/**
 * 图说 · CAD 白板后端接口测试
 *
 * 全部走真实 HTTP：随机端口 + 临时 dataDir + 内置 fetch / FormData / Blob，
 * 不 mock 存储。运行：node --test tests/api.test.mjs（或 npm run test:api）。
 */
import { describe, test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createApp } from '../server/index.mjs'

const PROJECT_ID_RE = /^p_[a-f0-9]{10}$/
const ASSET_ID_RE = /^a_[a-f0-9]{16}$/
const UUID_FILE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[a-z0-9]+$/i
const HAN_RE = /[\u4e00-\u9fff]/
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
)
const DXF_BYTES = Buffer.from('0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1027\n0\nENDSEC\n0\nEOF\n', 'utf8')
const DWG_BYTES = Buffer.concat([Buffer.from('AC1032', 'ascii'), Buffer.from(Array.from({ length: 96 }, (_, i) => (i * 5 + 3) % 256))])
const VIDEO_BYTES = Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 13 + 7) % 256))

let tmpDir
let dataDir
let distDir
let server
let base

/* --------------------------------- 工具函数 --------------------------------- */

function apiUrl(pathname, params = {}) {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) if (value !== undefined) search.set(key, String(value))
  const qs = search.toString()
  return `${base}${pathname}${qs ? `?${qs}` : ''}`
}

async function readJson(res) {
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    // 非 JSON 响应（例如 HTML）保留 text，由断言报告
  }
  return { res, text, json }
}

function assertJsonError(result, status, pattern) {
  const { res, json, text } = result
  assert.equal(res.status, status, `期望 ${status}，实际 ${res.status}：${text}`)
  assert.match(res.headers.get('content-type') || '', /^application\/json/)
  assert.ok(json && typeof json.message === 'string', `错误响应应为 { message }：${text}`)
  assert.match(json.message, HAN_RE, `用户可见错误应为中文：${json.message}`)
  if (pattern) assert.match(json.message, pattern)
}

function stopServer(srv) {
  return new Promise((resolve) => {
    srv.closeAllConnections?.()
    srv.close(() => resolve())
  })
}

async function startApp(options) {
  const app = createApp(options)
  const srv = app.listen(0, '127.0.0.1')
  await once(srv, 'listening')
  return { srv, origin: `http://127.0.0.1:${srv.address().port}` }
}

async function createBoard(payload = { title: '客厅改造', description: '给业主确认的方案' }) {
  const res = await fetch(apiUrl('/api/projects'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  })
  const parsed = await readJson(res)
  assert.equal(res.status, 201, `创建白板失败：${parsed.text}`)
  return { id: parsed.json.project.id, edit: parsed.json.editToken, share: parsed.json.project.shareToken, project: parsed.json.project }
}

async function getBoard(id, token, { header } = {}) {
  const url = header ? apiUrl(`/api/projects/${id}`) : apiUrl(`/api/projects/${id}`, { k: token })
  const res = await fetch(url, header ? { headers: { 'x-access-token': header } } : undefined)
  return readJson(res)
}

async function putBoard(id, token, payload, { method = 'PUT', header, raw = false } = {}) {
  const headers = { 'Content-Type': 'application/json' }
  if (header) headers['x-access-token'] = header
  const url = header ? apiUrl(`/api/projects/${id}`) : apiUrl(`/api/projects/${id}`, { k: token })
  const res = await fetch(url, { method, headers, body: raw ? payload : JSON.stringify(payload) })
  return readJson(res)
}

async function uploadAsset(id, kind, filename, bytes, { token, header, field = 'file', type = 'application/octet-stream', kindInBody } = {}) {
  const params = {}
  if (token !== undefined) params.k = token
  if (kind !== undefined) params.kind = kind
  const form = new FormData()
  if (kindInBody !== undefined) form.append('kind', kindInBody)
  if (bytes !== null) form.append(field, new Blob([bytes], { type }), filename)
  const res = await fetch(apiUrl(`/api/projects/${id}/assets`, params), {
    method: 'POST',
    headers: header ? { 'x-access-token': header } : undefined,
    body: form
  })
  return readJson(res)
}

async function uploadDrawing(id, filename, bytes, { token, header, field = 'file', type = 'application/octet-stream' } = {}) {
  const params = token !== undefined ? { k: token } : {}
  const form = new FormData()
  if (bytes !== null) form.append(field, new Blob([bytes], { type }), filename)
  const res = await fetch(apiUrl(`/api/projects/${id}/drawing`, params), {
    method: 'POST',
    headers: header ? { 'x-access-token': header } : undefined,
    body: form
  })
  return readJson(res)
}

const assetDiskDir = (root, id) => path.join(root, 'projects', id, 'assets')
const assetsOnDisk = (root, id) => fsp.readdir(assetDiskDir(root, id)).catch(() => [])
const storedProject = async (root, id) => JSON.parse(await fsp.readFile(path.join(root, 'projects', id, 'project.json'), 'utf8'))
const tmpEntries = (root) => fsp.readdir(path.join(root, 'tmp')).catch(() => [])

/* ---------------------------------- 测试准备 ---------------------------------- */

describe('图说 CAD 白板后端 API', { concurrency: false }, () => {
  before(async () => {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'tushuo-api-test-'))
    dataDir = path.join(tmpDir, 'data')
    distDir = path.join(tmpDir, 'dist')
    await fsp.mkdir(path.join(distDir, 'assets'), { recursive: true })
    await fsp.writeFile(path.join(distDir, 'index.html'), '<!doctype html><html lang="zh-CN"><body><div id="root">tushuo-shell</div></body></html>')
    await fsp.writeFile(path.join(distDir, 'assets', 'app.js'), 'globalThis.__tushuoApp = true\n')
    const started = await startApp({ dataDir, distDir })
    server = started.srv
    base = started.origin
  })

  after(async () => {
    if (server) await stopServer(server)
    if (tmpDir) await fsp.rm(tmpDir, { recursive: true, force: true })
  })

  /* ------------------------------- 1. 健康检查与静态 ------------------------------- */
  test('健康检查无需令牌；静态资源与 SPA 回退可用；未知 API 返回中文 404', async () => {
    let res = await fetch(apiUrl('/api/health'))
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type') || '', /^application\/json/)
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    const health = await res.json()
    assert.equal(health.ok, true)
    assert.equal(typeof health.service, 'string')
    assert.equal(typeof health.time, 'string')

    res = await fetch(apiUrl('/'))
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type') || '', /^text\/html/)
    assert.match(await res.text(), /tushuo-shell/)

    res = await fetch(apiUrl('/assets/app.js'))
    assert.equal(res.status, 200)
    assert.match(await res.text(), /__tushuoApp/)

    for (const pathname of ['/p/p_0123456789', '/s/p_0123456789?k=whatever']) {
      res = await fetch(apiUrl(pathname))
      assert.equal(res.status, 200, pathname)
      assert.match(await res.text(), /tushuo-shell/)
    }

    res = await fetch(apiUrl('/api/not-exist'))
    assertJsonError(await readJson(res), 404)
    res = await fetch(apiUrl('/api/not-exist'), { method: 'POST' })
    assertJsonError(await readJson(res), 404)
    res = await fetch(apiUrl('/p/abc'), { method: 'POST' })
    assertJsonError(await readJson(res), 404)
  })

  test('不传 distDir 时 API 正常工作且不做静态回退', async (t) => {
    const { srv, origin } = await startApp({ dataDir: path.join(tmpDir, 'data-no-dist') })
    t.after(() => stopServer(srv))
    let res = await fetch(`${origin}/api/health`)
    assert.equal(res.status, 200)
    res = await fetch(`${origin}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '无静态目录' })
    })
    const created = await readJson(res)
    assert.equal(res.status, 201, created.text)
    assert.equal(created.json.project.title, '无静态目录')
    res = await fetch(`${origin}/`)
    const parsed = await readJson(res)
    assert.equal(res.status, 404)
    assert.match(parsed.json.message, HAN_RE)
  })

  /* ---------------------------------- 2. 创建与鉴权 ---------------------------------- */
  test('POST /api/projects：返回 editToken 与 shareToken，结构、格式、落盘均正确', async () => {
    const payload = { title: '客厅改造', description: '给业主确认的方案' }
    const res = await fetch(apiUrl('/api/projects'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
    const { text, json } = await readJson(res)
    assert.equal(res.status, 201, text)
    assert.deepEqual(Object.keys(json).sort(), ['editToken', 'project'])
    const project = json.project
    assert.match(project.id, PROJECT_ID_RE)
    assert.equal(project.title, payload.title)
    assert.equal(project.description, payload.description)
    assert.equal(project.role, 'edit')
    assert.equal(project.drawing, null)
    assert.deepEqual(project.items, [])
    assert.equal(project.view, null)
    assert.deepEqual(project.assets, [])
    for (const key of ['createdAt', 'updatedAt']) {
      assert.equal(typeof project[key], 'string')
      assert.ok(!Number.isNaN(Date.parse(project[key])), `${key} 应为合法时间`)
    }
    assert.equal(project.createdAt, project.updatedAt)
    assert.equal('editToken' in project, false, 'project 内不得出现 editToken')
    assert.equal(typeof json.editToken, 'string')
    assert.ok(json.editToken.length >= 32, '编辑令牌至少 32 字符')
    assert.equal(typeof project.shareToken, 'string')
    assert.ok(project.shareToken.length >= 32, '分享令牌至少 32 字符')
    assert.notEqual(json.editToken, project.shareToken)
    assert.match(json.editToken, /^[A-Za-z0-9_-]+$/)
    assert.ok(!text.includes('"file"'), '创建响应不得包含内部存储字段')

    // 落盘：dataDir 为绝对路径，project.json 与 assets 目录存在且令牌一致
    assert.ok(path.isAbsolute(dataDir))
    const dir = path.join(dataDir, 'projects', project.id)
    const stored = JSON.parse(await fsp.readFile(path.join(dir, 'project.json'), 'utf8'))
    assert.equal(stored.editToken, json.editToken)
    assert.equal(stored.shareToken, project.shareToken)
    assert.deepEqual(stored.items, [])
    assert.deepEqual(stored.assets, [])
    assert.ok((await fsp.stat(path.join(dir, 'assets'))).isDirectory())

    // 新白板：id 与令牌各不相同；缺省标题/描述使用默认值
    const second = await createBoard({ title: '第二个白板', description: '' })
    assert.notEqual(second.id, project.id)
    assert.notEqual(second.edit, json.editToken)
    assert.notEqual(second.share, project.shareToken)
    const third = await createBoard({})
    assert.equal(third.project.title, '未命名白板')
    assert.equal(third.project.description, '')
  })

  test('创建校验：未知字段、超长/错误类型、非法 JSON 返回中文 400 且不落盘', async () => {
    const before = (await fsp.readdir(path.join(dataDir, 'projects'))).length
    const post = (payload, raw = false) =>
      fetch(apiUrl('/api/projects'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: raw ? payload : JSON.stringify(payload)
      }).then(readJson)
    let r = await post({ title: '长'.repeat(121) })
    assertJsonError(r, 400, /标题/)
    r = await post({ description: 'd'.repeat(2001) })
    assertJsonError(r, 400, /描述/)
    r = await post({ title: 'x', items: [] })
    assertJsonError(r, 400, /不支持/)
    r = await post({ title: 'x', editToken: 'leak' })
    assertJsonError(r, 400, /不支持/)
    r = await post('{"title":', true)
    assertJsonError(r, 400, /JSON/)
    r = await post('[]', true)
    assertJsonError(r, 400)
    r = await post('null', true)
    assertJsonError(r, 400, /JSON|对象/)
    r = await post({ title: 42 })
    assertJsonError(r, 400, /标题/)
    r = await post({ description: ['x'] })
    assertJsonError(r, 400, /描述/)

    const after = await fsp.readdir(path.join(dataDir, 'projects'))
    assert.equal(after.length, before, '校验失败不应创建项目目录')
    assert.ok(after.every((name) => PROJECT_ID_RE.test(name)))

    // 创建时空白标题回退为默认名（允许前端清空重输，不当作错误）
    r = await post({ title: '   ' })
    assert.equal(r.res.status, 201, r.text)
    assert.equal(r.json.project.title, '未命名白板')
  })

  test('读取鉴权：edit/share、x-access-token、401/403/404/400，且只读响应不含任何令牌', async () => {
    const board = await createBoard()
    const other = await createBoard({ title: '另一个白板' })
    let r = await getBoard(board.id, board.edit)
    assert.equal(r.res.status, 200)
    assert.equal(r.json.project.role, 'edit')
    assert.equal(r.json.project.shareToken, board.share)
    assert.equal('editToken' in r.json.project, false)
    assert.ok(!r.text.includes(board.edit), '编辑令牌不能出现在响应正文')

    r = await getBoard(board.id, undefined, { header: board.edit })
    assert.equal(r.res.status, 200)
    assert.equal(r.json.project.role, 'edit')
    r = await getBoard(board.id, undefined, { header: board.share })
    assert.equal(r.res.status, 200)
    assert.equal(r.json.project.role, 'view')
    assert.equal('shareToken' in r.json.project, false)

    r = await getBoard(board.id, board.share)
    assert.equal(r.res.status, 200)
    assert.equal(r.json.project.role, 'view')
    assert.equal('shareToken' in r.json.project, false)
    assert.equal('editToken' in r.json.project, false)
    assert.ok(!r.text.includes(board.edit), '分享读取不得包含 editToken')
    assert.ok(!r.text.includes(board.share), '分享读取不得包含 shareToken')
    assert.ok(!r.text.includes('editToken'))
    assert.ok(!r.text.includes('shareToken'))

    r = await getBoard(board.id, undefined)
    assertJsonError(r, 401)
    r = await getBoard(board.id, '')
    assertJsonError(r, 401)
    r = await getBoard(board.id, 'wrong-token')
    assertJsonError(r, 403)
    r = await getBoard(board.id, other.edit)
    assertJsonError(r, 403)
    r = await getBoard(board.id, other.share)
    assertJsonError(r, 403)
    r = await getBoard('p_not-a-valid-id', board.edit)
    assertJsonError(r, 400)
    r = await getBoard('p_0000000000', board.edit)
    assertJsonError(r, 404)
    r = await getBoard('p_0000000000', undefined)
    assertJsonError(r, 404)

    // 路径穿越形式的项目 ID 不得进入文件系统
    let res = await fetch(apiUrl(`/api/projects/${encodeURIComponent('p_../data')}`, { k: board.edit }))
    assertJsonError(await readJson(res), 400)
    res = await fetch(apiUrl('/api/projects/..%2F..%2Fetc/passwd', { k: board.edit }))
    assert.ok([400, 404].includes(res.status), `路径穿越请求应被拒绝，实际 ${res.status}`)
    const names = await fsp.readdir(path.join(dataDir, 'projects'))
    assert.ok(names.every((name) => PROJECT_ID_RE.test(name)))
  })

  test('只读分享令牌的写入一律 403（含上传），且鉴权先于请求体/表单解析', async () => {
    const board = await createBoard()
    let r = await putBoard(board.id, board.share, { title: '被篡改的标题' })
    assertJsonError(r, 403, /只读/)
    r = await putBoard(board.id, board.share, '{"title": ', { raw: true })
    assertJsonError(r, 403, /只读/)
    r = await putBoard(board.id, board.share, { title: 'x' }, { method: 'PATCH' })
    assertJsonError(r, 403)
    r = await putBoard(board.id, undefined, { title: 'x' }, { method: 'PUT', header: board.share })
    assertJsonError(r, 403)
    r = await putBoard(board.id, undefined, { title: 'x' })
    assertJsonError(r, 401)
    r = await putBoard(board.id, 'totally-wrong', { title: 'x' })
    assertJsonError(r, 403)

    r = await uploadAsset(board.id, 'image', 'hack.png', PNG_1PX, { token: board.share })
    assertJsonError(r, 403, /只读/)
    r = await uploadAsset(board.id, 'image', 'hack.png', PNG_1PX, { header: board.share })
    assertJsonError(r, 403)
    r = await uploadDrawing(board.id, 'hack.dxf', DXF_BYTES, { token: board.share })
    assertJsonError(r, 403, /只读/)
    r = await uploadAsset(board.id, 'image', 'x.png', PNG_1PX)
    assertJsonError(r, 401)
    r = await uploadDrawing(board.id, 'x.dxf', DXF_BYTES, { token: 'wrong' })
    assertJsonError(r, 403)

    r = await getBoard(board.id, board.edit)
    assert.equal(r.json.project.title, board.project.title)
    assert.deepEqual(r.json.project.assets, [])
    assert.equal(r.json.project.drawing, null)
    assert.deepEqual(await assetsOnDisk(dataDir, board.id), [])
    assert.deepEqual(await tmpEntries(dataDir), [])
  })

  /* ---------------------------------- 3. 素材上传 ---------------------------------- */
  test('上传图片素材：真实 multipart、UUID 落盘、中文文件名，响应与分享读取不泄露内部信息', async () => {
    const board = await createBoard()
    let r = await uploadAsset(board.id, 'image', '客厅 效果图.png', PNG_1PX, { token: board.edit, type: 'image/png' })
    assert.equal(r.res.status, 201, r.text)
    assert.deepEqual(Object.keys(r.json).sort(), ['asset'])
    const asset = r.json.asset
    assert.match(asset.id, ASSET_ID_RE)
    assert.equal(asset.kind, 'image')
    assert.equal(asset.name, '客厅 效果图.png')
    assert.equal(asset.mime, 'image/png')
    assert.equal(asset.ext, 'png')
    assert.equal(asset.size, PNG_1PX.length)
    assert.ok(!Number.isNaN(Date.parse(asset.createdAt)))
    assert.deepEqual(Object.keys(asset).sort(), ['createdAt', 'ext', 'id', 'kind', 'mime', 'name', 'size'])
    assert.ok(!r.text.includes(dataDir))
    assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}/i.test(r.text), '响应不得包含内部存储文件名')

    // 落盘文件：UUID 命名而非原文件名，字节完全一致；临时目录清空
    const files = await assetsOnDisk(dataDir, board.id)
    assert.equal(files.length, 1)
    assert.match(files[0], UUID_FILE_RE)
    assert.ok(!files[0].includes('客厅'))
    assert.deepEqual(await fsp.readFile(path.join(assetDiskDir(dataDir, board.id), files[0])), PNG_1PX)
    assert.deepEqual(await tmpEntries(dataDir), [])
    const disk = await storedProject(dataDir, board.id)
    assert.equal(disk.assets[0].id, asset.id)
    assert.equal(disk.assets[0].file, files[0])

    // 编辑/只读读取：公开 assets 不含 file；不泄露内部文件名、绝对路径与令牌
    for (const token of [board.edit, board.share]) {
      r = await getBoard(board.id, token)
      assert.equal(r.res.status, 200)
      assert.equal(r.json.project.assets.length, 1)
      const pub = r.json.project.assets[0]
      assert.deepEqual(Object.keys(pub).sort(), ['createdAt', 'ext', 'id', 'kind', 'mime', 'name', 'size'])
      assert.equal(pub.name, '客厅 效果图.png')
      assert.ok(!r.text.includes(files[0]), '响应不得包含内部存储文件名')
      assert.ok(!r.text.includes(dataDir), '响应不得包含数据目录绝对路径')
      assert.ok(!r.text.includes(board.edit))
      if (token === board.share) assert.ok(!r.text.includes(board.share))
    }

    // kind 放 multipart 表单字段、大写扩展名与文件名归一
    const form = new FormData()
    form.append('kind', 'image')
    form.append('file', new Blob([PNG_1PX], { type: 'image/png' }), '平面图.JPG')
    let res = await fetch(apiUrl(`/api/projects/${board.id}/assets`, { k: board.edit }), { method: 'POST', body: form })
    r = await readJson(res)
    assert.equal(r.res.status, 201, r.text)
    assert.equal(r.json.asset.ext, 'jpg')
    assert.equal(r.json.asset.mime, 'image/jpeg')
    assert.equal(r.json.asset.name, '平面图.JPG')

    // 用 x-access-token 请求头鉴权（不带 ?k=）上传
    r = await uploadAsset(board.id, 'image', 'banner.webp', PNG_1PX, { header: board.edit, type: 'image/webp' })
    assert.equal(r.res.status, 201, r.text)
    assert.equal(r.json.asset.mime, 'image/webp')
    r = await getBoard(board.id, board.share)
    assert.equal(r.json.project.assets.length, 3)
    assert.equal((await assetsOnDisk(dataDir, board.id)).length, 3)
  })

  test('非法素材上传全部返回中文 400，且不残留文件、不污染项目', async () => {
    const board = await createBoard()
    let r = await uploadAsset(board.id, 'image', 'tool.exe', Buffer.from('MZ'), { token: board.edit })
    assertJsonError(r, 400, /图片格式不支持/)
    r = await uploadAsset(board.id, 'video', 'image.png', PNG_1PX, { token: board.edit })
    assertJsonError(r, 400, /视频格式不支持/)
    r = await uploadAsset(board.id, 'image', 'clip.mp4', VIDEO_BYTES, { token: board.edit })
    assertJsonError(r, 400, /图片格式不支持/)
    r = await uploadAsset(board.id, 'drawing', 'plan.png', PNG_1PX, { token: board.edit })
    assertJsonError(r, 400, /kind 仅支持 image 或 video/)
    r = await uploadAsset(board.id, undefined, 'plan.png', PNG_1PX, { token: board.edit })
    assertJsonError(r, 400, /缺少素材类型/)
    r = await uploadAsset(board.id, undefined, 'plan.png', PNG_1PX, { token: board.edit, kindInBody: 'document' })
    assertJsonError(r, 400, /kind 仅支持 image 或 video/)
    r = await uploadAsset(board.id, 'image', 'empty.png', Buffer.alloc(0), { token: board.edit })
    assertJsonError(r, 400, /内容为空/)
    r = await uploadAsset(board.id, 'image', 'plan.png', PNG_1PX, { token: board.edit, field: 'upload' })
    assertJsonError(r, 400, /上传字段不正确/)

    // 一次 multipart 带两个 file：第二个触发 LIMIT_UNEXPECTED_FILE，已接收的文件也必须清理
    const form = new FormData()
    form.append('file', new Blob([PNG_1PX], { type: 'image/png' }), 'a.png')
    form.append('file', new Blob([PNG_1PX], { type: 'image/png' }), 'b.png')
    let res = await fetch(apiUrl(`/api/projects/${board.id}/assets`, { k: board.edit, kind: 'image' }), { method: 'POST', body: form })
    assertJsonError(await readJson(res), 400)

    r = await getBoard(board.id, board.edit)
    assert.deepEqual(r.json.project.assets, [])
    assert.deepEqual(await assetsOnDisk(dataDir, board.id), [])
    assert.deepEqual(await tmpEntries(dataDir), [])
  })

  /* ---------------------------------- 4. 更新与持久化 ---------------------------------- */
  test('PUT 更新 items 全类型与 view/title/description；重读、只读读取与重启后一致', async (t) => {
    const board = await createBoard()
    const image = (await uploadAsset(board.id, 'image', '客厅.png', PNG_1PX, { token: board.edit, type: 'image/png' })).json.asset
    const video = (await uploadAsset(board.id, 'video', '现场.mp4', VIDEO_BYTES, { token: board.edit, type: 'video/mp4' })).json.asset

    const itemsPayload = [
      { id: 'it_img', type: 'image', x: 12.5, y: -30, title: '客厅效果图', body: '见附图', assetId: image.id, width: 248, color: 'clay', createdAt: '2026-12-19T02:00:00.000Z', extra: 'should-be-stripped' },
      { id: 'it_vid', type: 'video', x: 220, y: -30, title: '现场视频', assetId: video.id, width: 288, color: 'ink', poster: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' },
      { id: 'it_note', type: 'note', x: 320, y: 40, title: '待确认', body: '电视墙颜色', color: 'ochre', width: 232 },
      { id: 'it_pin', type: 'pin', x: 100, y: 100, width: 28, color: 'sage' },
      { id: 'it_region', type: 'region', x: 320, y: 40, title: '入口范围', body: '暖色', color: 'sage', width: 200, opacity: 0.4, points: [{ x: 300, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 80 }, { x: 300, y: 80 }], createdAt: '2026-12-19T02:00:00.000Z' }
    ]
    const view = { minX: -100.5, minY: -50, maxX: 900, maxY: 600 }
    let r = await putBoard(board.id, board.edit, { title: '客厅改造 · 第二轮', description: '更新后的描述', items: itemsPayload, view })
    assert.equal(r.res.status, 200, r.text)
    const updated = r.json.project
    assert.equal(r.json.project.title, '客厅改造 · 第二轮')
    assert.equal(updated.description, '更新后的描述')
    assert.deepEqual(updated.view, view)
    assert.equal(updated.items.length, 5)
    const [img, vid, note, pin, region] = updated.items
    assert.deepEqual(img, { id: 'it_img', type: 'image', x: 12.5, y: -30, title: '客厅效果图', body: '见附图', createdAt: '2026-12-19T02:00:00.000Z', assetId: image.id, width: 248, color: 'clay' })
    assert.equal('extra' in img, false, '未知条目字段应被剥离')
    assert.equal(vid.type, 'video')
    assert.equal(vid.assetId, video.id)
    assert.equal(vid.poster, 'data:image/jpeg;base64,/9j/4AAQSkZJRg==')
    assert.equal(vid.body, '')
    assert.ok(!Number.isNaN(Date.parse(vid.createdAt)), '缺省 createdAt 应自动补齐')
    assert.equal(note.type, 'note')
    assert.equal('assetId' in note, false)
    assert.equal(note.color, 'ochre')
    assert.equal(pin.title, '')
    assert.equal(pin.body, '')
    assert.equal(pin.width, 28)
    assert.equal(region.type, 'region')
    assert.equal(region.opacity, 0.4)
    assert.deepEqual(region.points, [{ x: 300, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 80 }, { x: 300, y: 80 }])
    assert.ok(!Number.isNaN(Date.parse(pin.createdAt)))
    assert.equal(updated.role, 'edit')
    assert.equal(updated.shareToken, board.share)
    assert.equal('editToken' in updated, false)
    assert.ok(!r.text.includes(board.edit), '更新响应不得包含 editToken')
    assert.ok(Date.parse(updated.updatedAt) > Date.parse(updated.createdAt), 'updatedAt 应晚于 createdAt')

    // 重新读取：编辑视角一致
    const again = await getBoard(board.id, board.edit)
    assert.equal(again.res.status, 200)
    assert.deepEqual(again.json.project, updated)
    assert.ok(!again.text.includes(board.edit))

    // 只读视角：除 role 与 shareToken 外一致，且不泄露任何令牌
    const shared = await getBoard(board.id, board.share)
    assert.equal(shared.json.project.role, 'view')
    assert.equal('shareToken' in shared.json.project, false)
    assert.deepEqual({ ...shared.json.project, role: 'edit', shareToken: board.share }, updated)
    assert.ok(!shared.text.includes(board.share))
    assert.ok(!shared.text.includes(board.edit))

    // 重新 createApp（模拟重启）后仍能读到相同数据、令牌继续有效
    const restarted = await startApp({ dataDir })
    t.after(() => stopServer(restarted.srv))
    let res = await fetch(`${restarted.origin}/api/projects/${board.id}?k=${encodeURIComponent(board.edit)}`)
    let parsed = await readJson(res)
    assert.equal(res.status, 200, parsed.text)
    assert.deepEqual(parsed.json.project, updated)
    res = await fetch(`${restarted.origin}/api/projects/${board.id}?k=${encodeURIComponent(board.share)}`)
    parsed = await readJson(res)
    assert.equal(res.status, 200)
    assert.equal(parsed.json.project.role, 'view')

    // PATCH 部分更新不触碰未提交字段；updatedAt 单调递增
    r = await putBoard(board.id, undefined, { title: '仅改标题' }, { method: 'PATCH', header: board.edit })
    assert.equal(r.res.status, 200, r.text)
    assert.equal(r.json.project.title, '仅改标题')
    assert.equal(r.json.project.description, '更新后的描述')
    assert.deepEqual(r.json.project.items, updated.items)
    assert.deepEqual(r.json.project.view, view)
    const t1 = r.json.project.updatedAt
    assert.ok(Date.parse(t1) > Date.parse(updated.updatedAt))
    r = await putBoard(board.id, board.edit, { view: null, description: '' })
    assert.equal(r.res.status, 200, r.text)
    assert.equal(r.json.project.view, null)
    assert.equal(r.json.project.description, '')
    assert.deepEqual(r.json.project.items, updated.items)
    assert.ok(Date.parse(r.json.project.updatedAt) > Date.parse(t1))
  })

  test('PUT 校验：字段白名单、条目引用/类型、数量与长度限制；失败不触碰落盘数据', async () => {
    const board = await createBoard()
    const image = (await uploadAsset(board.id, 'image', 'img.png', PNG_1PX, { token: board.edit, type: 'image/png' })).json.asset
    const video = (await uploadAsset(board.id, 'video', 'vid.mp4', VIDEO_BYTES, { token: board.edit, type: 'video/mp4' })).json.asset
    const note = (id) => ({ id, type: 'note', x: 0, y: 0 })
    let r = await putBoard(board.id, board.edit, {
      items: [{ id: 'n_base', type: 'note', x: 1, y: 2, title: '基准', body: '', createdAt: '2026-12-19T00:00:00.000Z' }],
      view: { minX: 0, minY: 0, maxX: 100, maxY: 100 }
    })
    assert.equal(r.res.status, 200, r.text)
    const baseline = (await getBoard(board.id, board.edit)).json.project
    const baselineDisk = await fsp.readFile(path.join(dataDir, 'projects', board.id, 'project.json'), 'utf8')

    const cases = [
      ['顶层未知字段 drawing', { drawing: {} }],
      ['顶层未知字段 role', { role: 'view' }],
      ['顶层未知字段 shareToken', { shareToken: 'x' }],
      ['items 非数组', { items: {} }],
      ['条目类型非法', { items: [{ id: 'x1', type: 'sticker', x: 0, y: 0 }] }],
      ['条目不是对象', { items: ['note'] }],
      ['图片缺 assetId', { items: [{ id: 'x2', type: 'image', x: 0, y: 0 }] }],
      ['图片引用不存在的素材', { items: [{ id: 'x3', type: 'image', x: 0, y: 0, assetId: 'a_0000000000000000' }] }],
      ['图片引用视频素材', { items: [{ id: 'x4', type: 'image', x: 0, y: 0, assetId: video.id }] }],
      ['视频引用图片素材', { items: [{ id: 'x5', type: 'video', x: 0, y: 0, assetId: image.id }] }],
      ['条目坐标不是数字', { items: [{ id: 'x6', type: 'note', x: '10', y: 0 }] }],
      ['条目 id 重复', { items: [note('dup'), note('dup')] }],
      ['条目 id 含空格', { items: [{ id: 'bad id', type: 'note', x: 0, y: 0 }] }],
      ['条目 title 过长', { items: [{ id: 'x7', type: 'note', x: 0, y: 0, title: 't'.repeat(201) }] }],
      ['条目 body 过长', { items: [{ id: 'x8', type: 'note', x: 0, y: 0, body: 'b'.repeat(4001) }] }],
      ['条目 width 为 0', { items: [{ id: 'x9', type: 'note', x: 0, y: 0, width: 0 }] }],
      ['条目 width 过大', { items: [{ id: 'x10', type: 'note', x: 0, y: 0, width: 10001 }] }],
      ['条目 color 非法', { items: [{ id: 'x11', type: 'note', x: 0, y: 0, color: 'red color' }] }],
      ['poster 不是图片 Data URL', { items: [{ id: 'x12', type: 'video', x: 0, y: 0, assetId: video.id, poster: 'javascript:alert(1)' }] }],
      ['poster 是其他 Data URL', { items: [{ id: 'x13', type: 'note', x: 0, y: 0, poster: 'data:text/html;base64,PGgxPg==' }] }],
      ['region 缺 points', { items: [{ id: 'xr1', type: 'region', x: 0, y: 0 }] }],
      ['region 点数不足', { items: [{ id: 'xr2', type: 'region', x: 0, y: 0, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }] }],
      ['region 点数过多', { items: [{ id: 'xr3', type: 'region', x: 0, y: 0, points: Array.from({ length: 401 }, (_, i) => ({ x: i, y: i })) }] }],
      ['region 点坐标非数字', { items: [{ id: 'xr4', type: 'region', x: 0, y: 0, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 'a', y: 2 }] }] }],
      ['region 点不是对象', { items: [{ id: 'xr5', type: 'region', x: 0, y: 0, points: [0, 1, 2] }] }],
      ['region 透明度越界', { items: [{ id: 'xr6', type: 'region', x: 0, y: 0, opacity: 0.95, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }] }] }],
      ['条目 createdAt 非法', { items: [{ id: 'x14', type: 'note', x: 0, y: 0, createdAt: 'not-a-date' }] }],
      ['条目 title 非字符串', { items: [{ id: 'x15', type: 'note', x: 0, y: 0, title: 123 }] }],
      ['条目超过 500 条', { items: Array.from({ length: 501 }, (_, i) => note(`n_${i}`)) }],
      ['view 缺字段', { view: { minX: 0, minY: 0, maxX: 10 } }],
      ['view 数字为字符串', { view: { minX: '0', minY: 0, maxX: 10, maxY: 10 } }],
      ['view 范围反转', { view: { minX: 10, minY: 0, maxX: 5, maxY: 10 } }],
      ['view 类型非法', { view: 'full' }],
      ['view 为数组', { view: [0, 0, 10, 10] }],
      ['title 过长', { title: '题'.repeat(121) }],
      ['title 非字符串', { title: 7 }],
      ['description 过长', { description: 'd'.repeat(2001) }],
      ['description 非字符串', { description: ['a'] }],
      ['顶层请求体为数组', []]
    ]
    for (const [label, body] of cases) {
      const result = await putBoard(board.id, board.edit, body)
      assert.equal(result.res.status, 400, `${label} 应为 400：${result.text}`)
      assert.equal(typeof result.json?.message, 'string', `${label} 缺少 message`)
      assert.match(result.json.message, HAN_RE, `${label}：${result.json.message}`)
      assert.ok(!result.text.includes(board.edit), `${label} 错误响应不应回显令牌`)
    }
    r = await putBoard(board.id, board.edit, '{"title":', { raw: true })
    assertJsonError(r, 400, /JSON/)

    // 所有失败均未改动内存/磁盘上的项目（连 updatedAt 也保持不变）
    const after = (await getBoard(board.id, board.edit)).json.project
    assert.deepEqual(after, baseline)
    assert.equal(await fsp.readFile(path.join(dataDir, 'projects', board.id, 'project.json'), 'utf8'), baselineDisk)

    // 合法边界：零跨度 view 可接受；空补丁为成功 no-op 写
    r = await putBoard(board.id, board.edit, { view: { minX: 5, minY: 5, maxX: 5, maxY: 5 } })
    assert.equal(r.res.status, 200, r.text)
    assert.deepEqual(r.json.project.view, { minX: 5, minY: 5, maxX: 5, maxY: 5 })
    r = await putBoard(board.id, board.edit, {})
    assert.equal(r.res.status, 200, r.text)
    assert.deepEqual(r.json.project.items, baseline.items)
    assert.equal(r.json.project.title, baseline.title)

    // 标题允许清空（前端输入框清空时保存不应失败），空白会归一为空串
    r = await putBoard(board.id, board.edit, { title: '   ' })
    assert.equal(r.res.status, 200, r.text)
    assert.equal(r.json.project.title, '')
    assert.deepEqual(r.json.project.items, baseline.items)
  })

  /* ---------------------------------- 5. 素材读取 ---------------------------------- */
  test('GET 素材：编辑/只读/请求头鉴权、字节一致、Range 206、HEAD、nosniff 与 404', async () => {
    const board = await createBoard()
    const image = (await uploadAsset(board.id, 'image', '现场照片.png', PNG_1PX, { token: board.edit, type: 'image/png' })).json.asset
    const video = (await uploadAsset(board.id, 'video', '现场视频.mp4', VIDEO_BYTES, { token: board.edit, type: 'video/mp4' })).json.asset
    const assetPath = (assetId) => `/api/projects/${board.id}/assets/${assetId}`

    let res = await fetch(apiUrl(assetPath(image.id), { k: board.edit }))
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'image/png')
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(res.headers.get('accept-ranges'), 'bytes')
    assert.equal(res.headers.get('content-length'), String(PNG_1PX.length))
    assert.match(res.headers.get('content-disposition') || '', /^inline;/)
    assert.ok(!res.headers.get('content-disposition').includes('\n'))
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG_1PX)

    res = await fetch(apiUrl(assetPath(image.id), { k: board.share }))
    assert.equal(res.status, 200)
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG_1PX)
    res = await fetch(apiUrl(assetPath(image.id)), { headers: { 'x-access-token': board.share } })
    assert.equal(res.status, 200)
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG_1PX)

    res = await fetch(apiUrl(assetPath(image.id), { k: board.edit }), { method: 'HEAD' })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-length'), String(PNG_1PX.length))
    assert.equal(await res.text(), '')

    res = await fetch(apiUrl(assetPath(video.id), { k: board.share }), { headers: { Range: 'bytes=0-99' } })
    assert.equal(res.status, 206)
    assert.equal(res.headers.get('content-range'), `bytes 0-99/${VIDEO_BYTES.length}`)
    assert.equal(res.headers.get('content-length'), '100')
    assert.equal(res.headers.get('content-type'), 'video/mp4')
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), VIDEO_BYTES.subarray(0, 100))
    res = await fetch(apiUrl(assetPath(video.id), { k: board.edit }), { headers: { Range: 'bytes=-50' } })
    assert.equal(res.status, 206)
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), VIDEO_BYTES.subarray(VIDEO_BYTES.length - 50))
    res = await fetch(apiUrl(assetPath(video.id), { k: board.edit }), { headers: { Range: 'bytes=9999-10000' } })
    assert.equal(res.status, 416)

    res = await fetch(apiUrl(assetPath(image.id)))
    assertJsonError(await readJson(res), 401)
    res = await fetch(apiUrl(assetPath(image.id), { k: 'wrong' }))
    assertJsonError(await readJson(res), 403)
    const other = await createBoard({ title: '别人的白板' })
    res = await fetch(apiUrl(assetPath(image.id), { k: other.edit }))
    assertJsonError(await readJson(res), 403)

    res = await fetch(apiUrl(assetPath('a_0000000000000000'), { k: board.edit }))
    assertJsonError(await readJson(res), 404)
    res = await fetch(apiUrl(assetPath('not-an-asset'), { k: board.edit }))
    assertJsonError(await readJson(res), 404)
    for (const badId of [encodeURIComponent('../project.json'), encodeURIComponent('../../project.json'), '..%2Fproject.json']) {
      res = await fetch(apiUrl(assetPath(badId), { k: board.edit }))
      const parsed = await readJson(res)
      assertJsonError(parsed, 404)
      assert.ok(!parsed.text.includes('editToken'), '路径穿越不得读到 project.json')
      assert.ok(!parsed.text.includes(board.edit))
    }
  })

  /* ---------------------------------- 6. 图纸流程 ---------------------------------- */
  test('DXF 首次上传保留已有内容；替换图纸清空 items/view、删除旧图纸素材与文件', async () => {
    const board = await createBoard()
    const image = (await uploadAsset(board.id, 'image', '配图.png', PNG_1PX, { token: board.edit, type: 'image/png' })).json.asset
    let r = await putBoard(board.id, board.edit, {
      items: [{ id: 'n1', type: 'note', x: 1, y: 2, title: '留白', body: '确认一下', createdAt: '2026-12-19T00:00:00.000Z' }],
      view: { minX: 0, minY: 0, maxX: 10, maxY: 10 }
    })
    assert.equal(r.res.status, 200, r.text)

    // 首次上传 DXF：之前没有 drawing，items/view 应保留
    r = await uploadDrawing(board.id, '一层平面图.DXF', DXF_BYTES, { token: board.edit, type: 'application/dxf' })
    assert.equal(r.res.status, 200, r.text)
    assert.deepEqual(Object.keys(r.json), ['project'])
    let project = r.json.project
    assert.match(project.drawing.assetId, ASSET_ID_RE)
    assert.deepEqual(Object.keys(project.drawing).sort(), ['assetId', 'ext', 'name', 'size', 'uploadedAt'])
    assert.equal(project.drawing.ext, 'dxf')
    assert.equal(project.drawing.name, '一层平面图.DXF')
    assert.equal(project.drawing.size, DXF_BYTES.length)
    assert.ok(!Number.isNaN(Date.parse(project.drawing.uploadedAt)))
    assert.equal(project.items.length, 1, '首次上传图纸不应清空已有白板内容')
    assert.deepEqual(project.view, { minX: 0, minY: 0, maxX: 10, maxY: 10 })
    const firstAsset = project.assets.find((a) => a.id === project.drawing.assetId)
    assert.equal(firstAsset.kind, 'drawing')
    assert.equal(firstAsset.mime, 'image/vnd.dxf')
    assert.equal(firstAsset.size, DXF_BYTES.length)
    assert.equal(project.assets.length, 2)
    assert.ok(!r.text.includes(board.edit))
    assert.ok(!r.text.includes(dataDir))
    assert.ok(!r.text.includes('"file"'))

    // 图纸原始字节可读取（只读令牌），支持 Range，带 nosniff
    let res = await fetch(apiUrl(`/api/projects/${board.id}/assets/${firstAsset.id}`, { k: board.share }))
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'image/vnd.dxf')
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), DXF_BYTES)
    res = await fetch(apiUrl(`/api/projects/${board.id}/assets/${firstAsset.id}`, { k: board.edit }), { headers: { Range: 'bytes=0-9' } })
    assert.equal(res.status, 206)
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), DXF_BYTES.subarray(0, 10))

    const diskBefore = await storedProject(dataDir, board.id)
    const oldFile = diskBefore.assets.find((a) => a.id === firstAsset.id).file
    assert.match(oldFile, UUID_FILE_RE)
    const oldPath = path.join(assetDiskDir(dataDir, board.id), oldFile)
    assert.ok((await fsp.stat(oldPath)).isFile())

    // 替换前重新往白板里加内容
    r = await putBoard(board.id, board.edit, {
      items: [
        { id: 'n1', type: 'note', x: 1, y: 2, title: '留白', body: '确认一下', createdAt: '2026-12-19T00:00:00.000Z' },
        { id: 'img1', type: 'image', x: 30, y: 40, title: '配图', body: '', assetId: image.id, width: 248, createdAt: '2026-12-19T00:00:00.000Z' }
      ],
      view: { minX: 1, minY: 2, maxX: 30, maxY: 40 }
    })
    assert.equal(r.res.status, 200, r.text)
    assert.equal(r.json.project.items.length, 2)

    // 替换为 DWG：清空 items 与 view，旧 drawing 素材及文件被移除，图片素材保留
    r = await uploadDrawing(board.id, '一层平面图_改.DWG', DWG_BYTES, { token: board.edit, type: 'application/acad' })
    assert.equal(r.res.status, 200, r.text)
    project = r.json.project
    assert.equal(project.drawing.ext, 'dwg')
    assert.equal(project.drawing.name, '一层平面图_改.DWG')
    assert.equal(project.drawing.size, DWG_BYTES.length)
    assert.notEqual(project.drawing.assetId, firstAsset.id)
    assert.deepEqual(project.items, [])
    assert.equal(project.view, null)
    assert.equal(project.assets.length, 2)
    assert.ok(!project.assets.some((a) => a.id === firstAsset.id))
    assert.ok(project.assets.some((a) => a.id === image.id && a.kind === 'image'), '图片素材应保留')
    const newAsset = project.assets.find((a) => a.id === project.drawing.assetId)
    assert.equal(newAsset.kind, 'drawing')
    assert.equal(newAsset.mime, 'image/vnd.dwg')
    assert.ok(!r.text.includes(board.edit))

    await assert.rejects(fsp.stat(oldPath), /ENOENT/)
    const filesAfter = await assetsOnDisk(dataDir, board.id)
    assert.equal(filesAfter.length, 2)
    assert.ok(!filesAfter.includes(oldFile))
    const diskAfter = await storedProject(dataDir, board.id)
    assert.equal(diskAfter.assets.length, 2)
    const newDiskAsset = diskAfter.assets.find((a) => a.id === newAsset.id)
    assert.deepEqual(await fsp.readFile(path.join(assetDiskDir(dataDir, board.id), newDiskAsset.file)), DWG_BYTES)
    assert.deepEqual(await tmpEntries(dataDir), [])

    // 旧图纸不可再访问；新图纸可读；分享读取结果一致
    res = await fetch(apiUrl(`/api/projects/${board.id}/assets/${firstAsset.id}`, { k: board.share }))
    assertJsonError(await readJson(res), 404)
    res = await fetch(apiUrl(`/api/projects/${board.id}/assets/${newAsset.id}`, { k: board.share }))
    assert.equal(res.status, 200)
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), DWG_BYTES)
    const shared = await getBoard(board.id, board.share)
    assert.equal(shared.json.project.role, 'view')
    assert.equal('shareToken' in shared.json.project, false)
    assert.equal(shared.json.project.drawing.assetId, newAsset.id)
    assert.deepEqual(shared.json.project.items, [])
  })

  test('上传图纸的权限与校验：只读/无令牌/格式/缺文件被拒，不破坏现有 drawing', async () => {
    const board = await createBoard()
    let r = await uploadDrawing(board.id, '原始.dxf', DXF_BYTES, { token: board.edit })
    assert.equal(r.res.status, 200, r.text)
    const original = r.json.project.drawing
    const originalPath = `/api/projects/${board.id}/assets/${original.assetId}`

    for (const [name, bytes] of [['说明.txt', Buffer.from('hello')], ['方案.pdf', Buffer.from('%PDF-1.4')], ['noextension', Buffer.from('x')]]) {
      r = await uploadDrawing(board.id, name, bytes, { token: board.edit })
      assertJsonError(r, 400, /仅支持 .dwg 或 .dxf/)
    }
    r = await uploadDrawing(board.id, null, null, { token: board.edit })
    assertJsonError(r, 400, /未找到上传文件/)
    r = await uploadDrawing(board.id, 'x.dxf', DXF_BYTES, { token: board.edit, field: 'upload' })
    assertJsonError(r, 400, /上传字段不正确/)
    r = await uploadDrawing(board.id, 'empty.dxf', Buffer.alloc(0), { token: board.edit })
    assertJsonError(r, 400, /内容为空/)
    r = await uploadDrawing(board.id, 'share.dxf', DXF_BYTES, { token: board.share })
    assertJsonError(r, 403, /只读/)
    r = await uploadDrawing(board.id, 'anon.dxf', DXF_BYTES)
    assertJsonError(r, 401)
    r = await uploadDrawing(board.id, 'wrong.dxf', DXF_BYTES, { token: 'wrong' })
    assertJsonError(r, 403)

    r = await getBoard(board.id, board.edit)
    assert.deepEqual(r.json.project.drawing, original)
    assert.equal(r.json.project.assets.length, 1)
    let res = await fetch(apiUrl(originalPath, { k: board.share }))
    assert.equal(res.status, 200)
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), DXF_BYTES)
    assert.deepEqual(await tmpEntries(dataDir), [])

    // 请求头鉴权上传替换图纸，旧文件被清理
    const oldFile = (await storedProject(dataDir, board.id)).assets[0].file
    r = await uploadDrawing(board.id, '替换图纸.dwg', DWG_BYTES, { header: board.edit, type: 'application/acad' })
    assert.equal(r.res.status, 200, r.text)
    assert.equal(r.json.project.drawing.ext, 'dwg')
    assert.notEqual(r.json.project.drawing.assetId, original.assetId)
    assert.equal(r.json.project.assets.length, 1)
    await assert.rejects(fsp.stat(path.join(assetDiskDir(dataDir, board.id), oldFile)), /ENOENT/)
    res = await fetch(apiUrl(`/api/projects/${board.id}/assets/${r.json.project.drawing.assetId}`, { k: board.share }))
    assert.equal(res.status, 200)
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), DWG_BYTES)
    res = await fetch(apiUrl(originalPath, { k: board.share }))
    assertJsonError(await readJson(res), 404)
  })

  /* ---------------------------------- 7. 大小限制 ---------------------------------- */
  test('MAX_UPLOAD_MB 生效：超限上传返回中文 413、临时文件清理，小文件仍可上传', async (t) => {
    const previous = process.env.MAX_UPLOAD_MB
    let limited
    try {
      process.env.MAX_UPLOAD_MB = '0.001'
      limited = await startApp({ dataDir: path.join(tmpDir, 'data-limited') })
    } finally {
      if (previous === undefined) delete process.env.MAX_UPLOAD_MB
      else process.env.MAX_UPLOAD_MB = previous
    }
    t.after(() => stopServer(limited.srv))
    const origin = limited.origin
    const limitedRoot = path.join(tmpDir, 'data-limited')
    const created = await (await fetch(`${origin}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '限额测试' })
    })).json()
    const id = created.project.id
    const edit = created.editToken
    const big = Buffer.alloc(4096, 0x41)

    const postForm = async (endpoint, form) => readJson(await fetch(`${origin}${endpoint}`, { method: 'POST', body: form }))
    let form = new FormData()
    form.append('file', new Blob([big], { type: 'image/png' }), 'big.png')
    let r = await postForm(`/api/projects/${id}/assets?k=${encodeURIComponent(edit)}&kind=image`, form)
    assertJsonError(r, 413, /不能超过|过大/)
    assert.deepEqual(await fsp.readdir(path.join(limitedRoot, 'projects', id, 'assets')), [])
    assert.deepEqual(await fsp.readdir(path.join(limitedRoot, 'tmp')), [])

    form = new FormData()
    form.append('file', new Blob([big], { type: 'application/dxf' }), 'big.dxf')
    r = await postForm(`/api/projects/${id}/drawing?k=${encodeURIComponent(edit)}`, form)
    assertJsonError(r, 413, /不能超过|过大/)
    assert.deepEqual(await fsp.readdir(path.join(limitedRoot, 'tmp')), [])

    let res = await fetch(`${origin}/api/projects/${id}?k=${encodeURIComponent(edit)}`)
    let state = await res.json()
    assert.deepEqual(state.project.assets, [])
    assert.equal(state.project.drawing, null)

    form = new FormData()
    form.append('file', new Blob([PNG_1PX], { type: 'image/png' }), 'ok.png')
    r = await postForm(`/api/projects/${id}/assets?k=${encodeURIComponent(edit)}&kind=image`, form)
    assert.equal(r.res.status, 201, r.text)
    assert.equal(r.json.asset.size, PNG_1PX.length)
  })

  test('JSON 请求体超过 10MB 返回中文 413，且不修改数据', async () => {
    const board = await createBoard()
    const huge = JSON.stringify({ title: '超'.repeat(3_500_000) })
    assert.ok(Buffer.byteLength(huge) > 10 * 1024 * 1024)
    const res = await fetch(apiUrl(`/api/projects/${board.id}`, { k: board.edit }), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: huge
    })
    const parsed = await readJson(res)
    assertJsonError(parsed, 413, /过大|不能超过/)
    const after = await getBoard(board.id, board.edit)
    assert.equal(after.json.project.title, board.project.title)
  })

  /* ---------------------------------- 8. 并发与数据整洁 ---------------------------------- */
  test('并发写入：项目写锁下并发 PUT 与并发上传素材均不丢更新', async () => {
    const board = await createBoard()
    const n = 8
    const results = await Promise.all(
      Array.from({ length: n }, (_, i) =>
        putBoard(board.id, board.edit, i % 2 === 0 ? { title: `并发标题-${i}` } : { description: `并发描述-${i}` })
      )
    )
    for (const r of results) assert.equal(r.res.status, 200, r.text)
    let state = (await getBoard(board.id, board.edit)).json.project
    const titles = Array.from({ length: n }, (_, i) => `并发标题-${i}`).filter((_, i) => i % 2 === 0)
    const descs = Array.from({ length: n }, (_, i) => `并发描述-${i}`).filter((_, i) => i % 2 === 1)
    assert.ok(titles.includes(state.title), `标题应来自某次并发写入：${state.title}`)
    assert.ok(descs.includes(state.description), `描述应来自某次并发写入：${state.description}`)

    const uploads = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        uploadAsset(board.id, 'image', `并发-${i}.png`, Buffer.concat([PNG_1PX, Buffer.from([i])]), { token: board.edit, type: 'image/png' })
      )
    )
    for (const r of uploads) assert.equal(r.res.status, 201, r.text)
    const ids = uploads.map((r) => r.json.asset.id)
    assert.equal(new Set(ids).size, 6)
    state = (await getBoard(board.id, board.edit)).json.project
    assert.equal(state.assets.length, 6, '并发上传的素材不应互相覆盖')
    assert.deepEqual(new Set(state.assets.map((a) => a.id)), new Set(ids))
    assert.equal((await assetsOnDisk(dataDir, board.id)).length, 6)
    for (let i = 0; i < 6; i += 1) {
      const res = await fetch(apiUrl(`/api/projects/${board.id}/assets/${ids[i]}`, { k: board.share }))
      assert.equal(res.status, 200)
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), Buffer.concat([PNG_1PX, Buffer.from([i])]))
    }
    assert.deepEqual(await tmpEntries(dataDir), [])
  })

  test('落盘后数据目录整洁：项目目录均为合法 id、素材均为 UUID 文件名、无遗留临时文件', async () => {
    const names = await fsp.readdir(path.join(dataDir, 'projects'))
    assert.ok(names.length >= 8)
    assert.ok(names.every((name) => PROJECT_ID_RE.test(name)))
    assert.deepEqual(await tmpEntries(dataDir), [])
    for (const name of names) {
      const entries = await fsp.readdir(path.join(dataDir, 'projects', name))
      assert.deepEqual(entries.sort(), ['assets', 'project.json'], `项目 ${name} 不应残留临时文件`)
      const files = await fsp.readdir(path.join(dataDir, 'projects', name, 'assets'))
      assert.ok(files.every((file) => UUID_FILE_RE.test(file)), `素材应为 UUID 文件名：${files.join(', ')}`)
    }
    const top = await fsp.readdir(tmpDir)
    assert.ok(top.every((name) => name === 'data' || name === 'dist' || name.startsWith('data-')), top.join(','))
  })

  test('内部访问登录：配置后 API 必须带会话 Cookie，登录/退出与状态接口正确', async (t) => {
    const authData = path.join(tmpDir, 'data-auth')
    await fsp.mkdir(authData, { recursive: true })
    const password = 'test-access-password-123'
    const salt = crypto.randomBytes(16)
    const hash = crypto.scryptSync(password, salt, 64)
    const accessConfig = {
      username: 'tester',
      passwordHash: `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`,
      sessionSecret: crypto.randomBytes(32).toString('base64url'),
      sessionDays: 7
    }
    const started = await startApp({ dataDir: authData, accessConfig })
    t.after(async () => { await stopServer(started.srv); await fsp.rm(authData, { recursive: true, force: true }) })
    const origin = started.origin

    let res = await fetch(`${origin}/api/health`)
    assert.equal(res.status, 200, 'health should stay reachable without login')
    res = await fetch(`${origin}/api/auth/status`)
    assert.deepEqual(await res.json(), { authEnabled: true, authenticated: false, account: null, feishuEnabled: false })

    res = await fetch(`${origin}/api/projects`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: '需要登录' })
    })
    assert.equal(res.status, 401)
    assert.equal(res.headers.get('x-tushuo-auth'), 'required')
    assert.match((await res.json()).message, /登录/)

    res = await fetch(`${origin}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'tester', password: 'wrong-password' })
    })
    assert.equal(res.status, 401)
    res = await fetch(`${origin}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'tester', password })
    })
    assert.equal(res.status, 200)
    const setCookie = res.headers.get('set-cookie') || ''
    assert.match(setCookie, /tushuo_session=/)
    assert.match(setCookie, /HttpOnly/)
    assert.match(setCookie, /SameSite=Lax/)
    const cookie = setCookie.split(';')[0]

    res = await fetch(`${origin}/api/auth/status`, { headers: { cookie } })
    const signedIn = await res.json()
    assert.equal(signedIn.authEnabled, true)
    assert.equal(signedIn.authenticated, true)
    assert.equal(signedIn.account.role, 'admin')
    assert.equal(signedIn.account.kind, 'legacy')
    assert.equal(signedIn.account.username, 'tester')
    res = await fetch(`${origin}/api/projects`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify({ title: '已登录项目' })
    })
    assert.equal(res.status, 201)
    const created = await res.json()
    res = await fetch(`${origin}/api/projects/${created.project.id}?k=${created.editToken}`, { headers: { cookie } })
    assert.equal(res.status, 200)
    res = await fetch(`${origin}/api/projects/${created.project.id}?k=${created.editToken}`)
    assert.equal(res.status, 401, 'valid project token alone must not bypass the internal login')

    res = await fetch(`${origin}/api/auth/logout`, { method: 'POST', headers: { cookie } })
    assert.equal(res.status, 200)
    assert.match(res.headers.get('set-cookie') || '', /Max-Age=0/)
  })

})
