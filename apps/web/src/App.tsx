import { useEffect, useState } from 'react'
import {
  Activity, Building2, CalendarDays, ChevronDown, ChevronRight, Cloud, CloudOff, HeartPulse,
  Hospital, LayoutDashboard, LogOut, Menu, RefreshCw, Server, ShieldCheck, Users, X,
} from 'lucide-react'
import './App.css'
import UnifiedPhaseContent from './UnifiedPages'

type Role = 'super_admin' | 'hospital_admin' | 'doctor' | 'nurse' | 'receptionist' | 'patient'
type AuthUser = { id: string; email: string; fullName: string; role: Role; hospitalId?: string; departmentId?: string | null }
type TokenBundle = { accessToken: string; user: AuthUser }
type Page = 'infrastructure' | 'analytics' | 'edge-sync' | 'medsync' | 'hospitalflow' | 'appointments' | 'patients' | 'dashboard' | 'hospitals' | 'hospital-details' | 'departments' | 'staff' | 'roles' | 'edges'
type EdgeConnectivity = { connectivityStatus: 'ONLINE' | 'OFFLINE' | 'UNKNOWN'; outbox: { pending: number; synced: number; failed: number } }

const cloudApi = import.meta.env.VITE_CLOUD_API_URL ?? 'http://localhost:5173/cloud'
const edgeApis = [
  { id: 'a', name: 'Hospital A', url: import.meta.env.VITE_HOSPITAL_A_API_URL ?? 'http://localhost:5173/hospital-a', hospitalName: 'Northstar General' },
  { id: 'b', name: 'Hospital B', url: import.meta.env.VITE_HOSPITAL_B_API_URL ?? 'http://localhost:5173/hospital-b', hospitalName: 'Riverside Medical' },
  { id: 'c', name: 'Hospital C', url: import.meta.env.VITE_HOSPITAL_C_API_URL ?? 'http://localhost:5173/hospital-c', hospitalName: 'Hillview Hospital' },
]
const monitoredServices = [{ name: 'Cloud API', url: cloudApi }, ...edgeApis.map((edge) => ({ name: edge.name, url: edge.url }))]
const labels: Record<Page, string> = { infrastructure: 'Infrastructure status', analytics: 'Analytics & alerts', 'edge-sync': 'Edge & sync status', medsync: 'MedSync & exchange', hospitalflow: 'HospitalFlow Edge', appointments: 'Appointments', patients: 'Patient management', dashboard: 'Overview', hospitals: 'Hospital directory', 'hospital-details': 'Hospital profile', departments: 'Departments', staff: 'Staff accounts', roles: 'Roles & permissions', edges: 'Edge nodes' }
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
  const [error, setError] = useState('')
  const [mobileMenu, setMobileMenu] = useState(false)
  const [busy, setBusy] = useState(false)
  const [edgeStatus, setEdgeStatus] = useState<EdgeConnectivity | null>(null)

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

  useEffect(() => {
    if (!session || session.user.role === 'super_admin') { setEdgeStatus(null); return }
    let alive = true
    const poll = () => {
      void apiRequest<EdgeConnectivity>(hospitalApi.url, '/edge/status', session.accessToken)
        .then((res) => { if (alive) setEdgeStatus(res) })
        .catch(() => { if (alive) setEdgeStatus(null) })
    }
    poll()
    const timer = window.setInterval(poll, 10000)
    return () => { alive = false; window.clearInterval(timer) }
  }, [session, hospitalApi.url])

  const onLogin = (result: TokenBundle, baseUrl: string) => acceptSession(result, baseUrl)
  const navigate = (next: Page) => { setPage(next); setMobileMenu(false); setError('') }

  if (!authChecked) return <div className="boot-screen"><div className="brand-mark"><Hospital size={21} /></div><span>Checking secure session</span></div>
  if (!session) return <LoginScreen onLogin={onLogin} error={error} setError={setError} busy={busy} setBusy={setBusy} />

  const isSuperAdmin = session.user.role === 'super_admin'
  if (!isSuperAdmin && !['hospital_admin', 'doctor', 'nurse', 'receptionist', 'patient'].includes(session.user.role)) {
    return <LoginScreen onLogin={onLogin} error="This workspace is available to authorized hospital users." setError={setError} busy={false} setBusy={setBusy} />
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
          {isSuperAdmin && <NavButton icon={<Activity size={17} />} label="Infrastructure" active={page === 'infrastructure'} onClick={() => navigate('infrastructure')} />}
          {isSuperAdmin && <NavButton icon={<ShieldCheck size={17} />} label="Analytics & alerts" active={page === 'analytics'} onClick={() => navigate('analytics')} />}
          {isSuperAdmin && <NavButton icon={<Building2 size={17} />} label="Hospitals" active={page === 'hospitals' || page === 'hospital-details'} onClick={() => navigate('hospitals')} />}
          {!isSuperAdmin && <NavButton icon={<CalendarDays size={17} />} label="Appointments" active={page === 'appointments'} onClick={() => navigate('appointments')} />}
          {!isSuperAdmin && <NavButton icon={<RefreshCw size={17} />} label="Edge & sync" active={page === 'edge-sync'} onClick={() => navigate('edge-sync')} />}
          {!isSuperAdmin && session.user.role !== 'patient' && <NavButton icon={<Cloud size={17} />} label="MedSync exchange" active={page === 'medsync'} onClick={() => navigate('medsync')} />}
          {!isSuperAdmin && session.user.role !== 'patient' && <NavButton icon={<Activity size={17} />} label="HospitalFlow ER" active={page === 'hospitalflow'} onClick={() => navigate('hospitalflow')} />}
          {!isSuperAdmin && session.user.role !== 'patient' && <>
            <NavButton icon={<Building2 size={17} />} label="Departments" active={page === 'departments'} onClick={() => navigate('departments')} />
            <NavButton icon={<Users size={17} />} label="Staff accounts" active={page === 'staff'} onClick={() => navigate('staff')} />
            <NavButton icon={<ShieldCheck size={17} />} label="Roles & permissions" active={page === 'roles'} onClick={() => navigate('roles')} />
            <NavButton icon={<Users size={17} />} label="Patients & EHR" active={page === 'patients'} onClick={() => navigate('patients')} />
          </>}
          {isSuperAdmin && <NavButton icon={<Server size={17} />} label="Edge registry" active={page === 'edges'} onClick={() => navigate('edges')} />}
        </nav>
        {!isSuperAdmin && <>
          <div className="nav-label edge-nav-label">HOSPITAL EDGE <span className="connection-light" /></div>
          <div className="edge-picker-list"><div className="edge-picker-item edge-picker-active"><span className="edge-indicator" /><span>{hospitalApi.name}</span><small>{hospitalApi.id.toUpperCase()}</small></div></div>
        </>}
        <div className="sidebar-bottom"><div className="security-caption"><ShieldCheck size={15} /><span>Backend enforced access</span></div><button className="signed-user" onClick={() => void signOut()}><span className="user-monogram">{session.user.fullName.slice(0,1).toUpperCase()}</span><span className="user-meta"><strong>{session.user.fullName}</strong><small>{roleNames[session.user.role]}</small></span><LogOut size={15}/></button></div>
      </aside>
      {mobileMenu && <button className="menu-backdrop" onClick={()=>setMobileMenu(false)} aria-label="Close menu"/>}
      <main className="admin-main">
        <header className="admin-topbar"><div className="topbar-crumb"><button className="mobile-open icon-plain" aria-label="Open menu" onClick={()=>setMobileMenu(true)}><Menu size={19}/></button><span>EdgeCare 360</span><ChevronRight size={14}/><strong>{title}</strong></div><div className="topbar-right">{!isSuperAdmin && edgeStatus && <button className={`connectivity-badge connectivity-${edgeStatus.connectivityStatus.toLowerCase()}`} onClick={() => navigate('edge-sync')} title="View edge synchronization status">{edgeStatus.connectivityStatus === 'ONLINE' ? <Cloud size={13}/> : <CloudOff size={13}/>} {edgeStatus.connectivityStatus}{edgeStatus.outbox.pending > 0 ? ` · ${edgeStatus.outbox.pending} pending` : ''}</button>}<span className="api-mode"><span/> {isSuperAdmin?'Cloud control plane':`${hospitalApi.name} local edge`}</span></div></header>
        <div className="admin-content">
          {!isSuperAdmin && edgeStatus?.connectivityStatus === 'OFFLINE' && <div className="offline-alert-card offline-global-banner"><CloudOff size={17}/><span><strong>Offline mode:</strong> Cloud unreachable. Local {hospitalApi.name} operations continue and queue safely ({edgeStatus.outbox.pending} pending sync).</span></div>}
          <div className="content-heading"><div><div className="eyebrow-label">{isSuperAdmin?'PLATFORM ADMINISTRATION':'HOSPITAL OPERATIONS'}</div><h1>{title}</h1><p>{pageDescription(page,isSuperAdmin)}</p></div><span className="phase-chip">UNIFIED</span></div>
          {error&&<div className="error-banner"><span>{error}</span><button className="icon-plain" onClick={()=>setError('')}>×</button></div>}
          <UnifiedPhaseContent page={page} session={session} apiUrl={currentApi} setError={setError} services={monitoredServices}/>
          <footer className="admin-footer"><span>EDGECARE 360 <i/> ACCESS CONTROL ACTIVE</span><span>Local hospital data stays in the owning edge database.</span></footer>
        </div>
      </main>
    </div>
  )
}

function pageDescription(page:Page,superAdmin:boolean){const copy:Record<Page,string>={infrastructure:'Cloud and hospital edge connectivity, database readiness and node status.',analytics:'Multi-hospital aggregated metrics, sync delay, CSV export, alerts and immutable audit logs.','edge-sync':'Local edge node identity, cloud connectivity status and transactional synchronization outbox.',medsync:'Cross-hospital MPI search, consent-controlled record exchange, sync queue and version conflict review.',hospitalflow:'Emergency queue, ward/bed availability, admissions, transfers, discharges and staff shifts.',appointments:'Book, review and manage hospital-local doctor schedules.',patients:'Manage local patient profiles, encounters, prescriptions and clinical history.',dashboard:superAdmin?'Platform access and registered edge infrastructure.':'Manage accounts and configuration for your hospital edge.',hospitals:'Register hospitals and manage their central registry status.','hospital-details':'Hospital registry information and connected edge nodes.',departments:'Maintain the departments available at this hospital.',staff:'Create staff accounts and manage their assigned role and department.',roles:'Review the hospital role and permission matrix.',edges:'Register edge nodes and review their current lifecycle status.'};return copy[page]}

function NavButton({icon,label,active,onClick}:{icon:React.ReactNode;label:string;active:boolean;onClick:()=>void}){return <button className={`admin-nav-item ${active?'admin-nav-active':''}`} onClick={onClick}>{icon}<span>{label}</span>{active&&<span className="nav-current-mark"/>}</button>}

function LoginScreen({onLogin,error,setError,busy,setBusy}:{onLogin:(result:TokenBundle,baseUrl:string)=>void;error:string;setError:(v:string)=>void;busy:boolean;setBusy:(v:boolean)=>void}){const [edgeId,setEdgeId]=useState('a');const [email,setEmail]=useState('');const [password,setPassword]=useState('');const edge=edgeApis.find(item=>item.id===edgeId)!;const [mode,setMode]=useState<'cloud'|'edge'>('cloud');const baseUrl=mode==='cloud'?cloudApi:edge.url;const submit=async(e:React.FormEvent)=>{e.preventDefault();setBusy(true);setError('');try{const result=await apiRequest<TokenBundle>(baseUrl,'/auth/login',undefined,{method:'POST',body:JSON.stringify({email,password})});onLogin(result,baseUrl)}catch(caught){setError(caught instanceof Error?caught.message:'Sign-in failed')}finally{setBusy(false)}};return <div className="login-screen"><div className="login-art"><div className="art-grid"/><div className="art-orbit orbit-one"/><div className="art-orbit orbit-two"/><div className="art-pulse"><HeartPulse size={42}/></div><div className="art-caption"><span>EDGE + CLOUD CONTROL PLANE</span><h2>One platform.<br/>Independent care networks.</h2><p>Hospital administration runs locally at each edge, with authorized platform coordination in the cloud.</p></div></div><div className="login-panel"><div className="login-brand"><div className="brand-mark"><Hospital size={21}/></div><div><strong>EdgeCare <em>360</em></strong><small>Hospital network</small></div></div><div className="login-form-wrap"><div className="eyebrow-label">SECURE ADMINISTRATION</div><h1>Welcome back</h1><p className="login-subtitle">Sign in to your authorized workspace.</p><div className="login-mode"><button className={mode==='cloud'?'mode-selected':''} onClick={()=>setMode('cloud')}><Cloud size={16}/>Cloud platform</button><button className={mode==='edge'?'mode-selected':''} onClick={()=>setMode('edge')}><Hospital size={16}/>Hospital edge</button></div>{mode==='edge'&&<label className="field-label">Hospital node<select value={edgeId} onChange={e=>setEdgeId(e.target.value)}>{edgeApis.map(item=><option key={item.id} value={item.id}>{item.name} · {item.hospitalName}</option>)}</select></label>}<form onSubmit={submit} className="login-form"><label className="field-label">Email<input type="email" value={email} onChange={e=>setEmail(e.target.value)} required/></label><label className="field-label">Password<input type="password" value={password} onChange={e=>setPassword(e.target.value)} required/></label>{error&&<div className="login-error">{error}</div>}<button className="primary-button login-submit" disabled={busy}>{busy?'Signing in…':'Sign in securely'}</button></form></div></div></div>}

export default App
