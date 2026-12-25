import { useCallback, useEffect, useState } from 'react'
import { Cloud, CloudOff, RefreshCw, Server, ShieldAlert } from 'lucide-react'

type Props = {
  baseUrl: string
  token: string
  role: string
  setError: (message: string) => void
}

export type EdgeStatus = {
  edgeNodeId: string
  hospitalId: string
  hospitalName: string
  connectivityStatus: 'ONLINE' | 'OFFLINE' | 'UNKNOWN'
  lastCheckedAt: string | null
  lastOnlineAt: string | null
  lastOfflineAt: string | null
  lastSyncAt: string | null
  lastError: string | null
  cloudConfigured: boolean
  outbox: {
    pending: number
    processing: number
    synced: number
    failed: number
  }
}

type OutboxRow = {
  id: string
  entity_type: string
  entity_id: string
  event_type: string
  payload: Record<string, unknown>
  status: 'PENDING' | 'PROCESSING' | 'SYNCED' | 'FAILED'
  attempts: number
  last_error: string | null
  created_at: string
  synced_at: string | null
}

async function api<T>(base: string, path: string, token: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json')
  headers.set('authorization', `Bearer ${token}`)
  const response = await fetch(`${base}/api/v1${path}`, { ...init, headers, credentials: 'include' })
  const body = response.status === 204 ? undefined : await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body?.error?.message ?? `Request failed (${response.status})`)
  return body as T
}

export default function EdgeSyncDashboard({ baseUrl, token, role, setError }: Props) {
  const [status, setStatus] = useState<EdgeStatus | null>(null)
  const [rows, setRows] = useState<OutboxRow[]>([])
  const [total, setTotal] = useState(0)
  const [filter, setFilter] = useState<string>('')
  const [busy, setBusy] = useState(false)
  const canReadOutbox = ['hospital_admin', 'doctor', 'nurse', 'receptionist'].includes(role)
  const isAdmin = role === 'hospital_admin'

  const load = useCallback(async () => {
    try {
      const nextStatus = await api<EdgeStatus>(baseUrl, '/edge/status', token)
      setStatus(nextStatus)
      if (canReadOutbox) {
        const params = new URLSearchParams({ limit: '50' })
        if (filter) params.set('status', filter)
        const nextOutbox = await api<{ data: OutboxRow[]; total: number }>(baseUrl, `/edge/outbox?${params}`, token)
        setRows(nextOutbox.data)
        setTotal(nextOutbox.total)
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load edge synchronization status')
    }
  }, [baseUrl, token, filter, canReadOutbox, setError])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => void load(), 8000)
    return () => window.clearInterval(timer)
  }, [load])

  const syncNow = async () => {
    setBusy(true); setError('')
    try {
      await api<EdgeStatus>(baseUrl, '/edge/sync-now', token, { method: 'POST' })
      await load()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Manual sync attempt failed')
    } finally {
      setBusy(false)
    }
  }

  const isOffline = status?.connectivityStatus === 'OFFLINE'

  return (
    <div className="edge-sync-workspace">
      {isOffline && (
        <div className="offline-alert-card">
          <CloudOff size={20} />
          <div>
            <strong>Offline mode active — operating autonomously on local hospital edge</strong>
            <p>
              Cloud connectivity is unavailable ({status?.lastError ?? 'unreachable'}). Local patient registration, EHR updates, and appointment operations continue saving to this hospital&apos;s PostgreSQL database and are queued safely in the local outbox. Cloud-dependent cross-hospital actions are restricted until connectivity resumes.
            </p>
          </div>
        </div>
      )}

      <section className="panel edge-identity-panel">
        <div className="edge-identity-main">
          <div className="edge-node-icon"><Server size={22} /></div>
          <div>
            <span className="eyebrow-label">LOCAL EDGE NODE</span>
            <h2>{status?.hospitalName ?? 'Loading edge node…'}</h2>
            <p className="edge-meta-ids">
              Hospital ID: <code>{status?.hospitalId ?? '—'}</code> · Node ID: <code>{status?.edgeNodeId ?? '—'}</code>
            </p>
          </div>
        </div>
        <div className="edge-identity-actions">
          <span className={`connectivity-badge connectivity-${(status?.connectivityStatus ?? 'unknown').toLowerCase()}`}>
            {status?.connectivityStatus === 'ONLINE' ? <Cloud size={14} /> : <CloudOff size={14} />}
            {status?.connectivityStatus ?? 'UNKNOWN'}
          </span>
          {isAdmin && (
            <button className="primary-button" disabled={busy} onClick={() => void syncNow()}>
              <RefreshCw size={15} className={busy ? 'spin' : ''} />
              {busy ? 'Checking…' : 'Sync now'}
            </button>
          )}
        </div>
      </section>

      <div className="metric-grid appointment-metrics">
        <article className="metric-card"><div><small>Local / Pending</small><strong>{status ? status.outbox.pending : '—'}</strong></div></article>
        <article className="metric-card"><div><small>Cloud-Confirmed</small><strong>{status ? status.outbox.synced : '—'}</strong></div></article>
        <article className="metric-card"><div><small>Processing</small><strong>{status ? status.outbox.processing : '—'}</strong></div></article>
        <article className="metric-card"><div><small>Failed</small><strong>{status ? status.outbox.failed : '—'}</strong></div></article>
        <article className="metric-card">
          <div>
            <small>Last Cloud Sync</small>
            <strong className="metric-timestamp">{status?.lastSyncAt ? new Date(status.lastSyncAt).toLocaleTimeString() : 'Never'}</strong>
          </div>
        </article>
      </div>

      <section className="panel edge-timestamps-panel">
        <dl className="detail-grid">
          <div><dt>Last connectivity check</dt><dd>{status?.lastCheckedAt ? new Date(status.lastCheckedAt).toLocaleString() : '—'}</dd></div>
          <div><dt>Last online</dt><dd>{status?.lastOnlineAt ? new Date(status.lastOnlineAt).toLocaleString() : '—'}</dd></div>
          <div><dt>Last offline</dt><dd>{status?.lastOfflineAt ? new Date(status.lastOfflineAt).toLocaleString() : '—'}</dd></div>
          <div><dt>Cloud sync target</dt><dd>{status?.cloudConfigured ? 'Configured (metadata ledger only — no PHI)' : 'Not configured'}</dd></div>
        </dl>
      </section>

      {canReadOutbox && (
        <section className="panel data-panel">
          <div className="table-toolbar">
            <div>
              <strong>Local synchronization outbox</strong>
              <small style={{ display: 'block', color: '#72847b' }}>
                {total} event{total === 1 ? '' : 's'} · Clinical PHI stays exclusively in this hospital&apos;s PostgreSQL database
              </small>
            </div>
            <div className="appointment-actions">
              <select value={filter} onChange={(e) => setFilter(e.target.value)}>
                <option value="">All statuses</option>
                <option value="PENDING">Pending (local only)</option>
                <option value="SYNCED">Synced (cloud-confirmed)</option>
                <option value="PROCESSING">Processing</option>
                <option value="FAILED">Failed</option>
              </select>
              <button className="icon-plain" aria-label="Refresh outbox" onClick={() => void load()}>
                <RefreshCw size={16} />
              </button>
            </div>
          </div>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Event</th>
                  <th>Entity</th>
                  <th>Data origin</th>
                  <th>Attempts</th>
                  <th>Created</th>
                  <th>Synced</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <strong>{row.event_type}</strong>
                      {row.last_error && <small className="outbox-error">{row.last_error}</small>}
                    </td>
                    <td><code>{row.entity_type}:{row.entity_id.slice(0, 8)}</code></td>
                    <td>
                      <span className={`status-tag outbox-tag-${row.status.toLowerCase()}`}>
                        {row.status === 'SYNCED' ? 'Cloud-confirmed' : row.status === 'PENDING' ? 'Local · Pending sync' : row.status}
                      </span>
                    </td>
                    <td>{row.attempts}</td>
                    <td>{new Date(row.created_at).toLocaleString()}</td>
                    <td>{row.synced_at ? new Date(row.synced_at).toLocaleString() : '—'}</td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={6} className="empty-table">No outbox events match the selected filter.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {!canReadOutbox && (
        <section className="panel edge-timestamps-panel">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <ShieldAlert size={18} />
            <span>Your account can view edge connectivity status above. Detailed outbox inspection is restricted to hospital staff.</span>
          </div>
        </section>
      )}
    </div>
  )
}
