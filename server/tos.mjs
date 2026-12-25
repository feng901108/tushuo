/**
 * 火山引擎 TOS 对象存储适配（图说素材）。
 *
 * 只存「上传的文件」—— drawings 原件与批注用图片 / 视频。项目 JSON、
 * accounts.json、上传临时目录仍然在本地 DATA_DIR（见 README / 公网访问文档）。
 *
 * 目录约定（根前缀固定 tushuo/，与平台其它项目不混）：
 *   tushuo/projects/<projectId>/assets/<uuid>.<ext>
 *
 * 环境变量（与平台现有配置同名；TUSHUO_TOS_* 可单独覆盖）：
 *   TOS_BUCKET / TOS_REGION / TOS_ENDPOINT / TOS_INTRANET_ENDPOINT /
 *   TOS_ACCESS_KEY_ID / TOS_SECRET_ACCESS_KEY / TOS_PUBLIC_HOST
 * 也可用 TUSHUO_TOS_BUCKET 等别名。**这些值只在运行时从 env 读取，
 * 不写进仓库、不打印**。
 *
 * 这一层只做对象操作；HTTP 鉴权 / Range 语义在 server/index.mjs 里实现，
 * 未授权的人拿不到对象 URL（这里不会生成公开链接）。
 */
import { TosClient } from '@volcengine/tos-sdk'

/** 图说在桶里的根前缀；所有对象都在它下面。 */
export const TOS_ROOT_PREFIX = 'tushuo'

/** 一个素材在 TOS 里的对象 key。必须与迁移脚本 / 文档一致。 */
export function assetObjectKey(projectId, storedName) {
  if (typeof projectId !== 'string' || !/^p_[a-f0-9]{10}$/.test(projectId)) throw new Error('对象 key 的项目 ID 不合法')
  if (typeof storedName !== 'string' || !/^[0-9a-f-]{36}\.[a-z0-9]+$/i.test(storedName)) throw new Error('对象 key 的文件名不合法')
  return `${TOS_ROOT_PREFIX}/projects/${projectId}/assets/${storedName}`
}

function pick(env, ...names) {
  for (const name of names) {
    const value = env?.[name]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

function truthy(value) {
  return value === '1' || value === 'true' || value === 'yes'
}

/**
 * 从环境变量读取 TOS 配置；同时配置了 bucket / region / accessKeyId /
 * secretAccessKey 才算启用。否则返回 null（本地开发 / 测试回退本地磁盘）。
 */
export function readTosConfig(env = process.env) {
  const bucket = pick(env, 'TUSHUO_TOS_BUCKET', 'TOS_BUCKET')
  const region = pick(env, 'TUSHUO_TOS_REGION', 'TOS_REGION')
  const accessKeyId = pick(env, 'TUSHUO_TOS_ACCESS_KEY_ID', 'TOS_ACCESS_KEY_ID')
  const secretAccessKey = pick(env, 'TUSHUO_TOS_SECRET_ACCESS_KEY', 'TOS_SECRET_ACCESS_KEY')
  if (!bucket || !region || !accessKeyId || !secretAccessKey) return null
  const tushuoEndpoint = pick(env, 'TUSHUO_TOS_ENDPOINT')
  const tushuoIntranet = pick(env, 'TUSHUO_TOS_INTRANET_ENDPOINT')
  const publicEndpoint = pick(env, 'TOS_ENDPOINT')
  const intranetEndpoint = pick(env, 'TOS_INTRANET_ENDPOINT')
  // 图说自己的别名（任意一个 endpoint 别名）优先；否则与平台一致，服务端优先走内网。
  const preferredEndpoint = (tushuoEndpoint || tushuoIntranet)
    ? (tushuoIntranet || tushuoEndpoint)
    : (intranetEndpoint || publicEndpoint)
  const publicHost = pick(env, 'TUSHUO_TOS_PUBLIC_HOST', 'TOS_PUBLIC_HOST')
  const forcePathStyle = truthy(pick(env, 'TUSHUO_TOS_FORCE_PATH_STYLE'))
  return {
    bucket,
    region,
    accessKeyId,
    secretAccessKey,
    endpoint: preferredEndpoint,
    intranetEndpoint,
    publicHost,
    forcePathStyle
  }
}

export function isTosNotFound(error) {
  return !!error && (error.statusCode === 404 || error.status === 404 || error.code === 'NoSuchKey' || error.code === 'NoSuchBucket')
}

function normalizeEndpoint(raw) {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  if (/^https?:\/\//i.test(trimmed)) {
    const url = new URL(trimmed)
    return { host: url.host, secure: url.protocol !== 'http:', explicitProtocol: true }
  }
  return { host: trimmed, secure: true, explicitProtocol: false }
}

/**
 * 创建 TOS 客户端包装。测试注入 `deps.TosClient` 或直接用本地 fake 端点
 *（endpoint 用 http://127.0.0.1:port + forcePathStyle）都可以。
 */
export function createTosClient(config, deps = {}) {
  const TosClientCtor = deps.TosClient || TosClient
  // readTosConfig 已经按「图说别名 > 平台内网 endpoint > 平台外网 endpoint」解析；
  // 手工构造的 config 若只给了 intranetEndpoint 也能用。
  const endpointRaw = config.endpoint || config.intranetEndpoint || `tos-${config.region}.volces.com`
  const endpoint = normalizeEndpoint(endpointRaw)
  const local = /^(127\.|localhost$|\[::1\])/.test(endpoint.host.split(':')[0])
  const secure = endpoint.explicitProtocol ? endpoint.secure : !local
  const client = new TosClientCtor({
    accessKeyId: config.accessKeyId,
    accessKeySecret: config.secretAccessKey,
    region: config.region,
    bucket: config.bucket,
    endpoint: endpoint.host,
    secure,
    // 本地 fake TOS（http://127.0.0.1）必须路径风格；真实 TOS 默认 virtual-host 风格。
    forcePathStyle: config.forcePathStyle === true || local,
    maxRetryCount: 2
  })

  const bucket = config.bucket
  return {
    bucket,
    client,
    /** 从临时文件上传（putObjectFromFile 自动读 content-length）。 */
    async uploadFile({ key, filePath, contentType }) {
      await client.putObjectFromFile({ bucket, key, filePath, contentType, cacheControl: 'private, max-age=3600' })
    },
    /** HEAD 对象；不存在返回 null。返回 { size, etag, contentType }。 */
    async head(key) {
      try {
        const res = await client.headObject({ bucket, key })
        const data = res?.data || {}
        const size = Number(data['content-length'] ?? res?.headers?.['content-length'] ?? NaN)
        return {
          size: Number.isFinite(size) ? size : 0,
          etag: data.etag || res?.headers?.etag || '',
          contentType: data['content-type'] || ''
        }
      } catch (error) {
        if (isTosNotFound(error)) return null
        throw error
      }
    },
    /** 读取对象流（可带 Range: "bytes=a-b"）。返回 SDK 的 TosResponse。 */
    async openStream(key, range) {
      return client.getObjectV2({ bucket, key, ...(range ? { range } : {}) })
    },
    /** 读取完整 Buffer（迁移校验 / 小对象用）。 */
    async readBuffer(key) {
      const res = await client.getObjectV2({ bucket, key, dataType: 'buffer' })
      return res.data.content
    },
    /** 删除对象；404 视为成功（幂等）。 */
    async remove(key) {
      try {
        await client.deleteObject({ bucket, key })
      } catch (error) {
        if (!isTosNotFound(error)) throw error
      }
    }
  }
}

/** 解析单段 byte range；返回 null（无 Range）、{start,end} 或 'invalid'。 */
export function parseByteRange(header, size) {
  if (typeof header !== 'string' || !header.trim()) return null
  if (!(Number.isFinite(size) && size > 0)) return 'invalid'
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match) return 'invalid'
  const [, rawStart, rawEnd] = match
  if (rawStart === '' && rawEnd === '') return 'invalid'
  let start
  let end
  if (rawStart === '') {
    const suffix = Number(rawEnd)
    if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid'
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(rawStart)
    end = rawEnd === '' ? size - 1 : Number(rawEnd)
    if (!Number.isFinite(start) || !Number.isFinite(end)) return 'invalid'
    if (start >= size || end < start) return 'invalid'
    if (end >= size) end = size - 1
  }
  if (start < 0 || end < start || start >= size) return 'invalid'
  return { start, end }
}
