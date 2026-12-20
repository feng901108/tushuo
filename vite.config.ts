import { existsSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import { resolve } from 'node:path'
import { defineConfig, type PluginOption } from 'vite'
import react from '@vitejs/plugin-react'
import { viteStaticCopy } from 'vite-plugin-static-copy'

const root = fileURLToPath(new URL('.', import.meta.url))
const libredwgDist = resolve(root, 'node_modules/@mlightcad/libredwg-converter/dist')

function manualChunks(id: string): string | undefined {
  const path = id.replace(/\\/g, '/')
  if (path.includes('/node_modules/three/') || path.includes('/node_modules/.pnpm/three@')) return 'three'
  if (
    path.includes('/@mlightcad/three-renderer/') ||
    path.includes('/@mlightcad/mtext-renderer/') ||
    path.includes('/@mlightcad/mtext-parser/') ||
    path.includes('/@mlightcad/shx-parser/')
  ) return 'cad-render'
  if (
    path.includes('/@mlightcad/data-model/') ||
    path.includes('/@mlightcad/geometry-engine/') ||
    path.includes('/@mlightcad/graphic-interface/') ||
    path.includes('/@mlightcad/common/')
  ) return 'cad-data'
  if (path.includes('/@mlightcad/cad-simple-viewer/')) return 'cad-viewer'
  if (path.includes('/node_modules/react') || path.includes('/node_modules/scheduler')) return 'react'
  return undefined
}

const copyTargets: any[] = [
  {
    src: './node_modules/@mlightcad/cad-simple-viewer/dist/mtext-renderer-worker.js',
    dest: 'assets',
    rename: { stripBase: true }
  },
  {
    src: `${libredwgDist}/libredwg-parser-worker.js`,
    dest: 'assets',
    rename: { stripBase: true }
  }
]
if (existsSync(`${libredwgDist}/libredwg-web.wasm`)) {
  copyTargets.push({ src: `${libredwgDist}/libredwg-web.wasm`, dest: 'assets', rename: { stripBase: true } })
}

const requestedBase = process.env.VITE_BASE_PATH || '/'
const basePath = requestedBase.endsWith('/') ? requestedBase : `${requestedBase}/`

export default defineConfig({
  base: basePath,
  plugins: [
    react(),
    viteStaticCopy({ targets: copyTargets })
  ] as PluginOption[],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8790',
        changeOrigin: false
      }
    }
  },
  preview: { host: '127.0.0.1', port: 4174 },
  build: {
    target: 'es2022',
    modulePreload: false,
    chunkSizeWarningLimit: 5000,
    rollupOptions: {
      output: { manualChunks }
    }
  }
})
