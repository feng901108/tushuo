#!/usr/bin/env node
/**
 * 将项目 schema v1（单 drawing）迁移到 v2（drawings[]，每个 item 归属 drawingId）。
 * 用法：node scripts/migrate-multi-drawing.mjs [--data ./data]
 * 迁移前先备份 data 目录；脚本只改 project.json，素材文件不动。
 */
import fs from 'node:fs'
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { migrateProjectData } from '../server/index.mjs'

const args = process.argv.slice(2)
const dataArg = args.includes('--data') ? args[args.indexOf('--data') + 1] : 'data'
const dataDir = path.resolve(dataArg)
const projectsDir = path.join(dataDir, 'projects')

if (!fs.existsSync(projectsDir)) {
  console.error(`找不到项目目录：${projectsDir}`)
  process.exit(1)
}

let migrated = 0
let already = 0
for (const name of await fsp.readdir(projectsDir)) {
  const file = path.join(projectsDir, name, 'project.json')
  let raw
  try { raw = await fsp.readFile(file, 'utf8') } catch (error) {
    if (error.code === 'ENOENT') continue
    throw error
  }
  const project = JSON.parse(raw)
  if (Array.isArray(project.drawings) && project.schemaVersion === 2) {
    already += 1
    continue
  }
  const next = migrateProjectData(project)
  if (!Array.isArray(next.drawings) || (!next.drawings.length && Array.isArray(project.items) && project.items.length > 0)) {
    throw new Error(`${name} 迁移后没有有效图纸，却有 ${project.items.length} 条批注。已中止。`)
  }
  const tmp = path.join(path.dirname(file), `.project.migrate-${crypto.randomUUID()}.tmp`)
  await fsp.writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  await fsp.rename(tmp, file)
  const firstId = next.drawings?.[0]?.id
  console.log(`migrated ${name}: drawings=${next.drawings?.length || 0}, items=${next.items?.length || 0}, first=${firstId || '-'}`)
  migrated += 1
}
console.log(`done: migrated=${migrated}, already_v2=${already}, data=${dataDir}`)
