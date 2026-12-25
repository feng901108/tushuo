/**
 * 测试用的最小 TOS HTTP 假服务（path-style）。
 * 只实现 TOS SDK 用到的 PUT / HEAD / GET（含 Range）/ DELETE，用来在本地真实跑
 * `@volcengine/tos-sdk` 的请求 / 响应路径，不访问任何真实对象存储。
 */
import crypto from 'node:crypto'
import http from 'node:http'

export async function startFakeTos({ bucket = 'test-bucket' } = {}) {
  const objects = new Map() // key -> { body: Buffer, contentType: string }
  const stats = { puts: 0, heads: 0, gets: 0, deletes: 0, requests: [] }
  /** 让接下来的 N 次某操作失败（测试回滚 / 重试）。 */
  const failures = { put: 0, head: 0, get: 0, delete: 0 }

  const xmlError = (res, status, code, message) => {
    const body = `<?xml version="1.0"?><Error><Code>${code}</Code><Message>${message}</Message></Error>`
    res.writeHead(status, { 'content-type': 'application/xml' })
    res.end(body)
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://fake-tos')
    const parts = url.pathname.split('/').filter(Boolean)
    const bucketInPath = decodeURIComponent(parts[0] ?? '')
    const key = decodeURIComponent(parts.slice(1).join('/'))
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      const method = req.method || 'GET'
      stats.requests.push({ method, key })
      if (bucketInPath !== bucket) {
        return xmlError(res, 404, 'NoSuchBucket', 'unexpected bucket')
      }
      if (method === 'PUT') {
        stats.puts += 1
        if (failures.put > 0) { failures.put -= 1; return xmlError(res, 500, 'InternalError', 'fake put failure') }
        const body = Buffer.concat(chunks)
        const contentType = req.headers['content-type'] || 'application/octet-stream'
        objects.set(key, { body, contentType })
        const etag = `"${crypto.createHash('sha1').update(body).digest('hex')}"`
        res.writeHead(200, { etag, 'x-tos-request-id': 'fake-put' })
        res.end()
        return
      }
      if (method === 'HEAD') {
        stats.heads += 1
        if (failures.head > 0) { failures.head -= 1; res.writeHead(500); res.end(); return }
        const entry = objects.get(key)
        if (!entry) {
          res.writeHead(404, { 'x-tos-err-code': 'NoSuchKey', 'x-tos-request-id': 'fake-head-404' })
          res.end()
          return
        }
        res.writeHead(200, {
          'content-length': String(entry.body.length),
          'content-type': entry.contentType,
          etag: `"${crypto.createHash('sha1').update(entry.body).digest('hex')}"`,
          'accept-ranges': 'bytes',
          'x-tos-request-id': 'fake-head'
        })
        res.end()
        return
      }
      if (method === 'GET') {
        stats.gets += 1
        if (failures.get > 0) { failures.get -= 1; return xmlError(res, 500, 'InternalError', 'fake get failure') }
        const entry = objects.get(key)
        if (!entry) return xmlError(res, 404, 'NoSuchKey', 'not found')
        const rangeHeader = req.headers.range
        if (typeof rangeHeader === 'string' && rangeHeader.trim()) {
          const match = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim())
          if (!match) { res.writeHead(416, { 'content-range': `bytes */${entry.body.length}` }); res.end(); return }
          const start = Number(match[1])
          const end = match[2] === '' ? entry.body.length - 1 : Math.min(Number(match[2]), entry.body.length - 1)
          if (start >= entry.body.length || end < start) {
            res.writeHead(416, { 'content-range': `bytes */${entry.body.length}` })
            res.end()
            return
          }
          const body = entry.body.subarray(start, end + 1)
          res.writeHead(206, {
            'content-length': String(body.length),
            'content-range': `bytes ${start}-${end}/${entry.body.length}`,
            'content-type': entry.contentType,
            'accept-ranges': 'bytes'
          })
          res.end(body)
          return
        }
        res.writeHead(200, {
          'content-length': String(entry.body.length),
          'content-type': entry.contentType,
          'accept-ranges': 'bytes'
        })
        res.end(entry.body)
        return
      }
      if (method === 'DELETE') {
        stats.deletes += 1
        if (failures.delete > 0) { failures.delete -= 1; return xmlError(res, 500, 'InternalError', 'fake delete failure') }
        objects.delete(key)
        res.writeHead(204)
        res.end()
        return
      }
      res.writeHead(405)
      res.end()
    })
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  const origin = `http://127.0.0.1:${port}`
  return {
    origin,
    port,
    bucket,
    objects,
    stats,
    failures,
    /** 模拟对象存储里对象不见了（外部删除 / 数据不一致）。 */
    removeDirect(key) { objects.delete(key) },
    close() {
      return new Promise((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      })
    }
  }
}

/** 与 server/tos.mjs 的目录约定一致，测试里用。 */
export function expectedKey(projectId, storedName) {
  return `tushuo/projects/${projectId}/assets/${storedName}`
}

/** 从 project.assets[i].file 猜路径前缀（项目 ID 由调用方拼）。 */
export function keysForProject(project) {
  return [...project.assets].map((asset) => asset.objectKey).filter(Boolean)
}
