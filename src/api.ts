import type {
  Asset, AuthAccount, BoardItem, BoardPoint, Project, ProjectPatch, ProjectSummary, Role, ViewBox
} from './types'

export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

const APP_BASE = (import.meta.env.BASE_URL || '/').replace(/\/$/, '')
const API_BASE = `${APP_BASE}/api`

/** Resolve an app-internal absolute path against the deployment base ('' or '/tushuo'). */
export function withBase(path: string): string {
  if (!path.startsWith('/')) return path
  return `${APP_BASE}${path}`
}

export function errorToMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message
  return fallback
}

async function parseResponse<T>(res: Response): Promise<T> {
  let payload: unknown = null
  try {
    payload = await res.json()
  } catch {
    // non-JSON error page
  }
  if (!res.ok) {
    if (res.status === 401 && res.headers.get('x-tushuo-auth') === 'required' && typeof window !== 'undefined') {
      window.dispatchEvent(new Event('tushuo:auth-required'))
    }
    const message =
      typeof payload === 'object' && payload && 'message' in payload
        ? String((payload as { message: unknown }).message)
        : `请求失败（${res.status}）`
    throw new ApiError(message, res.status)
  }
  return payload as T
}

async function jsonRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, init)
  } catch {
    throw new ApiError('连不上服务，请确认服务端已启动或网络正常', 0)
  }
  return parseResponse<T>(res)
}

function authQuery(key: string): string {
  return `k=${encodeURIComponent(key)}`
}

export function createProject(title: string, description = ''): Promise<{ project: Project; editToken: string }> {
  return jsonRequest(`${API_BASE}/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, description })
  })
}

export function getProject(id: string, key: string): Promise<{ project: Project }> {
  return jsonRequest(`${API_BASE}/projects/${encodeURIComponent(id)}?${authQuery(key)}`)
}

export function updateProject(id: string, key: string, patch: ProjectPatch): Promise<{ project: Project }> {
  return jsonRequest(`${API_BASE}/projects/${encodeURIComponent(id)}?${authQuery(key)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch)
  })
}

function uploadWithProgress<T>(url: string, file: File, onProgress?: (percent: number) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', url)
    xhr.responseType = 'json'
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(Math.round((event.loaded / event.total) * 100))
    }
    xhr.onerror = () => reject(new ApiError('上传失败，请检查网络后重试', 0))
    xhr.onload = () => {
      const payload = xhr.response
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(payload as T)
      } else {
        const message =
          payload && typeof payload === 'object' && 'message' in payload
            ? String((payload as { message: unknown }).message)
            : `上传失败（${xhr.status}）`
        reject(new ApiError(message, xhr.status))
      }
    }
    const form = new FormData()
    form.append('file', file, file.name)
    xhr.send(form)
  })
}

export function uploadAsset(
  id: string,
  key: string,
  file: File,
  kind: 'image' | 'video',
  onProgress?: (percent: number) => void
): Promise<{ asset: Asset }> {
  return uploadWithProgress<{ asset: Asset }>(
    `${API_BASE}/projects/${encodeURIComponent(id)}/assets?${authQuery(key)}&kind=${kind}`,
    file,
    onProgress
  )
}

export function uploadDrawing(
  id: string,
  key: string,
  file: File,
  onProgress?: (percent: number) => void
): Promise<{ project: Project }> {
  return uploadWithProgress<{ project: Project }>(
    `${API_BASE}/projects/${encodeURIComponent(id)}/drawing?${authQuery(key)}`,
    file,
    onProgress
  )
}

export function assetUrl(projectId: string, key: string, assetId: string): string {
  return `${API_BASE}/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(assetId)}?${authQuery(key)}`
}

export function shareUrl(project: Project): string {
  const token = project.shareToken ?? ''
  return `${window.location.origin}${APP_BASE}/s/${encodeURIComponent(project.id)}?k=${encodeURIComponent(token)}`
}

/* ------------------------------------------------------------------ */
/* Local project library                                               */
/* ------------------------------------------------------------------ */

export interface LocalProjectRecord {
  id: string
  editToken: string
  title: string
  createdAt: string
  lastOpenedAt: string
}

const LIBRARY_KEY = 'tushuo.projects.v1'
const LAST_KEY = 'tushuo.lastProject.v1'

function readLibrary(): LocalProjectRecord[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(LIBRARY_KEY) ?? '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (entry): entry is LocalProjectRecord =>
        !!entry && typeof entry.id === 'string' && typeof entry.editToken === 'string'
    )
  } catch {
    return []
  }
}

export function listLocalProjects(): LocalProjectRecord[] {
  return readLibrary().sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt))
}

export function getLocalProject(id: string): LocalProjectRecord | undefined {
  return readLibrary().find((entry) => entry.id === id)
}

export function rememberLocalProject(record: Omit<LocalProjectRecord, 'lastOpenedAt'>): void {
  const current = readLibrary().filter((entry) => entry.id !== record.id)
  const entry: LocalProjectRecord = { ...record, lastOpenedAt: new Date().toISOString() }
  current.unshift(entry)
  try {
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(current.slice(0, 30)))
    localStorage.setItem(LAST_KEY, record.id)
  } catch {
    // Storage can be disabled in private windows. The project still works in this tab.
  }
}

export function touchLocalProject(id: string): void {
  const current = readLibrary()
  const index = current.findIndex((entry) => entry.id === id)
  if (index < 0) return
  current[index] = { ...current[index], lastOpenedAt: new Date().toISOString() }
  try {
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(current))
    localStorage.setItem(LAST_KEY, id)
  } catch {
    // ignore
  }
}

export function forgetLocalProject(id: string): void {
  try {
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(readLibrary().filter((entry) => entry.id !== id)))
    if (localStorage.getItem(LAST_KEY) === id) localStorage.removeItem(LAST_KEY)
  } catch {
    // ignore
  }
}

/* ------------------------------------------------------------------ */
/* Small shared helpers                                                */
/* ------------------------------------------------------------------ */

export function newId(prefix: string): string {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : Math.random().toString(36).slice(2, 18)
  return `${prefix}_${random}`
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB'
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`
}

export function deriveProjectTitle(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, '').trim()
  return base ? `${base.slice(0, 48)} · 设计沟通` : '未命名图纸项目'
}

export function getPathRole(pathname: string): { kind: 'home' | 'owner' | 'share' | 'admin' | 'invalid'; id?: string; key?: string } {
  let path = pathname
  if (APP_BASE && (path === APP_BASE || path.startsWith(`${APP_BASE}/`))) {
    path = path.slice(APP_BASE.length) || '/'
  }
  if (!path.startsWith('/')) path = `/${path}`
  if (path === '/' || path === '') return { kind: 'home' }
  if (path === '/admin' || path === '/admin/') return { kind: 'admin' }
  const share = path.match(/^\/s\/([^/]+)\/?$/)
  if (share) {
    const key = new URLSearchParams(window.location.search).get('k') ?? ''
    return { kind: key ? 'share' : 'invalid', id: decodeURIComponent(share[1]), key }
  }
  const owner = path.match(/^\/p\/([^/]+)\/?$/)
  if (owner) {
    const key = new URLSearchParams(window.location.search).get('k') ?? undefined
    return { kind: 'owner', id: decodeURIComponent(owner[1]), ...(key ? { key } : {}) }
  }
  return { kind: 'invalid' }
}

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

export type SaveState = 'saved' | 'saving' | 'error' | 'readonly'

export interface AddItemOptions {
  type: 'image' | 'video' | 'note' | 'pin' | 'region'
  x: number
  y: number
  assetId?: string
  poster?: string
  title?: string
  body?: string
  color?: BoardItem['color']
  points?: BoardPoint[]
  opacity?: number
}

export function createBoardItem(options: AddItemOptions, width: number): BoardItem {
  return {
    id: newId('it'),
    type: options.type,
    x: options.x,
    y: options.y,
    title: options.title ?? '',
    body: options.body ?? '',
    ...(options.assetId ? { assetId: options.assetId } : {}),
    ...(options.poster ? { poster: options.poster } : {}),
    ...(options.points ? { points: options.points } : {}),
    ...(options.opacity !== undefined ? { opacity: options.opacity } : {}),
    width,
    color: options.color ?? (options.type === 'pin' ? 'clay' : options.type === 'note' ? 'ochre' : 'clay'),
    createdAt: new Date().toISOString()
  }
}

export type { BoardItem, ViewBox, Role, AuthAccount, ProjectSummary }


/* --------------------------- 账号、飞书登录与权限 --------------------------- */

export interface AuthStatus {
  authEnabled: boolean
  authenticated: boolean
  account: AuthAccount | null
  feishuEnabled: boolean
}

export function getAuthStatus(): Promise<AuthStatus> {
  return jsonRequest(`${API_BASE}/auth/status`)
}

export function loginWithPassword(username: string, password: string): Promise<{ ok: boolean; authEnabled?: boolean; account?: AuthAccount | null }> {
  return jsonRequest(`${API_BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  })
}

export function logoutAccount(): Promise<{ ok: boolean }> {
  return jsonRequest(`${API_BASE}/auth/logout`, { method: 'POST' })
}

export function feishuLoginUrl(next: string): string {
  return `${API_BASE}/auth/feishu/login?next=${encodeURIComponent(next)}`
}

export interface AdminProjectSummary extends ProjectSummary {
  assignedClientIds: string[]
}

export interface AdminOverview {
  clients: AuthAccount[]
  team: AuthAccount[]
  projects: AdminProjectSummary[]
}

export interface ClientAccountInput {
  username: string
  displayName: string
  organization?: string
  password?: string
  projectIds?: string[]
}

export interface ClientAccountPatch {
  displayName?: string
  organization?: string
  projectIds?: string[]
  status?: 'active' | 'disabled'
}

export function listProjects(): Promise<{ projects: ProjectSummary[] }> {
  return jsonRequest(`${API_BASE}/projects`)
}

export function getAdminOverview(): Promise<AdminOverview> {
  return jsonRequest(`${API_BASE}/admin/overview`)
}

export function createClientAccount(input: ClientAccountInput): Promise<{ account: AuthAccount; initialPassword: string }> {
  return jsonRequest(`${API_BASE}/admin/clients`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input)
  })
}

export function updateClientAccount(id: string, patch: ClientAccountPatch): Promise<{ account: AuthAccount }> {
  return jsonRequest(`${API_BASE}/admin/clients/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch)
  })
}

export function resetClientPassword(id: string, password?: string): Promise<{ account: AuthAccount; password: string }> {
  return jsonRequest(`${API_BASE}/admin/clients/${encodeURIComponent(id)}/reset-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(password ? { password } : {})
  })
}

export function deleteClientAccount(id: string): Promise<{ ok: boolean }> {
  return jsonRequest(`${API_BASE}/admin/clients/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function updateTeamAccount(id: string, patch: { role?: 'admin' | 'member'; status?: 'active' | 'disabled' }): Promise<{ account: AuthAccount }> {
  return jsonRequest(`${API_BASE}/admin/team/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch)
  })
}

/** Public source repository URL, configured at build time (AGPL-3.0). */
export function sourceCodeUrl(): string {
  return String(import.meta.env.VITE_SOURCE_URL || '').trim()
}
