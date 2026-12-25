import { useEffect, useState } from 'react'
import {
  Activity, Building2, ChevronDown, ChevronRight, CircleHelp, Cloud, HeartPulse,
  Hospital, LayoutDashboard, LockKeyhole, LogOut, Menu, Plus, RefreshCw, Search,
  Server, Settings2, ShieldCheck, Stethoscope, Users, X,
} from 'lucide-react'
import './App.css'

type Role = 'super_admin' | 'hospital_admin' | 'doctor' | 'nurse' | 'receptionist' | 'patient'
type AuthUser = { id: string; email: string; fullName: string; role: Role; hospitalId?: string; departmentId?: string | null }
type TokenBundle = { accessToken: string; user: AuthUser }
type HospitalRow = { id: string; code: string; name: string; address: string | null; phone: string | null; timezone: string; status: string; created_at: string }
type EdgeRow = { id: string; hospital_id: string; hospital_name?: string; node_code: string; display_name: string; status: string; last_heartbeat_at?: string | null; software_version?: string | null }
type Department = { id: string; code: string; name: string; description?: string | null; status: string }
type StaffUser = { id: string; email: string; full_name: string; role_key: string; department_id?: string | null; status: string }
type PermissionRole = { key: string; label: string; permissions: string[] }
type Page = 'dashboard' | 'hospitals' | 'hospital-details' | 'departments' | 'staff' | 'roles' | 'edges'

const cloudApi = import.meta.env.VITE_CLOUD_API_URL ?? 'http://localhost:5173/cloud'
const edgeApis = [
  { id: 'a', name: 'Hospital A', url: import.meta.env.VITE_HOSPITAL_A_API_URL ?? 'http://localhost:5173/hospital-a', hospitalName: 'Northstar General' },
  { id: 'b', name: 'Hospital B', url: import.meta.env.VITE_HOSPITAL_B_API_URL ?? 'http://localhost:5173/hospital-b', hospitalName: 'Riverside Medical' },
  { id: 'c', name: 'Hospital C', url: import.meta.env.VITE_HOSPITAL_C_API_URL ?? 'http://localhost:5173/hospital-c', hospitalName: 'Hillview Hospital' },
]
const labels: Record<Page, string> = { dashboard: 'Overview', hospitals: 'Hospital directory', 'hospital-details': 'Hospital profile', departments: 'Departments', staff: 'Staff accounts', roles: 'Roles & permissions', edges: 'Edge nodes' }
const roleNames: Record<Role, string> = { super_admin: 'Super Admin', hospital_admin: 'Hospital Admin', doctor: 'Doctor', nurse: 'Nurse', receptionist: 'Receptionist', patient: 'Patient' }

async function apiRequest<T>(baseUrl: string, path: string, token?: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json')
  if (token) headers.set('authorization', `Bearer ${token}`)
  const response = await fetch(`${baseUrl}/api/v1${path}`, { ...init, headers, credentials: 'include' })
  if (response.status === 204) return undefined as T
  const body = await response.json().catch(() => ({}))
  if (!response.ok) {
    if (response.status === 401 && token) throw new Error('Your session expired. Sign in again.')
    throw new Error(body.error?.message ?? `Request failed (${response.status})`)
  }
  return body as T
}

function App() {
  const [session, setSession] = useState<TokenBundle | null>(null)
  const [sessionApiUrl, setSessionApiUrl] = useState(cloudApi)
  const [authChecked, setAuthChecked] = useState(false)
  const [page, setPage] = useState<Page>('dashboard')
  const [hospitalApi, setHospitalApi] = useState(edgeApis[0])
  const [selectedHospital, setSelectedHospital] = useState<HospitalRow | null>(null)
  const [error, setError] = useState('')
  const [mobileMenu, setMobileMenu] = useState(false)
  const [busy, setBusy] = useState(false)

  const acceptSession = (result: TokenBundle, baseUrl: string) => {
    setSession(result)
    setSessionApiUrl(baseUrl)
    const matchingEdge = edgeApis.find((edge) => edge.url === baseUrl)
    if (matchingEdge) setHospitalApi(matchingEdge)
    setError('')
  }

  const signOut = async () => {
    if (session) await apiRequest(sessionApiUrl, '/auth/logout', session.accessToken, { method: 'POST' }).catch(() => undefined)
    setSession(null)
    setSessionApiUrl(cloudApi)
    setPage('dashboard')
  }

  useEffect(() => {
    let mounted = true
    const endpoints = [cloudApi, ...edgeApis.map((edge) => edge.url)]
    void Promise.all(endpoints.map(async (baseUrl) => {
      try { return { baseUrl, result: await apiRequest<TokenBundle>(baseUrl, '/auth/refresh', undefined, { method: 'POST' }) } }
      catch { return undefined }
    })).then((sessions) => {
      if (!mounted) return
      const restored = sessions.find((candidate) => candidate !== undefined)
      if (restored) acceptSession(restored.result, restored.baseUrl)
    }).finally(() => { if (mounted) setAuthChecked(true) })
    return () => { mounted = false }
  }, [])

  const onLogin = (result: TokenBundle, baseUrl: string) => acceptSession(result, baseUrl)
  const navigate = (next: Page) => { setPage(next); setMobileMenu(false); setError('') }

  if (!authChecked) return <div className="boot-screen"><div className="brand-mark"><Hospital size={21} /></div><span>Checking secure session</span></div>
  if (!session) return <LoginScreen onLogin={onLogin} error={error} setError={setError} busy={busy} setBusy={setBusy} />

  const isSuperAdmin = session.user.role === 'super_admin'
  if (!isSuperAdmin && session.user.role !== 'hospital_admin') {
    return <LoginScreen onLogin={onLogin} error="This Phase 2 workspace is for platform and hospital administrators." setError={setError} busy={false} setBusy={setBusy} />
  }
  const currentApi = isSuperAdmin ? cloudApi : hospitalApi.url
  const title = labels[page]

  return (
    <div className="admin-shell">
      <aside className={`admin-sidebar ${mobileMenu ? 'admin-sidebar-open' : ''}`}>
        <div className="admin-brand"><div className="brand-mark"><Hospital size={20} /></div><div><strong>EdgeCare <em>360</em></strong><small>Hospital network</small></div><button className="mobile-close icon-plain" aria-label="Close menu" onClick={() => setMobileMenu(false)}><X size={18} /></button></div>
        <div className="tenant-picker"><div className="tenant-avatar">{isSuperAdmin ? <Cloud size={17} /> : <Hospital size={17} />}</div><div><small>Workspace</small><strong>{isSuperAdmin ? 'Platform' : hospitalApi.hospitalName}</strong></div><ChevronDown size={14} /></div>
        <div className="nav-label">ADMINISTRATION</div>
        <nav className="admin-nav">
          <NavButton icon={<LayoutDashboard size={17} />} label="Overview" active={page === 'dashboard'} onClick={() => navigate('dashboard')} />
          {isSuperAdmin && <NavButton icon={<Building2 size={17} />} label="Hospitals" active={page === 'hospitals' || page === 'hospital-details'} onClick={() => navigate('hospitals')} />}
          {!isSuperAdmin && <>
            <NavButton icon={<Building2 size={17} />} label="Departments" active={page === 'departments'} onClick={() => navigate('departments')} />
            <NavButton icon={<Users size={17} />} label="Staff accounts" active={page === 'staff'} onClick={() => navigate('staff')} />
            <NavButton icon={<ShieldCheck size={17} />} label="Roles & permissions" active={page === 'roles'} onClick={() => navigate('roles')} />
            <NavButton icon={<Server size={17} />} label="Edge nodes" active={page === 'edges'} onClick={() => navigate('edges')} />
          </>}
          {isSuperAdmin && <NavButton icon={<Server size={17} />} label="Edge registry" active={page === 'edges'} onClick={() => navigate('edges')} />}
        </nav>
        {!isSuperAdmin && <>
          <div className="nav-label edge-nav-label">HOSPITAL EDGE <span className="connection-light" /></div>
          <div className="edge-picker-list"><div className="edge-picker-item edge-picker-active"><span className="edge-indicator" /><span>{hospitalApi.name}</span><small>{hospitalApi.id.toUpperCase()}</small></div></div>
        </>}
        <div className="sidebar-bottom"><div className="security-caption"><ShieldCheck size={15} /><span>Backend enforced access</span></div><button className="signed-user" onClick={() => void signOut()}><span className="user-monogram">{session.user.fullName.slice(0, 1).toUpperCase()}</span><span className="user-meta"><strong>{session.user.fullName}</strong><small>{roleNames[session.user.role]}</small></span><LogOut size={15} /></button></div>
      </aside>
      {mobileMenu && <button className="menu-backdrop" onClick={() => setMobileMenu(false)} aria-label="Close menu backdrop" />}
      <main className="admin-main">
        <header className="admin-topbar"><div className="topbar-crumb"><button className="mobile-open icon-plain" aria-label="Open menu" onClick={() => setMobileMenu(true)}><Menu size={19} /></button><span>EdgeCare 360</span><ChevronRight size={14} /><strong>{title}</strong></div><div className="topbar-right"><span className="api-mode"><span />{isSuperAdmin ? 'Cloud control plane' : `${hospitalApi.name} local edge`}</span><button className="icon-plain" aria-label="Help"><CircleHelp size={18} /></button><button className="icon-plain" aria-label="Account settings"><Settings2 size={18} /></button></div></header>
        <div className="admin-content">
          <div className="content-heading"><div><div className="eyebrow-label">{isSuperAdmin ? 'PLATFORM ADMINISTRATION' : 'HOSPITAL OPERATIONS'}</div><h1>{title}</h1><p>{pageDescription(page, isSuperAdmin)}</p></div><span className="phase-chip">PHASE 2</span></div>
          {error && <div className="error-banner" role="alert"><span>{error}</span><button className="icon-plain" aria-label="Dismiss alert" onClick={() => setError('')}><X size={16} /></button></div>}
          <PhaseContent page={page} session={session} apiUrl={currentApi} selectedHospital={selectedHospital} setSelectedHospital={(hospital) => { setSelectedHospital(hospital); navigate('hospital-details') }} setPage={navigate} setError={setError} />
          <footer className="admin-footer"><span>EDGECARE 360 <i /> ACCESS CONTROL ACTIVE</span><span>Authentication and hospital scope are verified by the API.</span></footer>
        </div>
      </main>
    </div>
  )
}

function pageDescription(page: Page, superAdmin: boolean) {
  const copy: Record<Page, string> = {
    dashboard: superAdmin ? 'Platform access and registered edge infrastructure.' : 'Manage accounts and configuration for your hospital edge.',
    hospitals: 'Register hospitals and manage their central registry status.',
    'hospital-details': 'Hospital registry information and connected edge nodes.',
    departments: 'Maintain the departments available at this hospital.',
    staff: 'Create staff accounts and manage their assigned role and department.',
    roles: 'Review the hospital role and permission matrix.',
    edges: 'Register edge nodes and review their current lifecycle status.'
  }
  return copy[page]
}

function NavButton({ icon, label, active, onClick }: { icon: React.ReactNode; label: string; active: boolean; onClick: () => void }) {
  return <button className={`admin-nav-item ${active ? 'admin-nav-active' : ''}`} onClick={onClick}>{icon}<span>{label}</span>{active && <span className="nav-current-mark" />}</button>
}

function LoginScreen({ onLogin, error, setError, busy, setBusy }: { onLogin: (result: TokenBundle, baseUrl: string) => void; error: string; setError: (message: string) => void; busy: boolean; setBusy: (busy: boolean) => void }) {
  const [edgeId, setEdgeId] = useState('a')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const edge = edgeApis.find((item) => item.id === edgeId)!
  const [mode, setMode] = useState<'cloud' | 'edge'>('cloud')
  const baseUrl = mode === 'cloud' ? cloudApi : edge.url

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const result = await apiRequest<TokenBundle>(baseUrl, '/auth/login', undefined, { method: 'POST', body: JSON.stringify({ email, password }) })
      onLogin(result, baseUrl)
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'Sign-in failed') }
    finally { setBusy(false) }
  }

  return (
    <div className="login-screen">
      <div className="login-art"><div className="art-grid" /><div className="art-orbit orbit-one" /><div className="art-orbit orbit-two" /><div className="art-pulse"><HeartPulse size={42} /></div><div className="art-caption"><span>EDGE + CLOUD CONTROL PLANE</span><h2>One platform.<br />Independent care networks.</h2><p>Hospital administration runs locally at each edge, with authorized platform coordination in the cloud.</p></div><div className="art-foot">SECURE HOSPITAL INFRASTRUCTURE <i /> 360</div></div>
      <div className="login-panel"><div className="login-brand"><div className="brand-mark"><Hospital size={21} /></div><div><strong>EdgeCare <em>360</em></strong><small>Hospital network</small></div></div><div className="login-form-wrap"><div className="eyebrow-label">SECURE ADMINISTRATION</div><h1>Welcome back</h1><p className="login-subtitle">Sign in to your authorized workspace.</p><div className="login-mode" role="group" aria-label="Sign-in workspace"><button className={mode === 'cloud' ? 'mode-selected' : ''} onClick={() => { setMode('cloud'); setError('') }}><Cloud size={16} />Cloud platform</button><button className={mode === 'edge' ? 'mode-selected' : ''} onClick={() => { setMode('edge'); setError('') }}><Hospital size={16} />Hospital edge</button></div>{mode === 'edge' && <label className="field-label">Hospital node<select value={edgeId} onChange={(event) => setEdgeId(event.target.value)}>{edgeApis.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.hospitalName}</option>)}</select></label>}<form onSubmit={submit} className="login-form"><label className="field-label">Email<input type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@hospital.org" required /></label><label className="field-label">Password<input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Enter your password" required /></label>{error && <div className="login-error" role="alert">{error}</div>}<button className="primary-button login-submit" disabled={busy}>{busy ? <RefreshCw className="spin" size={16} /> : <LockKeyhole size={16} />}{busy ? 'Signing in…' : 'Sign in securely'}</button></form><div className="login-security"><ShieldCheck size={16} /><span>Short-lived access tokens · rotating secure session cookie</span></div></div><footer className="login-footer"><span>EdgeCare 360</span><span>Phase 2 administration foundation</span></footer></div>
    </div>
  )
}

function PhaseContent({ page, session, apiUrl, selectedHospital, setSelectedHospital, setPage, setError }: { page: Page; session: TokenBundle; apiUrl: string; selectedHospital: HospitalRow | null; setSelectedHospital: (hospital: HospitalRow) => void; setPage: (page: Page) => void; setError: (message: string) => void }) {
  const isSuperAdmin = session.user.role === 'super_admin'
  if (page === 'dashboard') return <Dashboard session={session} apiUrl={apiUrl} setPage={setPage} />
  if (page === 'hospitals') return <HospitalDirectory session={session} setSelectedHospital={setSelectedHospital} setError={setError} />
  if (page === 'hospital-details') return selectedHospital ? <HospitalDetails hospital={selectedHospital} session={session} setError={setError} /> : <HospitalDirectory session={session} setSelectedHospital={setSelectedHospital} setError={setError} />
  if (!isSuperAdmin && page === 'departments') return <DepartmentManager session={session} apiUrl={apiUrl} setError={setError} />
  if (!isSuperAdmin && page === 'staff') return <StaffManager session={session} apiUrl={apiUrl} setError={setError} />
  if (!isSuperAdmin && page === 'roles') return <RoleMatrix session={session} apiUrl={apiUrl} setError={setError} />
  if (page === 'edges') return isSuperAdmin ? <CloudEdgeRegistry session={session} setError={setError} /> : <LocalEdgeRegistry session={session} apiUrl={apiUrl} setError={setError} />
  return <section className="empty-panel"><ShieldCheck size={24} /><h2>Not available for this role</h2><p>This page is not part of your authorized workspace.</p></section>
}

function Dashboard({ session, apiUrl, setPage }: { session: TokenBundle; apiUrl: string; setPage: (page: Page) => void }) {
  const isSuper = session.user.role === 'super_admin'
  const [data, setData] = useState<Record<string, unknown> | null>(null)
  const [loadError, setLoadError] = useState('')
  useEffect(() => {
    let active = true
    void apiRequest<Record<string, unknown>>(apiUrl, isSuper ? '/admin/dashboard' : '/admin/dashboard', session.accessToken)
      .then((result) => { if (active) setData(result) })
      .catch((error: unknown) => { if (active) setLoadError(error instanceof Error ? error.message : 'Unable to load dashboard') })
    return () => { active = false }
  }, [apiUrl, isSuper, session.accessToken])
  const cards = isSuper
    ? [{ label: 'Registered hospitals', value: data?.hospitals, icon: <Hospital size={18} />, tone: 'mint' }, { label: 'Registered edge nodes', value: data?.edgeNodes, icon: <Server size={18} />, tone: 'blue' }, { label: 'Active edge nodes', value: data?.activeEdges, icon: <Activity size={18} />, tone: 'green' }, { label: 'Suspended nodes', value: data?.suspendedEdges, icon: <ShieldCheck size={18} />, tone: 'gold' }]
    : [{ label: 'Active departments', value: data?.departments, icon: <Building2 size={18} />, tone: 'mint' }, { label: 'Active staff', value: data?.activeStaff, icon: <Users size={18} />, tone: 'blue' }, { label: 'Doctors', value: data?.doctors, icon: <Stethoscope size={18} />, tone: 'green' }, { label: 'Nurses', value: data?.nurses, icon: <Activity size={18} />, tone: 'gold' }]
  return <>
    <div className="welcome-band"><div><span className="welcome-kicker">{isSuper ? 'PLATFORM CONTROL' : 'HOSPITAL WORKSPACE'}</span><h2>Good day, {session.user.fullName.split(' ')[0]}</h2><p>{isSuper ? 'Manage hospital registrations and edge infrastructure.' : 'Manage your hospital configuration and staff access.'}</p></div><div className="welcome-badge"><ShieldCheck size={20} /><span><strong>Session verified</strong><small>{roleNames[session.user.role]}</small></span></div></div>
    {loadError && <div className="error-banner" role="alert">{loadError}</div>}
    <div className="metric-grid">{cards.map((card) => <article className="metric-card" key={card.label}><div className={`metric-icon metric-${card.tone}`}>{card.icon}</div><div><small>{card.label}</small><strong>{typeof card.value === 'number' ? card.value : data ? '—' : '…'}</strong></div></article>)}</div>
    <div className="content-grid"><section className="panel"><div className="panel-head"><div><h2>{isSuper ? 'Platform actions' : 'Hospital administration'}</h2><p>Continue with a controlled administrative workflow.</p></div></div><div className="action-list">{(isSuper ? [{ label: 'Hospital directory', detail: 'Register hospitals and review registry status', icon: <Hospital size={17} />, page: 'hospitals' as Page }, { label: 'Edge-node registry', detail: 'Register and manage hospital edge nodes', icon: <Server size={17} />, page: 'edges' as Page }] : [{ label: 'Departments', detail: 'Manage hospital departments', icon: <Building2 size={17} />, page: 'departments' as Page }, { label: 'Staff and roles', detail: 'Create accounts and assign scoped roles', icon: <Users size={17} />, page: 'staff' as Page }, { label: 'Edge-node status', detail: 'Review the local node registry', icon: <Server size={17} />, page: 'edges' as Page }]).map((action) => <button key={action.page} className="action-row" onClick={() => setPage(action.page)}><span className="action-icon">{action.icon}</span><span className="action-copy"><strong>{action.label}</strong><small>{action.detail}</small></span><ChevronRight size={16} /></button>)}</div></section><section className="panel access-panel"><div className="panel-head"><div><h2>Security posture</h2><p>Access policy for this workspace.</p></div></div><div className="security-list"><div><span className="security-check"><ShieldCheck size={15} /></span><span><strong>Role-based API access</strong><small>Checked on each protected route</small></span></div><div><span className="security-check"><LockKeyhole size={15} /></span><span><strong>Hospital-scoped data</strong><small>Edge derives hospital identity</small></span></div><div><span className="security-check"><RefreshCw size={15} /></span><span><strong>Rotating refresh sessions</strong><small>HttpOnly cookie, hashed server-side</small></span></div></div></section></div>
  </>
}

function HospitalDirectory({ session, setSelectedHospital, setError }: { session: TokenBundle; setSelectedHospital: (hospital: HospitalRow) => void; setError: (message: string) => void }) {
  const [rows, setRows] = useState<HospitalRow[]>([])
  const [query, setQuery] = useState('')
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState({ code: '', name: '', address: '', phone: '', timezone: 'UTC' })
  const [busy, setBusy] = useState(false)
  const load = async () => { try { const result = await apiRequest<{ data: HospitalRow[] }>(cloudApi, '/hospitals', session.accessToken); setRows(result.data) } catch (error) { setError(error instanceof Error ? error.message : 'Could not load hospitals') } }
  useEffect(() => { void load() }, [session.accessToken])
  const create = async (event: React.FormEvent) => { event.preventDefault(); setBusy(true); try { await apiRequest(cloudApi, '/hospitals', session.accessToken, { method: 'POST', body: JSON.stringify(form) }); setForm({ code: '', name: '', address: '', phone: '', timezone: 'UTC' }); setShowForm(false); await load() } catch (error) { setError(error instanceof Error ? error.message : 'Could not register hospital') } finally { setBusy(false) } }
  const visible = rows.filter((row) => `${row.name} ${row.code} ${row.address ?? ''}`.toLowerCase().includes(query.toLowerCase()))
  return <section className="panel data-panel"><div className="table-toolbar"><div className="table-search"><Search size={16} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search hospital name or code" /></div><button className="primary-button" onClick={() => setShowForm((value) => !value)}><Plus size={16} />Register hospital</button></div>{showForm && <form className="inline-form" onSubmit={create}><Field label="Hospital code"><input required value={form.code} onChange={(event) => setForm({ ...form, code: event.target.value })} /></Field><Field label="Hospital name"><input required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></Field><Field label="Address"><input value={form.address} onChange={(event) => setForm({ ...form, address: event.target.value })} /></Field><Field label="Phone"><input value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} /></Field><Field label="Timezone"><input value={form.timezone} onChange={(event) => setForm({ ...form, timezone: event.target.value })} /></Field><button className="primary-button" disabled={busy}>{busy ? 'Saving…' : 'Create hospital'}</button></form>}<div className="table-wrap"><table><thead><tr><th>Hospital</th><th>Code</th><th>Location</th><th>Status</th><th>Registered</th><th /></tr></thead><tbody>{visible.map((row) => <tr key={row.id}><td><button className="table-name-button" onClick={() => setSelectedHospital(row)}><span className="table-avatar"><Hospital size={15} /></span><strong>{row.name}</strong></button></td><td><code>{row.code}</code></td><td>{row.address || '—'}</td><td><StatusTag status={row.status} /></td><td>{new Date(row.created_at).toLocaleDateString()}</td><td><button className="text-action" onClick={() => setSelectedHospital(row)}>View details</button></td></tr>)}</tbody></table>{visible.length === 0 && <div className="empty-table">No hospitals match this search.</div>}</div><div className="table-foot">{visible.length} registered {visible.length === 1 ? 'hospital' : 'hospitals'}</div></section>
}

function HospitalDetails({ hospital, session, setError }: { hospital: HospitalRow; session: TokenBundle; setError: (message: string) => void }) {
  const [form, setForm] = useState({ code: hospital.code, name: hospital.name, address: hospital.address ?? '', phone: hospital.phone ?? '', timezone: hospital.timezone })
  const [edges, setEdges] = useState<EdgeRow[]>([])
  const [edit, setEdit] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState(hospital.status)
  useEffect(() => { void apiRequest<{ data: EdgeRow[] }>(cloudApi, '/edge-nodes', session.accessToken).then((result) => setEdges(result.data.filter((edge) => edge.hospital_id === hospital.id))).catch((error: Error) => setError(error.message)) }, [hospital.id, session.accessToken])
  const save = async (event: React.FormEvent) => { event.preventDefault(); setBusy(true); try { await apiRequest(cloudApi, `/hospitals/${hospital.id}`, session.accessToken, { method: 'PUT', body: JSON.stringify({ ...form, address: form.address || null, phone: form.phone || null }) }); setEdit(false) } catch (error) { setError(error instanceof Error ? error.message : 'Update failed') } finally { setBusy(false) } }
  const toggle = async () => { const next = status === 'active' ? 'inactive' : 'active'; setBusy(true); try { await apiRequest(cloudApi, `/hospitals/${hospital.id}/status`, session.accessToken, { method: 'PATCH', body: JSON.stringify({ status: next }) }); setStatus(next) } catch (error) { setError(error instanceof Error ? error.message : 'Status update failed') } finally { setBusy(false) } }
  return <div className="details-layout"><section className="panel"><div className="panel-head"><div><h2>Registry profile</h2><p>Cloud-owned hospital identity and lifecycle.</p></div><button className="secondary-button" onClick={() => setEdit((value) => !value)}>{edit ? 'Cancel edit' : 'Edit profile'}</button></div>{edit ? <form className="form-grid" onSubmit={save}><Field label="Hospital code"><input value={form.code} onChange={(event) => setForm({ ...form, code: event.target.value })} required /></Field><Field label="Name"><input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} required /></Field><Field label="Address"><input value={form.address} onChange={(event) => setForm({ ...form, address: event.target.value })} /></Field><Field label="Phone"><input value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} /></Field><Field label="Timezone"><input value={form.timezone} onChange={(event) => setForm({ ...form, timezone: event.target.value })} /></Field><button className="primary-button" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button></form> : <div className="profile-facts"><Fact label="Hospital name" value={hospital.name} /><Fact label="Registry code" value={hospital.code} /><Fact label="Address" value={hospital.address || 'Not set'} /><Fact label="Phone" value={hospital.phone || 'Not set'} /><Fact label="Timezone" value={hospital.timezone} /><Fact label="Status" value={status} /><button className={`secondary-button ${status === 'active' ? 'danger-button' : ''}`} disabled={busy} onClick={() => void toggle()}>{status === 'active' ? 'Deactivate hospital' : 'Activate hospital'}</button></div>}</section><section className="panel"><div className="panel-head"><div><h2>Registered edge nodes</h2><p>Cloud registry for this hospital’s deployments.</p></div></div><EdgeTable edges={edges} /></section></div>
}

function DepartmentManager({ session, apiUrl, setError }: { session: TokenBundle; apiUrl: string; setError: (message: string) => void }) {
  const [rows, setRows] = useState<Department[]>([])
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState({ code: '', name: '', description: '' })
  const load = async () => { try { const result = await apiRequest<{ data: Department[] }>(apiUrl, '/admin/departments', session.accessToken); setRows(result.data) } catch (error) { setError(error instanceof Error ? error.message : 'Could not load departments') } }
  useEffect(() => { void load() }, [apiUrl, session.accessToken])
  const save = async (event: React.FormEvent) => { event.preventDefault(); try { await apiRequest(apiUrl, '/admin/departments', session.accessToken, { method: 'POST', body: JSON.stringify(form) }); setShowForm(false); setForm({ code: '', name: '', description: '' }); await load() } catch (error) { setError(error instanceof Error ? error.message : 'Could not create department') } }
  const toggle = async (row: Department) => { try { await apiRequest(apiUrl, `/admin/departments/${row.id}`, session.accessToken, { method: 'PUT', body: JSON.stringify({ code: row.code, name: row.name, description: row.description ?? null, status: row.status === 'active' ? 'inactive' : 'active' }) }); await load() } catch (error) { setError(error instanceof Error ? error.message : 'Could not update department') } }
  return <section className="panel data-panel"><div className="table-toolbar"><div className="context-note"><Building2 size={16} />Changes apply only to the selected hospital database.</div><button className="primary-button" onClick={() => setShowForm((value) => !value)}><Plus size={16} />Add department</button></div>{showForm && <form className="inline-form" onSubmit={save}><Field label="Code"><input required value={form.code} onChange={(event) => setForm({ ...form, code: event.target.value })} /></Field><Field label="Department name"><input required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></Field><Field label="Description"><input value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} /></Field><button className="primary-button">Create</button></form>}<div className="table-wrap"><table><thead><tr><th>Department</th><th>Code</th><th>Description</th><th>Status</th><th /></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.name}</strong></td><td><code>{row.code}</code></td><td>{row.description || '—'}</td><td><StatusTag status={row.status} /></td><td><button className="text-action" onClick={() => void toggle(row)}>{row.status === 'active' ? 'Deactivate' : 'Activate'}</button></td></tr>)}</tbody></table>{rows.length === 0 && <div className="empty-table">No departments configured yet.</div>}</div></section>
}

function StaffManager({ session, apiUrl, setError }: { session: TokenBundle; apiUrl: string; setError: (message: string) => void }) {
  const [rows, setRows] = useState<StaffUser[]>([])
  const [departments, setDepartments] = useState<Department[]>([])
  const [roleFilter, setRoleFilter] = useState('')
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState({ email: '', fullName: '', temporaryPassword: '', role: 'doctor', departmentId: '', specialty: '', licenseNumber: '' })
  const load = async () => { try { const [users, deps] = await Promise.all([apiRequest<{ data: StaffUser[] }>(apiUrl, `/admin/users${roleFilter ? `?role=${roleFilter}` : ''}`, session.accessToken), apiRequest<{ data: Department[] }>(apiUrl, '/admin/departments', session.accessToken)]); setRows(users.data); setDepartments(deps.data) } catch (error) { setError(error instanceof Error ? error.message : 'Could not load staff') } }
  useEffect(() => { void load() }, [apiUrl, session.accessToken, roleFilter])
  const create = async (event: React.FormEvent) => { event.preventDefault(); try { await apiRequest(apiUrl, '/admin/users', session.accessToken, { method: 'POST', body: JSON.stringify({ ...form, departmentId: form.departmentId || undefined }) }); setShowForm(false); setForm({ email: '', fullName: '', temporaryPassword: '', role: 'doctor', departmentId: '', specialty: '', licenseNumber: '' }); await load() } catch (error) { setError(error instanceof Error ? error.message : 'Could not create account') } }
  const changeRole = async (user: StaffUser, role: string) => { try { await apiRequest(apiUrl, `/admin/users/${user.id}/role`, session.accessToken, { method: 'PATCH', body: JSON.stringify({ role }) }); await load() } catch (error) { setError(error instanceof Error ? error.message : 'Role update failed') } }
  const changeStatus = async (user: StaffUser) => { try { await apiRequest(apiUrl, `/admin/users/${user.id}`, session.accessToken, { method: 'PUT', body: JSON.stringify({ fullName: user.full_name, departmentId: user.department_id ?? null, status: user.status === 'active' ? 'inactive' : 'active' }) }); await load() } catch (error) { setError(error instanceof Error ? error.message : 'Account update failed') } }
  return <section className="panel data-panel"><div className="table-toolbar"><div className="table-search"><Search size={16} /><select value={roleFilter} onChange={(event) => setRoleFilter(event.target.value)}><option value="">All staff roles</option>{['hospital_admin','doctor','nurse','receptionist','patient'].map((role) => <option key={role} value={role}>{roleNames[role as Role]}</option>)}</select></div><button className="primary-button" onClick={() => setShowForm((value) => !value)}><Plus size={16} />Create account</button></div>{showForm && <form className="inline-form staff-form" onSubmit={create}><Field label="Full name"><input required value={form.fullName} onChange={(event) => setForm({ ...form, fullName: event.target.value })} /></Field><Field label="Email"><input type="email" required value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} /></Field><Field label="Temporary password"><input type="password" minLength={12} required value={form.temporaryPassword} onChange={(event) => setForm({ ...form, temporaryPassword: event.target.value })} /></Field><Field label="Role"><select value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value })}>{['doctor','nurse','receptionist','patient'].map((role) => <option key={role} value={role}>{roleNames[role as Role]}</option>)}</select></Field><Field label="Department"><select value={form.departmentId} onChange={(event) => setForm({ ...form, departmentId: event.target.value })}><option value="">None</option>{departments.filter((department) => department.status === 'active').map((department) => <option value={department.id} key={department.id}>{department.name}</option>)}</select></Field>{form.role === 'doctor' && <><Field label="Specialty"><input value={form.specialty} onChange={(event) => setForm({ ...form, specialty: event.target.value })} /></Field><Field label="License number"><input value={form.licenseNumber} onChange={(event) => setForm({ ...form, licenseNumber: event.target.value })} /></Field></>}<button className="primary-button">Create staff account</button></form>}<div className="table-wrap"><table><thead><tr><th>Staff member</th><th>Role</th><th>Department</th><th>Status</th><th>Account controls</th></tr></thead><tbody>{rows.map((user) => <tr key={user.id}><td><div className="staff-cell"><span className="table-avatar">{user.full_name.slice(0,1)}</span><span><strong>{user.full_name}</strong><small>{user.email}</small></span></div></td><td><select className="compact-select" disabled={user.id === session.user.id || user.role_key === 'hospital_admin'} value={user.role_key} onChange={(event) => void changeRole(user,event.target.value)}>{['hospital_admin','doctor','nurse','receptionist','patient'].map((role) => <option key={role} value={role}>{roleNames[role as Role]}</option>)}</select></td><td>{departments.find((department) => department.id === user.department_id)?.name ?? '—'}</td><td><StatusTag status={user.status} /></td><td><button className="text-action" disabled={user.id === session.user.id} onClick={() => void changeStatus(user)}>{user.status === 'active' ? 'Deactivate' : 'Reactivate'}</button></td></tr>)}</tbody></table>{rows.length === 0 && <div className="empty-table">No accounts found for this filter.</div>}</div><div className="privacy-note"><LockKeyhole size={14} /> Passwords are Argon2id hashed. Role changes are backend-authorized and revoke existing sessions.</div></section>
}

function RoleMatrix({ session, apiUrl, setError }: { session: TokenBundle; apiUrl: string; setError: (message: string) => void }) {
  const [roles, setRoles] = useState<PermissionRole[]>([])
  const [permissions, setPermissions] = useState<{ key: string; description: string }[]>([])
  useEffect(() => { void Promise.all([apiRequest<{ data: PermissionRole[] }>(apiUrl, '/admin/roles', session.accessToken), apiRequest<{ data: { key: string; description: string }[] }>(apiUrl, '/admin/permissions', session.accessToken)]).then(([roleResult, permissionResult]) => { setRoles(roleResult.data); setPermissions(permissionResult.data) }).catch((error: Error) => setError(error.message)) }, [apiUrl, session.accessToken])
  return <section className="panel data-panel"><div className="panel-head"><div><h2>Hospital role matrix</h2><p>Permissions enforced by the edge API, independently of the visible interface.</p></div></div><div className="table-wrap role-table-wrap"><table className="role-table"><thead><tr><th>Permission</th>{roles.map((role) => <th key={role.key}>{roleNames[role.key as Role] ?? role.label}</th>)}</tr></thead><tbody>{permissions.map((permission) => <tr key={permission.key}><td><strong>{permission.key}</strong><small>{permission.description}</small></td>{roles.map((role) => <td key={role.key}><span className={`permission-mark ${role.permissions.includes(permission.key) ? 'permission-yes' : 'permission-no'}`}>{role.permissions.includes(permission.key) ? 'Allowed' : '—'}</span></td>)}</tr>)}</tbody></table></div><div className="phase-note"><ShieldCheck size={16} />The baseline permission catalog is system-managed in Phase 2. Administrative self-elevation and arbitrary permission grants are not exposed.</div></section>
}

function CloudEdgeRegistry({ session, setError }: { session: TokenBundle; setError: (message: string) => void }) {
  const [edges, setEdges] = useState<EdgeRow[]>([])
  const [hospitals, setHospitals] = useState<HospitalRow[]>([])
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState({ hospitalId: '', nodeCode: '', displayName: '', softwareVersion: '' })
  const load = async () => { try { const [edgeResult,hospitalResult] = await Promise.all([apiRequest<{ data: EdgeRow[] }>(cloudApi,'/edge-nodes',session.accessToken),apiRequest<{ data: HospitalRow[] }>(cloudApi,'/hospitals',session.accessToken)]); setEdges(edgeResult.data); setHospitals(hospitalResult.data); if (!form.hospitalId && hospitalResult.data[0]) setForm((value) => ({...value,hospitalId:hospitalResult.data[0].id})) } catch (error) { setError(error instanceof Error ? error.message : 'Could not load edge registry') } }
  useEffect(() => { void load() }, [session.accessToken])
  const create = async (event: React.FormEvent) => { event.preventDefault(); try { await apiRequest(cloudApi,'/edge-nodes',session.accessToken,{method:'POST',body:JSON.stringify(form)}); setShowForm(false); setForm({...form,nodeCode:'',displayName:'',softwareVersion:''}); await load() } catch(error) { setError(error instanceof Error ? error.message : 'Could not register edge node') } }
  const statusChange = async (edge: EdgeRow) => { try { await apiRequest(cloudApi,`/edge-nodes/${edge.id}/status`,session.accessToken,{method:'PATCH',body:JSON.stringify({status:edge.status==='active'?'suspended':'active'})}); await load() } catch(error) { setError(error instanceof Error ? error.message : 'Could not update edge status') } }
  return <section className="panel data-panel"><div className="table-toolbar"><div className="context-note"><Cloud size={16} />Registry metadata only. Edge credentials are provisioned separately.</div><button className="primary-button" onClick={() => setShowForm((value) => !value)}><Plus size={16} />Register edge node</button></div>{showForm && <form className="inline-form" onSubmit={create}><Field label="Hospital"><select required value={form.hospitalId} onChange={(event) => setForm({...form,hospitalId:event.target.value})}><option value="">Select hospital</option>{hospitals.map((hospital)=><option value={hospital.id} key={hospital.id}>{hospital.name}</option>)}</select></Field><Field label="Node code"><input required value={form.nodeCode} onChange={(event)=>setForm({...form,nodeCode:event.target.value})}/></Field><Field label="Display name"><input required value={form.displayName} onChange={(event)=>setForm({...form,displayName:event.target.value})}/></Field><Field label="Software version"><input value={form.softwareVersion} onChange={(event)=>setForm({...form,softwareVersion:event.target.value})}/></Field><button className="primary-button">Register node</button></form>}<EdgeTable edges={edges} onStatus={statusChange} /></section>
}

function LocalEdgeRegistry({ session, apiUrl, setError }: { session: TokenBundle; apiUrl: string; setError: (message: string) => void }) {
  const [edges, setEdges] = useState<EdgeRow[]>([])
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState({ nodeCode: '', displayName: '', softwareVersion: '' })
  const load = async () => { try { const result = await apiRequest<{ data: EdgeRow[] }>(apiUrl,'/admin/edge-nodes',session.accessToken); setEdges(result.data) } catch(error) { setError(error instanceof Error ? error.message : 'Could not load edge nodes') } }
  useEffect(() => { void load() }, [apiUrl,session.accessToken])
  const create = async (event: React.FormEvent) => { event.preventDefault(); try { await apiRequest(apiUrl,'/admin/edge-nodes',session.accessToken,{method:'POST',body:JSON.stringify(form)}); setShowForm(false); setForm({nodeCode:'',displayName:'',softwareVersion:''}); await load() } catch(error) { setError(error instanceof Error ? error.message : 'Could not register edge node') } }
  const toggle = async (edge: EdgeRow) => { try { await apiRequest(apiUrl,`/admin/edge-nodes/${edge.id}/status`,session.accessToken,{method:'PATCH',body:JSON.stringify({status:edge.status==='active'?'suspended':'active'})}); await load() } catch(error) { setError(error instanceof Error ? error.message : 'Could not update node') } }
  return <section className="panel data-panel"><div className="table-toolbar"><div className="context-note"><Server size={16} />Node metadata is stored in this hospital’s local database.</div><button className="primary-button" onClick={() => setShowForm((value)=>!value)}><Plus size={16}/>Register local node</button></div>{showForm && <form className="inline-form" onSubmit={create}><Field label="Node code"><input required value={form.nodeCode} onChange={(event)=>setForm({...form,nodeCode:event.target.value})}/></Field><Field label="Display name"><input required value={form.displayName} onChange={(event)=>setForm({...form,displayName:event.target.value})}/></Field><Field label="Software version"><input value={form.softwareVersion} onChange={(event)=>setForm({...form,softwareVersion:event.target.value})}/></Field><button className="primary-button">Register node</button></form>}<EdgeTable edges={edges} onStatus={toggle}/></section>
}

function EdgeTable({ edges, onStatus }: { edges: EdgeRow[]; onStatus?: (edge: EdgeRow) => void }) {
  return <div className="table-wrap"><table><thead><tr><th>Edge node</th><th>Hospital</th><th>Code</th><th>Status</th><th>Last heartbeat</th>{onStatus && <th />}</tr></thead><tbody>{edges.map((edge)=><tr key={edge.id}><td><div className="staff-cell"><span className="table-avatar"><Server size={14}/></span><span><strong>{edge.display_name}</strong><small>{edge.software_version || 'Version not reported'}</small></span></div></td><td>{edge.hospital_name ?? 'This hospital'}</td><td><code>{edge.node_code}</code></td><td><StatusTag status={edge.status}/></td><td>{edge.last_heartbeat_at ? new Date(edge.last_heartbeat_at).toLocaleString() : 'Not connected'}</td>{onStatus && <td><button className="text-action" onClick={()=>onStatus(edge)}>{edge.status==='active'?'Suspend':'Activate'}</button></td>}</tr>)}</tbody></table>{edges.length===0 && <div className="empty-table">No edge nodes registered.</div>}</div>
}

function Field({ label, children }: { label: string; children: React.ReactNode }) { return <label className="field-label">{label}{children}</label> }
function Fact({ label, value }: { label: string; value: string }) { return <div className="profile-fact"><small>{label}</small><strong>{value}</strong></div> }
function StatusTag({ status }: { status: string }) { return <span className={`status-tag status-tag-${status}`}>{status}</span> }

export default App
