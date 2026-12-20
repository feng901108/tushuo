#!/usr/bin/env node
/**
 * Create server/access.json for the emergency admin login.
 *
 * Usage:
 *   TUSHUO_ACCESS_PASSWORD='choose-a-long-password' node scripts/set-access-password.mjs
 *   node scripts/set-access-password.mjs --username tushuo --password '...' --days 7 --out server/access.json
 *
 * The file contains only a scrypt password hash, a random session secret and
 * the username. It is git-ignored and must never be committed.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const args = process.argv.slice(2)
function arg(name, fallback) {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const username = arg('--username', process.env.TUSHUO_ACCESS_USER || 'tushuo').trim()
const password = arg('--password', process.env.TUSHUO_ACCESS_PASSWORD || '')
const days = Number(arg('--days', '7'))
const out = path.resolve(arg('--out', path.join('server', 'access.json')))

if (!username || username.length > 200) {
  console.error('用户名不能为空，且不能超过 200 字符')
  process.exit(1)
}
if (!password || password.length < 10) {
  console.error('请通过 TUSHUO_ACCESS_PASSWORD 或 --password 提供至少 10 位的访问密码')
  process.exit(1)
}
if (!Number.isFinite(days) || days <= 0 || days > 365) {
  console.error('--days 必须在 1–365 之间')
  process.exit(1)
}

const salt = crypto.randomBytes(16)
const hash = crypto.scryptSync(password, salt, 64)
const sessionSecret = crypto.randomBytes(32).toString('base64url')
const config = {
  username,
  passwordHash: `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`,
  sessionSecret,
  sessionDays: days
}
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(out, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 })
try { fs.chmodSync(out, 0o600) } catch { /* ignore */ }
console.log(`已写入 ${out}（用户名：${username}，会话 ${days} 天）。此文件不要提交或公开。`)
