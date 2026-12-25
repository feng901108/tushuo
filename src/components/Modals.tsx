import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import {
  AlertCircle,
  Check,
  Copy,
  ExternalLink,
  FileDown,
  Image as ImageIcon,
  ImageDown,
  Link2,
  LoaderCircle,
  MapPin,
  MousePointer2,
  Move,
  Printer,
  ScanLine,
  Share2,
  ShieldCheck,
  StickyNote,
  Trash2,
  Video,
  X,
  ZoomIn
} from 'lucide-react'
import {
  createShareLink,
  deleteShareLink,
  errorToMessage,
  listShareLinks,
  logoutAccount,
  sharePublicUrl,
  sourceCodeUrl,
  withBase
} from '../api'
import type { ShareLink } from '../api'
import { useAuth } from '../auth'
import type { Project } from '../types'
import type { PrintSession } from '../print'

interface ModalProps {
  title: string
  eyebrow?: string
  onClose: () => void
  children: ReactNode
  className?: string
}

function Modal({ title, eyebrow, onClose, children, className = '' }: ModalProps) {
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    ref.current?.focus()
  }, [])
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        ref={ref}
        className={`modal-card ${className}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
      >
        <header className="modal-head">
          <div>
            {eyebrow ? <span className="eyebrow">{eyebrow}</span> : null}
            <h2>{title}</h2>
          </div>
          <button type="button" className="icon-btn modal-close" aria-label="关闭" onClick={onClose}>
            <X size={18} />
          </button>
        </header>
        {children}
      </section>
    </div>
  )
}

interface ShareModalProps {
  project: Project
  accessKey: string
  onClose: () => void
  onToast: (message: string) => void
}

const SHARE_EXPIRY_OPTIONS = [
  { value: '1d', label: '1 天后过期', days: 1 },
  { value: '7d', label: '7 天后过期', days: 7 },
  { value: '30d', label: '30 天后过期', days: 30 },
  { value: 'custom', label: '自定义时间…', days: 0 },
  { value: 'never', label: '永久有效', days: 0 }
]

function localDateTimeValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function shareExpiryLabel(expiresAt: string | null): string {
  if (!expiresAt) return '永久有效'
  const time = new Date(expiresAt).getTime()
  if (!Number.isFinite(time)) return '到期时间未知'
  return `至 ${new Date(time).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`
}

export function ShareModal({ project, accessKey, onClose, onToast }: ShareModalProps) {
  const [shares, setShares] = useState<ShareLink[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [label, setLabel] = useState('')
  const [password, setPassword] = useState('')
  const [expiryChoice, setExpiryChoice] = useState('7d')
  const [customExpiry, setCustomExpiry] = useState(() => localDateTimeValue(new Date(Date.now() + 7 * 86400 * 1000)))
  const [lastCreatedId, setLastCreatedId] = useState('')

  useEffect(() => {
    let active = true
    listShareLinks(project.id, accessKey)
      .then((response) => { if (active) setShares(response.shares) })
      .catch((caught) => { if (active) setError(errorToMessage(caught, '分享链接列表加载失败')) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [project.id, accessKey])

  const copyLink = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link)
      onToast('分享链接已复制')
    } catch {
      window.prompt('请手动复制分享链接：', link)
    }
  }

  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    setError('')
    let expiresAt: string | null = null
    if (expiryChoice === 'custom') {
      const time = Date.parse(customExpiry)
      if (!Number.isFinite(time)) { setError('请选择正确的过期时间'); return }
      expiresAt = new Date(time).toISOString()
    } else {
      const option = SHARE_EXPIRY_OPTIONS.find((entry) => entry.value === expiryChoice)
      if (option && option.days > 0) expiresAt = new Date(Date.now() + option.days * 86400 * 1000).toISOString()
    }
    setBusy(true)
    try {
      const response = await createShareLink(project.id, accessKey, {
        label: label.trim() || '分享链接',
        ...(password.trim() ? { password: password.trim() } : {}),
        expiresAt
      })
      setShares((current) => [response.share, ...current])
      setLastCreatedId(response.share.id)
      setLabel('')
      setPassword('')
      onToast('分享链接已创建')
    } catch (caught) {
      setError(errorToMessage(caught, '分享链接创建失败，请重试'))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (share: ShareLink) => {
    if (!window.confirm(`删除分享链接「${share.label}」后，这个链接会立即失效。确定删除吗？`)) return
    setBusy(true)
    setError('')
    try {
      await deleteShareLink(project.id, share.id, accessKey)
      setShares((current) => current.filter((entry) => entry.id !== share.id))
      onToast('分享链接已删除')
    } catch (caught) {
      setError(errorToMessage(caught, '分享链接删除失败，请重试'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="分享项目" eyebrow="公开只读链接" onClose={onClose} className="share-modal">
      <p className="modal-lead">
        生成一条可发给外部人员的只读链接。对方无需登录，可以看全部图纸和批注、切换图纸并打印，<strong>不能修改任何内容</strong>。
      </p>

      <form className="share-create-form" data-testid="share-create-form" onSubmit={create}>
        <div className="share-create-grid">
          <label>
            <span className="field-label">链接名称（选填）</span>
            <input className="text-input" value={label} onChange={(event) => setLabel(event.target.value)} maxLength={60} placeholder="例如：给景观设计" data-testid="share-label" />
          </label>
          <label>
            <span className="field-label">查看密码（选填）</span>
            <input className="text-input" type="password" value={password} onChange={(event) => setPassword(event.target.value)} maxLength={100} placeholder="留空就是无密码链接" autoComplete="new-password" data-testid="share-create-password" />
          </label>
        </div>
        <div className="share-create-row">
          <label>
            <span className="field-label">有效期</span>
            <select className="text-input" value={expiryChoice} onChange={(event) => setExpiryChoice(event.target.value)} data-testid="share-expiry">
              {SHARE_EXPIRY_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          {expiryChoice === 'custom' ? (
            <label>
              <span className="field-label">到期时间</span>
              <input className="text-input" type="datetime-local" value={customExpiry} onChange={(event) => setCustomExpiry(event.target.value)} data-testid="share-expiry-custom" />
            </label>
          ) : null}
          <button type="submit" className="btn primary share-create-submit" disabled={busy} data-testid="share-create-submit">
            {busy ? <LoaderCircle size={15} className="spin" /> : <Link2 size={15} />}
            {busy ? '正在创建…' : '创建分享链接'}
          </button>
        </div>
        <p className="share-create-hint">无密码 + 永久有效的链接，任何拿到地址的人都能打开。请按需设置密码和有效期。</p>
      </form>

      {error ? <p className="share-manager-error" role="alert"><AlertCircle size={15} /> {error}</p> : null}

      <div className="share-manager-head">
        <span>已有分享链接</span>
        <span>{loading ? '读取中…' : `${shares.length} 条`}</span>
      </div>
      {loading ? (
        <div className="share-manager-loading"><LoaderCircle size={16} className="spin" /> 正在读取分享链接…</div>
      ) : shares.length === 0 ? (
        <div className="share-manager-empty">还没有分享链接。设置密码和有效期后点「创建分享链接」。</div>
      ) : (
        <div className="share-manager-list">
          {shares.map((share) => {
            const link = sharePublicUrl(share.token)
            return (
              <div className={`share-row${lastCreatedId === share.id ? ' is-new' : ''}${share.expired ? ' is-expired' : ''}`} key={share.id} data-testid="share-row">
                <div className="share-row-head">
                  <strong>{share.label}</strong>
                  <div className="share-row-badges">
                    <span className={`share-badge${share.hasPassword ? ' is-password' : ''}`}>{share.hasPassword ? '有密码' : '无密码'}</span>
                    <span className="share-badge">{shareExpiryLabel(share.expiresAt)}</span>
                    {share.expired ? <span className="share-badge is-expired">已过期</span> : null}
                  </div>
                </div>
                <div className="share-link-row">
                  <div className="share-link-input">
                    <Link2 size={15} aria-hidden />
                    <input readOnly value={link} onFocus={(event) => event.currentTarget.select()} aria-label={`${share.label} 的分享链接`} />
                  </div>
                  <button type="button" className="btn primary copy-btn" onClick={() => void copyLink(link)} data-testid="share-copy">
                    <Copy size={15} /> 复制链接
                  </button>
                  <button type="button" className="icon-btn share-delete" aria-label={`删除分享链接 ${share.label}`} title="删除分享链接" onClick={() => void remove(share)} disabled={busy} data-testid="share-delete">
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      <div className="modal-note">
        <ShieldCheck size={16} />
        <span>这些链接是公开只读的；旧版 /s/p_…?k=… 链接已全部失效。需要让客户登录后批注，请用管理后台开客户账号。</span>
      </div>
    </Modal>
  )
}

export function HelpModal({ onClose }: { onClose: () => void }) {
  const { authEnabled, account } = useAuth()
  const [loggingOut, setLoggingOut] = useState(false)
  const sourceUrl = sourceCodeUrl()
  const logout = async () => {
    if (loggingOut) return
    setLoggingOut(true)
    try { await logoutAccount() } catch { /* navigation will show the real state */ }
    window.location.assign(withBase('/'))
  }
  return (
    <Modal title="第一次用？看这四步" eyebrow="使用说明" onClose={onClose} className="help-modal">
      <div className="help-grid">
        <div className="help-item">
          <span className="help-icon"><ZoomIn size={20} /></span>
          <div>
            <h3>像看地图一样看图</h3>
            <p><b>滚轮</b>放大缩小；按住空白处<b>拖动</b>；左下角三个按钮是放大、缩小、回到全图。图纸支持 <b>DWG、DXF、PDF、图片</b>（PNG / JPG / WEBP / GIF / AVIF）；也可以先在首页新建空白画板，进来后再添加第一张图纸。</p>
          </div>
        </div>
        <div className="help-item">
          <span className="help-icon"><Move size={20} /></span>
          <div>
            <h3>把“这里要什么”贴上去</h3>
            <p>在右侧点「图片 / 视频 / 便签 / 标记 / 圈画」，再在图纸上点一下落点。圈画可直接用鼠标圈一块区域并填色；卡片会跟着图纸移动，按住卡片顶部的小把手可以拖动位置。</p>
          </div>
        </div>
        <div className="help-item">
          <span className="help-icon"><ScanLine size={20} /></span>
          <div>
            <h3>框选一块，白底彩线打印</h3>
            <p>点右上角「框选打印」，拖出范围。纸张永远是白底：CAD 图纸保留图层颜色，PDF / 图片按原底图输出；可以只看图，也可以把批注一起印上。</p>
          </div>
        </div>
        <div className="help-item">
          <span className="help-icon"><Share2 size={20} /></span>
          <div>
            <h3>把项目发给客户</h3>
            <p>点「分享给客户」创建公开只读链接，可以设置查看密码和过期时间；对方无需登录，能看全部图纸并打印，不能改内容。需要客户登录后批注，请在管理后台开客户账号并分配项目。</p>
          </div>
        </div>
      </div>
      <div className="help-footer">
        <span><MousePointer2 size={15} /> 电脑：拖动平移 · 滚轮缩放</span>
        <span>手机 / 平板：单指拖动 · 双指缩放</span>
      </div>
      {(authEnabled || sourceUrl) ? (
        <div className="help-links">
          {authEnabled && account ? <span className="help-account">当前账号：{account.displayName}</span> : null}
          {sourceUrl ? (
            <a href={sourceUrl} target="_blank" rel="noreferrer" data-testid="help-source-link">
              源代码（AGPL-3.0） <ExternalLink size={12} />
            </a>
          ) : null}
          {authEnabled ? (
            <button type="button" className="link-btn" data-testid="logout-button" onClick={logout} disabled={loggingOut}>
              {loggingOut ? '正在退出…' : '退出登录'}
            </button>
          ) : null}
        </div>
      ) : null}
    </Modal>
  )
}

export interface PrintUiState {
  status: 'capturing' | 'ready' | 'error'
  include: boolean
  request: {
    box: { minX: number; minY: number; maxX: number; maxY: number }
    cssWidth: number
    cssHeight: number
  }
  session?: PrintSession
  preview?: string
  previewLoading?: boolean
  error?: string
}

interface PrintModalProps {
  state: PrintUiState
  itemCount: number
  projectTitle: string
  onClose: () => void
  onToggleInclude: () => void
  onRetry: () => void
  onPrint: () => void
  onDownloadPdf: () => void
  onDownloadPng: () => void
}

export function PrintModal({
  state,
  itemCount,
  projectTitle,
  onClose,
  onToggleInclude,
  onRetry,
  onPrint,
  onDownloadPdf,
  onDownloadPng
}: PrintModalProps) {
  const ready = state.status === 'ready' && !!state.preview
  return (
    <Modal title="打印预览" eyebrow="框选区域 · 白底彩线" onClose={onClose} className="print-modal">
      <div className="print-layout">
        <div className="print-preview-pane">
          {state.status === 'capturing' ? (
            <div className="print-loading">
              <span className="spinner large" />
              <strong>正在画出高清白底图…</strong>
              <p>只取你框出的这一块，线还是图纸原来的颜色。</p>
            </div>
          ) : state.status === 'error' ? (
            <div className="print-loading error">
              <strong>打印预览没有生成</strong>
              <p>{state.error || '请再试一次。'}</p>
              <button type="button" className="btn secondary" onClick={onRetry}>重新生成</button>
            </div>
          ) : (
            <div className={`print-paper${state.previewLoading ? ' is-updating' : ''}`}>
              {state.preview ? (
                <img src={state.preview} alt={`${projectTitle} 的打印预览`} data-testid="print-preview-img" />
              ) : null}
              {state.previewLoading ? (
                <span className="preview-updating"><span className="spinner" /> 更新批注中…</span>
              ) : null}
            </div>
          )}
        </div>

        <aside className="print-controls">
          <div className="print-rule-card">
            <span className="print-check"><Check size={15} /></span>
            <div>
              <strong>白底 · 保留图层颜色</strong>
              <p>屏幕上的深色底不会印出来；墙体、家具、标注的图层颜色都会保留。</p>
            </div>
          </div>

          {itemCount > 0 ? (
            <label className="switch-row" data-testid="print-include-label">
              <span>
                <strong>包含批注</strong>
                <small>把落在框选范围里的图片、视频和说明一起印上（共 {itemCount} 条）</small>
              </span>
              <input
                type="checkbox"
                checked={state.include}
                onChange={onToggleInclude}
                disabled={!ready}
                data-testid="print-include-annotations"
              />
              <span className="switch-ui" aria-hidden="true" />
            </label>
          ) : (
            <p className="print-no-annotations">这张图还没有批注，只打印图纸本身。</p>
          )}

          <div className="print-actions">
            <button type="button" className="btn primary wide" disabled={!ready} onClick={onPrint}>
              <Printer size={17} /> 打印…
            </button>
            <div className="print-actions-row">
              <button type="button" className="btn secondary" disabled={!ready} onClick={onDownloadPdf}>
                <FileDown size={16} /> 下载 PDF
              </button>
              <button type="button" className="btn ghost" disabled={!ready} onClick={onDownloadPng}>
                <ImageDown size={16} /> 保存 PNG
              </button>
            </div>
          </div>

          <p className="print-tip">
            小提示：在浏览器打印窗口的「更多设置」里取消页眉页脚，出来的就是一张干净的图。
          </p>
        </aside>
      </div>
    </Modal>
  )
}
