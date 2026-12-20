import { useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowRight,
  ArrowUpRight,
  Check,
  Clock3,
  FileText,
  Image as ImageIcon,
  Layers3,
  Link2,
  Plus,
  Printer,
  ScanLine,
  StickyNote,
  Trash2,
  UploadCloud,
  Video
} from 'lucide-react'
import { Wordmark } from './Logo'
import { formatBytes, listLocalProjects, forgetLocalProject, withBase } from '../api'
import type { LocalProjectRecord } from '../api'

export interface UploadUiState {
  fileName: string
  percent: number
  phase: 'creating' | 'uploading'
}

interface HomePageProps {
  upload: UploadUiState | null
  error: string | null
  onStart: (file: File) => void
  onOpenRecord: (record: LocalProjectRecord) => void
}

function relativeTime(iso: string): string {
  const time = new Date(iso).getTime()
  if (!Number.isFinite(time)) return '刚刚'
  const diff = Math.max(0, Date.now() - time)
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return '刚刚'
  if (mins < 60) return `${mins} 分钟前`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days} 天前`
  return new Date(time).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })
}

export default function HomePage({ upload, error, onStart, onOpenRecord }: HomePageProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)
  const [records, setRecords] = useState<LocalProjectRecord[]>(() => listLocalProjects())
  const busy = upload !== null

  const visibleError = localError || error
  const demoPath = String(import.meta.env.VITE_DEMO_SHARE_PATH || '').trim()

  const chooseFile = (file?: File | null) => {
    if (!file) return
    const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
    if (ext !== 'dwg' && ext !== 'dxf') {
      setLocalError('这里只接收 CAD 图纸：请选择 .dwg 或 .dxf 文件。')
      return
    }
    if (file.size > 300 * 1024 * 1024) {
      setLocalError('文件超过 300 MB 了，请先压缩或在 CAD 里另存一份更小的图纸。')
      return
    }
    setLocalError(null)
    onStart(file)
  }

  const forget = (id: string) => {
    forgetLocalProject(id)
    setRecords(listLocalProjects())
  }

  return (
    <div className="home-shell">
      <div className="home-grain" aria-hidden="true" />

      <header className="home-header">
        <a className="home-brand" href={withBase('/')} aria-label="图说首页"><Wordmark /></a>
        <nav className="home-nav" aria-label="页头导航">
          <a href="#how">怎么用</a>
          <a href="#recent">我的项目{records.length > 0 ? <span className="nav-count">{records.length}</span> : null}</a>
          <a href="https://github.com/mlightcad/mlightcad" target="_blank" rel="noreferrer">
            开源引擎 <ArrowUpRight size={14} />
          </a>
        </nav>
      </header>

      <main className="hero">
        <section className="hero-copy">
          <div className="hero-kicker"><span />图纸沟通白板 · 给不会 CAD 的你</div>
          <h1>
            把图纸讲明白，
            <br />
            让设计方<span className="highlight">一眼看懂。<svg viewBox="0 0 196 18" preserveAspectRatio="none" aria-hidden="true"><path d="M3 11C39 3 80 2 120 6c24 2 45 6 72 6" /></svg></span>
          </h1>
          <p className="hero-lead">
            不用装 CAD，也不用学命令。上传图纸，像看地图一样放大缩小；把参考图片、视频和便签直接贴在位置上，告诉对方<strong>“这块我们要什么”</strong>。再框出一块区域，打印成白底彩线的确认图。
          </p>

          <div className="hero-points" aria-label="能做什么">
            <span><Check size={14} /> 图纸自由缩放</span>
            <span><Check size={14} /> 贴图 · 贴视频 · 写便签</span>
            <span><Check size={14} /> 框选白底彩线打印</span>
            <span><Check size={14} /> 只读链接在线确认</span>
          </div>

          <div className="hero-actions">
            <button type="button" className="btn primary big" onClick={() => inputRef.current?.click()} disabled={busy}>
              <UploadCloud size={18} /> 上传一张 CAD 图纸
            </button>
            <a className="text-link" href="#how">先看看怎么用 <ArrowRight size={15} /></a>
          </div>

          <div className="hero-footnote">
            <Layers3 size={15} />
            <span>底层用开源 <a href="https://github.com/mlightcad/mlightcad" target="_blank" rel="noreferrer">MLightCAD</a> 看 DWG / DXF；你只需要会拖图片。</span>
          </div>
        </section>

        <section className="upload-panel" aria-label="上传图纸">
          <div className="upload-window-bar">
            <span><i className="window-dot clay" /><i className="window-dot ochre" /><i className="window-dot sage" /></span>
            <span>新项目 · 图纸沟通</span>
            <span className="window-tag">TUSHUO</span>
          </div>

          {busy ? (
            <div className="upload-progress" role="status" aria-live="polite" data-testid="upload-progress">
              <div className="progress-file">
                <span className="file-tile"><FileText size={22} /></span>
                <div>
                  <strong>{upload.fileName}</strong>
                  <span>{upload.phase === 'creating' ? '正在建立图说项目…' : '正在把图纸放上画板…'}</span>
                </div>
              </div>
              <div className="progress-track"><span style={{ width: `${Math.max(4, upload.percent)}%` }} /></div>
              <div className="progress-meta">
                <span>{upload.phase === 'uploading' ? '上传图纸' : '准备中'}</span>
                <span>{upload.phase === 'uploading' ? `${upload.percent}%` : '…'}</span>
              </div>
              <p>第一次打开会加载 DWG 解析器，稍等一下就好。</p>
            </div>
          ) : (
            <button
              type="button"
              className={`dropzone${dragOver ? ' is-over' : ''}`}
              data-testid="home-dropzone"
              onClick={() => inputRef.current?.click()}
              onDragEnter={(event) => { event.preventDefault(); setDragOver(true) }}
              onDragOver={(event) => { event.preventDefault(); setDragOver(true) }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragOver(false)
              }}
              onDrop={(event) => {
                event.preventDefault()
                setDragOver(false)
                chooseFile(event.dataTransfer.files?.[0])
              }}
            >
              <span className="dropzone-icon"><UploadCloud size={28} /></span>
              <span className="dropzone-title">{dragOver ? '松手，就放到画板上' : '把 CAD 图纸拖到这里'}</span>
              <span className="dropzone-sub">或点击选择一份 DWG / DXF 文件</span>
              <span className="dropzone-cta"><Plus size={15} /> 选择图纸</span>
              <span className="dropzone-tags">
                <i>.dwg</i><i>.dxf</i><i>最大 300 MB</i>
              </span>
            </button>
          )}

          {visibleError ? (
            <div className="home-error" role="alert">
              <AlertCircle size={16} />
              <span>{visibleError}</span>
            </div>
          ) : null}

          <div className="upload-foot">
            <span><ScanLine size={14} /> 框选白底彩线打印</span>
            <span><ImageIcon size={14} /> 图片、视频都能贴</span>
            <span><Link2 size={14} /> 一条链接发设计方</span>
          </div>
          {demoPath ? (
            <a className="example-link" href={demoPath} data-testid="demo-link">
              <span className="example-dot" /> 没带图纸？先看一个成品示例 <ArrowUpRight size={14} />
            </a>
          ) : null}
          <input
            ref={inputRef}
            className="visually-hidden"
            type="file"
            accept=".dwg,.dxf"
            data-testid="home-file-input"
            onChange={(event) => {
              chooseFile(event.target.files?.[0])
              event.target.value = ''
            }}
          />
        </section>
      </main>

      <section className="home-how" id="how">
        <div className="section-heading">
          <span className="eyebrow">HOW IT WORKS</span>
          <h2>三步，不讲 CAD 术语。</h2>
        </div>
        <div className="how-grid">
          <article className="how-card">
            <span className="how-num">01</span>
            <span className="how-icon"><UploadCloud size={22} /></span>
            <h3>把图纸放上来</h3>
            <p>DWG 或 DXF 都行。系统会直接读出图纸、图层和颜色，自动铺满屏幕。</p>
            <div className="how-viz how-viz-view"><span>＋</span><span>－</span><span>适应全图</span></div>
          </article>
          <article className="how-card">
            <span className="how-num">02</span>
            <span className="how-icon"><StickyNote size={22} /></span>
            <h3>在位置上说清楚</h3>
            <p>点“图片 / 视频 / 便签”，再在图纸上点一下。参考图和你的要求就钉在那个位置，放大缩小都不会跑。</p>
            <div className="how-viz how-viz-pins">
              <span className="viz-pin">1</span><span className="viz-pic"><ImageIcon size={15} /> 门头参考</span>
              <span className="viz-pin sage">2</span><span className="viz-note">这里换暖木色</span>
            </div>
          </article>
          <article className="how-card">
            <span className="how-num">03</span>
            <span className="how-icon"><Printer size={22} /></span>
            <h3>框一块，白底打印</h3>
            <p>拖一个框，只导出这一块。纸面是白色，线条保留图层颜色；也可以把批注一起印上。</p>
            <div className="how-viz how-viz-print"><ScanLine size={17} /><span>白底 · 彩线 · 高清 PDF</span></div>
          </article>
        </div>
      </section>

      {records.length > 0 ? (
        <section className="home-recent" id="recent">
          <div className="section-heading row">
            <div>
              <span className="eyebrow">YOUR BOARDS</span>
              <h2>继续上次的项目</h2>
            </div>
            <span className="section-note">保存在这台设备的项目记录</span>
          </div>
          <div className="recent-list">
            {records.slice(0, 6).map((record) => (
              <div className="recent-item" key={record.id}>
                <button type="button" className="recent-main" onClick={() => onOpenRecord(record)}>
                  <span className="recent-icon"><FileText size={20} /></span>
                  <span className="recent-copy">
                    <strong>{record.title || '未命名图纸项目'}</strong>
                    <small><Clock3 size={13} /> 上次打开 {relativeTime(record.lastOpenedAt)}</small>
                  </span>
                  <span className="recent-open">继续编辑 <ArrowRight size={15} /></span>
                </button>
                <button
                  type="button"
                  className="icon-btn recent-remove"
                  aria-label={`从本机记录移除 ${record.title || '项目'}`}
                  title="只移除本机入口，不删除服务器文件"
                  onClick={() => forget(record.id)}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <footer className="home-footer">
        <span>图说 · 设计沟通白板</span>
        <span>图纸引擎 <a href="https://github.com/mlightcad/mlightcad" target="_blank" rel="noreferrer">MLightCAD</a> · DWG 解析 <a href="https://github.com/LibreDWG/libredwg" target="_blank" rel="noreferrer">LibreDWG</a> · 二次开发</span>
      </footer>
    </div>
  )
}
