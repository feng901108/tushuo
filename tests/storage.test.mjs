/**
 * 图说 · 对象存储（TOS）素材测试
 *
 * 起一个本地假 TOS HTTP 服务（tests/fake-tos.mjs），让真实的 @volcengine/tos-sdk
 * 走 PUT / HEAD / GET(Range) / DELETE，验证：
 *  - 上传的素材（图纸 / 图片 / 视频 / PDF）只进 TOS，前缀 tushuo/projects/<id>/assets/；
 *  - 项目 JSON 与 tmp 仍在本地；上传成功后 tmp 清空；
 *  - /api 鉴权后的下载、Range / HEAD、公开分享 token 都走服务端代理（不暴露裸对象 URL）；
 *  - 删除图纸 / 项目会清理对象；上传 / 读取失败不留脏记录；对象丢失 → 404；
 *  - 多页 PDF 共享一个对象，按引用清理；
 *  - 未配置 TOS 时回退本地磁盘（由 api.test.mjs 覆盖）。
 */
import { describe, test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createApp } from '../server/index.mjs'
import { assetObjectKey, parseByteRange, readTosConfig } from '../server/tos.mjs'
import { startFakeTos, expectedKey } from './fake-tos.mjs'

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
)
const VIDEO_BYTES = Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 13 + 7) % 256))
const DXF_BYTES = Buffer.from('0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1027\n0\nENDSEC\n0\nEOF\n', 'utf8')
const FIXTURE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const execFileAsync = promisify(execFile)
const PDF_2PAGES = readFileSync(path.join(FIXTURE_DIR, 'plan-2pages.pdf'))

let tmpDir
let dataDir
let fake
let server
let base
let tosConfig

function apiUrl(pathname, params = {}) {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) if (value !== undefined) search.set(key, String(value))
  const qs = search.toString()
  return `${base}${pathname}${qs ? `?${qs}` : ''}`
}
async function readJson(res) {
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* keep text */ }
  return { res, text, json }
}
function assertJsonError(result, status, pattern) {
  const { res, json, text } = result
  assert.equal(res.status, status, `期望 ${status}，实际 ${res.status}：${text}`)
  assert.match(res.headers.get('content-type') || '', /^application\/json/)
  assert.ok(json && typeof json.message === 'string', `错误响应应为 { message }：${text}`)
  if (pattern) assert.match(json.message, pattern)
}
async function createBoard(payload = { title: 'TOS 测试项目' }) {
  const res = await fetch(apiUrl('/api/projects'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  })
  const parsed = await readJson(res)
  assert.equal(res.status, 201, `创建白板失败：${parsed.text}`)
  return { id: parsed.json.project.id, edit: parsed.json.editToken, share: parsed.json.project.shareToken, project: parsed.json.project }
}
async function uploadAsset(id, kind, filename, bytes, token) {
  const form = new FormData()
  form.append('file', new Blob([bytes]), filename)
  const res = await fetch(apiUrl(`/api/projects/${id}/assets`, { k: token, kind }), { method: 'POST', body: form })
  return readJson(res)
}
async function uploadDrawing(id, filename, bytes, { token, pages } = {}) {
  const form = new FormData()
  form.append('file', new Blob([bytes]), filename)
  const res = await fetch(apiUrl(`/api/projects/${id}/drawings`, { k: token, ...(pages !== undefined ? { pages } : {}) }), { method: 'POST', body: form })
  return readJson(res)
}
async function getBoard(id, token) {
  return readJson(await fetch(apiUrl(`/api/projects/${id}`, { k: token })))
}
async function deleteDrawing(id, token, drawingId) {
  return readJson(await fetch(apiUrl(`/api/projects/${id}/drawings/${drawingId}`, { k: token }), { method: 'DELETE' }))
}
const storedProject = async (root, id) => JSON.parse(await fsp.readFile(path.join(root, 'projects', id, 'project.json'), 'utf8'))
const tmpEntries = (root) => fsp.readdir(path.join(root, 'tmp')).catch(() => [])
const assetDiskDir = (root, id) => path.join(root, 'projects', id, 'assets')
const assetsOnDisk = (root, id) => fsp.readdir(assetDiskDir(root, id)).catch(() => [])

describe('图说 · TOS 对象存储素材', { concurrency: false }, () => {
  before(async () => {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'tushuo-tos-test-'))
    dataDir = path.join(tmpDir, 'data')
    const distDir = path.join(tmpDir, 'dist')
    await fsp.mkdir(path.join(distDir, 'assets'), { recursive: true })
    await fsp.writeFile(path.join(distDir, 'index.html'), '<!doctype html><html><body>tushuo</body></html>')
    fake = await startFakeTos({ bucket: 'test-bucket' })
    tosConfig = {
      bucket: 'test-bucket',
      region: 'cn-beijing',
      accessKeyId: 'test-access-key-id',
      secretAccessKey: 'test-secret-access-key',
      endpoint: fake.origin,
      intranetEndpoint: '',
      publicHost: '',
      forcePathStyle: true
    }
    const app = createApp({ dataDir, distDir, tosConfig })
    server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    base = `http://127.0.0.1:${server.address().port}`
  })

  after(async () => {
    if (server) await new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()) })
    if (fake) await fake.close()
    if (tmpDir) await fsp.rm(tmpDir, { recursive: true, force: true })
  })

  test('TOS 配置读取 / 对象 key / byte range 解析（纯函数）', () => {
    assert.equal(readTosConfig({}), null)
    assert.equal(readTosConfig({ TOS_BUCKET: 'b', TOS_REGION: 'cn-beijing', TOS_ACCESS_KEY_ID: 'a' }), null, '缺 secret 时不启用')
    const cfg = readTosConfig({
      TOS_BUCKET: 'platform-bucket', TOS_REGION: 'cn-beijing', TOS_ACCESS_KEY_ID: 'ak', TOS_SECRET_ACCESS_KEY: 'sk',
      TOS_ENDPOINT: 'tos-cn-beijing.volces.com', TOS_INTRANET_ENDPOINT: 'tos-cn-beijing.ivolces.com', TOS_PUBLIC_HOST: 'https://cdn.example.com',
      TUSHUO_TOS_BUCKET: 'tushuo-bucket'
    })
    assert.equal(cfg.bucket, 'tushuo-bucket', 'TUSHUO_TOS_* 可单独覆盖')
    assert.equal(cfg.region, 'cn-beijing')
    assert.equal(cfg.endpoint, 'tos-cn-beijing.ivolces.com', '服务端优先内网 endpoint（与平台一致）')
    assert.equal(cfg.intranetEndpoint, 'tos-cn-beijing.ivolces.com')
    assert.equal(cfg.publicHost, 'https://cdn.example.com')
    assert.equal(readTosConfig({ TOS_BUCKET: 'b', TOS_REGION: 'r', TOS_ACCESS_KEY_ID: 'a', TOS_SECRET_ACCESS_KEY: 's' }).bucket, 'b')

    assert.equal(
      assetObjectKey('p_0123456789', '11111111-2222-4333-8444-555555555555.png'),
      'tushuo/projects/p_0123456789/assets/11111111-2222-4333-8444-555555555555.png'
    )
    assert.throws(() => assetObjectKey('../x', 'a.png'))
    assert.throws(() => assetObjectKey('p_0123456789', '../project.json'))

    assert.equal(parseByteRange(undefined, 300), null)
    assert.deepEqual(parseByteRange('bytes=0-99', 300), { start: 0, end: 99 })
    assert.deepEqual(parseByteRange('bytes=100-', 300), { start: 100, end: 299 })
    assert.deepEqual(parseByteRange('bytes=-50', 300), { start: 250, end: 299 })
    assert.deepEqual(parseByteRange('bytes=200-9999', 300), { start: 200, end: 299 })
    assert.equal(parseByteRange('bytes=9999-10000', 300), 'invalid')
    assert.equal(parseByteRange('bytes=5-2', 300), 'invalid')
    assert.equal(parseByteRange('bytes=0-1,4-5', 300), 'invalid')
    assert.equal(parseByteRange('items=0-1', 300), 'invalid')
    assert.equal(parseByteRange('bytes=0-0', 0), 'invalid')
  })

  test('上传图片 / 视频 / 图纸只进 TOS：key 前缀、MIME、本地 assets 为空、tmp 清空', async () => {
    const board = await createBoard({ title: 'TOS 上传' })
    const beforeKeys = new Set(fake.objects.keys())

    const image = await uploadAsset(board.id, 'image', '现场照片.png', PNG_1PX, board.edit)
    assert.equal(image.res.status, 201, image.text)
    const imageAsset = image.json.asset
    assert.ok(!('storage' in imageAsset) && !('objectKey' in imageAsset) && !('file' in imageAsset), '公开响应不暴露内部存储字段 / 裸对象 URL')
    const storedAfterImage = await storedProject(dataDir, board.id)
    const imageRecord = storedAfterImage.assets.find((asset) => asset.id === imageAsset.id)
    assert.equal(imageRecord.storage, 'tos')
    assert.equal(imageRecord.kind, 'image')
    assert.equal(imageRecord.mime, 'image/png')
    assert.equal(imageRecord.objectKey, expectedKey(board.id, imageRecord.file))
    assert.match(imageRecord.objectKey, new RegExp(`^tushuo/projects/${board.id}/assets/[0-9a-f-]{36}\\.png$`))
    assert.ok(fake.objects.has(imageRecord.objectKey), '对象应在假 TOS 里')
    assert.deepEqual(fake.objects.get(imageRecord.objectKey).body, PNG_1PX)
    assert.equal(fake.objects.get(imageRecord.objectKey).contentType, 'image/png')
    assert.deepEqual(await assetsOnDisk(dataDir, board.id), [], '本地 data/projects/<id>/assets 不应再写文件')
    assert.equal(await fsp.access(path.join(dataDir, 'projects', board.id, 'project.json')).then(() => true), true, 'project.json 仍在本地')
    assert.deepEqual(await tmpEntries(dataDir), [], 'TOS 上传成功后 tmp 应清空')

    const video = await uploadAsset(board.id, 'video', '现场视频.mp4', VIDEO_BYTES, board.edit)
    assert.equal(video.res.status, 201, video.text)
    const storedAfterVideo = await storedProject(dataDir, board.id)
    const videoRecord = storedAfterVideo.assets.find((asset) => asset.id === video.json.asset.id)
    assert.equal(videoRecord.storage, 'tos')
    assert.equal(videoRecord.mime, 'video/mp4')
    assert.ok(fake.objects.has(videoRecord.objectKey))

    const drawing = await uploadDrawing(board.id, '一层平面.dxf', DXF_BYTES, { token: board.edit })
    assert.equal(drawing.res.status, 201, drawing.text)
    const storedAfterDrawing = await storedProject(dataDir, board.id)
    const drawingRecord = storedAfterDrawing.assets.find((asset) => asset.id === drawing.json.drawing.assetId)
    assert.equal(drawingRecord.storage, 'tos')
    assert.equal(drawingRecord.kind, 'drawing')
    assert.equal(drawingRecord.mime, 'image/vnd.dxf')
    assert.ok(drawingRecord.objectKey.startsWith(`tushuo/projects/${board.id}/assets/`))
    assert.ok(fake.objects.has(drawingRecord.objectKey))

    const newKeys = [...fake.objects.keys()].filter((key) => !beforeKeys.has(key))
    assert.equal(newKeys.length, 3)
    assert.ok(newKeys.every((key) => key.startsWith(`tushuo/projects/${board.id}/assets/`)), '所有对象都在项目前缀下')
    assert.deepEqual(await assetsOnDisk(dataDir, board.id), [])
    assert.deepEqual(await tmpEntries(dataDir), [])
  })

  test('鉴权后从 TOS 代理下载：字节一致、MIME、HEAD、Range 206 / 后缀 / 416、公开分享 token', async () => {
    const board = await createBoard({ title: 'TOS 读取' })
    const image = (await uploadAsset(board.id, 'image', '现场照片.png', PNG_1PX, board.edit)).json.asset
    const video = (await uploadAsset(board.id, 'video', '现场视频.mp4', VIDEO_BYTES, board.edit)).json.asset
    const assetPath = (assetId) => `/api/projects/${board.id}/assets/${assetId}`

    let res = await fetch(apiUrl(assetPath(image.id), { k: board.edit }))
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'image/png')
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(res.headers.get('accept-ranges'), 'bytes')
    assert.equal(res.headers.get('content-length'), String(PNG_1PX.length))
    assert.match(res.headers.get('content-disposition') || '', /^inline;/)
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG_1PX)

    res = await fetch(apiUrl(assetPath(image.id), { k: board.share }))
    assert.equal(res.status, 200)
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG_1PX)

    res = await fetch(apiUrl(assetPath(image.id), { k: board.edit }), { method: 'HEAD' })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'image/png')
    assert.equal(res.headers.get('content-length'), String(PNG_1PX.length))
    assert.equal(await res.text(), '')

    res = await fetch(apiUrl(assetPath(video.id), { k: board.edit }), { headers: { Range: 'bytes=0-99' } })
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

    // 未授权不能读（对象本身没有任何公开 URL 暴露给页面）
    res = await fetch(apiUrl(assetPath(image.id)))
    assertJsonError(await readJson(res), 401)
    res = await fetch(apiUrl(assetPath(image.id), { k: 'wrong-token' }))
    assertJsonError(await readJson(res), 403)

    // 公开分享：用分享 token 走 /api/public/shares/.../assets/...（同样由服务端代理）
    const share = await readJson(await fetch(apiUrl(`/api/projects/${board.id}/shares`, { k: board.edit }), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label: 'tos public share' })
    }))
    assert.equal(share.res.status, 201, share.text)
    const shareToken = share.json.share.token
    res = await fetch(apiUrl(`/api/public/shares/${shareToken}/assets/${image.id}`))
    assert.equal(res.status, 200)
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG_1PX)
    res = await fetch(apiUrl(`/api/public/shares/${shareToken}/assets/${image.id}`), { headers: { Range: 'bytes=0-9' } })
    assert.equal(res.status, 206)
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG_1PX.subarray(0, 10))
  })

  test('多页 PDF 共享一个 TOS 对象；删除按引用清理；删除项目清理全部对象', async () => {
    const board = await createBoard({ title: 'TOS 多页' })
    const r = await uploadDrawing(board.id, '两层平面.pdf', PDF_2PAGES, { token: board.edit, pages: 2 })
    assert.equal(r.res.status, 201, r.text)
    const project = r.json.project
    const pages = project.drawings.filter((drawing) => drawing.ext === 'pdf')
    assert.equal(pages.length, 2)
    assert.equal(pages[0].assetId, pages[1].assetId)
    assert.deepEqual(pages.map((drawing) => drawing.page), [1, 2])
    const stored = await storedProject(dataDir, board.id)
    const record = stored.assets.find((asset) => asset.id === pages[0].assetId)
    assert.equal(record.storage, 'tos')
    assert.equal(record.mime, 'application/pdf')
    assert.equal([...fake.objects.values()].filter((entry) => entry.body.equals(PDF_2PAGES)).length, 1, '两页共用同一份 PDF 对象')
    assert.ok(fake.objects.has(record.objectKey))

    let res = await fetch(apiUrl(`/api/projects/${board.id}/assets/${pages[0].assetId}`, { k: board.edit }))
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'application/pdf')
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PDF_2PAGES)

    // 删第 1 页：对象还在；删第 2 页：对象清理
    let del = await deleteDrawing(board.id, board.edit, pages[0].id)
    assert.equal(del.res.status, 200, del.text)
    assert.ok(fake.objects.has(record.objectKey), '还有一页引用时不删对象')
    del = await deleteDrawing(board.id, board.edit, pages[1].id)
    assert.equal(del.res.status, 200, del.text)
    assert.equal(fake.objects.has(record.objectKey), false, '最后一页删除后清理 TOS 对象')
    assert.equal(del.json.project.assets.some((asset) => asset.id === pages[0].assetId), false)

    // 项目删除：其余素材对象全部清理
    const image = (await uploadAsset(board.id, 'image', '图.png', PNG_1PX, board.edit)).json.asset
    const video = (await uploadAsset(board.id, 'video', '视频.mp4', VIDEO_BYTES, board.edit)).json.asset
    const storedBeforeDelete = await storedProject(dataDir, board.id)
    const keys = storedBeforeDelete.assets.filter((asset) => asset.storage === 'tos').map((asset) => asset.objectKey)
    assert.ok(keys.length >= 2)
    assert.ok(keys.every((key) => fake.objects.has(key)))
    const removeRes = await fetch(apiUrl(`/api/projects/${board.id}`, { k: board.edit }), { method: 'DELETE' })
    assert.equal(removeRes.status, 200)
    assert.ok(keys.every((key) => !fake.objects.has(key)), '删除项目应清理该项目的 TOS 对象')
  })

  test('失败与脏数据：TOS 上传失败不留记录 / tmp；读取失败 502 可重试；对象丢失 404；删除幂等', async () => {
    const board = await createBoard({ title: 'TOS 失败' })

    // 上传失败：502 中文、项目无新 asset、tmp 清空、TOS 无新对象
    // SDK 自身会重试 5xx（maxRetryCount=2）：要让它彻底失败，连续失败次数需超过重试次数。
    const objectsBefore = fake.objects.size
    fake.failures.put = 5
    let r = await uploadAsset(board.id, 'image', '上传失败.png', PNG_1PX, board.edit)
    assertJsonError(r, 502, /对象存储/)
    fake.failures.put = 0
    let project = (await getBoard(board.id, board.edit)).json.project
    assert.equal(project.assets.length, 0)
    assert.deepEqual(await tmpEntries(dataDir), [])
    assert.equal(fake.objects.size, objectsBefore, '失败的上传不应在 TOS 留下对象')

    // 正常上传后，GET 时 TOS 读失败 → 502（可重试，记录仍在）；再次 GET 正常
    const image = (await uploadAsset(board.id, 'image', '正常.png', PNG_1PX, board.edit)).json.asset
    fake.failures.get = 5
    let res = await fetch(apiUrl(`/api/projects/${board.id}/assets/${image.id}`, { k: board.edit }))
    assert.equal(res.status, 502)
    assert.match(await res.text(), /对象存储/)
    fake.failures.get = 0
    res = await fetch(apiUrl(`/api/projects/${board.id}/assets/${image.id}`, { k: board.edit }))
    assert.equal(res.status, 200)
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG_1PX)

    // 对象被外部删掉 → 404，且记录不崩
    const stored = await storedProject(dataDir, board.id)
    const record = stored.assets.find((asset) => asset.id === image.id)
    fake.removeDirect(record.objectKey)
    res = await fetch(apiUrl(`/api/projects/${board.id}/assets/${image.id}`, { k: board.edit }))
    assertJsonError(await readJson(res), 404, /素材文件不存在/)

    // 删除图纸：对象已不在也成功（404 幂等），并清理记录
    const drawing = await uploadDrawing(board.id, '图纸.dxf', DXF_BYTES, { token: board.edit })
    assert.equal(drawing.res.status, 201, drawing.text)
    const drawingAsset = drawing.json.project.assets.find((asset) => asset.id === drawing.json.drawing.assetId)
    fake.removeDirect(drawingAsset.objectKey)
    const del = await deleteDrawing(board.id, board.edit, drawing.json.drawing.id)
    assert.equal(del.res.status, 200, del.text)
    assert.equal(del.json.project.assets.some((asset) => asset.id === drawingAsset.id), false)

    // 删除项目的 TOS 删除失败不影响本地删除（尽力而为）
    fake.failures.delete = 5
    const delBoard = await createBoard({ title: 'TOS 删除失败' })
    await uploadAsset(delBoard.id, 'image', '删不掉.png', PNG_1PX, delBoard.edit)
    const deleteRes = await fetch(apiUrl(`/api/projects/${delBoard.id}`, { k: delBoard.edit }), { method: 'DELETE' })
    assert.equal(deleteRes.status, 200, await deleteRes.text())
    assert.equal(await fsp.access(path.join(dataDir, 'projects', delBoard.id)).then(() => true, () => false), false, '本地项目目录仍应删除')
    fake.failures.delete = 0
  })

  test('迁移脚本：dry-run → --apply --verify → 幂等 exists → --delete-local（不打印密钥）', async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'tushuo-migrate-test-'))
    try {
      const projectId = 'p_abcdef0123'
      const dir = path.join(root, 'projects', projectId)
      const assetsDir = path.join(dir, 'assets')
      await fsp.mkdir(assetsDir, { recursive: true })
      const storedName = '11111111-2222-4333-8444-555555555555.png'
      await fsp.writeFile(path.join(assetsDir, storedName), PNG_1PX)
      const now = new Date().toISOString()
      await fsp.writeFile(path.join(dir, 'project.json'), JSON.stringify({
        id: projectId, title: '待迁移项目', description: '', createdAt: now, updatedAt: now, schemaVersion: 2,
        drawings: [], items: [],
        assets: [{ id: 'a_0123456789abcdef', kind: 'image', name: '旧图.png', mime: 'image/png', size: PNG_1PX.length, ext: 'png', createdAt: now, file: storedName }],
        shares: [], editToken: 'edit-token', shareToken: 'share-token'
      }, null, 2))
      const script = path.join(ROOT, 'scripts', 'migrate-tushuo-assets-to-tos.mjs')
      const secret = 'super-secret-must-not-be-printed'
      const env = {
        ...process.env,
        TOS_BUCKET: 'test-bucket', TOS_REGION: 'cn-beijing', TOS_ACCESS_KEY_ID: 'test-ak', TOS_SECRET_ACCESS_KEY: secret,
        TOS_ENDPOINT: fake.origin, TUSHUO_TOS_FORCE_PATH_STYLE: '1'
      }
      const key = `tushuo/projects/${projectId}/assets/${storedName}`

      // 1) 默认 dry-run：列出计划，不上传、不改 project.json
      const dry = await execFileAsync(process.execPath, [script, '--data-dir', root], { env })
      assert.match(dry.stdout, /\[plan\] p_abcdef0123 a_0123456789abcdef image 11111111-2222-4333-8444-555555555555\.png/)
      assert.match(dry.stdout, /planned=1 uploaded=0 exists=0 failed=0/)
      assert.equal(fake.objects.has(key), false)
      let project = JSON.parse(await fsp.readFile(path.join(dir, 'project.json'), 'utf8'))
      assert.equal(project.assets[0].storage, undefined)

      // 2) --apply --verify --manifest：上传、校验、更新 JSON、留备份
      const manifestPath = path.join(root, 'manifest.json')
      const applied = await execFileAsync(process.execPath, [script, '--data-dir', root, '--apply', '--verify', '--manifest', manifestPath], { env })
      assert.match(applied.stdout, /uploaded=1 exists=0 failed=0/)
      assert.ok(!applied.stdout.includes(secret) && !applied.stderr.includes(secret), '脚本不能打印密钥')
      project = JSON.parse(await fsp.readFile(path.join(dir, 'project.json'), 'utf8'))
      assert.equal(project.assets[0].storage, 'tos')
      assert.equal(project.assets[0].objectKey, key)
      assert.equal(project.assets[0].file, storedName, 'file 字段保留（只用于本地旧数据标识 / 回滚）')
      assert.ok(fake.objects.has(key))
      assert.deepEqual(fake.objects.get(key).body, PNG_1PX)
      assert.equal(await fsp.access(path.join(dir, 'project.json.before-tos.bak')).then(() => true), true, '应保留修改前的 project.json 备份')
      const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'))
      assert.equal(manifest.items.length, 1)
      assert.equal(manifest.items[0].status, 'uploaded')
      assert.equal(manifest.items[0].objectKey, key)
      assert.equal(manifest.items[0].sha256, crypto.createHash('sha256').update(PNG_1PX).digest('hex'))
      assert.equal(manifest.totals.uploaded, 1)
      assert.equal(manifest.prefix, 'tushuo/')

      // 3) 模拟「对象已上传但 project.json 还没写」：不带 storage 重跑 → exists，不重复上传
      delete project.assets[0].storage
      delete project.assets[0].objectKey
      await fsp.writeFile(path.join(dir, 'project.json'), JSON.stringify(project, null, 2))
      const putsBefore = fake.stats.puts
      const again = await execFileAsync(process.execPath, [script, '--data-dir', root, '--apply', '--verify'], { env })
      assert.match(again.stdout, /uploaded=0 exists=1 failed=0/)
      assert.equal(fake.stats.puts, putsBefore, '已存在且校验通过时不应重复上传')
      project = JSON.parse(await fsp.readFile(path.join(dir, 'project.json'), 'utf8'))
      assert.equal(project.assets[0].storage, 'tos')

      // 4) --delete-local：校验成功后删除本地素材文件；project.json / 备份仍在
      const cleaned = await execFileAsync(process.execPath, [script, '--data-dir', root, '--apply', '--verify', '--delete-local'], { env })
      assert.match(cleaned.stdout, /deletedLocal=1/)
      assert.equal(await fsp.access(path.join(assetsDir, storedName)).then(() => true, () => false), false)
      assert.equal(await fsp.access(path.join(dir, 'project.json')).then(() => true), true)
      assert.equal(await fsp.access(path.join(dir, 'project.json.before-tos.bak')).then(() => true), true)
      assert.ok(fake.objects.has(key), '--delete-local 不删除 TOS 对象')
    } finally {
      await fsp.rm(root, { recursive: true, force: true })
    }
  })

  test('同一个项目未超限前的并发上传仍受写锁保护（对象不丢）', async () => {
    const board = await createBoard({ title: 'TOS 并发' })
    const uploads = await Promise.all([
      uploadAsset(board.id, 'image', 'a.png', PNG_1PX, board.edit),
      uploadAsset(board.id, 'image', 'b.png', PNG_1PX, board.edit),
      uploadAsset(board.id, 'image', 'c.png', PNG_1PX, board.edit)
    ])
    assert.ok(uploads.every((item) => item.res.status === 201))
    const project = (await getBoard(board.id, board.edit)).json.project
    assert.equal(project.assets.length, 3)
    const stored = await storedProject(dataDir, board.id)
    assert.equal(stored.assets.length, 3)
    assert.ok(stored.assets.every((asset) => asset.storage === 'tos' && fake.objects.has(asset.objectKey)))
    assert.deepEqual(await tmpEntries(dataDir), [])
  })
})
