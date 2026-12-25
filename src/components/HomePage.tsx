import { useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowRight,
  ArrowUpRight,
  Check,
  CircleHelp,
  Clock3,
  FilePlus,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  LayoutGrid,
  Link2,
  LoaderCircle,
  LogOut,
  Plus,
  Printer,
  ScanLine,
  ShieldCheck,
  StickyNote,
  Trash2,
  UploadCloud
} from 'lucide-react'
import { Wordmark } from './Logo'
import ThemeToggle from './ThemeToggle'
import {
  deleteProject,
  errorToMessage,
  forgetLocalProject,
  listLocalProjects,
  listProjects,
  logoutAccount,
  withBase
} from '../api'
import type { LocalProjectRecord, ProjectSummary } from '../api'
import { useAuth } from '../auth'
import { DRAWING_ACCEPT, DRAWING_FORMATS_LONG, DRAWING_FORMAT_ERROR, drawingExt, drawingKindByExt } from '../drawingFiles'

export interface UploadUiState {
  fileName: string
  percent: number
  phase: 'creating' | 'uploading'
}

interface HomePageProps {
  upload: UploadUiState | null
  emptyBusy: boolean
  error: string | null
  onStart: (file: File) => void
  onCreateEmpty: () => void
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

interface ProjectGridProps {
  projects: ProjectSummary[]
  clientMode: boolean
  canDelete: boolean
  deletingId: string
  onDelete: (project: ProjectSummary) => void
}

function ProjectGrid({ projects, clientMode, canDelete, deletingId, onDelete }: ProjectGridProps) {
  return (
    <div className="project-grid" role="table" aria-label="项目列表">
      <div className="project-table-head" role="row" aria-hidden="true">
        <span />
        <span>项目</span>
        <span>图纸</span>
        <span>批注</span>
        <span>最近更新</span>
        <span />
      </div>
      {projects.map((project) => (
        <div className="project-card" key={project.id} data-testid="project-card" role="row">
          <a className="project-card-main" href={withBase(`/p/${project.id}`)}>
            <span className="project-card-icon"><FolderOpen size={19} /></span>
            <span className="project-card-copy">
              <strong>{project.title || '未命名图纸项目'}</strong>
              <small className="project-card-file">{project.drawingName || '—'}</small>
              <span className="project-card-mobile-meta">
                {project.drawingCount ?? 0} 张图纸 · {project.itemCount} 条批注 · {relativeTime(project.updatedAt)}更新
              </span>
            </span>
            <span className="project-cell project-cell-drawings"><b>{project.drawingCount ?? 0}</b> 张</span>
            <span className="project-cell project-cell-notes"><b>{project.itemCount}</b> 条</span>
            <span className="project-cell project-cell-updated">{relativeTime(project.updatedAt)}更新</span>
            <span className="project-card-go" aria-hidden="true"><ArrowRight size={15} /></span>
          </a>
          {canDelete ? (
            <button
              type="button"
              className="icon-btn project-delete"
              aria-label={`删除项目 ${project.title || '未命名图纸项目'}`}
              title="删除项目"
              onClick={() => onDelete(project)}
              disabled={deletingId === project.id}
              data-testid="project-delete"
            ><Trash2 size={16} /></button>
          ) : null}
        </div>
      ))}
    </div>
  )
}

export default function HomePage({ upload, emptyBusy, error, onStart, onCreateEmpty, onOpenRecord }: HomePageProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const { authEnabled, account } = useAuth()
  const accountMode = authEnabled && !!account
  const clientMode = account?.kind === 'client'
  const adminMode = account?.role === 'admin'
  const [dragOver, setDragOver] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)
  const [records, setRecords] = useState<LocalProjectRecord[]>(() => listLocalProjects())
  const [serverProjects, setServerProjects] = useState<ProjectSummary[]>([])
  const [serverLoading, setServerLoading] = useState(false)
  const [serverError, setServerError] = useState('')
  const [serverRound, setServerRound] = useState(0)
  const [signingOut, setSigningOut] = useState(false)
  const [deletingId, setDeletingId] = useState('')
  const busy = upload !== null || emptyBusy

  const visibleError = localError || error
  const demoPath = clientMode ? '' : String(import.meta.env.VITE_DEMO_SHARE_PATH || '').trim()

  useEffect(() => {
    if (!accountMode) {
      setServerProjects([])
      setServerError('')
      setServerLoading(false)
      return
    }
    let active = true
    setServerLoading(true)
    setServerError('')
    listProjects()
      .then((response) => {
        if (!active) return
        setServerProjects(response.projects)
      })
      .catch((caught) => {
        if (!active) return
        setServerError(errorToMessage(caught, '暂时无法加载项目，请稍后重试'))
      })
      .finally(() => {
        if (active) setServerLoading(false)
      })
    return () => { active = false }
  }, [accountMode, account?.id, serverRound])

  const chooseFile = (file?: File | null) => {
    if (!file || busy) return
    if (!drawingKindByExt(drawingExt(file.name))) {
      setLocalError(DRAWING_FORMAT_ERROR)
      return
    }
    if (file.size > 300 * 1024 * 1024) {
      setLocalError('文件超过 300 MB 了，请先压缩或另存一份更小的图纸。')
      return
    }
    setLocalError(null)
    onStart(file)
  }

  const forget = (id: string) => {
    forgetLocalProject(id)
    setRecords(listLocalProjects())
  }

  const signOut = async () => {
    if (signingOut) return
    setSigningOut(true)
    try { await logoutAccount() } catch { /* reload shows the real login state */ }
    window.location.assign(withBase('/'))
  }

  const removeProject = async (project: ProjectSummary) => {
    if (deletingId) return
    const ok = window.confirm(`删除项目「${project.title || '未命名图纸项目'}」？这个项目里的全部图纸、批注、分享链接和客户授权都会一起删除，且无法恢复。`)
    if (!ok) return
    setDeletingId(project.id)
    try {
      await deleteProject(project.id, '')
      setServerProjects((current) => current.filter((entry) => entry.id !== project.id))
    } catch (caught) {
      window.alert(errorToMessage(caught, '项目删除失败，请重试'))
    } finally {
      setDeletingId('')
    }
  }

  return (
    <div className="home-shell">
      <header className="home-header" data-testid="home-header">
        <a className="home-brand" href={withBase('/')} aria-label="图说首页"><Wordmark compact /></a>
        <span className="home-header-sep" aria-hidden="true" />
        <span className="home-crumb">工作台 <i>/</i> 项目索引</span>
        <nav className="home-nav" aria-label="页头导航">
          {!accountMode && !clientMode ? <a href="#how">怎么用</a> : null}
          {accountMode ? (
            <>
              <a href="#recent">{clientMode ? '我的项目' : '全部项目'}{serverProjects.length > 0 ? <span className="nav-count">{serverProjects.length}</span> : null}</a>
              {adminMode ? <a href={withBase('/admin')} data-testid="admin-link">管理后台</a> : null}
              <span className="home-account" data-testid="home-account" title="当前登录账号">
                <span className="home-account-dot" aria-hidden="true" />
                {account?.displayName}
              </span>
              <button type="button" className="home-logout" onClick={() => void signOut()} disabled={signingOut} data-testid="home-logout">
                <LogOut size={14} /> {signingOut ? '退出中…' : '退出'}
              </button>
            </>
          ) : (
            <>
              <a href="#recent">我的项目{records.length > 0 ? <span className="nav-count">{records.length}</span> : null}</a>
              <a href="https://github.com/mlightcad/mlightcad" target="_blank" rel="noreferrer">
                开源引擎 <ArrowUpRight size={14} />
              </a>
            </>
          )}
        </nav>
        <ThemeToggle />
      </header>

      <div className="home-layout">
        <aside className="home-rail" aria-label="主导航">
          <a className="rail-btn is-current" href={withBase('/')} aria-label="项目" data-tip="项目"><LayoutGrid size={19} /></a>
          {!accountMode && !clientMode ? <a className="rail-btn" href="#how" aria-label="怎么用" data-tip="怎么用"><CircleHelp size={19} /></a> : null}
          {adminMode ? <a className="rail-btn" href={withBase('/admin')} aria-label="管理后台" data-tip="管理后台" data-testid="admin-rail-link"><ShieldCheck size={19} /></a> : null}
          <span className="rail-spacer" />
          {accountMode ? (
            <button type="button" className="rail-btn" aria-label="退出登录" data-tip="退出登录" onClick={() => void signOut()} disabled={signingOut}><LogOut size={19} /></button>
          ) : null}
        </aside>

        <main className="home-main">
          <div className="home-index-inner">
            <section className="index-head">
              <div className="index-head-copy">
                <span className="eyebrow">{clientMode ? 'CLIENT WORKSPACE' : 'PROJECT INDEX'}</span>
                <h1>{clientMode ? '分配给我的项目' : '项目'}</h1>
                <p>
                  {clientMode
                    ? '这里只会出现分配给你的项目；打开图纸后可查看并留下你的批注。'
                    : accountMode
                      ? '进入白板，查看图纸与审阅意见。'
                      : '上传 DWG、DXF、PDF 或图片图纸，把图片、视频和便签贴在位置上，再框选一块白底彩线打印。不用装 CAD，也不用学命令；也可以先新建一块空白画板。'}
                </p>
              </div>
              <div className="index-actions">
                {!clientMode ? (
                  <>
                    <button
                      type="button"
                      className="btn outline"
                      onClick={onCreateEmpty}
                      disabled={busy}
                      data-testid="home-empty-board-button"
                      title="先建一块空白画板，进入后再添加图纸"
                    >
                      {emptyBusy ? <LoaderCircle size={16} className="spin" /> : <FilePlus size={16} />} {emptyBusy ? '正在建立…' : '新建空白画板'}
                    </button>
                    <button
                      type="button"
                      className="btn primary"
                      onClick={() => inputRef.current?.click()}
                      disabled={busy}
                      data-testid="home-upload-button"
                    >
                      <Plus size={16} /> 新建项目
                    </button>
                  </>
                ) : null}
              </div>
            </section>

            {!clientMode ? (
              <section className="home-upload" aria-label="上传图纸">
                {upload ? (
                  <div className="upload-progress" role="status" aria-live="polite" data-testid="upload-progress">
                    <div className="progress-file">
                      <span className="file-tile"><FileText size={22} /></span>
                      <div>
                        <strong>{upload.fileName}</strong>
                        <span>{upload.phase === 'creating' ? '正在检查图纸、建立项目…' : '正在把图纸放上画板…'}</span>
                      </div>
                    </div>
                    <div className="progress-track"><span style={{ width: `${Math.max(4, upload.percent)}%` }} /></div>
                    <div className="progress-meta">
                      <span>{upload.phase === 'uploading' ? '上传图纸' : '准备中'}</span>
                      <span>{upload.phase === 'uploading' ? `${upload.percent}%` : '…'}</span>
                    </div>
                    <p>正在检查图纸并上传；第一次打开大图纸会多等一会儿。</p>
                  </div>
                ) : (
                  <button
                    type="button"
                    className={`dropzone${dragOver ? ' is-over' : ''}`}
                    data-testid="home-dropzone"
                    disabled={emptyBusy}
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
                    <span className="dropzone-icon"><UploadCloud size={20} /></span>
                    <span className="dropzone-copy">
                      <strong>{dragOver ? '松手，就放到画板上' : '把图纸拖到这里，或点击选择文件'}</strong>
                      <small>DWG、DXF、PDF、图片都行；上传后直接进入白板，图纸会自动铺满视野</small>
                    </span>
                    <span className="dropzone-tags"><i>.dwg</i><i>.dxf</i><i>.pdf</i><i>图片</i><i>最大 300 MB</i></span>
                    <span className="dropzone-cta"><Plus size={15} /> 选择图纸</span>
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
                  <span><Link2 size={14} /> 客户账号协作</span>
                  <span><Check size={14} /> {DRAWING_FORMATS_LONG} 都支持</span>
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
                  accept={DRAWING_ACCEPT}
                  data-testid="home-file-input"
                  onChange={(event) => {
                    chooseFile(event.target.files?.[0])
                    event.target.value = ''
                  }}
                />
              </section>
            ) : null}

            {clientMode ? (
              <section className="client-pass" aria-label="客户账号信息">
                <div className="client-pass-eyebrow"><ShieldCheck size={15} /> 客户协作账号</div>
                <div className="client-pass-identity">
                  <span className="client-pass-avatar" aria-hidden="true">{(account?.displayName || '客').slice(0, 1)}</span>
                  <div>
                    <strong>{account?.displayName || '合作方'}</strong>
                    <span>{account?.organization || '项目协作成员'}</span>
                  </div>
                </div>
                <div className="client-pass-rule" />
                <p>项目范围由项目负责人分配；每次打开项目，都会按当前登录账号的权限放行。</p>
                <div className="client-pass-meta"><span>{account?.phone ? '手机号' : '登录名'}</span><code>{account?.phone || account?.username || '—'}</code></div>
                <div className="client-pass-meta"><span>已分配项目</span><b>{serverLoading ? '读取中…' : `${serverProjects.length} 个`}</b></div>
              </section>
            ) : null}

            {accountMode ? (
              <section className="home-recent home-projects" id="recent">
                <div className="section-heading row">
                  <h2>{clientMode ? '分配给我的项目' : '全部项目'}</h2>
                  <span className="section-note">
                    {clientMode ? '仅显示管理员分配给你的项目' : '团队登录后可见全部项目'}
                  </span>
                </div>

                {serverLoading ? (
                  <div className="project-list-state" role="status">正在读取项目…</div>
                ) : serverError ? (
                  <div className="project-list-state is-error" role="alert">
                    <span><AlertCircle size={16} /> {serverError}</span>
                    <button type="button" className="btn secondary" onClick={() => setServerRound((n) => n + 1)}>重试</button>
                  </div>
                ) : serverProjects.length === 0 ? (
                  <div className="project-empty">
                    <span className="project-empty-icon"><FileText size={26} /></span>
                    <strong>{clientMode ? '还没有分配给你的项目' : '还没有项目'}</strong>
                    <span>{clientMode ? '请联系项目负责人开通项目权限。' : '上传一张图纸，或先新建空白画板，开始第一份设计沟通。'}</span>
                  </div>
                ) : (
                  <ProjectGrid
                    projects={serverProjects}
                    clientMode={clientMode}
                    canDelete={accountMode && !clientMode}
                    deletingId={deletingId}
                    onDelete={(project) => void removeProject(project)}
                  />
                )}
              </section>
            ) : records.length > 0 ? (
              <section className="home-recent" id="recent">
                <div className="section-heading row">
                  <h2>继续上次的项目</h2>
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

            {!accountMode && !clientMode ? (
              <section className="home-how" id="how">
                <div className="section-heading row">
                  <div>
                    <span className="eyebrow">HOW IT WORKS</span>
                    <h2>三步，不讲 CAD 术语。</h2>
                  </div>
                  <span className="section-note">图纸、批注和打印都在同一个白板里完成</span>
                </div>
                <div className="how-grid">
                  <article className="how-card">
                    <span className="how-num">01</span>
                    <span className="how-icon"><UploadCloud size={20} /></span>
                    <h3>把图纸放上来</h3>
                    <p>DWG、DXF、PDF 或图片都行。CAD 图纸直接读出图层和颜色；PDF / 图片作为高清底图，自动铺满屏幕。</p>
                    <div className="how-viz how-viz-view"><span>＋</span><span>－</span><span>适应全图</span></div>
                  </article>
                  <article className="how-card">
                    <span className="how-num">02</span>
                    <span className="how-icon"><StickyNote size={20} /></span>
                    <h3>在位置上说清楚</h3>
                    <p>点“图片 / 视频 / 便签”，再在图纸上点一下。参考图和你的要求就钉在那个位置，放大缩小都不会跑。</p>
                    <div className="how-viz how-viz-pins">
                      <span className="viz-pin">1</span><span className="viz-pic"><ImageIcon size={15} /> 门头参考</span>
                      <span className="viz-pin sage">2</span><span className="viz-note">这里换暖木色</span>
                    </div>
                  </article>
                  <article className="how-card">
                    <span className="how-num">03</span>
                    <span className="how-icon"><Printer size={20} /></span>
                    <h3>框一块，白底打印</h3>
                    <p>拖一个框，只导出这一块。纸面是白色，线条保留图层颜色；也可以把批注一起印上。</p>
                    <div className="how-viz how-viz-print"><ScanLine size={17} /><span>白底 · 彩线 · 高清 PDF</span></div>
                  </article>
                </div>
              </section>
            ) : null}
          </div>
        </main>
      </div>

      <footer className="home-footer">
        <span>图说 · 设计沟通白板</span>
        <span>图纸引擎 <a href="https://github.com/mlightcad/mlightcad" target="_blank" rel="noreferrer">MLightCAD</a> · DWG 解析 <a href="https://github.com/LibreDWG/libredwg" target="_blank" rel="noreferrer">LibreDWG</a> · 二次开发</span>
      </footer>
    </div>
  )
}
