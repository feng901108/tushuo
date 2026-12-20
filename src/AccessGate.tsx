import { useEffect, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { ArrowRight, ExternalLink, LoaderCircle, LockKeyhole } from 'lucide-react'
import { BrandMark } from './components/Logo'
import { errorToMessage, getAuthStatus, loginInternal, sourceCodeUrl } from './api'

type GateState = 'loading' | 'login' | 'ready' | 'error'

/**
 * Internal access gate. The source code is public under AGPL-3.0, but the
 * deployed instance is private: every API is session-protected by the server,
 * and this screen only asks for the shared internal access account.
 */
export default function AccessGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GateState>('loading')
  const [checkError, setCheckError] = useState('')
  const [checkRound, setCheckRound] = useState(0)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [loginError, setLoginError] = useState('')
  const sourceUrl = sourceCodeUrl()

  useEffect(() => {
    let active = true
    setState('loading')
    getAuthStatus()
      .then((status) => {
        if (!active) return
        setState(status.authEnabled && !status.authenticated ? 'login' : 'ready')
      })
      .catch((error) => {
        if (!active) return
        setCheckError(errorToMessage(error, '暂时无法连接服务，请稍后重试'))
        setState('error')
      })
    return () => { active = false }
  }, [checkRound])

  useEffect(() => {
    const onAuthRequired = () => setState('login')
    window.addEventListener('tushuo:auth-required', onAuthRequired)
    return () => window.removeEventListener('tushuo:auth-required', onAuthRequired)
  }, [])

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setLoginError('')
    try {
      await loginInternal(username.trim(), password)
      setPassword('')
      setState('ready')
    } catch (error) {
      setLoginError(errorToMessage(error, '登录失败，请重试'))
    } finally {
      setBusy(false)
    }
  }

  if (state === 'ready') return <>{children}</>

  return (
    <div className="access-gate" data-testid="access-gate">
      <div className="access-gate-glow" aria-hidden="true" />
      <section className="access-gate-card" aria-label="内部访问登录">
        <div className="access-gate-brand">
          <BrandMark size={44} />
          <div>
            <span className="eyebrow">TUSHUO · INTERNAL</span>
            <h1>图说</h1>
            <p>设计沟通白板 · 内部系统</p>
          </div>
        </div>

        {state === 'loading' ? (
          <div className="access-gate-loading" role="status"><LoaderCircle size={18} className="spin" /> 正在检查内部访问权限…</div>
        ) : state === 'error' ? (
          <div className="access-gate-error" role="alert">
            <strong>暂时无法连接服务</strong>
            <span>{checkError}</span>
            <button type="button" className="btn secondary" onClick={() => setCheckRound((n) => n + 1)}>重试</button>
          </div>
        ) : (
          <form className="access-gate-form" data-testid="login-form" onSubmit={submit}>
            <div className="access-gate-title"><LockKeyhole size={17} /> 仅限内部人员登录</div>
            <p className="access-gate-lead">这个系统只对公司内部授权人员开放。登录后才能查看和创建项目。</p>
            <label className="field-label" htmlFor="login-username">内部账号</label>
            <input
              id="login-username"
              data-testid="login-username"
              className="text-input"
              name="username"
              autoComplete="username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              disabled={busy}
              required
            />
            <label className="field-label" htmlFor="login-password">访问密码</label>
            <input
              id="login-password"
              data-testid="login-password"
              className="text-input"
              name="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={busy}
              required
            />
            {loginError ? <p className="access-gate-error-text" data-testid="login-error" role="alert">{loginError}</p> : null}
            <button type="submit" className="btn primary access-gate-submit" data-testid="login-submit" disabled={busy}>
              {busy ? <LoaderCircle size={16} className="spin" /> : <ArrowRight size={16} />}
              {busy ? '正在登录…' : '进入内部系统'}
            </button>
            <div className="access-gate-foot">
              <span>源码按 AGPL-3.0 公开 · 内部系统需登录访问</span>
              {sourceUrl ? (
                <a href={sourceUrl} target="_blank" rel="noreferrer" data-testid="source-link">
                  查看源代码 <ExternalLink size={12} />
                </a>
              ) : null}
            </div>
          </form>
        )}
      </section>
      <div className="access-gate-bottom">TUSHUO · 内部设计沟通系统 · 请勿对外分享登录信息</div>
    </div>
  )
}
