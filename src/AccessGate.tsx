import { useEffect, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { ArrowRight, LoaderCircle, ShieldCheck } from 'lucide-react'
import ThemeToggle from './components/ThemeToggle'
import { BrandMark } from './components/Logo'
import {
  errorToMessage,
  feishuLoginUrl,
  getAuthStatus,
  loginWithPassword,
  loginWithPhone,
  sourceCodeUrl
} from './api'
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
  feishu_forbidden: '这个飞书账号不在公司范围内，无法登录。',
  // 聚光账户中心一次性 SSO（2026-12-24）失败提示
  sso_unavailable: '聚光账号登录尚未配置，请使用手机号或管理员账号登录。',
  sso_invalid: '聚光账号登录票据无效或已过期，请返回聚光账户中心重新打开图说。',
  sso_denied: '当前聚光身份无权访问图说。',
  sso_unlinked: '这个聚光账号还没有关联图说账号，请联系管理员开通。',
  sso_mismatch: '图说账号类型与当前聚光身份不匹配，请联系管理员。',
  sso_ambiguous: '匹配到多个图说账号，请联系管理员确认关联关系。',
  sso_disabled: '图说账号已停用，请联系管理员。'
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
 * 登录入口（版式参考 wenlv 登录页：左侧品牌展示 + 右侧表单面板）。
 * - 内部团队：飞书登录。
 * - 合作方客户：直接填手机号登录（2026-12-21 起暂时停用短信验证码；
 *   短信签名被运营商清理、报备失效，重新报备需 7–15 个工作日）。
 * - 管理员应急入口：保留旧账号密码入口，飞书不可用时使用。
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
  const [phone, setPhone] = useState('')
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

  const submitPhone = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setLoginError('')
    try {
      const response = await loginWithPhone(phone.trim())
      setPhone('')
      setAccount(response.account ?? null)
      setState('ready')
    } catch (error) {
      setLoginError(errorToMessage(error, '登录失败，请重试'))
    } finally {
      setBusy(false)
    }
  }

  const submitPassword = async (event: FormEvent<HTMLFormElement>) => {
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

  // Status still in flight (or the status request failed): render a neutral boot
  // screen with no sign-in form / copy, so a signed-in refresh never flashes the
  // login page. ThemeToggle stays; the retry button re-runs getAuthStatus().
  if (state === 'loading' || state === 'error') {
    const loading = state === 'loading'
    return (
      <div
        className="gate-screen auth-boot"
        data-testid="auth-boot"
        data-state={state}
        role={loading ? 'status' : 'alert'}
        aria-live={loading ? 'polite' : undefined}
      >
        <ThemeToggle className="theme-corner" />
        <BrandMark size={48} />
        <span className="eyebrow">TUSHUO · 设计沟通白板</span>
        {loading ? (
          <>
            <h1>正在打开工作台</h1>
            <p className="auth-boot-line"><LoaderCircle size={16} className="spin" aria-hidden="true" /> 正在确认访问权限，请稍候</p>
            <span className="auth-boot-track" aria-hidden="true" />
          </>
        ) : (
          <>
            <h1>暂时无法连接服务</h1>
            <p>{checkError}</p>
            <button type="button" className="btn primary" data-testid="auth-boot-retry" onClick={() => setCheckRound((n) => n + 1)}>重试</button>
          </>
        )}
      </div>
    )
  }

  const adminMode = mode === 'admin'

  return (
    <div className="login-screen" data-testid="access-gate">
      <ThemeToggle className="login-theme" />

      <aside className="login-showcase" aria-hidden="true">
        <div className="login-showcase-brand">
          <span className="login-brand-logo">图</span>
          <span className="login-brand-name">图说 · TUSHUO</span>
        </div>

        <div className="login-hero">
          <h1>设计沟通，<br />从一张图开始。</h1>
          <p>上传图纸、圈出位置、贴上想法 —— 让不懂 CAD 的人，也能把「这里怎么改」说清楚。</p>
          <div className="login-features">
            <div className="login-feature"><strong>多图纸</strong><span>项目文件夹</span></div>
            <div className="login-feature"><strong>就地批注</strong><span>便签 · 图片 · 圈画</span></div>
            <div className="login-feature"><strong>只读分享</strong><span>密码 · 有效期</span></div>
          </div>
        </div>

        <div className="login-showcase-footer">技术支持 · 聚光文化</div>
      </aside>

      <main className="login-panel">
        <div className="login-panel-inner">
            <>
              <div className="login-eyebrow">{adminMode ? 'ADMIN ACCESS' : 'TUSHUO · SIGN IN'}</div>
              <h2 className="login-panel-title">{adminMode ? '管理员应急登录' : '欢迎回来'}</h2>
              <p className="login-panel-subtitle">
                {adminMode ? '仅供管理员在飞书不可用时应急使用。' : '输入手机号即可登录'}
              </p>

              {loginError ? <p className="login-alert" data-testid="login-error" role="alert">{loginError}</p> : null}

              {adminMode ? (
                <form className="login-form" data-testid="login-form" onSubmit={submitPassword}>
                  <label className="login-label" htmlFor="login-username">管理员账号</label>
                  <div className="login-input-wrap">
                    <input
                      id="login-username"
                      data-testid="login-username"
                      name="username"
                      autoComplete="username"
                      placeholder="管理员账号"
                      value={username}
                      onChange={(event) => setUsername(event.target.value)}
                      disabled={busy}
                      required
                    />
                  </div>
                  <label className="login-label" htmlFor="login-password">密码</label>
                  <div className="login-input-wrap">
                    <input
                      id="login-password"
                      data-testid="login-password"
                      name="password"
                      type="password"
                      autoComplete="current-password"
                      placeholder="密码"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      disabled={busy}
                      required
                    />
                  </div>
                  <button type="submit" className="login-submit" data-testid="login-submit" disabled={busy}>
                    {busy ? <LoaderCircle size={16} className="spin" /> : <ShieldCheck size={16} />}
                    {busy ? '正在登录…' : '进入管理后台'}
                  </button>
                </form>
              ) : (
                <>
                  <form className="login-form" data-testid="login-form" onSubmit={submitPhone}>
                    <label className="login-label" htmlFor="login-phone">手机号</label>
                    <div className="login-input-wrap">
                      <input
                        id="login-phone"
                        data-testid="login-phone"
                        name="phone"
                        type="tel"
                        inputMode="numeric"
                        autoComplete="tel"
                        maxLength={11}
                        placeholder="请输入 11 位手机号"
                        value={phone}
                        onChange={(event) => setPhone(event.target.value.replace(/[^\d\s-]/g, '').slice(0, 13))}
                        disabled={busy}
                        required
                      />
                    </div>
                    <button type="submit" className="login-submit" data-testid="phone-login-submit" disabled={busy}>
                      {busy ? <LoaderCircle size={16} className="spin" /> : <ArrowRight size={16} />}
                      {busy ? '正在登录…' : '登录'}
                    </button>
                  </form>

                  <div className="login-divider"><span>或</span></div>

                  <button
                    type="button"
                    className="login-feishu-btn"
                    data-testid="feishu-login"
                    onClick={startFeishuLogin}
                    disabled={busy || !feishuEnabled}
                  >
                    <span className="login-feishu-icon" aria-hidden="true">飞</span>
                    {feishuEnabled ? '内部团队 · 使用飞书登录' : '飞书登录尚未配置'}
                  </button>
                  <p className="login-hint">客户账号由项目管理员开通；登录后只看到分配给你的项目。</p>
                </>
              )}

              <button
                type="button"
                className="login-admin-link"
                data-testid="admin-entry-toggle"
                onClick={switchMode}
                disabled={busy}
              >
                {adminMode ? '← 返回客户登录' : '管理员应急入口'}
              </button>

              <div className="login-footnote">
                <span>图说 · 设计沟通白板 · 请勿对外分享登录信息</span>
                {sourceUrl ? (
                  <a href={sourceUrl} target="_blank" rel="noreferrer" data-testid="source-link">
                    查看源代码 <span aria-hidden="true">↗</span>
                  </a>
                ) : null}
              </div>
            </>
        </div>
      </main>
    </div>
  )
}
