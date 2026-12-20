/**
 * 图说 · CAD 设计沟通白板 —— 后端 API
 *
 * 零数据库依赖：每个白板是一个目录，project.json 以“临时文件 + rename”原子写入，
 * 上传素材经临时目录落盘后 rename 到 assets/，所有写操作串行化于项目级互斥锁。
 * 令牌（editToken / shareToken）只存在于 project.json，任何公开响应都不会带出 editToken
 * 或内部存储文件名。createApp 可独立用于测试；直接 `node server/index.mjs` 时启动服务。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import multer from 'multer'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

const PROJECT_ID_RE = /^p_[a-f0-9]{10}$/, ASSET_ID_RE = /^a_[a-f0-9]{16}$/
const UUID_FILE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]+$/i
const DEFAULT_TITLE = '未命名白板', TITLE_MAX = 120, DESCRIPTION_MAX = 2000, ITEMS_MAX = 500
const ITEM_ID_RE = /^[A-Za-z0-9_-]{1,64}$/, ITEM_TITLE_MAX = 200, ITEM_BODY_MAX = 4000, ITEM_WIDTH_MAX = 10000, REGION_MAX_POINTS = 400
const POSTER_MAX = 1_000_000, POSTER_RE = /^data:image\/[a-z0-9.+-]+;base64,/i, COLOR_RE = /^[A-Za-z0-9_-]{1,32}$/
const ITEM_TYPES = new Set(['image', 'video', 'note', 'pin', 'region'])
const PATCH_FIELDS = new Set(['title', 'description', 'items', 'view']), CREATE_FIELDS = new Set(['title', 'description'])
const JSON_LIMIT = '10mb', DEFAULT_MAX_UPLOAD_MB = 300

/** 按扩展名白名单推导 MIME，不信任客户端声明的类型。 */
const TYPES_BY_KIND = {
  image: { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif' },
  video: { mp4: 'video/mp4', webm: 'video/webm', m4v: 'video/x-m4v', mov: 'video/quicktime' },
  drawing: { dwg: 'image/vnd.dwg', dxf: 'image/vnd.dxf' }
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status }
}
const fail = (status, message) => { throw new HttpError(status, message) }
const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next)
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)


/* --------------------------- 内部访问登录（可选） --------------------------- */
// 配置由 scripts/set-access-password.mjs 生成到 server/access.json（不入库）。
// 也可以用 TUSHUO_ACCESS_CONFIG 指定另一个 JSON 文件。没有配置时保持本地开发的无登录模式。
const AUTH_COOKIE_NAME = 'tushuo_session'
const AUTH_FAILURE_WINDOW_MS = 10 * 60 * 1000
const AUTH_MAX_FAILURES = 10

function loadAccessConfig() {
  const file = process.env.TUSHUO_ACCESS_CONFIG || path.join(HERE, 'access.json')
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!isObject(raw) || typeof raw.username !== 'string' || typeof raw.passwordHash !== 'string' ||
        typeof raw.sessionSecret !== 'string' || raw.sessionSecret.length < 16) {
      console.warn(`[tushuo] 访问配置文件格式不正确：${file}`)
      return null
    }
    return raw
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn(`[tushuo] 无法读取访问配置：${error.message}`)
    return null
  }
}

function verifyAccessPassword(password, passwordHash) {
  const [scheme, saltHex, hashHex] = String(passwordHash).split('$')
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false
  try {
    const expected = Buffer.from(hashHex, 'hex')
    const actual = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), expected.length)
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected)
  } catch {
    return false
  }
}

function sessionTokenFor(config) {
  const days = Number.isFinite(config.sessionDays) && config.sessionDays > 0 ? config.sessionDays : 7
  const expires = Date.now() + days * 86400 * 1000
  const signature = crypto.createHmac('sha256', config.sessionSecret)
    .update(`tushuo-session-v1:${expires}`).digest('base64url')
  return `${expires}.${signature}`
}

function readCookie(req, name) {
  const header = req.headers.cookie
  if (typeof header !== 'string' || !header) return ''
  for (const part of header.split(';')) {
    const separator = part.indexOf('=')
    if (separator < 0) continue
    if (part.slice(0, separator).trim() !== name) continue
    try { return decodeURIComponent(part.slice(separator + 1).trim()) } catch { return '' }
  }
  return ''
}

function isAccessAuthenticated(req, config) {
  const token = readCookie(req, AUTH_COOKIE_NAME)
  if (!token) return false
  const parts = token.split('.')
  if (parts.length !== 2) return false
  const expires = Number(parts[0])
  if (!Number.isFinite(expires) || expires <= Date.now()) return false
  const expected = crypto.createHmac('sha256', config.sessionSecret)
    .update(`tushuo-session-v1:${expires}`).digest('base64url')
  const actual = parts[1]
  if (actual.length !== expected.length) return false
  return crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected))
}

function accessCookie(req, value, maxAgeSeconds) {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()
  const secure = req.secure || forwardedProto === 'https'
  return `${AUTH_COOKIE_NAME}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`
}

function accessClientKey(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
  return forwarded || req.socket?.remoteAddress || 'unknown'
}

/** 令牌比较：先各自做 SHA-256 再做 timingSafeEqual，避免长度不同时泄露信息。 */
function tokenMatches(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !expected) return false
  if (provided.length > 512 || expected.length > 512) return false
  const digest = (value) => crypto.createHash('sha256').update(value, 'utf8').digest()
  return crypto.timingSafeEqual(digest(provided), digest(expected))
}

/** 读取访问令牌：x-access-token 请求头优先，其次 ?k= 查询参数。 */
function readToken(req) {
  const header = req.headers['x-access-token']
  if (typeof header === 'string' && header) return header
  return typeof req.query?.k === 'string' ? req.query.k : ''
}

function authenticate(req, project, write) {
  const token = readToken(req)
  if (!token) fail(401, '缺少访问令牌，请通过 ?k= 参数或 x-access-token 请求头提供')
  if (token.length > 512) fail(403, '访问令牌无效')
  const isEdit = tokenMatches(token, project.editToken)
  const isShare = tokenMatches(token, project.shareToken)
  if (!isEdit && !isShare) fail(403, '访问令牌无效')
  if (write && !isEdit) fail(403, '当前为只读分享链接，无权修改此白板')
  return isEdit ? 'edit' : 'view'
}

function describeBytes(bytes) {
  if (bytes >= 1048576) return `${Number((bytes / 1048576).toFixed(2))} MB`
  return bytes >= 1024 ? `${Number((bytes / 1024).toFixed(1))} KB` : `${bytes} 字节`
}

function fileExt(originalname) {
  const base = String(originalname ?? '').replace(/\\/g, '/').split('/').pop() ?? ''
  const dot = base.lastIndexOf('.')
  return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : ''
}

/** 仅用于展示的原始文件名：去掉路径与控制字符，永不用于磁盘路径。 */
function displayName(originalname, ext) {
  let base = String(originalname ?? '').replace(/\\/g, '/').split('/').pop() ?? ''
  base = base.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').trim()
  if (!base) base = `未命名.${ext}`
  if (base.length > 180) base = `${base.slice(0, Math.max(1, 180 - ext.length - 1))}.${ext}`
  return base
}

function checkText(value, label, max, { trim = false } = {}) {
  if (typeof value !== 'string') fail(400, `${label}必须为字符串`)
  const text = trim ? value.trim() : value
  if (text.length > max) fail(400, `${label}不能超过 ${max} 个字符`)
  return text
}

function sanitizeView(value) {
  if (value === null) return null
  if (!isObject(value)) fail(400, '视图 view 必须为 null 或包含 minX、minY、maxX、maxY 的对象')
  const { minX, minY, maxX, maxY } = value
  if (![minX, minY, maxX, maxY].every(Number.isFinite)) fail(400, '视图 view 的 minX、minY、maxX、maxY 必须为有限数字')
  if (maxX < minX || maxY < minY) fail(400, '视图 view 的范围不合法：maxX 不能小于 minX，maxY 不能小于 minY')
  return { minX, minY, maxX, maxY }
}

function sanitizeItem(raw, index, assetsById, nowIso, seenIds) {
  const label = `第 ${index + 1} 个白板条目`
  if (!isObject(raw)) fail(400, `${label}必须为对象`)
  if (typeof raw.id !== 'string' || !ITEM_ID_RE.test(raw.id)) fail(400, `${label}的 id 不合法`)
  if (seenIds.has(raw.id)) fail(400, `${label}的 id 重复：${raw.id}`)
  seenIds.add(raw.id)
  if (!ITEM_TYPES.has(raw.type)) fail(400, `${label}的 type 仅支持 image、video、note、pin、region`)
  if (!Number.isFinite(raw.x) || !Number.isFinite(raw.y)) fail(400, `${label}的 x、y 坐标必须为有限数字`)
  const title = raw.title === undefined ? '' : checkText(raw.title, `${label}的 title`, ITEM_TITLE_MAX)
  const body = raw.body === undefined ? '' : checkText(raw.body, `${label}的 body`, ITEM_BODY_MAX)
  let createdAt = nowIso
  if (raw.createdAt !== undefined) {
    if (typeof raw.createdAt !== 'string' || raw.createdAt.length > 64 || Number.isNaN(Date.parse(raw.createdAt))) fail(400, `${label}的 createdAt 必须为合法的时间字符串`)
    createdAt = raw.createdAt
  }
  const item = { id: raw.id, type: raw.type, x: raw.x, y: raw.y, title, body, createdAt }
  if (raw.type === 'image' || raw.type === 'video') {
    const noun = raw.type === 'image' ? '图片' : '视频'
    if (typeof raw.assetId !== 'string' || !ASSET_ID_RE.test(raw.assetId)) fail(400, `${label}必须通过 assetId 关联已上传的${noun}素材`)
    const asset = assetsById.get(raw.assetId)
    if (!asset || asset.kind !== raw.type) fail(400, `${label}引用的${noun}素材不存在或类型不匹配`)
    item.assetId = raw.assetId
  }
  if (raw.width !== undefined) {
    if (!Number.isFinite(raw.width) || raw.width <= 0 || raw.width > ITEM_WIDTH_MAX) fail(400, `${label}的 width 必须为大于 0 且不超过 ${ITEM_WIDTH_MAX} 的数字`)
    item.width = raw.width
  }
  if (raw.color !== undefined) {
    if (typeof raw.color !== 'string' || !COLOR_RE.test(raw.color)) fail(400, `${label}的 color 不合法`)
    item.color = raw.color
  }
  if (raw.poster !== undefined) {
    if (typeof raw.poster !== 'string' || raw.poster.length > POSTER_MAX || !POSTER_RE.test(raw.poster)) fail(400, `${label}的 poster 必须为不超过 ${POSTER_MAX} 字符的图片 Data URL`)
    item.poster = raw.poster
  }
  if (raw.type === 'region') {
    if (!Array.isArray(raw.points) || raw.points.length < 3 || raw.points.length > REGION_MAX_POINTS) {
      fail(400, `${label}的 points 必须为 3–${REGION_MAX_POINTS} 个点的数组`)
    }
    item.points = raw.points.map((point, pointIndex) => {
      if (!isObject(point) || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
        fail(400, `${label}的 points[${pointIndex}] 必须包含有限数字 x、y`)
      }
      return { x: point.x, y: point.y }
    })
    if (raw.opacity !== undefined) {
      if (!Number.isFinite(raw.opacity) || raw.opacity < 0.05 || raw.opacity > 0.9) {
        fail(400, `${label}的 opacity 必须在 0.05–0.9 之间`)
      }
      item.opacity = raw.opacity
    }
  }
  return item
}

function sanitizeItems(value, assets, nowIso = new Date().toISOString()) {
  if (!Array.isArray(value)) fail(400, 'items 必须为数组')
  if (value.length > ITEMS_MAX) fail(400, `白板条目最多 ${ITEMS_MAX} 个`)
  const assetsById = new Map(assets.map((asset) => [asset.id, asset]))
  const seenIds = new Set()
  return value.map((raw, index) => sanitizeItem(raw, index, assetsById, nowIso, seenIds))
}

function parseCreateInput(body) {
  if (!isObject(body)) fail(400, '请求体必须为 JSON 对象')
  const unknown = Object.keys(body).filter((key) => !CREATE_FIELDS.has(key))
  if (unknown.length > 0) fail(400, `不支持提交的字段：${unknown.join('、')}`)
  // 标题允许暂时为空：前端输入框清空时仍能正常保存，展示层再回退到默认文案。
  const title = body.title === undefined ? DEFAULT_TITLE : checkText(body.title, '标题', TITLE_MAX, { trim: true }).trim() || DEFAULT_TITLE
  const description = body.description === undefined ? '' : checkText(body.description, '描述', DESCRIPTION_MAX)
  return { title, description }
}

function parsePatch(body, project) {
  if (!isObject(body)) fail(400, '请求体必须为 JSON 对象')
  const unknown = Object.keys(body).filter((key) => !PATCH_FIELDS.has(key))
  if (unknown.length > 0) fail(400, `不支持修改的字段：${unknown.join('、')}（仅允许 title、description、items、view）`)
  const next = {}
  if (body.title !== undefined) next.title = checkText(body.title, '标题', TITLE_MAX, { trim: true })
  if (body.description !== undefined) next.description = checkText(body.description, '描述', DESCRIPTION_MAX)
  if (body.items !== undefined) next.items = sanitizeItems(body.items, project.assets)
  if (body.view !== undefined) next.view = sanitizeView(body.view)
  return next
}

function publicAsset(asset) {
  return { id: asset.id, kind: asset.kind, name: asset.name, mime: asset.mime, size: asset.size, ext: asset.ext, createdAt: asset.createdAt }
}

/** 对外项目结构：永不包含 editToken、内部存储文件名 file 或其他内部路径。 */
function publicProject(project, role) {
  const view = {
    id: project.id, title: project.title, description: project.description,
    createdAt: project.createdAt, updatedAt: project.updatedAt, drawing: project.drawing,
    items: project.items, view: project.view, assets: project.assets.map(publicAsset), role
  }
  if (role === 'edit') view.shareToken = project.shareToken
  return view
}

function touch(project) {
  const previous = Date.parse(project.updatedAt || '')
  const floor = Number.isNaN(previous) ? 0 : previous + 1
  project.updatedAt = new Date(Math.max(Date.now(), floor)).toISOString()
}

export function createApp(options = {}) {
  const accessConfig = options.accessConfig !== undefined ? options.accessConfig : loadAccessConfig()
  const accessEnabled = !!accessConfig
  const accessFailures = new Map()
  const envMb = Number(process.env.MAX_UPLOAD_MB)
  const requestedBytes = options.maxUploadBytes ?? (Number.isFinite(envMb) && envMb > 0 ? envMb : DEFAULT_MAX_UPLOAD_MB) * 1024 * 1024
  const maxUploadBytes = Number.isFinite(requestedBytes) && requestedBytes > 0 ? Math.floor(requestedBytes) : DEFAULT_MAX_UPLOAD_MB * 1024 * 1024
  const uploadHint = describeBytes(maxUploadBytes)
  // dataDir 固定为绝对真实路径，之后所有落盘路径都从它派生并做包含性校验。
  const dataInput = path.resolve(options.dataDir ?? process.env.DATA_DIR ?? path.join(ROOT, 'data'))
  fs.mkdirSync(dataInput, { recursive: true })
  const dataRoot = fs.realpathSync(dataInput)
  const projectsDir = path.join(dataRoot, 'projects'), tmpDir = path.join(dataRoot, 'tmp')
  fs.mkdirSync(projectsDir, { recursive: true })
  fs.mkdirSync(tmpDir, { recursive: true })
  const distRoot = options.distDir ? path.resolve(options.distDir) : null
  const distIndex = distRoot ? path.join(distRoot, 'index.html') : null
  const projectDir = (id) => path.join(projectsDir, id)
  const projectFile = (id) => path.join(projectDir(id), 'project.json')
  const assetsDir = (id) => path.join(projectDir(id), 'assets')
  function assetDiskPath(projectId, asset) {
    const dir = assetsDir(projectId), file = asset?.file
    const full = typeof file === 'string' && UUID_FILE_RE.test(file) && path.basename(file) === file ? path.resolve(dir, file) : ''
    if (!full || !full.startsWith(dir + path.sep)) throw new HttpError(500, '项目素材记录异常，无法读取文件')
    return full
  }
  async function loadProject(id) {
    let raw
    try {
      raw = await fsp.readFile(projectFile(id), 'utf8')
    } catch (err) {
      if (err.code === 'ENOENT') return null
      throw err
    }
    try {
      const data = JSON.parse(raw)
      if (!isObject(data) || !Array.isArray(data.assets) || !Array.isArray(data.items)) throw new Error('bad shape')
      return data
    } catch {
      throw new HttpError(500, '项目数据损坏，无法读取')
    }
  }
  /** 原子写：同目录临时文件 → fsync → rename，读请求永远看到完整 JSON。 */
  async function writeProject(project) {
    const dir = projectDir(project.id)
    const tmpFile = path.join(dir, `.project.${crypto.randomBytes(6).toString('hex')}.tmp`)
    const text = `${JSON.stringify(project, null, 2)}\n`
    let handle = null
    try {
      handle = await fsp.open(tmpFile, 'w')
      await handle.writeFile(text, 'utf8')
      await handle.sync()
      await handle.close(); handle = null
      await fsp.rename(tmpFile, projectFile(project.id))
    } catch (err) {
      if (handle) await handle.close().catch(() => {})
      await fsp.rm(tmpFile, { force: true }).catch(() => {})
      throw err
    }
  }
  // 项目级写锁：同一项目的所有“读取-修改-写回”串行执行，不同项目互不阻塞。
  const lockTails = new Map()
  function withProjectLock(id, task) {
    const previous = lockTails.get(id) ?? Promise.resolve()
    const run = previous.then(task, task)
    const tail = run.then(() => undefined, () => undefined)
    lockTails.set(id, tail)
    tail.then(() => { if (lockTails.get(id) === tail) lockTails.delete(id) })
    return run
  }
  /** 在锁内重新读取最新状态、应用修改并原子落盘；校验或写入失败时不会留下半成品。 */
  function mutateProject(id, mutate) {
    return withProjectLock(id, async () => {
      const project = await loadProject(id)
      if (!project) throw new HttpError(404, '项目不存在或已被删除')
      const result = await mutate(project)
      touch(project)
      await writeProject(project)
      return { project, result }
    })
  }
  function loadAccess(write) {
    return async (req, res, next) => {
      try {
        const id = req.params.id
        if (!PROJECT_ID_RE.test(id)) throw new HttpError(400, '项目 ID 格式不正确')
        const project = await loadProject(id)
        if (!project) throw new HttpError(404, '项目不存在')
        req.role = authenticate(req, project, write)
        req.project = project
        next()
      } catch (err) {
        next(err)
      }
    }
  }
  // 上传先落到 dataDir/tmp，业务校验通过后再 rename 到 assets/。
  const upload = multer({
    storage: multer.diskStorage({ destination: tmpDir, filename: (_req, _file, cb) => cb(null, crypto.randomUUID()), flush: true }),
    defParamCharset: 'utf8',
    limits: { fileSize: maxUploadBytes, files: 1, fields: 10, fieldSize: 64 * 1024, parts: 16 }
  })
  const uploadSingle = upload.single('file')
  const app = express()
  app.disable('x-powered-by')
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive'); next()
  })
  const jsonBody = express.json({ limit: JSON_LIMIT, strict: true })

  /* ------------------------------- 健康检查 ------------------------------- */
  app.get('/api/health', (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.json({ ok: true, service: 'tushuo-cad-board', time: new Date().toISOString() })
  })

  /* ------------------------------- 内部访问登录 ------------------------------- */
  const authJson = express.json({ limit: '16kb', strict: true })
  app.get('/api/auth/status', (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    if (!accessEnabled) return res.json({ authEnabled: false, authenticated: true })
    res.json({ authEnabled: true, authenticated: isAccessAuthenticated(req, accessConfig) })
  })
  app.post('/api/auth/login', authJson, (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store')
      if (!accessEnabled) return res.json({ ok: true, authEnabled: false })
      const key = accessClientKey(req)
      const now = Date.now()
      const failures = accessFailures.get(key)
      if (failures && failures.resetAt > now && failures.count >= AUTH_MAX_FAILURES) {
        return res.status(429).json({ message: '登录尝试次数过多，请稍后再试' })
      }
      const username = isObject(req.body) && typeof req.body.username === 'string' ? req.body.username : ''
      const password = isObject(req.body) && typeof req.body.password === 'string' ? req.body.password : ''
      const valid = username.length <= 200 && password.length <= 500 &&
        username === accessConfig.username && verifyAccessPassword(password, accessConfig.passwordHash)
      if (!valid) {
        if (failures && failures.resetAt > now) failures.count += 1
        else accessFailures.set(key, { count: 1, resetAt: now + AUTH_FAILURE_WINDOW_MS })
        return res.status(401).json({ message: '账号或密码不正确' })
      }
      accessFailures.delete(key)
      const days = Number.isFinite(accessConfig.sessionDays) && accessConfig.sessionDays > 0 ? accessConfig.sessionDays : 7
      res.setHeader('Set-Cookie', accessCookie(req, sessionTokenFor(accessConfig), Math.round(days * 86400)))
      res.json({ ok: true })
    } catch (error) { next(error) }
  })
  app.post('/api/auth/logout', (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Set-Cookie', accessCookie(req, '', 0))
    res.json({ ok: true })
  })
  app.use('/api', (req, res, next) => {
    if (!accessEnabled) return next()
    if (req.path.startsWith('/auth/')) return next()
    if (isAccessAuthenticated(req, accessConfig)) return next()
    res.setHeader('X-Tushuo-Auth', 'required')
    res.status(401).json({ message: '请先登录内部访问账号' })
  })

  /* ------------------------------- 创建白板 ------------------------------- */
  app.post('/api/projects', jsonBody, asyncHandler(async (req, res) => {
    const { title, description } = parseCreateInput(req.body)
    let id = ''
    for (let attempt = 0; attempt < 8 && !id; attempt += 1) {
      const candidate = `p_${crypto.randomBytes(5).toString('hex')}`
      try { await fsp.mkdir(projectDir(candidate)); id = candidate } catch (err) { if (err.code !== 'EEXIST') throw err }
    }
    if (!id) throw new HttpError(500, '创建项目失败，请稍后重试')
    const nowIso = new Date().toISOString()
    const record = {
      id, title, description, createdAt: nowIso, updatedAt: nowIso, drawing: null, items: [], view: null, assets: [],
      editToken: crypto.randomBytes(32).toString('base64url'), shareToken: crypto.randomBytes(32).toString('base64url')
    }
    try {
      await fsp.mkdir(assetsDir(id), { recursive: true })
      await writeProject(record)
    } catch (err) {
      await fsp.rm(projectDir(id), { recursive: true, force: true }).catch(() => {})
      throw err
    }
    res.status(201).json({ project: publicProject(record, 'edit'), editToken: record.editToken })
  }))

  /* --------------------------- 读取白板（编辑/只读） --------------------------- */
  app.get('/api/projects/:id', loadAccess(false), (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.json({ project: publicProject(req.project, req.role) })
  })

  /* ------------------------------- 修改白板 ------------------------------- */
  const updateHandler = asyncHandler(async (req, res) => {
    const { project } = await mutateProject(req.params.id, (fresh) => {
      const patch = parsePatch(req.body, fresh)
      Object.assign(fresh, patch)
    })
    res.json({ project: publicProject(project, 'edit') })
  })
  app.put('/api/projects/:id', loadAccess(true), jsonBody, updateHandler)
  app.patch('/api/projects/:id', loadAccess(true), jsonBody, updateHandler)

  /* --------------------------- 上传图片 / 视频素材 --------------------------- */
  app.post('/api/projects/:id/assets', loadAccess(true), uploadSingle, async (req, res, next) => {
    const file = req.file
    let movedPath = null
    try {
      if (!file) throw new HttpError(400, '未找到上传文件，请使用 file 字段上传单个文件')
      const kindRaw = req.query.kind !== undefined ? req.query.kind : (isObject(req.body) ? req.body.kind : undefined)
      if (kindRaw === undefined || kindRaw === '') throw new HttpError(400, '缺少素材类型 kind，仅支持 image 或 video')
      if (kindRaw !== 'image' && kindRaw !== 'video') throw new HttpError(400, '素材类型 kind 仅支持 image 或 video')
      const ext = fileExt(file.originalname)
      const mime = TYPES_BY_KIND[kindRaw][ext]
      if (!mime) throw new HttpError(400, kindRaw === 'image' ? '图片格式不支持，仅支持 png、jpg、jpeg、webp、gif、avif' : '视频格式不支持，仅支持 mp4、webm、m4v、mov')
      if (!file.size) throw new HttpError(400, '上传文件内容为空')
      const name = displayName(file.originalname, ext)
      const { result: asset } = await mutateProject(req.params.id, async (project) => {
        let assetId = ''
        do { assetId = `a_${crypto.randomBytes(8).toString('hex')}` } while (project.assets.some((entry) => entry.id === assetId))
        const stored = `${crypto.randomUUID()}.${ext}`
        const destination = path.join(assetsDir(project.id), stored)
        await fsp.rename(file.path, destination); movedPath = destination
        const saved = { id: assetId, kind: kindRaw, name, mime, size: file.size, ext, createdAt: new Date().toISOString(), file: stored }
        project.assets.push(saved)
        return saved
      })
      res.status(201).json({ asset: publicAsset(asset) })
    } catch (err) {
      if (file?.path) await fsp.rm(file.path, { force: true }).catch(() => {})
      if (movedPath) await fsp.rm(movedPath, { force: true }).catch(() => {})
      next(err)
    }
  })

  /* ------------------------------- 上传图纸 ------------------------------- */
  app.post('/api/projects/:id/drawing', loadAccess(true), uploadSingle, async (req, res, next) => {
    const file = req.file
    let movedPath = null
    try {
      if (!file) throw new HttpError(400, '未找到上传文件，请使用 file 字段上传单个图纸文件')
      if (!file.size) throw new HttpError(400, '上传文件内容为空')
      const ext = fileExt(file.originalname)
      const mime = TYPES_BY_KIND.drawing[ext]
      if (!mime) throw new HttpError(400, '图纸格式不支持，仅支持 .dwg 或 .dxf 文件')
      const name = displayName(file.originalname, ext)
      let obsoletePath = null
      const { project } = await mutateProject(req.params.id, async (fresh) => {
        const hadDrawing = Boolean(fresh.drawing)
        const previousAsset = fresh.drawing ? fresh.assets.find((entry) => entry.id === fresh.drawing.assetId) : null
        let assetId = ''
        do { assetId = `a_${crypto.randomBytes(8).toString('hex')}` } while (fresh.assets.some((entry) => entry.id === assetId))
        const stored = `${crypto.randomUUID()}.${ext}`
        const destination = path.join(assetsDir(fresh.id), stored)
        await fsp.rename(file.path, destination); movedPath = destination
        const nowIso = new Date().toISOString()
        const asset = { id: assetId, kind: 'drawing', name, mime, size: file.size, ext, createdAt: nowIso, file: stored }
        fresh.assets = fresh.assets.filter((entry) => entry.id !== previousAsset?.id)
        fresh.assets.push(asset)
        fresh.drawing = { assetId, name, ext, size: file.size, uploadedAt: nowIso }
        // 首次上传图纸保留已有白板内容；替换已有图纸时清空 items 与 view。
        if (hadDrawing) { fresh.items = []; fresh.view = null }
        if (previousAsset) obsoletePath = assetDiskPath(fresh.id, previousAsset)
      })
      if (obsoletePath) await fsp.rm(obsoletePath, { force: true }).catch(() => {})
      res.json({ project: publicProject(project, 'edit') })
    } catch (err) {
      if (file?.path) await fsp.rm(file.path, { force: true }).catch(() => {})
      if (movedPath) await fsp.rm(movedPath, { force: true }).catch(() => {})
      next(err)
    }
  })

  /* ----------------------------- 读取素材原始字节 ----------------------------- */
  app.get('/api/projects/:id/assets/:assetId', loadAccess(false), asyncHandler(async (req, res, next) => {
    const { assetId } = req.params
    if (!ASSET_ID_RE.test(assetId)) throw new HttpError(404, '素材不存在')
    const asset = req.project.assets.find((entry) => entry.id === assetId)
    if (!asset) throw new HttpError(404, '素材不存在')
    const absPath = assetDiskPath(req.params.id, asset)
    const exists = await fsp.stat(absPath).then((st) => st.isFile(), (err) => { if (err.code === 'ENOENT') return false; throw err })
    if (!exists) throw new HttpError(404, '素材文件不存在')
    res.setHeader('Content-Type', asset.mime || 'application/octet-stream')
    res.setHeader('Cache-Control', 'private, max-age=3600')
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(asset.name || asset.id)}`)
    // sendFile 原生支持 Range / HEAD；UUID 文件名无用户输入成分。
    res.sendFile(absPath, { dotfiles: 'deny', cacheControl: false, acceptRanges: true }, (err) => {
      if (!err) return
      if (res.headersSent) return res.destroy()
      if (err.code === 'ENOENT' || err.status === 404) return next(new HttpError(404, '素材文件不存在'))
      next(err)
    })
  }))

  /* ------------------------- 未匹配的 API 与生产静态资源 ------------------------- */
  app.use('/api', (req, res) => res.status(404).json({ message: '接口不存在' }))
  if (distRoot) app.use(express.static(distRoot, { index: 'index.html', fallthrough: true, dotfiles: 'ignore', maxAge: 0 }))
  app.use((req, res, next) => {
    // SPA 回退：/p/:id、/s/:id 等前端路由在构建产物存在时都返回 index.html。
    if (req.method !== 'GET' && req.method !== 'HEAD') return next()
    if (distIndex && fs.existsSync(distIndex)) {
      res.setHeader('Cache-Control', 'no-cache')
      return res.sendFile(distIndex, (err) => {
        if (!err) return
        if (res.headersSent) return res.destroy()
        next(err)
      })
    }
    next()
  })
  app.use((req, res) => res.status(404).json({ message: '资源不存在' }))

  // 统一错误出口：任何用户可见错误都返回中文 message，内部错误只记服务端日志。
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (res.headersSent) return res.destroy()
    if (err instanceof HttpError) return res.status(err.status).json({ message: err.message })
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ message: `文件过大，单个文件不能超过 ${uploadHint}` })
      const known = { LIMIT_UNEXPECTED_FILE: '上传字段不正确，请仅使用 file 字段上传单个文件', LIMIT_FILE_COUNT: '一次只能上传一个文件', LIMIT_FIELD_VALUE: '表单字段内容过长',
        LIMIT_FIELD_KEY: '表单字段名过长', LIMIT_FIELD_COUNT: '表单字段数量过多', LIMIT_PART_COUNT: '上传表单内容过多', LIMIT_FIELD_NESTING: '表单字段嵌套过深',
        LIMIT_FIELD_ARRAY_INDEX: '表单字段格式不正确', MISSING_FIELD_NAME: '表单字段缺少名称', INVALID_FIELD_NAME: '表单字段名不合法' }
      return res.status(400).json({ message: known[err.code] || '文件上传失败，请检查上传内容' })
    }
    if (err.type === 'entity.too.large' || err.status === 413) return res.status(413).json({ message: '请求内容过大，JSON 请求体不能超过 10MB' })
    if (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) return res.status(400).json({ message: '请求体不是合法的 JSON' })
    if (err.type === 'charset.unsupported' || err.type === 'encoding.unsupported') return res.status(400).json({ message: '请求体编码不受支持' })
    if (typeof err.message === 'string' && /multipart|boundary|unexpected end of form/i.test(err.message)) return res.status(400).json({ message: '上传请求格式不正确，请使用 multipart/form-data 上传文件' })
    if (Number.isInteger(err.status) && err.status >= 400 && err.status < 500) return res.status(err.status).json({ message: '请求格式不正确' })
    console.error('[tushuo-cad-board] 未处理的错误：', err)
    return res.status(500).json({ message: '服务器内部错误，请稍后重试' })
  })
  app.locals.accessEnabled = accessEnabled
  return app
}

export default createApp

/* --------------------------------- 直接运行 --------------------------------- */
const isMain = process.argv[1] ? path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) : false
if (isMain) {
  const port = Number(process.env.PORT) || 8790
  const host = process.env.HOST || '127.0.0.1'
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'))
  const distDir = path.resolve(process.env.DIST_DIR || path.join(ROOT, 'dist'))
  const app = createApp({ dataDir, distDir })
  const server = app.listen(port, host, () => {
    console.log(`[tushuo-cad-board] API 服务已启动：http://${host}:${port}（数据目录：${dataDir}）`)
    console.log(`[tushuo-cad-board] 内部访问登录：${app.locals.accessEnabled ? '已启用' : '未配置（开发模式，任何访问者都能打开）'}`)
  })
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') console.error(`[tushuo-cad-board] 端口 ${port} 已被占用，请通过 PORT 环境变量更换端口`)
    else console.error('[tushuo-cad-board] 服务启动失败：', err.message)
    process.exitCode = 1
  })
}
