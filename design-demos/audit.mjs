import { chromium } from 'playwright-core'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import fs from 'node:fs/promises'

const here = path.dirname(fileURLToPath(import.meta.url))
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox'] })
const report = []
for (const i of [1, 2, 3]) {
  const file = path.join(here, `dir-${i}.html`)
  for (const view of ['projects', 'workspace', 'login']) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: 'zh-CN' })
    const page = await context.newPage()
    const errors = []
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`) })
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
    await page.goto(`${pathToFileURL(file).href}#${view}`, { waitUntil: 'load' })
    await page.evaluate(() => document.fonts?.ready).catch(() => {})
    await page.waitForTimeout(700)
    await page.screenshot({ path: path.join(here, 'shots', `dir-${i}-${view}.png`) })
    const m = await page.evaluate(() => ({
      view: location.hash, sw: document.documentElement.scrollWidth, iw: innerWidth,
      sh: document.documentElement.scrollHeight, ih: innerHeight,
      title: document.querySelector('h1')?.innerText?.replace(/\s+/g, ' ').slice(0, 80) || ''
    }))
    report.push({ dir: i, view, ...m, errors })
    await context.close()
  }
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, locale: 'zh-CN', isMobile: true })
  const page = await context.newPage()
  const errors = []
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`) })
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  await page.goto(`${pathToFileURL(file).href}#workspace`, { waitUntil: 'load' })
  await page.evaluate(() => document.fonts?.ready).catch(() => {})
  await page.waitForTimeout(700)
  await page.screenshot({ path: path.join(here, 'shots', `dir-${i}-mobile.png`) })
  const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth }))
  report.push({ dir: i, view: 'mobile-workspace', ...m, errors })
  await context.close()
}
await browser.close()
await fs.writeFile(path.join(here, 'audit.json'), JSON.stringify(report, null, 2) + '\n')
for (const row of report) console.log(JSON.stringify(row))
if (report.some((r) => r.sw > r.iw || r.errors.length)) process.exitCode = 1
