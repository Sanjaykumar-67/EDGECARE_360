import { useCallback, useEffect, useState } from 'react'
import { BarChart3, Bell, Check, Download, RefreshCw, ShieldCheck } from 'lucide-react'

type Props = { baseUrl: string; token: string; setError: (msg: string) => void }
type Tab = 'overview' | 'notifications' | 'audit'

type Overview = {
  asOf: string
  dataCompleteness: 'UP_TO_DATE' | 'PARTIAL_OR_DELAYED'
  disclaimer: string
  totals: {
    totalPatients: number; appointments: number; admissions: number; emergencyCases: number
    totalBeds: number; occupiedBeds: number; bedOccupancyPercent: number
    syncedEvents: number; failedEvents: number; conflictEvents: number
    openConflicts: number; exchangeGranted: number; exchangeDenied: number
    activeConsents: number; revokedConsents: number
  }
  hospitals: Array<{
    hospitalId: string; hospitalCode: string; hospitalName: string; edgeConnectivity: string
    totalPatients: number; appointments: number; admissions: number; emergencyCases: number
    totalBeds: number; occupiedBeds: number; bedOccupancyPercent: number
    syncedEvents: number; failedEvents: number; conflictEvents: number; avgSyncDelaySeconds: number
  }>
  departmentWorkload: Array<{ hospital_id: string; department_id: string; event_count: number }>
  edgeNodes: Array<{ id: string; display_name: string; status: string; connectivity: string; last_heartbeat_at: string | null }>
}

type NotificationRow = {
  id: string; category: string; severity: string; title: string; message: string; is_read: boolean; created_at: string
}
type AuditRow = { id: string; action: string; resource_type: string; outcome: string; metadata: Record<string, unknown>; created_at: string }
type ExchangeRow = { id: string; requesting_hospital_id: string; source_hospital_id: string; purpose: string; outcome: string; denial_reason: string | null; created_at: string }

async function api<T>(base: string, path: string, token: string, init: RequestInit = {}): Promise<T> {
  const h = new Headers(init.headers)
  h.set('authorization', `Bearer ${token}`)
  const r = await fetch(`${base}/api/v1${path}`, { ...init, headers: h, credentials: 'include' })
  const b = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(b?.error?.message ?? `Request failed (${r.status})`)
  return b as T
}

export default function CloudAnalyticsDashboard({ baseUrl, token, setError }: Props) {
  const [tab, setTab] = useState<Tab>('overview')
  const [from, setFrom] = useState(() => new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10))
  const [to, setTo] = useState(() => new Date().toISOString().slice(0, 10))
  const [overview, setOverview] = useState<Overview | null>(null)
  const [notifications, setNotifications] = useState<NotificationRow[]>([])
  const [unreadCount, setUnreadCount] = useState(0)
  const [catFilter, setCatFilter] = useState('')
  const [auditLogs, setAuditLogs] = useState<AuditRow[]>([])
  const [exchangeLogs, setExchangeLogs] = useState<ExchangeRow[]>([])

  const loadOverview = useCallback(async () => {
    try {
      const q = `from=${encodeURIComponent(`${from}T00:00:00.000Z`)}&to=${encodeURIComponent(`${to}T23:59:59.999Z`)}`
      const data = await api<Overview>(baseUrl, `/analytics/overview?${q}`, token)
      setOverview(data)
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to load analytics') }
  }, [baseUrl, token, from, to, setError])

  const loadNotifications = useCallback(async () => {
    try {
      const q = catFilter ? `?category=${encodeURIComponent(catFilter)}` : ''
      const res = await api<{ data: NotificationRow[]; unreadCount: number }>(baseUrl, `/notifications${q}`, token)
      setNotifications(res.data); setUnreadCount(res.unreadCount)
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to load notifications') }
  }, [baseUrl, token, catFilter, setError])

  const loadAudit = useCallback(async () => {
    try {
      const res = await api<{ auditLogs: AuditRow[]; exchangeLogs: ExchangeRow[] }>(baseUrl, '/analytics/audit?limit=50', token)
      setAuditLogs(res.auditLogs); setExchangeLogs(res.exchangeLogs)
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to load audit logs') }
  }, [baseUrl, token, setError])

  useEffect(() => {
    if (tab === 'overview') void loadOverview()
    if (tab === 'notifications') void loadNotifications()
    if (tab === 'audit') void loadAudit()
  }, [tab, loadOverview, loadNotifications, loadAudit])

  const exportCsv = async () => {
    try {
      const q = `from=${encodeURIComponent(`${from}T00:00:00.000Z`)}&to=${encodeURIComponent(`${to}T23:59:59.999Z`)}`
      const res = await fetch(`${baseUrl}/api/v1/analytics/export?${q}`, { headers: { authorization: `Bearer ${token}` }, credentials: 'include' })
      if (!res.ok) throw new Error(`Export failed (${res.status})`)
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url; a.download = `edgecare-analytics-${from}-to-${to}.csv`; a.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (e) { setError(e instanceof Error ? e.message : 'CSV export failed') }
  }

  const markRead = async (id: string) => {
    try {
      await api(baseUrl, `/notifications/${id}/read`, token, { method: 'PATCH' })
      await loadNotifications()
    } catch (e) { setError(e instanceof Error ? e.message : 'Failed to mark read') }
  }

  return (
    <div className="edge-sync-workspace">
      <div className="patient-tabs appointment-tabs">
        <button className={tab === 'overview' ? 'patient-tab-active' : ''} onClick={() => setTab('overview')}><BarChart3 size={15} />Analytics &amp; comparison</button>
        <button className={tab === 'notifications' ? 'patient-tab-active' : ''} onClick={() => setTab('notifications')}><Bell size={15} />Alerts {unreadCount > 0 ? `(${unreadCount})` : ''}</button>
        <button className={tab === 'audit' ? 'patient-tab-active' : ''} onClick={() => setTab('audit')}><ShieldCheck size={15} />Audit &amp; exchange logs</button>
      </div>

      {tab === 'overview' && (
        <>
          <section className="panel appointment-toolbar">
            <div className="appointment-range">
              <label className="field-label">From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
              <label className="field-label">To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
              <button className="secondary-button" onClick={() => void loadOverview()}><RefreshCw size={15} />Refresh</button>
            </div>
            <div className="appointment-actions">
              {overview && (
                <span className={`connectivity-badge ${overview.dataCompleteness === 'UP_TO_DATE' ? 'connectivity-online' : 'connectivity-offline'}`}>
                  {overview.dataCompleteness} · as of {new Date(overview.asOf).toLocaleTimeString()}
                </span>
              )}
              <button className="primary-button" onClick={() => void exportCsv()}><Download size={15} />Export CSV</button>
            </div>
          </section>

          {overview?.dataCompleteness === 'PARTIAL_OR_DELAYED' && (
            <div className="offline-alert-card">
              <span><strong>Partial or delayed data:</strong> {overview.disclaimer}</span>
            </div>
          )}

          <div className="metric-grid appointment-metrics">
            <article className="metric-card"><div><small>Indexed Patients</small><strong>{overview?.totals.totalPatients ?? '—'}</strong></div></article>
            <article className="metric-card"><div><small>Appointments</small><strong>{overview?.totals.appointments ?? '—'}</strong></div></article>
            <article className="metric-card"><div><small>Admissions</small><strong>{overview?.totals.admissions ?? '—'}</strong></div></article>
            <article className="metric-card"><div><small>ER Cases</small><strong>{overview?.totals.emergencyCases ?? '—'}</strong></div></article>
            <article className="metric-card"><div><small>Bed Occupancy</small><strong>{overview ? `${overview.totals.bedOccupancyPercent}%` : '—'}</strong></div></article>
          </div>

          <section className="panel data-panel">
            <div className="table-toolbar">
              <strong>Hospital comparison (aggregated non-PHI metadata)</strong>
              <small>Active consents: {overview?.totals.activeConsents ?? 0} · Exchanges granted/denied: {overview?.totals.exchangeGranted ?? 0}/{overview?.totals.exchangeDenied ?? 0}</small>
            </div>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Hospital</th><th>Edge</th><th>Patients</th><th>Appts</th><th>Admissions</th><th>ER</th><th>Bed Occ.</th><th>Synced/Failed/Conflict</th><th>Avg Sync Delay</th></tr></thead>
                <tbody>
                  {overview?.hospitals.map((h) => (
                    <tr key={h.hospitalId}>
                      <td><strong>{h.hospitalName}</strong> <small>({h.hospitalCode})</small></td>
                      <td><span className={`connectivity-badge connectivity-${h.edgeConnectivity.toLowerCase()}`}>{h.edgeConnectivity}</span></td>
                      <td>{h.totalPatients}</td>
                      <td>{h.appointments}</td>
                      <td>{h.admissions}</td>
                      <td>{h.emergencyCases}</td>
                      <td>{h.bedOccupancyPercent}% ({h.occupiedBeds}/{h.totalBeds})</td>
                      <td>{h.syncedEvents} / {h.failedEvents} / {h.conflictEvents}</td>
                      <td>{h.avgSyncDelaySeconds}s</td>
                    </tr>
                  ))}
                  {(!overview || overview.hospitals.length === 0) && <tr><td colSpan={9} className="empty-table">No hospital analytics available.</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {tab === 'notifications' && (
        <section className="panel data-panel">
          <div className="table-toolbar">
            <strong>System alerts &amp; notifications ({unreadCount} unread)</strong>
            <select value={catFilter} onChange={(e) => setCatFilter(e.target.value)}>
              <option value="">All categories</option>
              <option value="EDGE_DISCONNECTED">Edge disconnected</option>
              <option value="SYNC_FAILURE">Sync failures</option>
              <option value="CONFLICT_ALERT">Conflict alerts</option>
              <option value="EMERGENCY_UPDATE">Emergency updates</option>
              <option value="APPOINTMENT_UPDATE">Appointment updates</option>
              <option value="ADMIN_UPDATE">Admin updates</option>
            </select>
          </div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Category</th><th>Severity</th><th>Message</th><th>Time</th><th>Action</th></tr></thead>
              <tbody>
                {notifications.map((n) => (
                  <tr key={n.id} style={{ opacity: n.is_read ? 0.65 : 1 }}>
                    <td><code>{n.category}</code></td>
                    <td><span className={`status-tag ${n.severity === 'CRITICAL' ? 'urgency-critical' : n.severity === 'WARNING' ? 'urgency-high' : 'status-tag-scheduled'}`}>{n.severity}</span></td>
                    <td><strong>{n.title}</strong><small style={{ display: 'block', color: '#72847b' }}>{n.message}</small></td>
                    <td>{new Date(n.created_at).toLocaleString()}</td>
                    <td>{!n.is_read && <button className="text-action" onClick={() => void markRead(n.id)}><Check size={14} />Mark read</button>}</td>
                  </tr>
                ))}
                {notifications.length === 0 && <tr><td colSpan={5} className="empty-table">No notifications recorded.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {tab === 'audit' && (
        <>
          <section className="panel data-panel">
            <div className="table-toolbar"><strong>Cloud audit logs (immutable)</strong></div>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Action</th><th>Resource</th><th>Outcome</th><th>Time</th></tr></thead>
                <tbody>
                  {auditLogs.map((a) => (
                    <tr key={a.id}><td><code>{a.action}</code></td><td>{a.resource_type}</td><td>{a.outcome}</td><td>{new Date(a.created_at).toLocaleString()}</td></tr>
                  ))}
                  {auditLogs.length === 0 && <tr><td colSpan={4} className="empty-table">No audit logs found.</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
          <section className="panel data-panel">
            <div className="table-toolbar"><strong>Cross-hospital record exchange history</strong></div>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Purpose</th><th>Outcome</th><th>Reason</th><th>Time</th></tr></thead>
                <tbody>
                  {exchangeLogs.map((x) => (
                    <tr key={x.id}><td>{x.purpose}</td><td><span className={`status-tag ${x.outcome === 'GRANTED' ? 'status-tag-confirmed' : 'urgency-critical'}`}>{x.outcome}</span></td><td>{x.denial_reason ?? '—'}</td><td>{new Date(x.created_at).toLocaleString()}</td></tr>
                  ))}
                  {exchangeLogs.length === 0 && <tr><td colSpan={4} className="empty-table">No exchange records found.</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  )
}
