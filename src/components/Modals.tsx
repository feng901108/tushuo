import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Check,
  Copy,
  ExternalLink,
  FileDown,
  Image as ImageIcon,
  ImageDown,
  Link2,
  MapPin,
  MousePointer2,
  Move,
  Printer,
  ScanLine,
  Share2,
  ShieldCheck,
  StickyNote,
  Video,
  X,
  ZoomIn
} from 'lucide-react'
import { logoutAccount, shareUrl, sourceCodeUrl, withBase } from '../api'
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
  onClose: () => void
  onToast: (message: string) => void
}

export function ShareModal({ project, onClose, onToast }: ShareModalProps) {
  const { authEnabled } = useAuth()
  const link = shareUrl(project)
  const [copied, setCopied] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(link)
    } catch {
      const input = inputRef.current
      if (input) {
        input.focus()
        input.select()
        try {
          document.execCommand('copy')
        } catch {
          // If the clipboard is blocked the field stays selected for manual copy.
        }
      }
    }
    setCopied(true)
    onToast(authEnabled ? '项目链接已复制' : '分享链接已复制')
    window.setTimeout(() => setCopied(false), 2200)
  }

  return (
    <Modal title={authEnabled ? '把项目发给客户' : '把这张图发给设计方'} eyebrow={authEnabled ? '项目链接' : '只读分享'} onClose={onClose} className="share-modal">
      <div className="share-art" aria-hidden="true">
        <div className="share-art-paper">
          <span className="share-art-pin">1</span>
          <span className="share-art-line" />
          <span className="share-art-line short" />
          <div className="share-art-note">这里换成<br />暖木色门头</div>
        </div>
        <div className="share-art-link"><Share2 size={19} /></div>
      </div>

      <p className="modal-lead">
        {authEnabled
          ? <>已开通账号的客户登录后，会按管理员分配的权限打开这张图纸；客户可以查看并批注，团队成员可以直接编辑。</>
          : <>对方打开链接就能看到图纸和你的图片、视频、便签，可以缩放和框选打印，<strong>不能改动你的批注</strong>。</>}
      </p>

      <label className="field-label" htmlFor="share-link">{authEnabled ? '项目链接' : '只读链接'}</label>
      <div className="share-link-row">
        <div className="share-link-input">
          <Link2 size={16} aria-hidden />
          <input
            id="share-link"
            ref={inputRef}
            readOnly
            value={link}
            onFocus={(event) => event.currentTarget.select()}
            aria-label={authEnabled ? '项目链接' : '只读分享链接'}
          />
        </div>
        <button type="button" className={`btn primary copy-btn${copied ? ' is-copied' : ''}`} onClick={() => void copyLink()}>
          {copied ? <Check size={16} /> : <Copy size={16} />}
          {copied ? '已复制' : '复制链接'}
        </button>
      </div>

      <div className="share-options">
        <a className="btn secondary" href={link} target="_blank" rel="noreferrer">
          <ExternalLink size={16} /> {authEnabled ? '打开项目页' : '预览只读页'}
        </a>
        <button type="button" className="btn ghost" onClick={onClose}>完成</button>
      </div>

      <div className="modal-note">
        <ShieldCheck size={16} />
        <span>
          {authEnabled
            ? '访问仍以登录账号和项目分配为准。给还没有账号的客户，请先在「管理后台 → 客户账号」里开通并分配本项目。'
            : '链接相当于查看钥匙，拿到链接的人都能打开；不要把链接发到公开群。'}
          {window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
            ? ' 当前是本地地址，部署到公网后这里会自动变成公网链接。'
            : ''}
        </span>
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
            <p><b>滚轮</b>放大缩小；按住空白处<b>拖动</b>；左下角三个按钮是放大、缩小、回到全图。</p>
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
            <p>点右上角「框选打印」，拖出范围。纸张永远是白底，保留 CAD 图层的颜色，可以只看图，也可以把批注一起印上。</p>
          </div>
        </div>
        <div className="help-item">
          <span className="help-icon"><Share2 size={20} /></span>
          <div>
            <h3>{authEnabled ? '把项目链接发给客户' : '发一条链接给设计方'}</h3>
            <p>
              {authEnabled
                ? '点「分享给设计方」复制项目链接。客户要先在管理后台开账号并分配项目，登录后按权限查看和批注。'
                : '点「分享给设计方」复制只读链接。对方不用装 CAD，不用注册；能缩放、看批注、框选打印，但不能改内容。'}
            </p>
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
