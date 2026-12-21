import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Clock3,
  Copy,
  KeyRound,
  LoaderCircle,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserRound,
  UsersRound,
  X
} from 'lucide-react'
import {
  createClientAccount,
  deleteClientAccount,
  errorToMessage,
  getAdminOverview,
  resetClientPassword,
  updateClientAccount,
  updateTeamAccount,
  withBase
} from '../api'
import type { AdminOverview, AdminProjectSummary } from '../api'
import type { AuthAccount } from '../types'
import { useAuth } from '../auth'
import { Wordmark } from './Logo'
import ThemeToggle from './ThemeToggle'

function shortDate(iso?: string | null): string {
  if (!iso) return '从未登录'
  const time = new Date(iso).getTime()
  if (!Number.isFinite(time)) return '时间未知'
  return new Date(time).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function randomPassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const bytes = new Uint8Array(14)
  crypto.getRandomValues(bytes)
  let out = ''
  for (const byte of bytes) out += alphabet[byte % alphabet.length]
  return `${out.slice(0, 4)}-${out.slice(4, 8)}-${out.slice(8, 12)}-${out.slice(12)}`
}

interface SavedResult {
  kind: 'created' | 'updated'
  account: AuthAccount
  initialPassword?: string
}

interface ClientEditorProps {
  client?: AuthAccount
  projects: AdminProjectSummary[]
  onClose: () => void
  onSaved: (result: SavedResult) => void
}

function ClientEditor({ client, projects, onClose, onSaved }: ClientEditorProps) {
  const editing = !!client
  const [displayName, setDisplayName] = useState(client?.displayName ?? '')
  const [username, setUsername] = useState(client?.username ?? '')
  const [phone, setPhone] = useState(client?.phone ?? '')
  const [organization, setOrganization] = useState(client?.organization ?? '')
  const [password, setPassword] = useState('')
  const [projectIds, setProjectIds] = useState<string[]>(() => {
    const known = new Set(projects.map((project) => project.id))
    return (client?.projectIds ?? []).filter((id) => known.has(id))
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const toggleProject = (id: string) => {
    setProjectIds((current) => current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id])
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (editing) {
        const response = await updateClientAccount(client.id, {
          displayName: displayName.trim(),
          phone: phone.trim(),
          organization: organization.trim(),
          projectIds
        })
        onSaved({ kind: 'updated', account: response.account })
      } else {
        const response = await createClientAccount({
          username: username.trim(),
          displayName: displayName.trim(),
          phone: phone.trim(),
          organization: organization.trim(),
          password: password.trim() || undefined,
          projectIds
        })
        onSaved({ kind: 'created', account: response.account, initialPassword: response.initialPassword })
      }
    } catch (caught) {
      setError(errorToMessage(caught, editing ? '保存失败，请重试' : '创建账号失败，请重试'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose() }}
    >
      <form className="modal-card admin-client-modal" role="dialog" aria-modal="true" aria-label={editing ? '编辑客户账号' : '新建客户账号'} onSubmit={submit}>
        <header className="modal-head">
          <div>
            <span className="eyebrow">{editing ? 'EDIT CLIENT' : 'NEW CLIENT'}</span>
            <h2>{editing ? '编辑客户账号' : '新建客户账号'}</h2>
          </div>
          <button type="button" className="icon-btn modal-close" aria-label="关闭" onClick={onClose} disabled={busy}>
            <X size={18} />
          </button>
        </header>

        <p className="modal-lead">
          客户可以用手机号 + 短信验证码登录，也可以用登录名 + 密码备用登录。只能看到下方勾选的项目，并且只可以查看和批注。
        </p>

        <div className="admin-form-grid">
          <label className="admin-field">
            <span className="field-label">客户名称</span>
            <input className="text-input" value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="例如：华远设计 · 李工" maxLength={80} required autoFocus data-testid="client-display-name" />
          </label>
          <label className="admin-field">
            <span className="field-label">手机号</span>
            <input className="text-input" type="tel" inputMode="tel" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="11 位手机号，用于验证码登录" maxLength={20} required autoComplete="off" data-testid="client-phone" />
          </label>
          <label className="admin-field">
            <span className="field-label">单位 / 备注</span>
            <input className="text-input" value={organization} onChange={(event) => setOrganization(event.target.value)} placeholder="选填，例如：华远设计" maxLength={120} />
          </label>
          <label className="admin-field">
            <span className="field-label">登录名</span>
            {editing ? (
              <input className="text-input" value={username} readOnly aria-label="登录名（不可修改）" />
            ) : (
              <input className="text-input" value={username} onChange={(event) => setUsername(event.target.value)} placeholder="3–40 位字母、数字或 . _ -；例如 huayuan" maxLength={40} required autoComplete="off" data-testid="client-username" />
            )}
          </label>
          {!editing ? (
            <label className="admin-field">
              <span className="field-label">初始密码</span>
              <span className="admin-password-row">
                <input className="text-input" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="可留空，系统自动生成" maxLength={200} autoComplete="new-password" />
                <button type="button" className="btn secondary" onClick={() => setPassword(randomPassword())}>生成</button>
              </span>
              <small>客户优先用手机验证码登录；密码可留空由系统生成，作为备用登录方式。</small>
            </label>
          ) : null}
        </div>

        <fieldset className="admin-projects-field">
          <legend>可访问项目 <span>{projectIds.length} 个已选</span></legend>
          {projects.length === 0 ? (
            <p className="admin-inline-empty">服务器上还没有项目。可以保存账号后，等有项目再来分配。</p>
          ) : (
            <div className="admin-project-options">
              {projects.map((project) => (
                <label className="admin-project-option" key={project.id}>
                  <input type="checkbox" checked={projectIds.includes(project.id)} onChange={() => toggleProject(project.id)} />
                  <span>
                    <strong>{project.title || '未命名图纸项目'}</strong>
                    <small>{project.drawingCount ?? (project.drawingName ? 1 : 0)} 张图纸 · {project.itemCount} 条批注</small>
                  </span>
                </label>
              ))}
            </div>
          )}
        </fieldset>

        {error ? <p className="admin-form-error" role="alert"><AlertCircle size={15} /> {error}</p> : null}

        <div className="admin-modal-actions">
          <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>取消</button>
          <button type="submit" className="btn primary" disabled={busy} data-testid="client-save">
            {busy ? <LoaderCircle size={15} className="spin" /> : editing ? <Check size={15} /> : <Plus size={15} />}
            {busy ? '正在保存…' : editing ? '保存修改' : '创建客户账号'}
          </button>
        </div>
      </form>
    </div>
  )
}

interface CredentialsDialogProps {
  title: string
  account: AuthAccount
  password: string
  onClose: () => void
}

function CredentialsDialog({ title, account, password, onClose }: CredentialsDialogProps) {
  const [copied, setCopied] = useState(false)
  const loginUrl = `${window.location.origin}${withBase('/')}`
  const bundle = `图说 · 设计沟通白板\n登录地址：${loginUrl}\n手机号：${account.phone || ''}\n登录名：${account.username || ''}\n初始密码：${password}\n\n说明：在登录页输入手机号并获取短信验证码即可登录（也可以用登录名 + 密码）。登录后只能看到分配给你的项目，可以查看图纸并批注。`

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(bundle)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopied(false)
    }
  }

  return (
    <div className="modal-backdrop">
      <section className="modal-card admin-credentials-modal" role="dialog" aria-modal="true" aria-label={title}>
        <header className="modal-head">
          <div>
            <span className="eyebrow">ACCOUNT CREDENTIALS</span>
            <h2>{title}</h2>
          </div>
          <button type="button" className="icon-btn modal-close" aria-label="关闭" onClick={onClose}>
            <X size={18} />
          </button>
        </header>
        <p className="modal-lead">请把下面的登录信息发给客户。客户通常只需要手机号 + 短信验证码；密码是备用登录方式，只显示这一次。</p>
        <div className="credential-box">
          <div><span>登录地址</span><code>{loginUrl}</code></div>
          <div><span>手机号</span><code>{account.phone || '未填写'}</code></div>
          <div><span>登录名</span><code>{account.username}</code></div>
          <div><span>初始密码</span><code className="credential-password">{password}</code></div>
        </div>
        <p className="credential-note">客户登录后只能看到分配给他的项目，可以查看并批注；不能更换图纸或进入后台。</p>
        <div className="admin-modal-actions">
          <button type="button" className="btn ghost" onClick={onClose}>关闭</button>
          <button type="button" className="btn primary" onClick={() => void copy()}>
            {copied ? <Check size={15} /> : <Copy size={15} />} {copied ? '已复制' : '复制登录信息'}
          </button>
        </div>
      </section>
    </div>
  )
}

interface AdminState {
  loading: boolean
  data: AdminOverview | null
  error: string
}

type DialogState =
  | { type: 'new-client' }
  | { type: 'edit-client'; client: AuthAccount }
  | { type: 'credentials'; title: string; account: AuthAccount; password: string }

export default function AdminPage() {
  const { authEnabled, account } = useAuth()
  const isAdmin = authEnabled && account?.role === 'admin'
  const [tab, setTab] = useState<'clients' | 'team'>('clients')
  const [state, setState] = useState<AdminState>({ loading: true, data: null, error: '' })
  const [round, setRound] = useState(0)
  const [dialog, setDialog] = useState<DialogState | null>(null)
  const [actionId, setActionId] = useState('')
  const [toast, setToast] = useState('')

  useEffect(() => {
    document.title = '管理后台 · 图说'
    return () => { document.title = '图说 · 设计沟通白板' }
  }, [])

  useEffect(() => {
    if (!isAdmin) return
    let active = true
    setState((current) => ({ ...current, loading: true, error: '' }))
    getAdminOverview()
      .then((data) => { if (active) setState({ loading: false, data, error: '' }) })
      .catch((caught) => {
        if (!active) return
        setState((current) => ({ ...current, loading: false, error: errorToMessage(caught, '暂时无法加载客户账号') }))
      })
    return () => { active = false }
  }, [isAdmin, round])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(''), 3200)
    return () => window.clearTimeout(timer)
  }, [toast])

  const projectNames = useMemo(() => new Map((state.data?.projects ?? []).map((project) => [project.id, project.title || '未命名图纸项目'])), [state.data])
  const clients = state.data?.clients ?? []
  const team = state.data?.team ?? []
  const projects = state.data?.projects ?? []

  const refresh = () => setRound((value) => value + 1)

  const handleSaved = (result: SavedResult) => {
    if (result.kind === 'created') {
      setDialog({ type: 'credentials', title: '客户账号已创建', account: result.account, password: result.initialPassword || '' })
    } else {
      setDialog(null)
      setToast('客户账号已更新')
    }
    refresh()
  }

  const toggleClientStatus = async (client: AuthAccount) => {
    const disabled = client.status === 'disabled'
    if (!disabled && !window.confirm(`停用「${client.displayName}」后，该客户会被立即退出，确定停用吗？`)) return
    setActionId(client.id)
    try {
      await updateClientAccount(client.id, { status: disabled ? 'active' : 'disabled' })
      setToast(disabled ? '客户账号已启用' : '客户账号已停用')
      refresh()
    } catch (caught) {
      setToast(errorToMessage(caught, '操作失败，请重试'))
    } finally {
      setActionId('')
    }
  }

  const removeClient = async (client: AuthAccount) => {
    if (!window.confirm(`删除客户账号「${client.displayName}」后无法恢复，确定删除吗？`)) return
    setActionId(client.id)
    try {
      await deleteClientAccount(client.id)
      setToast('客户账号已删除')
      refresh()
    } catch (caught) {
      setToast(errorToMessage(caught, '删除失败，请重试'))
    } finally {
      setActionId('')
    }
  }

  const resetPassword = async (client: AuthAccount) => {
    if (!window.confirm(`重置「${client.displayName}」的密码后，对方会被立即退出登录。确定重置吗？`)) return
    setActionId(client.id)
    try {
      const response = await resetClientPassword(client.id)
      setDialog({ type: 'credentials', title: '密码已重置', account: response.account, password: response.password })
      refresh()
    } catch (caught) {
      setToast(errorToMessage(caught, '重置失败，请重试'))
    } finally {
      setActionId('')
    }
  }

  const changeTeam = async (member: AuthAccount, patch: { role?: 'admin' | 'member'; status?: 'active' | 'disabled' }) => {
    if (patch.status === 'disabled' && !window.confirm(`停用团队成员「${member.displayName}」后，对方会被立即退出，确定停用吗？`)) return
    setActionId(member.id)
    try {
      await updateTeamAccount(member.id, patch)
      setToast('团队成员设置已更新')
      refresh()
    } catch (caught) {
      setToast(errorToMessage(caught, '操作失败，请重试'))
    } finally {
      setActionId('')
    }
  }

  if (!isAdmin) {
    return (
      <div className="admin-shell">
        <header className="admin-header">
          <a className="home-brand" href={withBase('/')} aria-label="图说首页"><Wordmark /></a>
          <div className="admin-header-right">
            <ThemeToggle />
            <a className="btn subtle" href={withBase('/')}><ArrowLeft size={16} /> 返回项目</a>
          </div>
        </header>
        <main className="admin-denied">
          <span className="admin-denied-icon"><ShieldCheck size={30} /></span>
          <span className="eyebrow">ADMIN ONLY</span>
          <h1>{authEnabled ? '需要管理员权限' : '账号系统尚未启用'}</h1>
          <p>
            {authEnabled
              ? `当前账号「${account?.displayName || '未登录'}」还不能进入后台。请让管理员在「团队成员」里设为管理员。`
              : '本地开发模式未启用账号登录，客户账号后台不可用。配置 server/access.json 后重启即可。'}
          </p>
          <a className="btn primary" href={withBase('/')}><ArrowLeft size={16} /> 回到图说首页</a>
        </main>
      </div>
    )
  }

  return (
    <div className="admin-shell" data-testid="admin-page">
      <header className="admin-header">
        <a className="home-brand" href={withBase('/')} aria-label="图说首页"><Wordmark /></a>
        <div className="admin-header-right">
          <ThemeToggle />
          <a className="btn secondary" href={withBase('/')}><ArrowLeft size={16} /> 返回项目</a>
          <span className="home-account" title="当前管理员"><span className="home-account-dot" aria-hidden="true" />{account?.displayName}</span>
        </div>
      </header>

      <main className="admin-main">
        <div className="admin-intro">
          <span className="eyebrow">ADMIN · ACCOUNTS</span>
          <h1>客户与团队</h1>
          <p>给合作方开客户账号并分配可见项目；团队成员通过飞书登录后会自动出现在这里，可在这里设为管理员或停用。</p>
        </div>

        <div className="admin-stats" aria-label="账号概况">
          <div><span>客户账号</span><strong>{state.data ? clients.length : '—'}</strong></div>
          <div><span>团队账号</span><strong>{state.data ? team.length : '—'}</strong></div>
          <div><span>全部项目</span><strong>{state.data ? projects.length : '—'}</strong></div>
        </div>

        {state.error ? (
          <div className="admin-banner is-error" role="alert">
            <AlertCircle size={16} />
            <span>{state.error}</span>
            <button type="button" className="btn secondary" onClick={refresh}>重试</button>
          </div>
        ) : null}

        <div className="admin-tabs" role="tablist" aria-label="后台分类">
          <button type="button" role="tab" aria-selected={tab === 'clients'} className={tab === 'clients' ? 'is-active' : ''} onClick={() => setTab('clients')} data-testid="admin-tab-clients">
            <UserRound size={16} /> 客户账号 <span className="admin-tab-count">{clients.length}</span>
          </button>
          <button type="button" role="tab" aria-selected={tab === 'team'} className={tab === 'team' ? 'is-active' : ''} onClick={() => setTab('team')} data-testid="admin-tab-team">
            <UsersRound size={16} /> 团队成员 <span className="admin-tab-count">{team.length}</span>
          </button>
        </div>

        {tab === 'clients' ? (
          <section className="admin-panel" aria-label="客户账号">
            <div className="admin-panel-head">
              <div>
                <h2>客户账号</h2>
                <p>客户登录后只看到分配给自己的项目，可以查看和批注，不能换图纸。</p>
              </div>
              <div className="admin-panel-actions">
                <button type="button" className="btn ghost" onClick={refresh} aria-label="刷新客户账号" title="刷新"><RefreshCw size={15} /></button>
                <button type="button" className="btn primary" onClick={() => setDialog({ type: 'new-client' })} data-testid="admin-create-client"><Plus size={16} /> 新建客户账号</button>
              </div>
            </div>

            {state.loading && !state.data ? (
              <div className="admin-loading" role="status"><LoaderCircle size={18} className="spin" /> 正在读取客户账号…</div>
            ) : clients.length === 0 ? (
              <div className="admin-empty">
                <span className="admin-empty-icon"><UserRound size={26} /></span>
                <strong>还没有客户账号</strong>
                <span>点「新建客户账号」，把合作方的人加进来并分配项目。</span>
              </div>
            ) : (
              <div className="admin-card-list">
                {clients.map((client) => {
                  const busy = actionId === client.id
                  const names = (client.projectIds ?? []).map((id) => projectNames.get(id)).filter(Boolean) as string[]
                  return (
                    <article className={`admin-card client-card${client.status === 'disabled' ? ' is-disabled' : ''}`} key={client.id} data-testid="client-card">
                      <span className="admin-avatar" aria-hidden="true">{(client.displayName || '客').slice(0, 1)}</span>
                      <div className="admin-card-body">
                        <div className="admin-card-title">
                          <h3>{client.displayName}</h3>
                          <span className={`status-pill${client.status === 'active' ? ' is-active' : ''}`}>{client.status === 'active' ? '可用' : '已停用'}</span>
                        </div>
                        <p className="admin-card-sub">{client.organization || '未填写单位'} <i>·</i> 手机号 <code>{client.phone || '未填'}</code> <i>·</i> 登录名 <code>{client.username}</code></p>
                        <div className="admin-card-meta"><Clock3 size={13} /> 最近登录：{shortDate(client.lastLoginAt)}</div>
                        <div className="admin-project-tags">
                          {names.length === 0 ? <span className="admin-no-project">还没有分配项目</span> : names.map((name) => <span key={name}>{name}</span>)}
                        </div>
                      </div>
                      <div className="admin-card-actions">
                        <button type="button" className="btn secondary" onClick={() => setDialog({ type: 'edit-client', client })} disabled={busy}>编辑 / 分配项目</button>
                        <button type="button" className="btn ghost" onClick={() => void resetPassword(client)} disabled={busy}><KeyRound size={14} /> 重置密码</button>
                        <button type="button" className="btn ghost" onClick={() => void toggleClientStatus(client)} disabled={busy}>{client.status === 'active' ? '停用' : '启用'}</button>
                        <button type="button" className="icon-btn admin-delete" aria-label={`删除客户账号 ${client.displayName}`} title="删除客户账号" onClick={() => void removeClient(client)} disabled={busy}><Trash2 size={16} /></button>
                      </div>
                    </article>
                  )
                })}
              </div>
            )}
          </section>
        ) : (
          <section className="admin-panel" aria-label="团队成员">
            <div className="admin-panel-head">
              <div>
                <h2>团队成员</h2>
                <p>通过飞书登录过的同事会自动出现在这里。新成员默认是普通成员，只有管理员能进这个后台。</p>
              </div>
              <div className="admin-panel-actions">
                <button type="button" className="btn ghost" onClick={refresh} aria-label="刷新团队成员" title="刷新"><RefreshCw size={15} /></button>
              </div>
            </div>

            {state.loading && !state.data ? (
              <div className="admin-loading" role="status"><LoaderCircle size={18} className="spin" /> 正在读取团队成员…</div>
            ) : team.length === 0 ? (
              <div className="admin-empty">
                <span className="admin-empty-icon"><UsersRound size={26} /></span>
                <strong>还没有通过飞书登录的同事</strong>
                <span>同事在登录页点「使用飞书登录」并完成授权后，就会出现在这里。</span>
              </div>
            ) : (
              <div className="admin-card-list">
                {team.map((member) => {
                  const busy = actionId === member.id
                  const self = member.id === account?.id
                  return (
                    <article className={`admin-card team-card${member.status === 'disabled' ? ' is-disabled' : ''}`} key={member.id} data-testid="team-card">
                      <span className="admin-avatar is-team" aria-hidden="true">{(member.displayName || '飞').slice(0, 1)}</span>
                      <div className="admin-card-body">
                        <div className="admin-card-title">
                          <h3>{member.displayName}{self ? <em>你</em> : null}</h3>
                          <span className={`status-pill${member.status === 'active' ? ' is-active' : ''}`}>{member.status === 'active' ? '可用' : '已停用'}</span>
                          <span className="admin-source-pill">飞书登录</span>
                        </div>
                        <div className="admin-card-meta"><Clock3 size={13} /> 最近登录：{shortDate(member.lastLoginAt)}</div>
                        <div className="admin-team-controls">
                          <label>
                            <span>角色</span>
                            <select
                              value={member.role}
                              disabled={busy}
                              onChange={(event) => void changeTeam(member, { role: event.target.value as 'admin' | 'member' })}
                            >
                              <option value="member">普通成员</option>
                              <option value="admin">管理员</option>
                            </select>
                          </label>
                          <button type="button" className="btn ghost" onClick={() => void changeTeam(member, { status: member.status === 'active' ? 'disabled' : 'active' })} disabled={busy}>
                            {member.status === 'active' ? '停用' : '启用'}
                          </button>
                        </div>
                      </div>
                    </article>
                  )
                })}
              </div>
            )}
          </section>
        )}
      </main>

      {toast ? <div className="admin-toast" role="status">{toast}</div> : null}

      {dialog?.type === 'new-client' ? (
        <ClientEditor projects={projects} onClose={() => setDialog(null)} onSaved={handleSaved} />
      ) : null}
      {dialog?.type === 'edit-client' ? (
        <ClientEditor key={dialog.client.id} client={dialog.client} projects={projects} onClose={() => setDialog(null)} onSaved={handleSaved} />
      ) : null}
      {dialog?.type === 'credentials' ? (
        <CredentialsDialog title={dialog.title} account={dialog.account} password={dialog.password} onClose={() => setDialog(null)} />
      ) : null}
    </div>
  )
}
