import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { AlertCircle, ArrowLeft, ArrowRight, LoaderCircle, LockKeyhole, ShieldCheck } from 'lucide-react'
import { ApiError, errorToMessage, getPublicShare, unlockPublicShare, withBase } from '../api'
import type { PublicShareResponse } from '../api'
import type { Project } from '../types'
import { BrandMark } from './Logo'
import ThemeToggle from './ThemeToggle'
import Workspace from './Workspace'

type ShareState = 'loading' | 'password' | 'ready' | 'error'

export default function PublicSharePage({ token }: { token: string }) {
  const [state, setState] = useState<ShareState>('loading')
  const [meta, setMeta] = useState<PublicShareResponse | null>(null)
  const [project, setProject] = useState<Project | null>(null)
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [errorStatus, setErrorStatus] = useState(0)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    getPublicShare(token)
      .then((response) => {
        if (!active) return
        setMeta(response)
        if (response.requiresPassword) setState('password')
        else if (response.project) { setProject(response.project); setState('ready') }
        else { setError('分享内容为空'); setState('error') }
      })
      .catch((caught) => {
        if (!active) return
        setError(errorToMessage(caught, '这个分享链接打不开'))
        setErrorStatus(caught instanceof ApiError ? caught.status : 0)
        setState('error')
      })
    return () => { active = false }
  }, [token])

  useEffect(() => {
    if (state === 'ready' && project) document.title = `${project.title || '项目'} · 图说分享`
    else if (state === 'password') document.title = '输入查看密码 · 图说分享'
    else document.title = '图说 · 项目分享'
  }, [state, project])

  const unlock = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const response = await unlockPublicShare(token, password)
      if (response.project) {
        setProject(response.project)
        setMeta(response)
        setState('ready')
      } else {
        setError('分享内容为空')
      }
    } catch (caught) {
      setError(errorToMessage(caught, '密码不正确，请重试'))
    } finally {
      setBusy(false)
    }
  }

  if (state === 'ready' && project) {
    return <Workspace initialProject={project} accessKey="" role="view" publicShareToken={token} />
  }

  if (state === 'loading') {
    return (
      <div className="access-gate public-share-gate">
        <ThemeToggle className="theme-corner" />
        <div className="access-gate-glow" aria-hidden="true" />
        <div className="access-gate-loading" role="status"><LoaderCircle size={18} className="spin" /> 正在打开分享…</div>
      </div>
    )
  }

  if (state === 'error') {
    const expired = errorStatus === 410
    return (
      <div className="access-gate public-share-gate">
        <ThemeToggle className="theme-corner" />
        <div className="access-gate-glow" aria-hidden="true" />
        <section className="access-gate-card" aria-label="分享链接">
          <div className="access-gate-brand">
            <BrandMark size={44} />
            <div>
              <span className="eyebrow">TUSHUO · SHARE</span>
              <h1>图说</h1>
              <p>项目分享</p>
            </div>
          </div>
          <div className="public-share-error" role="alert">
            <span className="gate-icon"><AlertCircle size={25} /></span>
            <h2>{expired ? '这个分享已经过期' : '这个分享链接打不开'}</h2>
            <p>{error}</p>
            <p className="public-share-error-hint">{expired ? '请联系分享人重新获取新的分享链接。' : '链接可能已被取消或输入有误，请向分享人确认。'}</p>
            <a href={withBase('/')} className="btn secondary"><ArrowLeft size={16} /> 回到图说</a>
          </div>
        </section>
      </div>
    )
  }

  return (
    <div className="access-gate public-share-gate" data-testid="public-share-gate">
      <ThemeToggle className="theme-corner" />
      <div className="access-gate-glow" aria-hidden="true" />
      <section className="access-gate-card" aria-label="输入查看密码">
        <div className="access-gate-brand">
          <BrandMark size={44} />
          <div>
            <span className="eyebrow">TUSHUO · SHARE</span>
            <h1>图说</h1>
            <p>项目分享 · 只读查看</p>
          </div>
        </div>
        <div className="access-gate-title"><ShieldCheck size={18} /> 这个分享需要查看密码</div>
        <p className="access-gate-lead">
          {meta?.projectTitle || '项目'}：输入分享人提供的密码后，可以查看图纸、切换图纸、缩放和打印；不能修改批注。
        </p>
        <form className="access-gate-form" onSubmit={unlock} data-testid="share-password-form">
          <label className="field-label" htmlFor="share-password">查看密码</label>
          <input
            id="share-password"
            data-testid="share-password"
            className="text-input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            disabled={busy}
            autoFocus
            required
          />
          {error ? <p className="access-gate-error-text" role="alert">{error}</p> : null}
          <button type="submit" className="btn primary access-gate-submit" data-testid="share-unlock-submit" disabled={busy}>
            {busy ? <LoaderCircle size={16} className="spin" /> : <LockKeyhole size={16} />}
            {busy ? '正在验证…' : '查看项目'}
          </button>
        </form>
        {meta?.expiresAt ? (
          <p className="public-share-expiry">链接有效期至 {new Date(meta.expiresAt).toLocaleString('zh-CN')}</p>
        ) : null}
        <p className="public-share-foot">只有查看权限 · 不会暴露编辑令牌或客户账号</p>
      </section>
    </div>
  )
}
