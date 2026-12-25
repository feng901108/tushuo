#!/usr/bin/env node
/**
 * 图说：把本地 data/projects/<id>/assets 里的既有素材迁移到火山 TOS。
 *
 * 目录约定：
 *   tushuo/projects/<projectId>/assets/<uuid>.<ext>
 * （与 server/tos.mjs 的 assetObjectKey 完全一致；前缀固定 tushuo/）
 *
 * 设计为「先看后做」：
 *   node scripts/migrate-tushuo-assets-to-tos.mjs --data-dir /opt/tushuo/data
 *       → 默认 dry-run：只列计划（不上传、不改 project.json）。
 *   node scripts/migrate-tushuo-assets-to-tos.mjs --data-dir /opt/tushuo/data --apply --verify
 *       → 上传 + 校验 + 在 project.json 的 asset 上写 storage:'tos' / objectKey。
 *   … --apply --verify --delete-local
 *       → 全部校验成功后再删本地 assets 文件（本地只留 project.json / accounts.json / tmp）。
 *
 * 安全 / 幂等 / 可重试：
 *   - 不读取、不打印任何密钥；TOS 配置只来自 env（TOS_* / TUSHUO_TOS_*）。
 *   - 每个文件上传后 HEAD 校验 content-length；--verify 再下载并比对 sha256。
 *   - 已存在同大小对象视为已上传（可加 --verify 核对）；大小不同需 --force。
 *   - 修改 project.json 前自动留备份 project.json.before-tos.bak（若尚无）。
 *   - 写 project.json 用 同目录 tmp + rename 原子替换。
 *   - 失败只记录到清单 / 退出码 1，不自动回滚已成功对象；重跑会跳过已迁移项。
 *
 * 回滚：
 *   - 本次不改 server 代码时会照旧读本地文件；只要没有 --delete-local，本地文件仍在。
 *   - 恢复 project.json 备份（去掉 storage/objectKey）即回到本地读取；
 *     TOS 对象不会自动删除，需要时用 TOS 控制台 / CLI 删除 tushuo/projects/<id>/assets/ 前缀。
 *   - 本脚本不会删除任何 TOS 对象，也不会删除 project.json 备份。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { assetObjectKey, createTosClient, readTosConfig } from '../server/tos.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function parseArgs(argv) {
  const args = {
    dataDir: process.env.DATA_DIR || path.resolve('data'),
    apply: false,
    verify: false,
    deleteLocal: false,
    force: false,
    retries: 3,
    projects: null,
    manifest: ''
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--apply') args.apply = true
    else if (arg === '--dry-run') args.apply = false
    else if (arg === '--verify') args.verify = true
    else if (arg === '--delete-local') args.deleteLocal = true
    else if (arg === '--force') args.force = true
    else if (arg === '--data-dir') args.dataDir = argv[++i] || ''
    else if (arg === '--manifest') args.manifest = argv[++i] || ''
    else if (arg === '--retries') args.retries = Math.max(1, Number(argv[++i]) || 1)
    else if (arg === '--project') args.projects = new Set([...(args.projects || []), argv[++i]].filter(Boolean))
    else if (arg === '--help' || arg === '-h') {
      console.log(`用法：node scripts/migrate-tushuo-assets-to-tos.mjs [选项]
  --data-dir <dir>    本地 DATA_DIR（默认 $DATA_DIR 或 ./data）
  --apply             真正上传并更新 project.json（默认 dry-run）
  --verify            上传后下载对象比对 sha256
  --delete-local      迁移并校验成功后删除本地 assets 文件（默认保留）
  --force             远端已有不同大小对象时覆盖
  --project <id>      只处理某个项目（可重复）
  --retries <n>       每个对象上传 / 校验失败重试次数（默认 3）
  --manifest <file>   写出 JSON 清单（每个 asset 的状态、sha256、objectKey）
  -h, --help
TOS 配置走环境变量 TOS_BUCKET/TOS_REGION/TOS_ENDPOINT/TOS_ACCESS_KEY_ID/TOS_SECRET_ACCESS_KEY
（或 TUSHUO_TOS_* 别名）；脚本不会打印密钥。`)
      process.exit(0)
    } else {
      throw new Error(`未知参数：${arg}（用 --help 查看）`)
    }
  }
  if (!args.dataDir) throw new Error('缺少 --data-dir')
  args.dataDir = path.resolve(args.dataDir)
  return args
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

async function sha256Remote(tos, key) {
  const response = await tos.openStream(key)
  const stream = response?.data?.content
  if (!stream) throw new Error('远端对象没有可读内容')
  const hash = crypto.createHash('sha256')
  for await (const chunk of stream) hash.update(chunk)
  return hash.digest('hex')
}

async function withRetry(label, attempts, fn) {
  let lastError = null
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fn()
    } catch (error) {
      lastError = error
      if (attempt < attempts) {
        const wait = Math.min(5000, 300 * 2 ** (attempt - 1))
        console.warn(`[migrate] ${label} 第 ${attempt}/${attempts} 次失败，${wait}ms 后重试：${error?.message || error}`)
        await sleep(wait)
      }
    }
  }
  throw lastError
}

async function readJson(file) {
  return JSON.parse(await fsp.readFile(file, 'utf8'))
}

async function writeProjectAtomic(projectFile, project) {
  const dir = path.dirname(projectFile)
  const tmp = path.join(dir, `.project.${crypto.randomBytes(6).toString('hex')}.tmp`)
  try {
    await fsp.writeFile(tmp, `${JSON.stringify(project, null, 2)}\n`, 'utf8')
    await fsp.rename(tmp, projectFile)
  } catch (error) {
    await fsp.rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}

async function ensureBackup(projectFile) {
  const backup = `${projectFile}.before-tos.bak`
  try {
    await fsp.access(backup)
    return backup
  } catch {
    await fsp.copyFile(projectFile, backup)
    return backup
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const projectsDir = path.join(args.dataDir, 'projects')
  const entries = await fsp.readdir(projectsDir, { withFileTypes: true }).catch(() => [])
  const projectDirs = entries.filter((entry) => entry.isDirectory() && /^p_[a-f0-9]{10}$/.test(entry.name)).map((entry) => entry.name)
  const targets = projectDirs.filter((id) => !args.projects || args.projects.has(id)).sort()
  if (targets.length === 0) {
    console.log(`[migrate] 没有找到项目目录：${projectsDir}`)
    return
  }

  let tos = null
  if (args.apply) {
    const config = readTosConfig(process.env)
    if (!config) {
      console.error('[migrate] --apply 需要 TOS_BUCKET / TOS_REGION / TOS_ACCESS_KEY_ID / TOS_SECRET_ACCESS_KEY（或 TUSHUO_TOS_* 别名）')
      process.exitCode = 2
      return
    }
    tos = createTosClient(config)
  }

  console.log(`[migrate] 数据目录：${args.dataDir}；TOS 根前缀：tushuo/；模式：${args.apply ? 'APPLY' : 'DRY-RUN'}${args.verify ? ' + verify' : ''}${args.deleteLocal ? ' + delete-local' : ''}`)
  const manifest = {
    generatedAt: new Date().toISOString(),
    dataDir: args.dataDir,
    prefix: 'tushuo/',
    apply: args.apply,
    verify: args.verify,
    deleteLocal: args.deleteLocal,
    items: [],
    totals: { planned: 0, uploaded: 0, exists: 0, skipped: 0, failed: 0, deletedLocal: 0 }
  }

  for (const projectId of targets) {
    const dir = path.join(projectsDir, projectId)
    const projectFile = path.join(dir, 'project.json')
    let project
    try {
      project = await readJson(projectFile)
    } catch (error) {
      console.warn(`[migrate] 跳过 ${projectId}：读不到 project.json（${error.message}）`)
      continue
    }
    const assets = Array.isArray(project.assets) ? project.assets : []
    const pending = assets.filter((asset) => asset && asset.storage !== 'tos')
    for (const asset of pending) {
      const storedName = typeof asset.file === 'string' ? asset.file : ''
      const item = {
        projectId, assetId: asset.id, kind: asset.kind, name: asset.name, ext: asset.ext,
        storedName, size: asset.size, objectKey: '', sha256: '', status: '', error: ''
      }
      manifest.items.push(item)
      manifest.totals.planned += 1
      if (!storedName || !/^[0-9a-f-]{36}\.[a-z0-9]+$/i.test(storedName)) {
        item.status = 'failed'
        item.error = 'asset.file 缺失或不是合法的 UUID 文件名'
        manifest.totals.failed += 1
        continue
      }
      const localFile = path.join(dir, 'assets', storedName)
      let stat
      try {
        stat = await fsp.stat(localFile)
      } catch {
        item.status = 'failed'
        item.error = `本地文件不存在：${path.relative(args.dataDir, localFile)}`
        manifest.totals.failed += 1
        continue
      }
      if (!stat.isFile()) {
        item.status = 'failed'
        item.error = '本地路径不是文件'
        manifest.totals.failed += 1
        continue
      }
      item.size = Number.isFinite(asset.size) ? asset.size : stat.size
      item.sha256 = await withRetry(`sha256 ${projectId}/${storedName}`, 2, () => sha256File(localFile)).catch(() => '')
      let key
      try {
        key = assetObjectKey(projectId, storedName)
      } catch (error) {
        item.status = 'failed'
        item.error = error.message
        manifest.totals.failed += 1
        continue
      }
      item.objectKey = key

      if (!args.apply) {
        const remoteExists = false // dry-run 不访问 TOS
        if (!remoteExists) {
          item.status = 'planned'
          console.log(`[plan] ${projectId} ${asset.id} ${asset.kind || ''} ${storedName} ${stat.size}B -> ${key}`)
        }
        continue
      }

      try {
        const head = await withRetry(`head ${key}`, args.retries, () => tos.head(key))
        let needUpload = true
        if (head && head.size === stat.size) {
          if (args.verify) {
            const remoteSha = await withRetry(`verify-sha ${key}`, args.retries, () => sha256Remote(tos, key))
            if (remoteSha !== item.sha256) {
              if (!args.force) throw new Error(`远端对象已存在但 sha256 不一致（${head.size}B）；如需覆盖请加 --force`)
              needUpload = true
            } else {
              needUpload = false
              item.status = 'exists'
              manifest.totals.exists += 1
            }
          } else {
            needUpload = false
            item.status = 'exists'
            manifest.totals.exists += 1
          }
        } else if (head && head.size !== stat.size && !args.force) {
          throw new Error(`远端对象已存在但大小不同（remote=${head.size} local=${stat.size}）；如需覆盖请加 --force`)
        }
        if (needUpload) {
          await withRetry(`upload ${key}`, args.retries, () => tos.uploadFile({ key, filePath: localFile, contentType: asset.mime || 'application/octet-stream' }))
          const after = await withRetry(`head-after-upload ${key}`, args.retries, () => tos.head(key))
          if (!after || after.size !== stat.size) throw new Error(`上传后 HEAD 大小不一致（expected=${stat.size} actual=${after?.size ?? 'missing'}）`)
          if (args.verify) {
            const remoteSha = await withRetry(`verify-sha ${key}`, args.retries, () => sha256Remote(tos, key))
            if (remoteSha !== item.sha256) throw new Error('上传后 sha256 校验不一致')
          }
          item.status = 'uploaded'
          manifest.totals.uploaded += 1
        }
        // 上传 / 校验通过后才写 project.json（同目录 tmp + rename）。
        await ensureBackup(projectFile)
        asset.storage = 'tos'
        asset.objectKey = key
        await writeProjectAtomic(projectFile, project)
        if (args.deleteLocal) {
          await fsp.rm(localFile, { force: true })
          manifest.totals.deletedLocal += 1
        }
        console.log(`[ok] ${projectId} ${asset.id} ${item.status} ${stat.size}B -> ${key}`)
      } catch (error) {
        item.status = 'failed'
        item.error = error?.message || String(error)
        manifest.totals.failed += 1
        console.error(`[fail] ${projectId} ${asset.id} ${storedName}: ${item.error}`)
      }
    }

    // 已迁移过（storage === 'tos'）但本地还留着的文件：--delete-local 时先确认远端对象
    // 存在且大小（--verify 时还有 sha256）一致，再清理本地，避免误删唯一副本。
    if (args.apply && args.deleteLocal) {
      for (const asset of assets) {
        if (!asset || asset.storage !== 'tos' || typeof asset.file !== 'string') continue
        const localFile = path.join(dir, 'assets', asset.file)
        if (!fs.existsSync(localFile)) continue
        try {
          const key = asset.objectKey || assetObjectKey(projectId, asset.file)
          const remote = await withRetry(`head ${key}`, args.retries, () => tos.head(key))
          if (!remote) throw new Error('远端对象不存在')
          const localStat = await fsp.stat(localFile)
          if (remote.size !== localStat.size) throw new Error(`远端大小不一致（remote=${remote.size} local=${localStat.size}）`)
          if (args.verify) {
            const [remoteSha, localSha] = await Promise.all([sha256Remote(tos, key), sha256File(localFile)])
            if (remoteSha !== localSha) throw new Error('远端 / 本地 sha256 不一致')
          }
          await fsp.rm(localFile, { force: true })
          manifest.totals.deletedLocal += 1
        } catch (error) {
          console.warn(`[migrate] 保留本地文件（不删除）${projectId}/${asset.file}：${error?.message || error}`)
        }
      }
    }
    if (args.apply && args.deleteLocal) {
      // 只在目录为空时移除，不动非空目录。
      await fsp.rmdir(path.join(dir, 'assets')).catch(() => {})
    }
  }

  if (args.manifest) {
    await fsp.mkdir(path.dirname(path.resolve(args.manifest)), { recursive: true })
    await fsp.writeFile(path.resolve(args.manifest), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    console.log(`[migrate] 清单已写入 ${path.resolve(args.manifest)}`)
  }
  console.log(`[migrate] 完成：planned=${manifest.totals.planned} uploaded=${manifest.totals.uploaded} exists=${manifest.totals.exists} failed=${manifest.totals.failed} deletedLocal=${manifest.totals.deletedLocal}`)
  if (manifest.totals.failed > 0) process.exitCode = 1
}

main().catch((error) => {
  console.error('[migrate] 失败：', error?.message || error)
  process.exitCode = 1
})
