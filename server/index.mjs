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
import { assetObjectKey, createTosClient, isTosNotFound, parseByteRange, readTosConfig } from './tos.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

const PROJECT_ID_RE = /^p_[a-f0-9]{10}$/, ASSET_ID_RE = /^a_[a-f0-9]{16}$/
const DRAWING_ID_RE = /^d_[a-f0-9]{12}$/, SHARE_ID_RE = /^s_[a-f0-9]{12}$/
const SHARE_TOKEN_RE = /^sh_[A-Za-z0-9_-]{32,96}$/, DRAWINGS_MAX = 40
const UUID_FILE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]+$/i
const DEFAULT_TITLE = '未命名白板', TITLE_MAX = 120, DESCRIPTION_MAX = 2000, ITEMS_MAX = 500
const ITEM_ID_RE = /^[A-Za-z0-9_-]{1,64}$/, ITEM_TITLE_MAX = 200, ITEM_BODY_MAX = 4000, ITEM_WIDTH_MAX = 10000, REGION_MAX_POINTS = 400
const POSTER_MAX = 1_000_000, POSTER_RE = /^data:image\/[a-z0-9.+-]+;base64,/i, COLOR_RE = /^[A-Za-z0-9_-]{1,32}$/
const ITEM_TYPES = new Set(['image', 'video', 'note', 'pin', 'region'])
const PATCH_FIELDS = new Set(['title', 'description']), CREATE_FIELDS = new Set(['title', 'description'])
const DRAWING_PATCH_FIELDS = new Set(['items', 'view'])
const JSON_LIMIT = '10mb', DEFAULT_MAX_UPLOAD_MB = 300

/** 按扩展名白名单推导 MIME，不信任客户端声明的类型。 */
const TYPES_BY_KIND = {
  image: { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif' },
  video: { mp4: 'video/mp4', webm: 'video/webm', m4v: 'video/x-m4v', mov: 'video/quicktime' },
  drawing: { dwg: 'image/vnd.dwg', dxf: 'image/vnd.dxf', pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif' }
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status }
}
const fail = (status, message) => { throw new HttpError(status, message) }
const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next)
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)


/* ---------------------- 账号、飞书登录与会话（可选） ---------------------- */
// 账号数据放在 dataDir/accounts.json（运行时可写、已 gitignore），
// 旧 server/access.json 继续作为唯一的“管理员应急入口”密码配置。
// 两个文件都不存在时为本地开发模式（无登录，兼容旧的令牌式访问）。
const AUTH_COOKIE_NAME = 'tushuo_session'
const FEISHU_STATE_COOKIE = 'tushuo_feishu_state'
const FEISHU_STATE_PATH = '/api/auth/feishu'
const FEISHU_STATE_TTL_MS = 10 * 60 * 1000
const LEGACY_ADMIN_ID = 'legacy_admin'
const ACCOUNT_ID_RE = /^u_[a-f0-9]{12}$/
const USERNAME_RE = /^[\p{L}\p{N}][\p{L}\p{N}._@-]{2,39}$/u
const AUTH_FAILURE_WINDOW_MS = 10 * 60 * 1000
const AUTH_MAX_FAILURES = 10
const PASSWORD_MIN = 10
const SMS_CODE_TTL_MS = 5 * 60 * 1000
const SMS_RESEND_MS = 60 * 1000
const SMS_PHONE_WINDOW_MS = 60 * 60 * 1000
const SMS_PHONE_MAX_SENDS = 5
const SMS_IP_MAX_SENDS = 20
const SMS_VERIFY_MAX_ATTEMPTS = 5

function loadAccessConfig() {
  const file = process.env.TUSHUO_ACCESS_CONFIG || path.join(HERE, 'access.json')
  if (!fs.existsSync(file)) return null
  let raw
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(`无法读取访问配置 ${file}：${error.message}`)
  }
  if (!isObject(raw) || typeof raw.username !== 'string' || typeof raw.passwordHash !== 'string' ||
      typeof raw.sessionSecret !== 'string' || raw.sessionSecret.length < 16) {
    throw new Error(`访问配置文件格式不正确：${file}`)
  }
  return raw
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

function hashAccessPassword(password) {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(String(password), salt, 64)
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`
}

function newClientPassword() {
  // 避免 0/O、1/l 一类容易抄错的字符。
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const bytes = crypto.randomBytes(14)
  let out = ''
  for (let index = 0; index < bytes.length; index += 1) out += alphabet[bytes[index] % alphabet.length]
  return `${out.slice(0, 4)}-${out.slice(4, 8)}-${out.slice(8, 12)}-${out.slice(12)}`
}

function readAccountsStore(file) {
  if (!fs.existsSync(file)) return null
  let raw
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(`无法读取账号文件 ${file}：${error.message}`)
  }
  if (!isObject(raw) || (raw.version !== undefined && raw.version !== 1) || !Array.isArray(raw.accounts)) {
    throw new Error(`账号文件格式不正确：${file}`)
  }
  for (const account of raw.accounts) {
    if (!isObject(account) || typeof account.id !== 'string' || !ACCOUNT_ID_RE.test(account.id) ||
        (account.kind !== 'team' && account.kind !== 'client')) {
      throw new Error(`账号文件中存在无效账号：${file}`)
    }
  }
  raw.version = 1
  if (typeof raw.sessionSecret !== 'string' || raw.sessionSecret.length < 16) {
    raw.sessionSecret = crypto.randomBytes(32).toString('base64url')
  }
  const days = Number(raw.sessionDays)
  raw.sessionDays = Number.isFinite(days) && days > 0 && days <= 365 ? days : 14
  return raw
}

function writeAccountsStore(file, store) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(tmp, file)
  try { fs.chmodSync(file, 0o600) } catch { /* Windows / restricted fs */ }
}

function publicAuthAccount(account, legacyAdmin = null) {
  if (!account) return null
  if (account.id === LEGACY_ADMIN_ID) {
    return {
      id: LEGACY_ADMIN_ID, kind: 'legacy', role: 'admin', status: 'active',
      username: legacyAdmin?.username ?? 'admin', displayName: '管理员（应急）', isLegacy: true
    }
  }
  if (account.kind === 'team') {
    return {
      id: account.id, kind: 'team', role: account.role === 'admin' ? 'admin' : 'member',
      status: account.status, displayName: account.displayName || '团队成员',
      avatarUrl: account.avatarUrl || null, createdAt: account.createdAt || null,
      lastLoginAt: account.lastLoginAt || null
    }
  }
  return {
    id: account.id, kind: 'client', role: 'client', status: account.status,
    username: account.username, displayName: account.displayName || account.username,
    phone: account.phone || '',
    organization: account.organization || '', projectIds: Array.isArray(account.projectIds) ? [...account.projectIds] : [],
    createdAt: account.createdAt || null, updatedAt: account.updatedAt || null, lastLoginAt: account.lastLoginAt || null
  }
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

function cookieHeader(req, name, value, maxAgeSeconds, cookiePath = '/') {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()
  const secure = req.secure || forwardedProto === 'https'
  return `${name}=${encodeURIComponent(value)}; Path=${cookiePath}; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`
}

function accessCookie(req, value, maxAgeSeconds) {
  return cookieHeader(req, AUTH_COOKIE_NAME, value, maxAgeSeconds)
}

function appendSetCookie(res, cookie) {
  const previous = res.getHeader('Set-Cookie')
  const list = Array.isArray(previous) ? previous : previous ? [String(previous)] : []
  list.push(cookie)
  res.setHeader('Set-Cookie', list)
}

function feishuStateCookie(req, value, maxAgeSeconds) {
  return cookieHeader(req, FEISHU_STATE_COOKIE, value, maxAgeSeconds, FEISHU_STATE_PATH)
}

function accessClientKey(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
  return forwarded || req.socket?.remoteAddress || 'unknown'
}

function hmacBase64(secret, value) {
  return crypto.createHmac('sha256', secret).update(value).digest('base64url')
}

function sessionTokenFor(secret, accountId, sessionVersion, days) {
  const expires = Date.now() + days * 86400 * 1000
  const payload = Buffer.from(JSON.stringify({
    v: 2, uid: accountId, sv: Number.isInteger(sessionVersion) ? sessionVersion : 0, exp: expires
  }), 'utf8').toString('base64url')
  return `${payload}.${hmacBase64(secret, `tushuo-session-v2:${payload}`)}`
}

function readSessionToken(token, secret) {
  if (!token) return null
  const parts = token.split('.')
  if (parts.length !== 2) return null
  const [payload, signature] = parts
  const expected = hmacBase64(secret, `tushuo-session-v2:${payload}`)
  if (!tokenMatches(signature, expected)) return null
  let parsed
  try { parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) } catch { return null }
  if (!isObject(parsed) || parsed.v !== 2 || typeof parsed.uid !== 'string' ||
      !Number.isFinite(parsed.exp) || parsed.exp <= Date.now() || !Number.isInteger(parsed.sv)) return null
  return parsed
}

function loadFeishuConfig() {
  const file = process.env.TUSHUO_FEISHU_CONFIG || path.join(HERE, 'feishu.json')
  let fromFile = {}
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (!isObject(parsed)) throw new Error('不是 JSON 对象')
      fromFile = parsed
    } catch (error) {
      console.warn(`[tushuo] 飞书登录配置无法读取：${error.message}`)
      return null
    }
  }
  const pick = (key) => {
    const env = process.env[`TUSHUO_FEISHU_${key}`] ?? process.env[`NAV_FEISHU_${key}`]
    const camel = key.toLowerCase().replace(/_([a-z])/g, (_match, char) => char.toUpperCase())
    return String(env || fromFile[key] || fromFile[camel] || '').trim()
  }
  const appId = pick('APP_ID'), appSecret = pick('APP_SECRET'), redirectUri = pick('REDIRECT_URI')
  if (!appId || !appSecret || !redirectUri) return null
  try {
    const parsed = new URL(redirectUri)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
  } catch {
    return null
  }
  const host = pick('HOST').toLowerCase()
  const apiBase = (pick('API_BASE') || (host === 'lark' ? 'https://open.larksuite.com' : 'https://open.feishu.cn')).replace(/\/+$/, '')
  return { appId, appSecret, redirectUri, apiBase, tenantKey: pick('TENANT_KEY') }
}

function normalizePhone(raw) {
  let digits = String(raw ?? '').trim().replace(/[\s\-()]/g, '')
  if (digits.startsWith('+86')) digits = digits.slice(3)
  else if (digits.startsWith('86') && digits.length === 13) digits = digits.slice(2)
  return /^1[3-9]\d{9}$/.test(digits) ? digits : ''
}

function loadSmsConfig() {
  const file = process.env.TUSHUO_SMS_CONFIG || path.join(HERE, 'sms.json')
  let fromFile = {}
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (!isObject(parsed)) throw new Error('不是 JSON 对象')
      fromFile = parsed
    } catch (error) {
      console.warn(`[tushuo] 短信登录配置无法读取：${error.message}`)
      return null
    }
  }
  const pick = (env, camel) => String(
    process.env[`TUSHUO_SMS_${env}`] ?? process.env[`TENCENT_SMS_${env}`] ?? fromFile[camel] ?? fromFile[env] ?? ''
  ).trim()
  const cfg = {
    secretId: pick('SECRET_ID', 'secretId'),
    secretKey: pick('SECRET_KEY', 'secretKey'),
    region: pick('REGION', 'region') || 'ap-guangzhou',
    sdkAppId: pick('SDK_APP_ID', 'sdkAppId') || pick('APP_ID', 'appId'),
    signName: pick('SIGN_NAME', 'signName'),
    templateId: pick('TEMPLATE_ID', 'templateId')
  }
  return cfg.secretId && cfg.secretKey && cfg.sdkAppId && cfg.signName && cfg.templateId ? cfg : null
}

// 聚光账户中心一次性 SSO（2026-12-24）：服务端向主平台兑换 ticket 的地址。
// 只读服务端 env，不写死生产域名；未配置 = 不启用聚光账号登录（原有飞书 / 手机号 / 管理员入口不受影响）。
function loadSsoConfig() {
  const raw = String(process.env.PLATFORM_SSO_EXCHANGE_URL || '').trim()
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    return { exchangeUrl: parsed.toString() }
  } catch {
    console.warn('[tushuo] PLATFORM_SSO_EXCHANGE_URL 不是合法的 URL，聚光账号登录未启用')
    return null
  }
}

function sanitizeNextPath(raw) {
  if (typeof raw !== 'string') return '/'
  const value = raw.trim()
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return '/'
  if (value.length > 1024 || /[\u0000-\u001f\u007f]/.test(value)) return '/'
  if (value.startsWith('/api/')) return '/'
  return value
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

/**
 * 上传图纸的魔数校验：PDF / 图片必须与扩展名一致（DWG / DXF 保留原有解析器校验，
 * 不在上传前做严格魔数判断，避免误伤旧格式）。返回失败时抛中文 400。
 */
async function verifyDrawingMagic(ext, filePath) {
  if (ext === 'dwg' || ext === 'dxf') return
  const handle = await fsp.open(filePath, 'r')
  let head
  try {
    const buffer = Buffer.alloc(1024)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    head = buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
  const text = head.toString('latin1')
  let ok = false
  // PDF 规范允许 %PDF- 出现在文件头前 1024 字节内（有些导出器会带 BOM / 前导空白）。
  if (ext === 'pdf') ok = text.includes('%PDF-')
  else if (ext === 'png') ok = head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  else if (ext === 'jpg' || ext === 'jpeg') ok = head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff
  else if (ext === 'gif') ok = text.startsWith('GIF87a') || text.startsWith('GIF89a')
  else if (ext === 'webp') ok = head.length >= 12 && text.slice(0, 4) === 'RIFF' && text.slice(8, 12) === 'WEBP'
  else if (ext === 'avif') ok = head.length >= 12 && text.slice(4, 8) === 'ftyp' && (head.includes('avif') || head.includes('avis'))
  if (!ok) {
    fail(400, ext === 'pdf'
      ? 'PDF 文件内容与扩展名不符或已损坏，请重新导出后再上传。'
      : '图片文件内容与扩展名不符或已损坏，请重新导出后再上传。')
  }
}

/** 项目图纸数量超限时的中文提示；未超限返回 ''。 */
function drawingCapacityMessage(count, pages) {
  if (count + pages <= DRAWINGS_MAX) return ''
  return pages > 1
    ? `这个项目最多 ${DRAWINGS_MAX} 张图纸；这份 PDF 有 ${pages} 页，当前只剩 ${Math.max(0, DRAWINGS_MAX - count)} 张的位置。`
    : `一个项目最多 ${DRAWINGS_MAX} 张图纸`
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

function sanitizeItem(raw, index, assetsById, nowIso, seenIds, drawingId) {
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
  const item = { id: raw.id, type: raw.type, drawingId, x: raw.x, y: raw.y, title, body, createdAt }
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

function sanitizeItems(value, assets, drawingId, nowIso = new Date().toISOString()) {
  if (!Array.isArray(value)) fail(400, 'items 必须为数组')
  if (value.length > ITEMS_MAX) fail(400, `白板条目最多 ${ITEMS_MAX} 个`)
  const assetsById = new Map(assets.map((asset) => [asset.id, asset]))
  const seenIds = new Set()
  return value.map((raw, index) => sanitizeItem(raw, index, assetsById, nowIso, seenIds, drawingId))
}

function newDrawingId(usedIds = new Set()) {
  let id = ''
  do { id = `d_${crypto.randomBytes(6).toString('hex')}` } while (usedIds.has(id))
  return id
}

function legacyDrawingId(assetId, usedIds = new Set()) {
  const fromAsset = typeof assetId === 'string' ? `d_${assetId.replace(/^a_/, '').slice(0, 12).toLowerCase()}` : ''
  if (DRAWING_ID_RE.test(fromAsset) && !usedIds.has(fromAsset)) return fromAsset
  return newDrawingId(usedIds)
}

/**
 * schema v1 的项目只有一张 `drawing` 和项目级 `view`。
 * v2 把图纸收进 `drawings[]`，每个 drawing 保存自己的 view，items 用 drawingId 归属到图纸。
 * 旧数据的首张图纸直接变成第一张 drawing；返回新对象，不改调用方的原始对象。
 */
export function migrateProjectData(input) {
  if (!isObject(input)) return input
  const project = { ...input }
  project.shares = Array.isArray(project.shares) ? project.shares : []
  if (!Array.isArray(project.drawings)) {
    const legacy = isObject(project.drawing) ? project.drawing : null
    const used = new Set()
    const drawings = []
    if (legacy && typeof legacy.assetId === 'string') {
      drawings.push({
        id: legacyDrawingId(legacy.assetId, used),
        assetId: legacy.assetId, name: legacy.name || '未命名图纸', ext: legacy.ext || '',
        size: Number.isFinite(legacy.size) ? legacy.size : 0,
        uploadedAt: legacy.uploadedAt || project.updatedAt || new Date().toISOString(),
        view: isObject(project.view) ? project.view : null
      })
    }
    const firstId = drawings[0]?.id
    const items = Array.isArray(project.items) ? project.items : []
    project.drawings = drawings
    project.items = items.map((item) => ({
      ...item,
      ...(firstId && !DRAWING_ID_RE.test(String(item?.drawingId || '')) ? { drawingId: firstId } : {})
    }))
    delete project.drawing
    delete project.view
  }
  // Defensive: partial v2 records may miss view / shares.
  project.drawings = project.drawings.map((drawing) => ({
    ...drawing,
    ...(isObject(drawing) && drawing.view === undefined ? { view: null } : {})
  }))
  project.schemaVersion = 2
  return project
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
  if (unknown.length > 0) fail(400, `不支持修改的字段：${unknown.join('、')}（仅允许 title、description）`)
  const next = {}
  if (body.title !== undefined) next.title = checkText(body.title, '标题', TITLE_MAX, { trim: true })
  if (body.description !== undefined) next.description = checkText(body.description, '描述', DESCRIPTION_MAX)
  return next
}

function parseDrawingPatch(body, project, drawing) {
  if (!isObject(body)) fail(400, '请求体必须为 JSON 对象')
  const unknown = Object.keys(body).filter((key) => !DRAWING_PATCH_FIELDS.has(key))
  if (unknown.length > 0) fail(400, `不支持修改的字段：${unknown.join('、')}（图纸仅允许 items、view）`)
  const next = {}
  if (body.items !== undefined) next.items = sanitizeItems(body.items, project.assets, drawing.id)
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
    createdAt: project.createdAt, updatedAt: project.updatedAt,
    drawings: project.drawings || [], items: project.items,
    assets: project.assets.map(publicAsset), role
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
  const accessFailures = new Map()
  const shareFailures = new Map()
  const envMb = Number(process.env.MAX_UPLOAD_MB)
  const requestedBytes = options.maxUploadBytes ?? (Number.isFinite(envMb) && envMb > 0 ? envMb : DEFAULT_MAX_UPLOAD_MB) * 1024 * 1024
  const maxUploadBytes = Number.isFinite(requestedBytes) && requestedBytes > 0 ? Math.floor(requestedBytes) : DEFAULT_MAX_UPLOAD_MB * 1024 * 1024
  const uploadHint = describeBytes(maxUploadBytes)
  // 对象存储：配置了 TOS 环境变量时，上传的文件进 TOS（项目 JSON / accounts.json / tmp 仍在本地）；
  // 都没配时回退本地 data/projects/<id>/assets —— 供本地开发 / 测试使用。
  const tosConfig = options.tosConfig !== undefined ? options.tosConfig : readTosConfig(process.env)
  const tos = tosConfig ? createTosClient(tosConfig) : null
  // dataDir 固定为绝对真实路径，之后所有落盘路径都从它派生并做包含性校验。
  const dataInput = path.resolve(options.dataDir ?? process.env.DATA_DIR ?? path.join(ROOT, 'data'))
  fs.mkdirSync(dataInput, { recursive: true })
  const dataRoot = fs.realpathSync(dataInput)
  const projectsDir = path.join(dataRoot, 'projects'), tmpDir = path.join(dataRoot, 'tmp')
  fs.mkdirSync(projectsDir, { recursive: true })
  fs.mkdirSync(tmpDir, { recursive: true })
  // 账号文件在 dataDir 里跟随数据备份；旧 access.json 仍只存放应急管理员。
  const accountsFile = options.accountsFile !== undefined
    ? path.resolve(options.accountsFile)
    : process.env.TUSHUO_ACCOUNTS_FILE
      ? path.resolve(process.env.TUSHUO_ACCOUNTS_FILE)
      : path.join(dataRoot, 'accounts.json')
  let accountsStore = readAccountsStore(accountsFile)
  if (!accountsStore && accessConfig) {
    accountsStore = {
      version: 1,
      sessionSecret: crypto.randomBytes(32).toString('base64url'),
      sessionDays: Number.isFinite(accessConfig.sessionDays) && accessConfig.sessionDays > 0 ? accessConfig.sessionDays : 14,
      accounts: []
    }
    writeAccountsStore(accountsFile, accountsStore)
  }
  const authEnabled = !!(accessConfig || accountsStore)
  if (authEnabled && !tos) {
    console.warn('[tushuo] 提示：已启用账号体系但未配置 TOS 环境变量，上传素材将回退本地 assets/。生产环境请配置 TOS_BUCKET / TOS_REGION / TOS_ACCESS_KEY_ID / TOS_SECRET_ACCESS_KEY。')
  }
  const sessionSecret = accessConfig?.sessionSecret || accountsStore?.sessionSecret || ''
  const sessionDays = Number.isFinite(accessConfig?.sessionDays) && accessConfig.sessionDays > 0
    ? accessConfig.sessionDays
    : (Number.isFinite(accountsStore?.sessionDays) && accountsStore.sessionDays > 0 ? accountsStore.sessionDays : 14)
  let feishuConfig = options.feishuConfig !== undefined ? options.feishuConfig : loadFeishuConfig()
  if (!authEnabled) feishuConfig = null
  const smsConfig = authEnabled ? (options.smsConfig !== undefined ? options.smsConfig : loadSmsConfig()) : null
  const ssoConfig = authEnabled ? (options.ssoConfig !== undefined ? options.ssoConfig : loadSsoConfig()) : null
  const ssoEnabled = !!(ssoConfig && typeof ssoConfig.exchangeUrl === 'string' && ssoConfig.exchangeUrl)
  let accountsWriteTail = Promise.resolve()
  function withAccountsLock(task) {
    const run = accountsWriteTail.then(task, task)
    accountsWriteTail = run.then(() => undefined, () => undefined)
    return run
  }
  function saveAccounts() {
    writeAccountsStore(accountsFile, accountsStore)
  }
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

  /** 一个 TOS 素材的 key（必须在 tushuo/projects/<本项目的 id>/assets/ 下）。 */
  function tosKeyFor(projectId, asset) {
    const key = typeof asset?.objectKey === 'string' && asset.objectKey
      ? asset.objectKey
      : asset?.file ? assetObjectKey(projectId, asset.file) : ''
    const prefix = `tushuo/projects/${projectId}/assets/`
    if (!key || !key.startsWith(prefix) || key.includes('..') || key.includes('\\')) {
      throw new HttpError(500, '项目素材对象记录异常，无法读取文件')
    }
    return key
  }

  /**
   * 把 multer 临时文件落到最终存储：
   * - TOS：上传到 tushuo/projects/<id>/assets/<uuid>.<ext>，成功后清理 tmp；
   * - 未配置 TOS：rename 到 data/projects/<id>/assets/（原有本地行为）。
   * 返回值只交给调用方：写入 project.json 失败时由 discardStored() 回滚。
   */
  async function persistTempFile(projectId, storedName, tempPath, mime) {
    if (tos) {
      const objectKey = assetObjectKey(projectId, storedName)
      try {
        await tos.uploadFile({ key: objectKey, filePath: tempPath, contentType: mime })
      } catch (error) {
        console.error('[tushuo] 上传到 TOS 失败：', error?.message || error)
        // 超时等情况可能对象其实已写入；尽力清掉，避免没有记录指向的脏对象。
        try { await tos.remove(objectKey) } catch { /* ignore */ }
        throw new HttpError(502, '素材上传到对象存储失败，请稍后重试')
      }
      // 上传成功后清理本地临时文件；失败时交给外层 catch 清理 tmp。
      await fsp.rm(tempPath, { force: true }).catch(() => {})
      return { storage: 'tos', objectKey }
    }
    const destination = path.join(assetsDir(projectId), storedName)
    await fsp.rename(tempPath, destination)
    return { storage: 'local', destination }
  }

  /** 刚上传、还没写进 project.json 的素材（写盘失败 / 校验失败时回滚）。 */
  async function discardStored(projectId, stored) {
    if (!stored) return
    if (stored.storage === 'tos') {
      try { await tos?.remove(stored.objectKey) } catch (error) { console.warn('[tushuo] 回滚 TOS 对象失败：', stored.objectKey, error?.message || error) }
      return
    }
    if (stored.destination) await fsp.rm(stored.destination, { force: true }).catch(() => {})
  }

  /** 删除一个素材的底层对象（本地文件或 TOS 对象）；尽力而为，不抛。 */
  async function removeAssetObject(projectId, asset) {
    if (!asset) return
    if (asset.storage === 'tos') {
      if (!tos) return
      try { await tos.remove(tosKeyFor(projectId, asset)) } catch (error) { console.warn('[tushuo] 删除 TOS 对象失败：', asset.objectKey || asset.file, error?.message || error) }
      return
    }
    try {
      await fsp.rm(assetDiskPath(projectId, asset), { force: true })
    } catch (error) {
      console.warn('[tushuo] 删除本地素材失败：', error?.message || error)
    }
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
      return migrateProjectData(data)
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

  function legacyAdminAccount() {
    if (!accessConfig) return null
    return {
      id: LEGACY_ADMIN_ID, kind: 'legacy', role: 'admin', status: 'active',
      username: accessConfig.username, displayName: '管理员（应急）', isLegacy: true
    }
  }

  /** 从会话 Cookie 解析当前账号；被停用、删除或重置密码后的会话立即失效。 */
  function resolveSessionAccount(req) {
    if (!authEnabled || !sessionSecret) return null
    const session = readSessionToken(readCookie(req, AUTH_COOKIE_NAME), sessionSecret)
    if (!session) return null
    if (session.uid === LEGACY_ADMIN_ID) {
      if (!accessConfig || session.sv !== 0) return null
      return legacyAdminAccount()
    }
    const account = accountsStore.accounts.find((entry) => entry.id === session.uid)
    if (!account || account.status !== 'active') return null
    const version = Number.isInteger(account.sessionVersion) ? account.sessionVersion : 0
    if (version !== session.sv) return null
    return account
  }

  function sessionVersionOf(account) {
    return account?.id === LEGACY_ADMIN_ID ? 0 : (Number.isInteger(account?.sessionVersion) ? account.sessionVersion : 1)
  }

  function projectRoleFor(account, project) {
    if (!account) return null
    if (account.kind === 'client') {
      return Array.isArray(account.projectIds) && account.projectIds.includes(project.id) ? 'comment' : null
    }
    if (account.role === 'admin' || account.role === 'member') return 'edit'
    return null
  }

  function loadAccess(write) {
    return async (req, res, next) => {
      try {
        const id = req.params.id
        if (!PROJECT_ID_RE.test(id)) throw new HttpError(400, '项目 ID 格式不正确')
        const project = await loadProject(id)
        if (!project) throw new HttpError(404, '项目不存在')
        if (authEnabled) {
          const account = req.account ?? resolveSessionAccount(req)
          if (!account) throw new HttpError(401, '请先登录')
          const role = projectRoleFor(account, project)
          // 对客户不泄露“项目存在但没分配给你”。
          if (!role) throw new HttpError(404, '项目不存在或未分配给你')
          if (write && role === 'view') throw new HttpError(403, '当前为只读权限，无权修改此白板')
          req.account = account
          req.role = role
        } else {
          req.role = authenticate(req, project, write)
        }
        req.project = project
        next()
      } catch (err) {
        next(err)
      }
    }
  }

  function requireAdmin(req, res, next) {
    if (!authEnabled) return res.status(403).json({ message: '本地开发模式未启用账号管理' })
    if (!req.account) return res.status(401).json({ message: '请先登录' })
    if (req.account.role !== 'admin') return res.status(403).json({ message: '需要管理员权限' })
    next()
  }

  async function loadAllProjects() {
    let entries
    try {
      entries = await fsp.readdir(projectsDir, { withFileTypes: true })
    } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
    const projects = []
    for (const entry of entries) {
      if (!entry.isDirectory() || !PROJECT_ID_RE.test(entry.name)) continue
      try {
        const project = await loadProject(entry.name)
        if (project) projects.push(project)
      } catch (error) {
        console.warn(`[tushuo] 读取项目 ${entry.name} 失败：${error.message}`)
      }
    }
    return projects.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
  }

  function projectSummary(project, role) {
    return {
      id: project.id, title: project.title, description: project.description || '',
      createdAt: project.createdAt, updatedAt: project.updatedAt,
      drawingCount: project.drawings?.length || 0,
      drawingName: project.drawings?.[0]?.name || null,
      itemCount: project.items?.length || 0,
      role
    }
  }

  /* ------------------------- 外部分享链接（公开只读） ------------------------- */
  function shareExpired(share) {
    return !!share.expiresAt && Date.parse(share.expiresAt) <= Date.now()
  }

  function publicShareSummary(share) {
    return {
      id: share.id, label: share.label || '分享链接', token: share.token,
      hasPassword: !!share.passwordHash, expiresAt: share.expiresAt || null,
      createdAt: share.createdAt, createdBy: share.createdBy || '',
      expired: shareExpired(share)
    }
  }

  function shareUnlockCookieName(share) {
    return `tushuo_share_${share.id}`
  }

  function shareUnlockToken(share) {
    const expiry = share.expiresAt ? Date.parse(share.expiresAt) : Number.POSITIVE_INFINITY
    const expires = Math.floor(Math.min(Date.now() + 12 * 3600 * 1000, expiry))
    const payload = `${share.id}.${expires}`
    return `${payload}.${hmacBase64(sessionSecret, `tushuo-share-unlock-v1:${payload}`)}`
  }

  function shareUnlocked(req, share) {
    if (!share.passwordHash) return true
    const raw = readCookie(req, shareUnlockCookieName(share))
    const parts = raw.split('.')
    if (parts.length !== 3) return false
    const payload = `${parts[0]}.${parts[1]}`
    if (parts[0] !== share.id || !Number.isFinite(Number(parts[1])) || Number(parts[1]) <= Date.now()) return false
    return tokenMatches(parts[2], hmacBase64(sessionSecret, `tushuo-share-unlock-v1:${payload}`))
  }

  async function findShareByToken(token) {
    if (typeof token !== 'string' || !SHARE_TOKEN_RE.test(token)) return null
    const projects = await loadAllProjects()
    for (const project of projects) {
      const share = (project.shares || []).find((entry) => entry.token === token)
      if (share) return { project, share }
    }
    return null
  }

  function sharePayload(project, share) {
    return {
      requiresPassword: false,
      label: share.label || '分享链接',
      expiresAt: share.expiresAt || null,
      project: publicProject(project, 'view')
    }
  }

  /** 鉴权通过后，从 TOS 代理对象字节（不暴露裸对象 URL）。支持 GET / HEAD / Range。 */
  async function sendTosAsset(req, res, projectId, asset) {
    if (!tos) throw new HttpError(503, '该素材存放在对象存储中，但当前服务未配置 TOS 环境变量')
    const key = tosKeyFor(projectId, asset)
    let head
    try {
      head = await tos.head(key)
    } catch (error) {
      console.error('[tushuo] 读取 TOS 元信息失败：', error?.message || error)
      throw new HttpError(502, '读取对象存储中的素材失败，请稍后重试')
    }
    if (!head) throw new HttpError(404, '素材文件不存在')
    const size = Number.isFinite(head.size) && head.size > 0 ? head.size : (Number.isFinite(asset.size) ? asset.size : 0)
    res.setHeader('Content-Type', asset.mime || 'application/octet-stream')
    res.setHeader('Cache-Control', 'private, max-age=3600')
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(asset.name || asset.id)}`)
    res.setHeader('Accept-Ranges', 'bytes')
    if (head.etag) res.setHeader('ETag', /^".*"$/.test(head.etag) ? head.etag : `"${head.etag}"`)
    if (req.method === 'HEAD') {
      if (size > 0) res.setHeader('Content-Length', String(size))
      res.status(200).end()
      return
    }
    const range = parseByteRange(req.headers.range, size)
    if (range === 'invalid') {
      res.status(416)
      res.setHeader('Content-Range', `bytes */${size}`)
      res.end()
      return
    }
    let response
    try {
      response = await tos.openStream(key, range ? `bytes=${range.start}-${range.end}` : undefined)
    } catch (error) {
      if (isTosNotFound(error)) throw new HttpError(404, '素材文件不存在')
      console.error('[tushuo] 读取 TOS 对象失败：', error?.message || error)
      throw new HttpError(502, '读取对象存储中的素材失败，请稍后重试')
    }
    const stream = response?.data?.content
    if (!stream || typeof stream.pipe !== 'function') throw new HttpError(502, '对象存储返回的素材内容异常')
    if (range) {
      res.status(206)
      res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`)
      res.setHeader('Content-Length', String(range.end - range.start + 1))
    } else {
      res.status(200)
      if (size > 0) res.setHeader('Content-Length', String(size))
    }
    stream.on('error', (error) => {
      console.error('[tushuo] TOS 素材流中断：', error?.message || error)
      res.destroy()
    })
    res.on('close', () => { if (!res.writableEnded) { try { stream.destroy?.() } catch { /* ignore */ } } })
    stream.pipe(res)
  }

  async function sendProjectAsset(req, res, next, project, assetId) {
    if (!ASSET_ID_RE.test(assetId)) throw new HttpError(404, '素材不存在')
    const asset = project.assets.find((entry) => entry.id === assetId)
    if (!asset) throw new HttpError(404, '素材不存在')
    // storage === 'tos' 的素材从对象存储代理读取（鉴权 / 公开分享 token 已在前面校验）；
    // 没有 storage 字段的旧数据仍然从本地 assets/ 读，兼容迁移前 / 混合状态。
    if (asset.storage === 'tos') {
      try {
        await sendTosAsset(req, res, project.id, asset)
      } catch (error) {
        if (res.headersSent) return res.destroy()
        next(error instanceof HttpError ? error : new HttpError(502, '读取对象存储中的素材失败，请稍后重试'))
      }
      return
    }
    const absPath = assetDiskPath(project.id, asset)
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

  /* --------------------------- 账号 / 飞书登录 --------------------------- */
  const authJson = express.json({ limit: '16kb', strict: true })
  const feishuEnabled = !!(authEnabled && feishuConfig?.appId && feishuConfig?.appSecret &&
    feishuConfig?.redirectUri && feishuConfig?.apiBase)
  const smsEnabled = !!(authEnabled && smsConfig?.secretId && smsConfig?.secretKey &&
    smsConfig?.sdkAppId && smsConfig?.signName && smsConfig?.templateId)
  const smsCodes = new Map()
  const smsPhoneSends = new Map()
  const smsIpSends = new Map()

  function pruneSmsSends(map, key, now) {
    const list = (map.get(key) || []).filter((stamp) => now - stamp < SMS_PHONE_WINDOW_MS)
    if (list.length > 0) map.set(key, list)
    else map.delete(key)
    return list
  }

  function smsCodeHash(phone, code) {
    return hmacBase64(sessionSecret, `tushuo-sms-code-v1:${phone}:${code}`)
  }

  async function sendSmsCode(phone, code) {
    if (typeof options.smsSend === 'function') {
      await options.smsSend(phone, code)
      return
    }
    if (!smsEnabled) throw new Error('短信服务尚未配置')
    const cfg = smsConfig
    const host = 'sms.tencentcloudapi.com'
    const service = 'sms'
    const action = 'SendSms'
    const version = '2021-01-11'
    const timestamp = Math.floor(Date.now() / 1000)
    const date = new Date(timestamp * 1000).toISOString().slice(0, 10)
    const payload = JSON.stringify({
      PhoneNumberSet: [`+86${phone}`],
      SmsSdkAppId: cfg.sdkAppId,
      SignName: cfg.signName,
      TemplateId: cfg.templateId,
      TemplateParamSet: [code]
    })
    const sha256Hex = (value) => crypto.createHash('sha256').update(value, 'utf8').digest('hex')
    const hmac = (key, value) => crypto.createHmac('sha256', key).update(value, 'utf8').digest()
    const contentType = 'application/json; charset=utf-8'
    const canonicalHeaders = `content-type:${contentType}\nhost:${host}\nx-tc-action:${action.toLowerCase()}\n`
    const signedHeaders = 'content-type;host;x-tc-action'
    const canonicalRequest = ['POST', '/', '', canonicalHeaders, signedHeaders, sha256Hex(payload)].join('\n')
    const credentialScope = `${date}/${service}/tc3_request`
    const stringToSign = ['TC3-HMAC-SHA256', String(timestamp), credentialScope, sha256Hex(canonicalRequest)].join('\n')
    const secretDate = hmac(`TC3${cfg.secretKey}`, date)
    const secretService = hmac(secretDate, service)
    const secretSigning = hmac(secretService, 'tc3_request')
    const signature = crypto.createHmac('sha256', secretSigning).update(stringToSign, 'utf8').digest('hex')
    const authorization = `TC3-HMAC-SHA256 Credential=${cfg.secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
    let response
    try {
      response = await fetch(`https://${host}`, {
        method: 'POST',
        headers: {
          Authorization: authorization,
          'Content-Type': contentType,
          Host: host,
          'X-TC-Action': action,
          'X-TC-Timestamp': String(timestamp),
          'X-TC-Version': version,
          'X-TC-Region': cfg.region || 'ap-guangzhou'
        },
        body: payload,
        signal: AbortSignal.timeout(10_000)
      })
    } catch (error) {
      console.warn(`[tushuo] 腾讯云短信请求失败：${error.message}`)
      throw new Error('短信发送失败')
    }
    let json
    try { json = await response.json() } catch { throw new Error('短信响应不可解析') }
    const result = json?.Response
    const status = result?.SendStatusSet?.[0]
    if (!response.ok || result?.Error || !status || status.Code !== 'Ok') {
      console.warn(`[tushuo] 腾讯云短信发送未成功：${result?.Error?.Code || status?.Code || `HTTP ${response.status}`}`)
      throw new Error('短信发送失败')
    }
  }

  function notePasswordFailure(req) {
    const key = accessClientKey(req)
    const now = Date.now()
    const failures = accessFailures.get(key)
    if (failures && failures.resetAt > now) failures.count += 1
    else accessFailures.set(key, { count: 1, resetAt: now + AUTH_FAILURE_WINDOW_MS })
  }

  function feishuStateFor(next) {
    const nonce = crypto.randomBytes(16).toString('base64url')
    const payload = Buffer.from(JSON.stringify({
      p: 'login', next: sanitizeNextPath(next), exp: Date.now() + FEISHU_STATE_TTL_MS, n: nonce
    }), 'utf8').toString('base64url')
    return {
      state: `${payload}.${hmacBase64(sessionSecret, `tushuo-feishu-state:${payload}`)}`,
      nonce
    }
  }

  function readFeishuState(raw) {
    if (typeof raw !== 'string' || !raw) return null
    const separator = raw.lastIndexOf('.')
    if (separator <= 0) return null
    const payload = raw.slice(0, separator)
    if (!tokenMatches(raw.slice(separator + 1), hmacBase64(sessionSecret, `tushuo-feishu-state:${payload}`))) return null
    let parsed
    try { parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) } catch { return null }
    if (!isObject(parsed) || parsed.p !== 'login' || !Number.isFinite(parsed.exp) || parsed.exp <= Date.now() ||
        typeof parsed.n !== 'string' || !parsed.n) return null
    return { next: sanitizeNextPath(parsed.next), nonce: parsed.n }
  }

  async function feishuJson(url, options) {
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(10_000) })
    const text = await response.text()
    let json = null
    try { json = JSON.parse(text) } catch { /* reported below */ }
    if (!response.ok || !isObject(json)) throw new Error(`飞书接口返回异常（HTTP ${response.status}）`)
    return json
  }

  async function loadFeishuUser(code) {
    const tokenResponse = await feishuJson(`${feishuConfig.apiBase}/open-apis/authen/v2/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        client_id: feishuConfig.appId,
        client_secret: feishuConfig.appSecret,
        code,
        redirect_uri: feishuConfig.redirectUri
      })
    })
    const data = isObject(tokenResponse.data) ? tokenResponse.data : {}
    const token = tokenResponse.access_token || data.access_token
    const apiCode = typeof tokenResponse.code === 'number' ? tokenResponse.code : 0
    if (apiCode !== 0 || typeof token !== 'string' || !token) throw new Error('飞书授权码换取令牌失败')

    const infoResponse = await feishuJson(`${feishuConfig.apiBase}/open-apis/authen/v1/user_info`, {
      headers: { Authorization: `Bearer ${token}` }
    })
    const infoCode = typeof infoResponse.code === 'number' ? infoResponse.code : 0
    const user = isObject(infoResponse.data) ? infoResponse.data : infoResponse
    const openId = typeof user.open_id === 'string' ? user.open_id : ''
    if (infoCode !== 0 || !openId) throw new Error('飞书用户信息缺少 open_id')
    return {
      openId,
      unionId: typeof user.union_id === 'string' ? user.union_id : '',
      tenantKey: typeof user.tenant_key === 'string' ? user.tenant_key : '',
      name: typeof user.name === 'string' && user.name.trim() ? user.name.trim().slice(0, 80) : '飞书成员',
      avatarUrl: typeof user.avatar_url === 'string' ? user.avatar_url.slice(0, 1000) : ''
    }
  }

  // ─── 聚光账户中心一次性 SSO（2026-12-24）────────────────────────────
  // 服务端拿 ticket 去主平台兑换身份声明；不信任客户端传的 identityId / unionId / phone。
  // 只用身份允许的 kind：team ← active team_employee；client ← active partner_client。
  // 不自动新建图说账号；无匹配 / 类型不符 / 停用 / 多匹配都拒绝并回登录页带 loginError。
  async function exchangePlatformSsoTicket(ticket) {
    let response
    try {
      response = await fetch(ssoConfig.exchangeUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ ticket, appKey: 'tushuo' }),
        redirect: 'error',
        signal: AbortSignal.timeout(10_000)
      })
    } catch (error) {
      console.warn(`[tushuo] 聚光账户中心 SSO 兑换请求失败：${error.message}`)
      return null
    }
    let json = null
    try { json = await response.json() } catch { /* reported below */ }
    if (!response.ok || !isObject(json) || json.code !== 0 || !isObject(json.data)) {
      console.warn(`[tushuo] 聚光账户中心 SSO 兑换被拒绝（HTTP ${response.status}）`)
      return null
    }
    const data = json.data
    if (data.appKey !== 'tushuo' || typeof data.identityId !== 'string' || !data.identityId) return null
    const allowedKinds = Array.isArray(data.allowedKinds)
      ? data.allowedKinds.filter((kind) => kind === 'team' || kind === 'client')
      : []
    return {
      identityId: data.identityId,
      allowedKinds,
      unionId: typeof data.unionId === 'string' && data.unionId ? data.unionId : null,
      phone: typeof data.phone === 'string' && data.phone ? data.phone : null
    }
  }

  /** 本地账号解析：显式链接优先 → team(unionId) / client(phone) 匹配 → kind / active 校验。 */
  function resolveSsoAccount(claim) {
    const allowed = new Set(claim.allowedKinds)
    if (allowed.size === 0) return { reason: 'sso_denied' }
    const explicit = accountsStore.accounts.find(
      (entry) => typeof entry.identityId === 'string' && entry.identityId === claim.identityId
    )
    let candidate = explicit || null
    if (!candidate) {
      const matches = new Map()
      if (claim.unionId) {
        for (const entry of accountsStore.accounts) {
          if (entry.kind === 'team' && typeof entry.feishuUnionId === 'string' &&
              entry.feishuUnionId && entry.feishuUnionId === claim.unionId) matches.set(entry.id, entry)
        }
      }
      if (claim.phone) {
        const phone = normalizePhone(claim.phone)
        if (phone) {
          for (const entry of accountsStore.accounts) {
            if (entry.kind === 'client' && normalizePhone(entry.phone) === phone) matches.set(entry.id, entry)
          }
        }
      }
      if (matches.size === 0) return { reason: 'sso_unlinked' }
      if (matches.size > 1) return { reason: 'sso_ambiguous' }
      candidate = [...matches.values()][0]
    }
    if (!allowed.has(candidate.kind)) return { reason: 'sso_mismatch' }
    if (candidate.status !== 'active') return { reason: 'sso_disabled' }
    return { account: candidate }
  }

  app.get('/api/auth/status', (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    const account = authEnabled ? resolveSessionAccount(req) : null
    res.json({
      authEnabled,
      authenticated: authEnabled ? !!account : true,
      account: account ? publicAuthAccount(account, accessConfig) : null,
      feishuEnabled,
      smsEnabled
    })
  })

  app.get('/api/auth/feishu/login', (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store')
      if (!feishuEnabled) return res.redirect(302, '/?loginError=feishu_unavailable')
      const { state, nonce } = feishuStateFor(typeof req.query.next === 'string' ? req.query.next : '/')
      const target = new URL(`${feishuConfig.apiBase}/open-apis/authen/v1/authorize`)
      target.searchParams.set('app_id', feishuConfig.appId)
      target.searchParams.set('redirect_uri', feishuConfig.redirectUri)
      target.searchParams.set('state', state)
      res.setHeader('Set-Cookie', feishuStateCookie(req, nonce, Math.round(FEISHU_STATE_TTL_MS / 1000)))
      res.redirect(302, target.toString())
    } catch (error) { next(error) }
  })

  app.get('/api/auth/feishu/callback', asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    const failed = (reason) => {
      res.setHeader('Set-Cookie', feishuStateCookie(req, '', 0))
      res.redirect(302, `/?loginError=${reason}`)
    }
    if (!feishuEnabled) return failed('feishu_unavailable')
    if (req.query.error) return failed('feishu_denied')
    const code = typeof req.query.code === 'string' ? req.query.code : ''
    const verified = readFeishuState(typeof req.query.state === 'string' ? req.query.state : '')
    if (!verified) return failed('feishu_state')
    if (!tokenMatches(readCookie(req, FEISHU_STATE_COOKIE), verified.nonce)) return failed('feishu_state')
    if (!code) return failed('feishu_failed')
    let user
    try {
      user = await loadFeishuUser(code)
    } catch (error) {
      console.warn(`[tushuo] 飞书登录失败：${error.message}`)
      return failed('feishu_failed')
    }
    if (feishuConfig.tenantKey && user.tenantKey !== feishuConfig.tenantKey) return failed('feishu_forbidden')

    let account
    try {
      account = await withAccountsLock(async () => {
        const now = new Date().toISOString()
        let found = accountsStore.accounts.find((entry) => entry.kind === 'team' && entry.feishuOpenId === user.openId)
        if (!found) {
          found = {
            id: `u_${crypto.randomBytes(6).toString('hex')}`, kind: 'team', role: 'member', status: 'active',
            feishuOpenId: user.openId, feishuUnionId: user.unionId, feishuTenantKey: user.tenantKey,
            displayName: user.name, avatarUrl: user.avatarUrl || null,
            createdAt: now, updatedAt: now, lastLoginAt: now, sessionVersion: 1
          }
          accountsStore.accounts.push(found)
        } else {
          if (found.status !== 'active') return { disabled: true }
          found.displayName = user.name
          found.avatarUrl = user.avatarUrl || found.avatarUrl || null
          found.feishuUnionId = user.unionId || found.feishuUnionId || ''
          found.feishuTenantKey = user.tenantKey || found.feishuTenantKey || ''
          found.lastLoginAt = now
          found.updatedAt = now
        }
        saveAccounts()
        return found
      })
    } catch (error) {
      console.error('[tushuo] 保存飞书账号失败：', error.message)
      return failed('feishu_failed')
    }
    if (account.disabled) return failed('feishu_disabled')

    res.setHeader('Set-Cookie', feishuStateCookie(req, '', 0))
    appendSetCookie(res, accessCookie(req, sessionTokenFor(sessionSecret, account.id, sessionVersionOf(account), sessionDays), Math.round(sessionDays * 86400)))
    res.redirect(302, verified.next)
  }))

  // 聚光账户中心「我的应用 → 图说」→ 302 到这里（ticket 一次性、90s、绑定 appKey=tushuo）。
  // 服务端向主平台兑换后匹配本地图说账号，用现有 tushuo_session 机制建立会话；
  // 不自动建号、不自动写 identityId、不改动既有飞书 / 手机号 / 管理员应急登录。
  app.get('/api/auth/sso/callback', asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    const fail = (reason) => res.redirect(302, `/?loginError=${reason}`)
    if (!authEnabled || !ssoEnabled) return fail('sso_unavailable')
    const ticket = typeof req.query.ticket === 'string' ? req.query.ticket.trim() : ''
    if (!ticket) return fail('sso_invalid')
    const claim = await exchangePlatformSsoTicket(ticket)
    if (!claim) return fail('sso_invalid')
    const resolved = resolveSsoAccount(claim)
    if (!resolved.account) return fail(resolved.reason)

    let saved
    try {
      saved = await withAccountsLock(async () => {
        const fresh = accountsStore.accounts.find((entry) => entry.id === resolved.account.id)
        if (!fresh) return { reason: 'sso_unlinked' }
        if (fresh.status !== 'active') return { reason: 'sso_disabled' }
        if (!claim.allowedKinds.includes(fresh.kind)) return { reason: 'sso_mismatch' }
        const now = new Date().toISOString()
        fresh.lastLoginAt = now
        fresh.updatedAt = now
        saveAccounts()
        return { account: fresh }
      })
    } catch (error) {
      console.error('[tushuo] 保存 SSO 登录状态失败：', error.message)
      return fail('sso_invalid')
    }
    if (!saved.account) return fail(saved.reason || 'sso_invalid')

    appendSetCookie(res, accessCookie(req, sessionTokenFor(sessionSecret, saved.account.id, sessionVersionOf(saved.account), sessionDays), Math.round(sessionDays * 86400)))
    res.redirect(302, sanitizeNextPath(typeof req.query.next === 'string' ? req.query.next : '/'))
  }))

  app.post('/api/auth/sms/send', authJson, asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    if (!authEnabled) { res.json({ ok: true, authEnabled: false }); return }
    if (!smsEnabled) throw new HttpError(503, '短信登录尚未配置，请使用账号密码登录')
    const phone = normalizePhone(isObject(req.body) ? req.body.phone : '')
    if (!phone) throw new HttpError(400, '请输入正确的 11 位手机号')
    const account = accountsStore.accounts.find((entry) => entry.kind === 'client' && entry.phone === phone)
    if (!account) throw new HttpError(404, '这个手机号还没有开通客户账号，请联系项目负责人')
    if (account.status !== 'active') throw new HttpError(403, '客户账号已停用，请联系项目负责人')
    const now = Date.now()
    const existing = smsCodes.get(phone)
    if (existing && now - existing.sentAt < SMS_RESEND_MS) {
      const retryAfterSeconds = Math.ceil((SMS_RESEND_MS - (now - existing.sentAt)) / 1000)
      res.status(429).json({ message: `请 ${retryAfterSeconds} 秒后再获取验证码`, retryAfterSeconds })
      return
    }
    const phoneSends = pruneSmsSends(smsPhoneSends, phone, now)
    if (phoneSends.length >= SMS_PHONE_MAX_SENDS) {
      res.status(429).json({ message: '这个手机号获取验证码太频繁，请稍后再试' })
      return
    }
    const ip = accessClientKey(req)
    const ipSends = pruneSmsSends(smsIpSends, ip, now)
    if (ipSends.length >= SMS_IP_MAX_SENDS) {
      res.status(429).json({ message: '获取验证码太频繁，请稍后再试' })
      return
    }
    const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0')
    smsCodes.set(phone, { hash: smsCodeHash(phone, code), expiresAt: now + SMS_CODE_TTL_MS, sentAt: now, attempts: 0 })
    try {
      await sendSmsCode(phone, code)
    } catch (error) {
      smsCodes.delete(phone)
      console.warn(`[tushuo] 短信发送失败：${error.message}`)
      throw new HttpError(503, '短信发送失败，请稍后重试或使用账号密码登录')
    }
    phoneSends.push(now); smsPhoneSends.set(phone, phoneSends)
    ipSends.push(now); smsIpSends.set(ip, ipSends)
    res.json({ ok: true, expiresInSeconds: Math.round(SMS_CODE_TTL_MS / 1000), retryAfterSeconds: Math.round(SMS_RESEND_MS / 1000) })
  }))

  app.post('/api/auth/sms/login', authJson, asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    if (!authEnabled) { res.json({ ok: true, authEnabled: false, authenticated: true }); return }
    if (!smsEnabled) throw new HttpError(503, '短信登录尚未配置，请使用账号密码登录')
    const phone = normalizePhone(isObject(req.body) ? req.body.phone : '')
    const code = isObject(req.body) && typeof req.body.code === 'string' ? req.body.code.trim() : ''
    if (!phone) throw new HttpError(400, '请输入正确的 11 位手机号')
    if (!/^\d{6}$/.test(code)) throw new HttpError(400, '请输入 6 位短信验证码')
    const entry = smsCodes.get(phone)
    if (!entry || entry.expiresAt <= Date.now()) {
      if (entry) smsCodes.delete(phone)
      throw new HttpError(400, '验证码已过期，请重新获取')
    }
    if (entry.attempts >= SMS_VERIFY_MAX_ATTEMPTS) {
      smsCodes.delete(phone)
      throw new HttpError(429, '验证码尝试次数过多，请重新获取')
    }
    if (!tokenMatches(entry.hash, smsCodeHash(phone, code))) {
      entry.attempts += 1
      throw new HttpError(400, '验证码不正确')
    }
    smsCodes.delete(phone)
    let account = accountsStore.accounts.find((item) => item.kind === 'client' && item.phone === phone)
    if (!account) throw new HttpError(404, '手机号对应的客户账号不存在')
    if (account.status !== 'active') throw new HttpError(403, '客户账号已停用，请联系项目负责人')
    account = await withAccountsLock(async () => {
      const fresh = accountsStore.accounts.find((item) => item.id === account.id)
      if (!fresh || fresh.status !== 'active') throw new HttpError(403, '客户账号已停用，请联系项目负责人')
      fresh.lastLoginAt = new Date().toISOString()
      fresh.updatedAt = fresh.lastLoginAt
      saveAccounts()
      return fresh
    })
    res.setHeader('Set-Cookie', accessCookie(req, sessionTokenFor(sessionSecret, account.id, sessionVersionOf(account), sessionDays), Math.round(sessionDays * 86400)))
    res.json({ ok: true, authEnabled: true, account: publicAuthAccount(account, accessConfig) })
  }))

  // 手机号直登：2026-12-21 起临时替代短信验证码（运营商把长期未下发的签名报备清理了）。
  // 只校验手机号是否对应已启用的客户账号；不做验证码，也没有短信费用。恢复短信后可移除。
  app.post('/api/auth/phone/login', authJson, asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    if (!authEnabled) { res.json({ ok: true, authEnabled: false, authenticated: true }); return }
    const phone = normalizePhone(isObject(req.body) ? req.body.phone : '')
    if (!phone) throw new HttpError(400, '请输入正确的 11 位手机号')
    const found = accountsStore.accounts.find((entry) => entry.kind === 'client' && entry.phone === phone)
    if (!found) throw new HttpError(404, '这个手机号还没有开通客户账号，请联系项目负责人')
    if (found.status !== 'active') throw new HttpError(403, '客户账号已停用，请联系项目负责人')
    const account = await withAccountsLock(async () => {
      const fresh = accountsStore.accounts.find((item) => item.id === found.id)
      if (!fresh || fresh.status !== 'active') throw new HttpError(403, '客户账号已停用，请联系项目负责人')
      fresh.lastLoginAt = new Date().toISOString()
      fresh.updatedAt = fresh.lastLoginAt
      saveAccounts()
      return fresh
    })
    res.setHeader('Set-Cookie', accessCookie(req, sessionTokenFor(sessionSecret, account.id, sessionVersionOf(account), sessionDays), Math.round(sessionDays * 86400)))
    res.json({ ok: true, authEnabled: true, account: publicAuthAccount(account, accessConfig) })
  }))

  app.post('/api/auth/login', authJson, async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store')
      if (!authEnabled) return res.json({ ok: true, authEnabled: false, authenticated: true })
      const key = accessClientKey(req)
      const now = Date.now()
      const failures = accessFailures.get(key)
      if (failures && failures.resetAt > now && failures.count >= AUTH_MAX_FAILURES) {
        return res.status(429).json({ message: '登录尝试次数过多，请稍后再试' })
      }
      const username = isObject(req.body) && typeof req.body.username === 'string' ? req.body.username.trim().toLowerCase() : ''
      const password = isObject(req.body) && typeof req.body.password === 'string' ? req.body.password : ''
      let account = null
      if (username.length <= 200 && password.length <= 500) {
        if (accessConfig && username === accessConfig.username.trim().toLowerCase() &&
            verifyAccessPassword(password, accessConfig.passwordHash)) {
          account = legacyAdminAccount()
        } else {
          const client = accountsStore.accounts.find((entry) => entry.kind === 'client' && entry.username === username)
          if (client && verifyAccessPassword(password, client.passwordHash)) account = client
        }
      }
      if (!account) {
        notePasswordFailure(req)
        return res.status(401).json({ message: '账号或密码不正确' })
      }
      if (account.status !== 'active') return res.status(403).json({ message: '账号已停用，请联系管理员' })
      accessFailures.delete(key)
      if (account.id !== LEGACY_ADMIN_ID) {
        account = await withAccountsLock(async () => {
          const fresh = accountsStore.accounts.find((entry) => entry.id === account.id)
          if (!fresh || fresh.status !== 'active') throw new HttpError(403, '账号已停用，请联系管理员')
          fresh.lastLoginAt = new Date().toISOString()
          fresh.updatedAt = fresh.lastLoginAt
          saveAccounts()
          return fresh
        })
      }
      res.setHeader('Set-Cookie', accessCookie(req, sessionTokenFor(sessionSecret, account.id, sessionVersionOf(account), sessionDays), Math.round(sessionDays * 86400)))
      res.json({ ok: true, authEnabled: true, account: publicAuthAccount(account, accessConfig) })
    } catch (error) { next(error) }
  })
  app.post('/api/auth/logout', (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Set-Cookie', accessCookie(req, '', 0))
    res.json({ ok: true })
  })

  /* --------------------------- 公开只读分享（无需登录） --------------------------- */
  app.get('/api/public/shares/:token', asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    const found = await findShareByToken(req.params.token)
    if (!found) throw new HttpError(404, '分享链接不存在或已被取消')
    if (shareExpired(found.share)) {
      res.status(410).json({ message: '分享链接已过期，请联系分享人重新获取' })
      return
    }
    if (!shareUnlocked(req, found.share)) {
      res.json({
        requiresPassword: true,
        label: found.share.label || '分享链接',
        projectTitle: found.project.title || '未命名项目',
        expiresAt: found.share.expiresAt || null
      })
      return
    }
    res.json(sharePayload(found.project, found.share))
  }))

  app.post('/api/public/shares/:token/unlock', authJson, asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    const found = await findShareByToken(req.params.token)
    if (!found) throw new HttpError(404, '分享链接不存在或已被取消')
    if (shareExpired(found.share)) {
      res.status(410).json({ message: '分享链接已过期，请联系分享人重新获取' })
      return
    }
    if (!found.share.passwordHash) return res.json(sharePayload(found.project, found.share))
    const key = `${found.share.id}:${accessClientKey(req)}`
    const now = Date.now()
    const failures = shareFailures.get(key)
    if (failures && failures.resetAt > now && failures.count >= AUTH_MAX_FAILURES) {
      res.status(429).json({ message: '密码尝试次数过多，请稍后再试' })
      return
    }
    const password = isObject(req.body) && typeof req.body.password === 'string' ? req.body.password : ''
    const ok = password.length <= 200 && verifyAccessPassword(password, found.share.passwordHash)
    if (!ok) {
      if (failures && failures.resetAt > now) failures.count += 1
      else shareFailures.set(key, { count: 1, resetAt: now + AUTH_FAILURE_WINDOW_MS })
      res.status(401).json({ message: '查看密码不正确' })
      return
    }
    shareFailures.delete(key)
    const expiry = found.share.expiresAt ? Date.parse(found.share.expiresAt) : Number.POSITIVE_INFINITY
    const maxAge = Math.max(1, Math.floor((Math.min(Date.now() + 12 * 3600 * 1000, expiry) - Date.now()) / 1000))
    res.setHeader('Set-Cookie', cookieHeader(req, shareUnlockCookieName(found.share), shareUnlockToken(found.share), maxAge, `/api/public/shares/${found.share.token}`))
    res.json(sharePayload(found.project, found.share))
  }))

  app.get('/api/public/shares/:token/assets/:assetId', asyncHandler(async (req, res, next) => {
    const found = await findShareByToken(req.params.token)
    if (!found) throw new HttpError(404, '分享链接不存在或已被取消')
    if (shareExpired(found.share)) throw new HttpError(410, '分享链接已过期，请联系分享人重新获取')
    if (!shareUnlocked(req, found.share)) throw new HttpError(401, '需要先输入查看密码')
    await sendProjectAsset(req, res, next, found.project, req.params.assetId)
  }))

  app.use('/api', (req, res, next) => {
    if (!authEnabled) return next()
    if (req.path.startsWith('/auth/')) return next()
    if (req.path.startsWith('/public/')) return next()
    const account = resolveSessionAccount(req)
    if (account) {
      req.account = account
      return next()
    }
    res.setHeader('X-Tushuo-Auth', 'required')
    res.status(401).json({ message: '请先登录' })
  })

  /* ------------------------------- 创建白板 ------------------------------- */
  app.post('/api/projects', jsonBody, asyncHandler(async (req, res) => {
    if (authEnabled && req.account?.kind === 'client') throw new HttpError(403, '客户账号只能查看和批注已分配的项目，不能新建项目')
    const { title, description } = parseCreateInput(req.body)
    let id = ''
    for (let attempt = 0; attempt < 8 && !id; attempt += 1) {
      const candidate = `p_${crypto.randomBytes(5).toString('hex')}`
      try { await fsp.mkdir(projectDir(candidate)); id = candidate } catch (err) { if (err.code !== 'EEXIST') throw err }
    }
    if (!id) throw new HttpError(500, '创建项目失败，请稍后重试')
    const nowIso = new Date().toISOString()
    const record = {
      id, title, description, createdAt: nowIso, updatedAt: nowIso, schemaVersion: 2,
      drawings: [], items: [], assets: [], shares: [],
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

  /* ----------------------------- 当前账号的项目 ----------------------------- */
  app.get('/api/projects', asyncHandler(async (req, res) => {
    if (!authEnabled) throw new HttpError(401, '当前是本地开发模式，请从本机项目记录打开')
    const all = await loadAllProjects()
    const projects = all
      .map((project) => ({ project, role: projectRoleFor(req.account, project) }))
      .filter((entry) => entry.role)
      .map((entry) => projectSummary(entry.project, entry.role))
    res.setHeader('Cache-Control', 'no-store')
    res.json({ projects })
  }))

  /* ------------------------- 管理员：客户账号与项目分配 ------------------------- */
  function adminProjectIds(value) {
    if (!Array.isArray(value)) fail(400, '分配项目必须是项目 ID 数组')
    if (value.length > 1000) fail(400, '一次分配的项目数量过多')
    const ids = [...new Set(value)]
    for (const id of ids) {
      if (typeof id !== 'string' || !PROJECT_ID_RE.test(id) || !fs.existsSync(projectFile(id))) {
        fail(400, `项目不存在：${typeof id === 'string' ? id : '未知项目'}`)
      }
    }
    return ids
  }

  function adminText(raw, label, max, required = false) {
    if (raw === undefined && !required) return undefined
    if (typeof raw !== 'string') fail(400, `${label}必须为字符串`)
    const text = raw.trim()
    if (required && !text) fail(400, `${label}不能为空`)
    if (text.length > max) fail(400, `${label}不能超过 ${max} 个字符`)
    return text
  }

  function adminClientPassword(body) {
    const raw = isObject(body) && body.password !== undefined ? body.password : undefined
    if (raw === undefined || raw === '') return newClientPassword()
    if (typeof raw !== 'string') fail(400, '密码必须为字符串')
    if (raw.length < PASSWORD_MIN) fail(400, `密码至少需要 ${PASSWORD_MIN} 位`)
    if (raw.length > 200) fail(400, '密码不能超过 200 位')
    return raw
  }

  function activeAdminCountExcluding(accountId) {
    let count = accessConfig ? 1 : 0
    for (const account of accountsStore.accounts) {
      if (account.id === accountId) continue
      if (account.kind === 'team' && account.status === 'active' && account.role === 'admin') count += 1
    }
    return count
  }

  app.get('/api/admin/overview', requireAdmin, asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    const all = await loadAllProjects()
    const clients = accountsStore.accounts
      .filter((account) => account.kind === 'client')
      .map((account) => publicAuthAccount(account, accessConfig))
      .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
    const team = accountsStore.accounts
      .filter((account) => account.kind === 'team')
      .map((account) => publicAuthAccount(account, accessConfig))
      .sort((a, b) => (a.role === b.role ? String(a.displayName).localeCompare(String(b.displayName)) : a.role === 'admin' ? -1 : 1))
    const projects = all.map((project) => ({
      ...projectSummary(project, 'edit'),
      assignedClientIds: clients.filter((client) => client.projectIds.includes(project.id)).map((client) => client.id)
    }))
    res.json({ clients, team, projects })
  }))

  app.post('/api/admin/clients', requireAdmin, jsonBody, asyncHandler(async (req, res) => {
    if (!isObject(req.body)) fail(400, '请求体必须为 JSON 对象')
    const allowed = new Set(['username', 'displayName', 'phone', 'organization', 'password', 'projectIds'])
    const unknown = Object.keys(req.body).filter((key) => !allowed.has(key))
    if (unknown.length > 0) fail(400, `不支持的字段：${unknown.join('、')}`)
    const username = adminText(req.body.username, '登录名', 40, true).toLowerCase()
    if (!USERNAME_RE.test(username)) fail(400, '登录名需为 3–40 位字母、数字、中文或 . _ - @，且以字母、数字或中文开头')
    if (accessConfig && username === accessConfig.username.trim().toLowerCase()) fail(409, '登录名已被使用')
    const displayName = adminText(req.body.displayName, '客户名称', 80, true)
    const phone = normalizePhone(req.body.phone)
    if (!phone) fail(400, '请输入正确的 11 位客户手机号')
    const organization = adminText(req.body.organization, '单位 / 备注', 120) || ''
    const password = adminClientPassword(req.body)
    const projectIds = req.body.projectIds === undefined ? [] : adminProjectIds(req.body.projectIds)
    let account
    await withAccountsLock(async () => {
      if (accountsStore.accounts.some((entry) => entry.kind === 'client' && entry.username === username)) {
        throw new HttpError(409, '登录名已被使用')
      }
      if (accountsStore.accounts.some((entry) => entry.kind === 'client' && entry.phone === phone)) {
        throw new HttpError(409, '手机号已被其他客户账号使用')
      }
      const now = new Date().toISOString()
      account = {
        id: `u_${crypto.randomBytes(6).toString('hex')}`, kind: 'client', role: 'client', status: 'active',
        username, displayName, phone, organization, passwordHash: hashAccessPassword(password), projectIds,
        createdAt: now, updatedAt: now, lastLoginAt: null, sessionVersion: 1
      }
      accountsStore.accounts.push(account)
      saveAccounts()
    })
    res.status(201).json({ account: publicAuthAccount(account, accessConfig), initialPassword: password })
  }))

  app.patch('/api/admin/clients/:id', requireAdmin, jsonBody, asyncHandler(async (req, res) => {
    if (!isObject(req.body)) fail(400, '请求体必须为 JSON 对象')
    const allowed = new Set(['displayName', 'phone', 'organization', 'projectIds', 'status'])
    const unknown = Object.keys(req.body).filter((key) => !allowed.has(key))
    if (unknown.length > 0) fail(400, `不支持的字段：${unknown.join('、')}`)
    if (Object.keys(req.body).length === 0) fail(400, '没有要修改的内容')
    const displayName = req.body.displayName === undefined ? undefined : adminText(req.body.displayName, '客户名称', 80, true)
    const phone = req.body.phone === undefined ? undefined : normalizePhone(req.body.phone)
    if (req.body.phone !== undefined && !phone) fail(400, '请输入正确的 11 位客户手机号')
    const organization = req.body.organization === undefined ? undefined : adminText(req.body.organization, '单位 / 备注', 120)
    const projectIds = req.body.projectIds === undefined ? undefined : adminProjectIds(req.body.projectIds)
    if (req.body.status !== undefined && req.body.status !== 'active' && req.body.status !== 'disabled') {
      fail(400, '账号状态仅支持 active 或 disabled')
    }
    let account
    await withAccountsLock(async () => {
      account = accountsStore.accounts.find((entry) => entry.id === req.params.id && entry.kind === 'client')
      if (!account) throw new HttpError(404, '客户账号不存在')
      if (phone !== undefined && accountsStore.accounts.some((entry) => entry.kind === 'client' && entry.id !== account.id && entry.phone === phone)) {
        throw new HttpError(409, '手机号已被其他客户账号使用')
      }
      if (displayName !== undefined) account.displayName = displayName
      if (phone !== undefined) account.phone = phone
      if (organization !== undefined) account.organization = organization
      if (projectIds !== undefined) account.projectIds = projectIds
      if (req.body.status !== undefined && req.body.status !== account.status) {
        account.status = req.body.status
        account.sessionVersion = (Number.isInteger(account.sessionVersion) ? account.sessionVersion : 1) + 1
      }
      account.updatedAt = new Date().toISOString()
      saveAccounts()
    })
    res.json({ account: publicAuthAccount(account, accessConfig) })
  }))

  app.post('/api/admin/clients/:id/reset-password', requireAdmin, jsonBody, asyncHandler(async (req, res) => {
    if (req.body !== undefined && !isObject(req.body)) fail(400, '请求体必须为 JSON 对象')
    const password = adminClientPassword(req.body)
    let account
    await withAccountsLock(async () => {
      account = accountsStore.accounts.find((entry) => entry.id === req.params.id && entry.kind === 'client')
      if (!account) throw new HttpError(404, '客户账号不存在')
      account.passwordHash = hashAccessPassword(password)
      account.sessionVersion = (Number.isInteger(account.sessionVersion) ? account.sessionVersion : 1) + 1
      account.updatedAt = new Date().toISOString()
      saveAccounts()
    })
    res.json({ account: publicAuthAccount(account, accessConfig), password })
  }))

  app.delete('/api/admin/clients/:id', requireAdmin, asyncHandler(async (req, res) => {
    await withAccountsLock(async () => {
      const index = accountsStore.accounts.findIndex((entry) => entry.id === req.params.id && entry.kind === 'client')
      if (index < 0) throw new HttpError(404, '客户账号不存在')
      accountsStore.accounts.splice(index, 1)
      saveAccounts()
    })
    res.json({ ok: true })
  }))

  app.patch('/api/admin/team/:id', requireAdmin, jsonBody, asyncHandler(async (req, res) => {
    if (!isObject(req.body)) fail(400, '请求体必须为 JSON 对象')
    const allowed = new Set(['role', 'status'])
    const unknown = Object.keys(req.body).filter((key) => !allowed.has(key))
    if (unknown.length > 0) fail(400, `不支持的字段：${unknown.join('、')}`)
    if (req.body.role !== undefined && req.body.role !== 'admin' && req.body.role !== 'member') {
      fail(400, '团队成员角色仅支持 admin 或 member')
    }
    if (req.body.status !== undefined && req.body.status !== 'active' && req.body.status !== 'disabled') {
      fail(400, '账号状态仅支持 active 或 disabled')
    }
    if (req.body.role === undefined && req.body.status === undefined) fail(400, '没有要修改的内容')
    let account
    await withAccountsLock(async () => {
      account = accountsStore.accounts.find((entry) => entry.id === req.params.id && entry.kind === 'team')
      if (!account) throw new HttpError(404, '团队成员不存在')
      const nextRole = req.body.role === undefined ? account.role : req.body.role
      const nextStatus = req.body.status === undefined ? account.status : req.body.status
      if ((nextRole !== 'admin' || nextStatus !== 'active') && activeAdminCountExcluding(account.id) === 0) {
        throw new HttpError(400, '至少需要保留一个可用的管理员')
      }
      if (nextStatus !== account.status) {
        account.sessionVersion = (Number.isInteger(account.sessionVersion) ? account.sessionVersion : 1) + 1
      }
      account.role = nextRole
      account.status = nextStatus
      account.updatedAt = new Date().toISOString()
      saveAccounts()
    })
    res.json({ account: publicAuthAccount(account, accessConfig) })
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
    res.json({ project: publicProject(project, req.role) })
  })
  app.put('/api/projects/:id', loadAccess(true), requireEditRole, jsonBody, updateHandler)
  app.patch('/api/projects/:id', loadAccess(true), requireEditRole, jsonBody, updateHandler)

  /* ------------------------------- 删除项目 ------------------------------- */
  app.delete('/api/projects/:id', loadAccess(true), requireEditRole, asyncHandler(async (req, res) => {
    const id = req.params.id
    let removedAssets = []
    await withProjectLock(id, async () => {
      const project = await loadProject(id)
      if (!project) throw new HttpError(404, '项目不存在')
      removedAssets = Array.isArray(project.assets) ? project.assets : []
      await fsp.rm(projectDir(id), { recursive: true, force: true })
    })
    // 本地项目目录已删；TOS 对象尽力清理（404 幂等），失败不影响删除结果。
    if (tos) {
      for (const asset of removedAssets) {
        if (asset?.storage === 'tos') await removeAssetObject(id, asset)
      }
    }
    if (accountsStore) {
      await withAccountsLock(async () => {
        let changed = false
        for (const account of accountsStore.accounts) {
          if (account.kind !== 'client' || !Array.isArray(account.projectIds) || !account.projectIds.includes(id)) continue
          account.projectIds = account.projectIds.filter((projectId) => projectId !== id)
          account.updatedAt = new Date().toISOString()
          changed = true
        }
        if (changed) saveAccounts()
      })
    }
    res.json({ ok: true })
  }))

  /* --------------------------- 分享链接管理（团队） --------------------------- */
  app.get('/api/projects/:id/shares', loadAccess(false), requireEditRole, (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    const shares = (req.project.shares || []).map(publicShareSummary)
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    res.json({ shares })
  })

  app.post('/api/projects/:id/shares', loadAccess(true), requireEditRole, jsonBody, asyncHandler(async (req, res) => {
    if (!isObject(req.body)) throw new HttpError(400, '请求体必须为 JSON 对象')
    const allowed = new Set(['label', 'password', 'expiresAt'])
    const unknown = Object.keys(req.body).filter((key) => !allowed.has(key))
    if (unknown.length > 0) fail(400, `不支持的字段：${unknown.join('、')}`)
    const rawLabel = req.body.label === undefined ? '分享链接' : req.body.label
    if (typeof rawLabel !== 'string' || rawLabel.trim().length > 60) fail(400, '分享名称必须为不超过 60 字的字符串')
    const label = rawLabel.trim() || '分享链接'
    let passwordHash = null
    if (req.body.password !== undefined && req.body.password !== null && req.body.password !== '') {
      if (typeof req.body.password !== 'string' || req.body.password.length < 4 || req.body.password.length > 100) {
        fail(400, '查看密码需为 4–100 位')
      }
      passwordHash = hashAccessPassword(req.body.password)
    }
    let expiresAt = null
    if (req.body.expiresAt !== undefined && req.body.expiresAt !== null && req.body.expiresAt !== '') {
      if (typeof req.body.expiresAt !== 'string') fail(400, '过期时间必须为 ISO 时间字符串')
      const parsed = Date.parse(req.body.expiresAt)
      if (!Number.isFinite(parsed)) fail(400, '过期时间格式不正确')
      if (parsed <= Date.now() + 30_000) fail(400, '过期时间必须晚于当前时间')
      expiresAt = new Date(parsed).toISOString()
    }
    const { result: share } = await mutateProject(req.params.id, (fresh) => {
      let id = ''
      do { id = `s_${crypto.randomBytes(6).toString('hex')}` } while ((fresh.shares || []).some((entry) => entry.id === id))
      let token = ''
      do { token = `sh_${crypto.randomBytes(24).toString('base64url')}` } while ((fresh.shares || []).some((entry) => entry.token === token))
      const item = {
        id, token, label, passwordHash, expiresAt,
        createdAt: new Date().toISOString(),
        createdBy: req.account?.displayName || req.account?.username || '团队成员'
      }
      fresh.shares = [...(fresh.shares || []), item]
      return item
    })
    res.status(201).json({ share: publicShareSummary(share) })
  }))

  app.delete('/api/projects/:id/shares/:shareId', loadAccess(true), requireEditRole, asyncHandler(async (req, res) => {
    if (!SHARE_ID_RE.test(req.params.shareId)) throw new HttpError(404, '分享链接不存在')
    await mutateProject(req.params.id, (fresh) => {
      const index = (fresh.shares || []).findIndex((entry) => entry.id === req.params.shareId)
      if (index < 0) throw new HttpError(404, '分享链接不存在')
      fresh.shares.splice(index, 1)
    })
    res.json({ ok: true })
  }))

  /* --------------------------- 上传图片 / 视频素材 --------------------------- */
  app.post('/api/projects/:id/assets', loadAccess(true), uploadSingle, async (req, res, next) => {
    const file = req.file
    let stored = null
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
      const storedName = `${crypto.randomUUID()}.${ext}`
      stored = await persistTempFile(req.params.id, storedName, file.path, mime)
      const { result: asset } = await mutateProject(req.params.id, async (project) => {
        let assetId = ''
        do { assetId = `a_${crypto.randomBytes(8).toString('hex')}` } while (project.assets.some((entry) => entry.id === assetId))
        const saved = { id: assetId, kind: kindRaw, name, mime, size: file.size, ext, createdAt: new Date().toISOString(), file: storedName }
        if (stored.storage === 'tos') { saved.storage = 'tos'; saved.objectKey = stored.objectKey }
        project.assets.push(saved)
        return saved
      })
      res.status(201).json({ asset: publicAsset(asset) })
    } catch (err) {
      await discardStored(req.params.id, stored)
      if (file?.path) await fsp.rm(file.path, { force: true }).catch(() => {})
      next(err)
    }
  })

  /* ------------------------------- 图纸管理 ------------------------------- */
  function requireEditRole(req, res, next) {
    if (req.role !== 'edit') return res.status(403).json({ message: '需要团队编辑权限；客户账号只能查看和批注' })
    next()
  }
  app.post('/api/projects/:id/drawings', loadAccess(true), requireEditRole, uploadSingle, async (req, res, next) => {
    const file = req.file
    let stored = null
    try {
      if (!file) throw new HttpError(400, '未找到上传文件，请使用 file 字段上传单个图纸文件')
      if (!file.size) throw new HttpError(400, '上传文件内容为空')
      const ext = fileExt(file.originalname)
      const mime = TYPES_BY_KIND.drawing[ext]
      if (!mime) throw new HttpError(400, '图纸格式不支持，仅支持 DWG、DXF、PDF 或图片（PNG、JPG、WEBP、GIF、AVIF）')
      // PDF 多页：客户端用 pdf.js 读出页数后通过 ?pages=N 传入；服务端只信任
      // 「1..DRAWINGS_MAX 的整数」这一范围（页数是否真实由 pdf.js 在打开时报错）。
      let pages = 1
      if (req.query.pages !== undefined) {
        if (typeof req.query.pages !== 'string' || !/^\d{1,2}$/.test(req.query.pages)) throw new HttpError(400, `pages 参数必须是 1–${DRAWINGS_MAX} 的整数`)
        pages = Number(req.query.pages)
        if (!Number.isInteger(pages) || pages < 1 || pages > DRAWINGS_MAX) throw new HttpError(400, `pages 参数必须是 1–${DRAWINGS_MAX} 的整数`)
      }
      if (pages > 1 && ext !== 'pdf') throw new HttpError(400, '只有 PDF 可以按页拆分成多张图纸')
      await verifyDrawingMagic(ext, file.path)
      const name = displayName(file.originalname, ext)
      // 先按请求开始时读到的项目检查一次，避免明显超限还上传到对象存储；锁内还会再检查。
      const earlyCapacity = drawingCapacityMessage(req.project.drawings.length, pages)
      if (earlyCapacity) throw new HttpError(400, earlyCapacity)
      const storedName = `${crypto.randomUUID()}.${ext}`
      // 上传（或本地 rename）发生在项目写锁之外，不阻塞同一项目其它人的批注保存。
      stored = await persistTempFile(req.params.id, storedName, file.path, mime)
      const { project, result: drawing } = await mutateProject(req.params.id, async (fresh) => {
        const capacity = drawingCapacityMessage(fresh.drawings.length, pages)
        if (capacity) fail(400, capacity)
        let assetId = ''
        do { assetId = `a_${crypto.randomBytes(8).toString('hex')}` } while (fresh.assets.some((entry) => entry.id === assetId))
        const nowIso = new Date().toISOString()
        const asset = { id: assetId, kind: 'drawing', name, mime, size: file.size, ext, createdAt: nowIso, file: storedName }
        if (stored.storage === 'tos') { asset.storage = 'tos'; asset.objectKey = stored.objectKey }
        fresh.assets.push(asset)
        const usedIds = new Set(fresh.drawings.map((entry) => entry.id))
        let first = null
        for (let page = 1; page <= pages; page += 1) {
          const id = newDrawingId(usedIds)
          usedIds.add(id)
          const entry = {
            id, assetId, name: pages > 1 ? `${name} · 第 ${page}/${pages} 页` : name,
            ext, size: file.size, uploadedAt: nowIso, view: null
          }
          if (pages > 1) entry.page = page
          fresh.drawings.push(entry)
          if (!first) first = entry
        }
        return first
      })
      res.status(201).json({ project: publicProject(project, 'edit'), drawing })
    } catch (err) {
      await discardStored(req.params.id, stored)
      if (file?.path) await fsp.rm(file.path, { force: true }).catch(() => {})
      next(err)
    }
  })

  app.patch('/api/projects/:id/drawings/:drawingId', loadAccess(true), jsonBody, asyncHandler(async (req, res) => {
    const { drawingId } = req.params
    if (!DRAWING_ID_RE.test(drawingId)) throw new HttpError(404, '图纸不存在')
    const { project } = await mutateProject(req.params.id, (fresh) => {
      const drawing = fresh.drawings.find((entry) => entry.id === drawingId)
      if (!drawing) throw new HttpError(404, '图纸不存在')
      const patch = parseDrawingPatch(req.body, fresh, drawing)
      if (Object.keys(patch).length === 0) throw new HttpError(400, '没有要保存的图纸修改')
      if (patch.items !== undefined) {
        const otherItems = fresh.items.filter((item) => item.drawingId !== drawingId)
        if (otherItems.length + patch.items.length > ITEMS_MAX) fail(400, `一个项目的白板条目最多 ${ITEMS_MAX} 个`)
        const otherIds = new Set(otherItems.map((item) => item.id))
        for (const item of patch.items) {
          if (otherIds.has(item.id)) fail(400, `图纸批注 id 不能和其他图纸重复：${item.id}`)
        }
        fresh.items = [...otherItems, ...patch.items]
      }
      if (patch.view !== undefined) drawing.view = patch.view
    })
    res.json({ project: publicProject(project, req.role) })
  }))

  app.delete('/api/projects/:id/drawings/:drawingId', loadAccess(true), requireEditRole, asyncHandler(async (req, res) => {
    const { drawingId } = req.params
    if (!DRAWING_ID_RE.test(drawingId)) throw new HttpError(404, '图纸不存在')
    let obsoleteAsset = null
    const { project } = await mutateProject(req.params.id, (fresh) => {
      const index = fresh.drawings.findIndex((entry) => entry.id === drawingId)
      if (index < 0) throw new HttpError(404, '图纸不存在')
      const [drawing] = fresh.drawings.splice(index, 1)
      fresh.items = fresh.items.filter((item) => item.drawingId !== drawingId)
      const asset = fresh.assets.find((entry) => entry.id === drawing.assetId)
      // 多页 PDF 的多张 Drawing 共享同一份 asset：只有没有任何图纸再引用它时才删除文件。
      if (asset && !fresh.drawings.some((entry) => entry.assetId === asset.id)) {
        obsoleteAsset = asset
        fresh.assets = fresh.assets.filter((entry) => entry.id !== asset.id)
      }
    })
    if (obsoleteAsset) await removeAssetObject(req.params.id, obsoleteAsset)
    res.json({ project: publicProject(project, req.role) })
  }))

  /* ----------------------------- 读取素材原始字节 ----------------------------- */
  app.get('/api/projects/:id/assets/:assetId', loadAccess(false), asyncHandler(async (req, res, next) => {
    await sendProjectAsset(req, res, next, req.project, req.params.assetId)
  }))

  /* ------------------------- 未匹配的 API 与生产静态资源 ------------------------- */
  app.use('/api', (req, res) => res.status(404).json({ message: '接口不存在' }))
  if (distRoot) {
    app.use(express.static(distRoot, {
      index: 'index.html',
      fallthrough: true,
      dotfiles: 'ignore',
      maxAge: 0,
      setHeaders: (res, filePath) => {
        // 新构建会换 hashed 入口文件。HTML 绝不能被浏览器当成可复用缓存，
        // 否则会拿着旧 index.html 去请求已经不存在的旧 JS；SPA 回退再返回
        // HTML(200) 会让模块加载失败、整页空白（2026-12-25 Safari 事故）。
        if (path.basename(filePath) === 'index.html') res.setHeader('Cache-Control', 'no-store')
      },
    }))
  }
  app.use((req, res, next) => {
    // SPA 回退：/p/:id、/s/:id 等前端路由在构建产物存在时都返回 index.html。
    if (req.method !== 'GET' && req.method !== 'HEAD') return next()
    // 构建产物 / 图标等带扩展名的静态资源找不到时必须是 404，绝不能回退成
    // 200 的 index.html（否则浏览器会把 HTML 当 JS 执行，页面白屏）。
    if (req.path.startsWith('/assets/') || path.extname(req.path)) {
      return res.status(404).type('text/plain; charset=utf-8').send('Not found')
    }
    if (distIndex && fs.existsSync(distIndex)) {
      res.setHeader('Cache-Control', 'no-store')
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
  app.locals.accessEnabled = authEnabled
  app.locals.feishuEnabled = feishuEnabled
  app.locals.smsEnabled = smsEnabled
  app.locals.ssoEnabled = ssoEnabled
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
    console.log(`[tushuo-cad-board] 账号登录：${app.locals.accessEnabled ? '已启用' : '未配置（开发模式，任何访问者都能打开）'}`)
  })
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') console.error(`[tushuo-cad-board] 端口 ${port} 已被占用，请通过 PORT 环境变量更换端口`)
    else console.error('[tushuo-cad-board] 服务启动失败：', err.message)
    process.exitCode = 1
  })
}
