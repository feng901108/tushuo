import { useEffect, useState } from 'react'
import { AlertCircle, ArrowLeft, LoaderCircle } from 'lucide-react'
import HomePage from './components/HomePage'
import type { UploadUiState } from './components/HomePage'
import Workspace from './components/Workspace'
import AdminPage from './components/AdminPage'
import PublicSharePage from './components/PublicSharePage'
import { BrandMark, Wordmark } from './components/Logo'
import ThemeToggle from './components/ThemeToggle'
import { useAuth } from './auth'
import {
  createProject,
  deleteProject,
  deriveProjectTitle,
  errorToMessage,
  getLocalProject,
  getPathRole,
  getProject,
  rememberLocalProject,
  uploadDrawing,
  withBase
} from './api'
import type { Project } from './types'
import { inspectDrawingFile } from './drawingFiles'

type RouteInfo = ReturnType<typeof getPathRole>

interface GateState {
  status: 'loading' | 'ready' | 'error'
  project?: Project
  key?: string
  error?: string
}

function ProjectGate({ route }: { route: RouteInfo }) {
  const [state, setState] = useState<GateState>({ status: 'loading' })
  const { authEnabled, account } = useAuth()
  const signedIn = authEnabled && !!account

  useEffect(() => {
    let cancelled = false
    setState({ status: 'loading' })
    ;(async () => {
      if (route.kind === 'invalid' || !route.id) return
      let key = ''
      const local = getLocalProject(route.id)
      key = route.key || local?.editToken || ''
      if (!key && !signedIn) {
        if (!cancelled) {
          setState({
            status: 'error',
            error: '这台设备上没有这个项目的编辑入口。可能清理过浏览器记录；请回到首页，或让分享者重新发你项目链接。'
          })
        }
        return
      }
      try {
        const response = await getProject(route.id, key)
        if (cancelled) return
        const project: Project = response.project
        // A one-time owner recovery link (…/p/<id>?k=<editToken>) stores the
        // edit credential on this device and removes it from the address bar.
        if (route.kind === 'owner' && route.key) {
          if (!authEnabled) {
            rememberLocalProject({
              id: project.id,
              editToken: key,
              title: project.title,
              createdAt: project.createdAt
            })
          }
          window.history.replaceState({}, '', withBase(`/p/${project.id}`))
        }
        setState({ status: 'ready', project, key })
      } catch (error) {
        if (cancelled) return
        setState({ status: 'error', error: errorToMessage(error, '这个项目现在打不开') })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [route.kind, route.id, route.key, authEnabled, signedIn])

  if (state.status === 'loading') {
    return (
      <div className="gate-screen">
        <ThemeToggle className="theme-corner" />
        <BrandMark size={48} />
        <span className="eyebrow">TUSHUO</span>
        <h1>正在打开项目…</h1>
        <p><LoaderCircle size={16} className="spin" /> 很快就好</p>
      </div>
    )
  }

  if (state.status === 'error' || !state.project || (!state.key && !signedIn)) {
    return (
      <div className="gate-screen is-error">
        <ThemeToggle className="theme-corner" />
        <span className="gate-icon"><AlertCircle size={28} /></span>
        <span className="eyebrow">NOT FOUND</span>
        <h1>这个项目打不开</h1>
        <p>{state.error ?? '页面不存在。'}</p>
        <a href={withBase('/')} className="btn primary"><ArrowLeft size={16} /> 回到图说首页</a>
      </div>
    )
  }

  return (
    <Workspace
      key={state.project.id}
      initialProject={state.project}
      accessKey={state.key ?? ''}
      role={state.project.role}
    />
  )
}

export default function App() {
  const route = getPathRole(window.location.pathname)
  const [upload, setUpload] = useState<UploadUiState | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [emptyBusy, setEmptyBusy] = useState(false)

  const startFromFile = async (file: File) => {
    setError(null)
    setUpload({ fileName: file.name, percent: 0, phase: 'creating' })
    let created: Awaited<ReturnType<typeof createProject>> | null = null
    try {
      // 先在本机检查格式 / PDF 页数 / 图片能否解码；失败就不创建项目，避免留下空壳。
      const info = await inspectDrawingFile(file)
      created = await createProject(deriveProjectTitle(file.name))
      setUpload({ fileName: file.name, percent: 0, phase: 'uploading' })
      const response = await uploadDrawing(
        created.project.id,
        created.editToken,
        file,
        (percent) => setUpload({ fileName: file.name, percent, phase: 'uploading' }),
        { pages: info.pages }
      )
      rememberLocalProject({
        id: created.project.id,
        editToken: created.editToken,
        title: response.project.title,
        createdAt: response.project.createdAt
      })
      window.location.assign(withBase(`/p/${created.project.id}`))
    } catch (caught) {
      setUpload(null)
      setError(errorToMessage(caught, '没有成功建立项目，请稍后再试'))
      // 上传被服务端拒绝（例如内容与扩展名不符）时，别把这个空项目留在项目列表里。
      if (created) await deleteProject(created.project.id, created.editToken).catch(() => {})
    }
  }

  const startEmptyBoard = async () => {
    if (emptyBusy) return
    setError(null)
    setEmptyBusy(true)
    try {
      const created = await createProject('未命名画板')
      rememberLocalProject({
        id: created.project.id,
        editToken: created.editToken,
        title: created.project.title,
        createdAt: created.project.createdAt
      })
      window.location.assign(withBase(`/p/${created.project.id}`))
    } catch (caught) {
      setEmptyBusy(false)
      setError(errorToMessage(caught, '没有成功建立画板，请稍后再试'))
    }
  }

  if (route.kind === 'home') {
    return (
      <HomePage
        upload={upload}
        emptyBusy={emptyBusy}
        error={error}
        onStart={(file) => void startFromFile(file)}
        onCreateEmpty={() => void startEmptyBoard()}
        onOpenRecord={(record) => window.location.assign(withBase(`/p/${record.id}`))}
      />
    )
  }

  if (route.kind === 'invalid') {
    return (
      <div className="gate-screen is-error">
        <ThemeToggle className="theme-corner" />
        <Wordmark compact />
        <span className="eyebrow">404</span>
        <h1>这里没有图纸</h1>
        <p>链接可能写错了，或者页面已经搬走。</p>
        <a href={withBase('/')} className="btn primary"><ArrowLeft size={16} /> 回到图说首页</a>
      </div>
    )
  }

  if (route.kind === 'admin') return <AdminPage />
  if (route.kind === 'publicShare') return <PublicSharePage token={route.token ?? ''} />
  if (route.kind === 'legacyShare') {
    return (
      <div className="gate-screen is-error">
        <ThemeToggle className="theme-corner" />
        <Wordmark compact />
        <span className="eyebrow">SHARE LINK RETIRED</span>
        <h1>旧分享链接已失效</h1>
        <p>请让项目负责人在图说里重新创建分享链接，再打开新的链接。</p>
        <a href={withBase('/')} className="btn primary"><ArrowLeft size={16} /> 回到图说</a>
      </div>
    )
  }
  return <ProjectGate route={route} />
}
