import { useEffect, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { ArrowRight, ExternalLink, LoaderCircle, LockKeyhole, ShieldCheck } from 'lucide-react'
import { BrandMark } from './components/Logo'
import { errorToMessage, feishuLoginUrl, getAuthStatus, loginWithPassword, sourceCodeUrl } from './api'
import { AuthContext } from './auth'
import type { AuthAccount } from './types'

type GateState = 'loading' | 'login' | 'ready' | 'error'
type LoginMode = 'client' | 'admin'

const FEISHU_ERRORS: Record<string, string> = {
  feishu_unavailable: '飞书登录尚未配置，请联系管理员。',
  feishu_denied: '已取消飞书授权。',
  feishu_state: '飞书登录已过期，请重新点击飞书登录。',
  feishu_failed: '飞书登录失败，请稍后再试。',
  feishu_disabled: '这个团队账号已被管理员停用。',
  feishu_forbidden: '这个飞书账号不在公司范围内，无法登录。'
}

function readLoginError(): string {
  const value = new URLSearchParams(window.location.search).get('loginError') || ''
  return FEISHU_ERRORS[value] || (value ? '登录没有完成，请重试。' : '')
}

function nextPathForLogin(): string {
  const url = new URL(window.location.href)
  url.searchParams.delete('loginError')
  return `${url.pathname}${url.search}` || '/'
}

function clearLoginErrorParam(): void {
  const url = new URL(window.location.href)
  if (!url.searchParams.has('loginError')) return
  url.searchParams.delete('loginError')
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
}

/**
 * 账号入口：团队用飞书登录；合作方客户用管理员创建的账号登录；
 * 旧共享账号保留为「管理员应急入口」。源码公开，部署实例的数据仍受登录保护。
 */
export default function AccessGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GateState>('loading')
  const [checkError, setCheckError] = useState('')
  const [checkRound, setCheckRound] = useState(0)
  const [authEnabled, setAuthEnabled] = useState(false)
  const [feishuEnabled, setFeishuEnabled] = useState(false)
  const [account, setAccount] = useState<AuthAccount | null>(null)
  const [mode, setMode] = useState<LoginMode>('client')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [loginError, setLoginError] = useState(readLoginError)
  const sourceUrl = sourceCodeUrl()

  useEffect(() => {
    let active = true
    setState('loading')
    getAuthStatus()
      .then((status) => {
        if (!active) return
        setAuthEnabled(status.authEnabled)
        setFeishuEnabled(status.feishuEnabled)
        setAccount(status.account)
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
    const onAuthRequired = () => {
      setAccount(null)
      setLoginError('登录已过期，请重新登录。')
      setState('login')
    }
    window.addEventListener('tushuo:auth-required', onAuthRequired)
    return () => window.removeEventListener('tushuo:auth-required', onAuthRequired)
  }, [])

  useEffect(() => {
    if (state === 'ready') clearLoginErrorParam()
  }, [state])

  const startFeishuLogin = () => {
    if (busy || !feishuEnabled) return
    setBusy(true)
    setLoginError('')
    window.location.assign(feishuLoginUrl(nextPathForLogin()))
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setLoginError('')
    try {
      const response = await loginWithPassword(username.trim(), password)
      setPassword('')
      setAccount(response.account ?? null)
      setState('ready')
    } catch (error) {
      setLoginError(errorToMessage(error, '登录失败，请重试'))
    } finally {
      setBusy(false)
    }
  }

  const switchMode = () => {
    setMode((current) => current === 'client' ? 'admin' : 'client')
    setLoginError('')
    setPassword('')
  }

  if (state === 'ready') {
    return (
      <AuthContext.Provider value={{ authEnabled, account, feishuEnabled }}>
        {children}
      </AuthContext.Provider>
    )
  }

  const adminMode = mode === 'admin'

  return (
    <div className="access-gate" data-testid="access-gate">
      <div className="access-gate-glow" aria-hidden="true" />
      <section className="access-gate-card" aria-label="图说登录">
        <div className="access-gate-brand">
          <BrandMark size={44} />
          <div>
            <span className="eyebrow">TUSHUO · SIGN IN</span>
            <h1>图说</h1>
            <p>设计沟通白板</p>
          </div>
        </div>

        {state === 'loading' ? (
          <div className="access-gate-loading" role="status"><LoaderCircle size={18} className="spin" /> 正在检查登录状态…</div>
        ) : state === 'error' ? (
          <div className="access-gate-error" role="alert">
            <strong>暂时无法连接服务</strong>
            <span>{checkError}</span>
            <button type="button" className="btn secondary" onClick={() => setCheckRound((n) => n + 1)}>重试</button>
          </div>
        ) : (
          <>
            {loginError ? <p className="access-gate-banner" data-testid="login-error" role="alert">{loginError}</p> : null}

            <div className="access-gate-method">
              <div className="access-gate-method-head">
                <strong>内部团队</strong>
                <span>用飞书账号登录</span>
              </div>
              <button
                type="button"
                className="btn primary access-feishu-button"
                data-testid="feishu-login"
                onClick={startFeishuLogin}
                disabled={busy || !feishuEnabled}
              >
                <LockKeyhole size={16} />
                {feishuEnabled ? '使用飞书登录' : '飞书登录尚未配置'}
                {feishuEnabled ? <ArrowRight size={16} /> : null}
              </button>
              <p className="access-gate-method-note">登录后查看团队的全部项目；管理员可在后台维护客户账号。</p>
            </div>

            <div className="access-gate-divider"><span>或，使用客户账号</span></div>

            <form className="access-gate-form" data-testid="login-form" onSubmit={submit}>
              <div className="access-gate-title">
                {adminMode ? <ShieldCheck size={17} /> : <LockKeyhole size={17} />}
                {adminMode ? '管理员应急登录' : '客户账号登录'}
              </div>
              <p className="access-gate-lead">
                {adminMode
                  ? '仅供管理员在飞书不可用时应急使用。'
                  : '账号由项目管理员创建。登录后只能看到分配给你的项目。'}
              </p>
              <label className="field-label" htmlFor="login-username">{adminMode ? '管理员账号' : '客户登录名'}</label>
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
              <label className="field-label" htmlFor="login-password">密码</label>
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
              <button type="submit" className="btn primary access-gate-submit" data-testid="login-submit" disabled={busy}>
                {busy ? <LoaderCircle size={16} className="spin" /> : <ArrowRight size={16} />}
                {busy ? '正在登录…' : adminMode ? '进入管理后台' : '进入我的项目'}
              </button>
              <button
                type="button"
                className="link-btn access-gate-admins"
                data-testid="admin-entry-toggle"
                onClick={switchMode}
                disabled={busy}
              >
                {adminMode ? '← 返回客户登录' : '管理员应急入口'}
              </button>
            </form>

            <div className="access-gate-foot">
              <span>客户账号由项目管理员在图说后台创建</span>
              {sourceUrl ? (
                <a href={sourceUrl} target="_blank" rel="noreferrer" data-testid="source-link">
                  查看源代码 <ExternalLink size={12} />
                </a>
              ) : null}
            </div>
          </>
        )}
      </section>
      <div className="access-gate-bottom">TUSHUO · 设计沟通白板 · 请勿对外分享登录信息</div>
    </div>
  )
}
