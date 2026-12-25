import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, Check, Cloud, CloudOff, FileSearch, GitCompare, RefreshCw, ShieldCheck, X } from 'lucide-react'

type Props = { baseUrl: string; token: string; role: string; hospitalId?: string; setError: (msg: string) => void }
type Tab = 'sync' | 'conflicts' | 'exchange' | 'consents'

type EdgeStatus = {
  edgeNodeId: string; hospitalId: string; hospitalName: string
  connectivityStatus: 'ONLINE' | 'OFFLINE' | 'UNKNOWN'
  lastSyncAt: string | null; oldestPendingAgeSeconds: number | null; lastError: string | null
  outbox: { pending: number; processing: number; synced: number; failed: number; conflict: number }
}
type OutboxRow = {
  id: string; entity_type: string; entity_id: string; event_type: string; record_version: number
  base_version: number | null; status: string; ack_status: string | null; attempts: number
  last_error_code: string | null; last_error: string | null; created_at: string; synced_at: string | null
}
type ConflictRow = {
  id: string; event_id: string; entity_type: string; entity_id: string
  current_version: number; incoming_version: number; base_version: number | null
  current_snapshot: Record<string, unknown>; incoming_snapshot: Record<string, unknown>
  reason: string; status: string; resolution_note: string | null; resolved_by: string | null; created_at: string
}
type MpiRow = {
  global_patient_id: string; hospital_id: string; hospital_name: string
  local_patient_id: string; local_patient_identifier: string; display_initials: string | null
  birth_year: number | null; gender: string | null; identity_status: string; record_version: number
}
type ConsentRow = {
  id: string; patient_id: string; patient_identifier: string; first_name: string; last_name: string
  grantee_hospital_id: string; scope: string[]; purpose: string; status: string; expires_at: string | null; created_at: string
}
type PatientOpt = { id: string; patient_identifier: string; first_name: string; last_name: string }
type ExchangeResult = { exchangeOutcome: string; consentId: string; grantedScope: string[]; record: Record<string, unknown> }

const hospitals = [
  { id: '10000000-0000-4000-8000-000000000001', name: 'Hospital A (Northstar General)' },
  { id: '10000000-0000-4000-8000-000000000002', name: 'Hospital B (Riverside Medical)' },
  { id: '10000000-0000-4000-8000-000000000003', name: 'Hospital C (Hillview Hospital)' }
]
const scopes = ['demographics', 'encounters', 'prescriptions', 'appointments'] as const

async function api<T>(base: string, path: string, token: string, init: RequestInit = {}): Promise<T> {
  const h = new Headers(init.headers)
  if (init.body && !h.has('content-type')) h.set('content-type', 'application/json')
  h.set('authorization', `Bearer ${token}`)
  const r = await fetch(`${base}/api/v1${path}`, { ...init, headers: h, credentials: 'include' })
  const b = r.status === 204 ? undefined : await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(b?.error?.message ?? `Request failed (${r.status})`)
  return b as T
}

export default function MedSyncWorkspace({ baseUrl, token, role, hospitalId, setError }: Props) {
  const isAdmin = role === 'hospital_admin'
  const canExchange = ['hospital_admin', 'doctor'].includes(role)
  const canConsent = ['hospital_admin', 'doctor', 'receptionist'].includes(role)

  const [tab, setTab] = useState<Tab>('sync')
  const [notice, setNotice] = useState('')
  const [status, setStatus] = useState<EdgeStatus | null>(null)
  const [outbox, setOutbox] = useState<OutboxRow[]>([])
  const [outboxFilter, setOutboxFilter] = useState('')
  const [conflicts, setConflicts] = useState<ConflictRow[]>([])
  const [noteById, setNoteById] = useState<Record<string, string>>({})
  const [searchQ, setSearchQ] = useState('')
  const [mpiRows, setMpiRows] = useState<MpiRow[]>([])
  const [exchangePurpose, setExchangePurpose] = useState('continuity_of_care')
  const [exchangeScope, setExchangeScope] = useState<string[]>(['demographics', 'encounters'])
  const [sharedRecord, setSharedRecord] = useState<ExchangeResult | null>(null)
  const [consents, setConsents] = useState<ConsentRow[]>([])
  const [patients, setPatients] = useState<PatientOpt[]>([])
  const [consentForm, setConsentForm] = useState({ patientId: '', granteeHospitalId: hospitals.find((h) => h.id !== hospitalId)?.id ?? hospitals[0].id, purpose: 'continuity_of_care', scope: ['demographics', 'encounters'] as string[] })

  const loadSync = useCallback(async () => {
    try {
      const s = await api<EdgeStatus>(baseUrl, '/edge/status', token)
      setStatus(s)
      const q = outboxFilter ? `?status=${outboxFilter}&limit=50` : '?limit=50'
      const o = await api<{ data: OutboxRow[] }>(baseUrl, `/edge/outbox${q}`, token)
      setOutbox(o.data)
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to load sync status') }
  }, [baseUrl, token, outboxFilter, setError])

  const loadConflicts = useCallback(async () => {
    if (!canExchange) return
    try {
      const c = await api<{ data: ConflictRow[] }>(baseUrl, '/edge/conflicts', token)
      setConflicts(c.data)
    } catch (e) { setError(e instanceof Error ? e.message : 'Conflicts unavailable') }
  }, [baseUrl, token, canExchange, setError])

  const loadConsents = useCallback(async () => {
    if (!canConsent) return
    try {
      const [c, p] = await Promise.all([
        api<{ data: ConsentRow[] }>(baseUrl, '/edge/consents', token),
        api<{ data: PatientOpt[] }>(baseUrl, '/patients', token)
      ])
      setConsents(c.data)
      setPatients(p.data)
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to load consents') }
  }, [baseUrl, token, canConsent, setError])

  useEffect(() => {
    if (tab === 'sync') void loadSync()
    if (tab === 'conflicts') void loadConflicts()
    if (tab === 'consents') void loadConsents()
  }, [tab, loadSync, loadConflicts, loadConsents])

  const runSearch = async (e: React.FormEvent) => {
    e.preventDefault(); setError(''); setSharedRecord(null)
    try {
      const r = await api<{ data: MpiRow[] }>(baseUrl, `/edge/exchange/search?q=${encodeURIComponent(searchQ)}`, token)
      setMpiRows(r.data)
    } catch (err) { setError(err instanceof Error ? err.message : 'Cross-hospital search failed') }
  }

  const requestRecord = async (row: MpiRow) => {
    setError(''); setNotice(''); setSharedRecord(null)
    try {
      const r = await api<ExchangeResult>(baseUrl, '/edge/exchange/request', token, {
        method: 'POST',
        body: JSON.stringify({
          sourceHospitalId: row.hospital_id,
          localPatientId: row.local_patient_id,
          purpose: exchangePurpose,
          requestedScope: exchangeScope
        })
      })
      setSharedRecord(r)
      setNotice('Consent verified and permitted record categories retrieved.')
    } catch (err) { setError(err instanceof Error ? err.message : 'Record exchange denied') }
  }

  const resolveConflict = async (id: string, decision: 'RESOLVED' | 'REJECTED') => {
    const resolutionNote = (noteById[id] ?? '').trim()
    if (resolutionNote.length < 3) { setError('Enter a resolution note (min 3 characters).'); return }
    setError(''); setNotice('')
    try {
      await api(baseUrl, `/edge/conflicts/${id}/resolve`, token, { method: 'POST', body: JSON.stringify({ decision, resolutionNote }) })
      setNotice(`Conflict marked ${decision}.`)
      await loadConflicts()
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not resolve conflict') }
  }

  const createConsent = async (e: React.FormEvent) => {
    e.preventDefault(); setError(''); setNotice('')
    try {
      await api(baseUrl, '/edge/consents', token, { method: 'POST', body: JSON.stringify(consentForm) })
      setNotice('Consent created and queued for cloud sync.')
      await loadConsents()
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not create consent') }
  }

  const revokeConsent = async (id: string) => {
    setError(''); setNotice('')
    try {
      await api(baseUrl, `/edge/consents/${id}/revoke`, token, { method: 'PATCH' })
      setNotice('Consent revoked and queued for cloud sync.')
      await loadConsents()
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not revoke consent') }
  }

  const retryEvent = async (id: string) => {
    setError(''); setNotice('')
    try {
      await api(baseUrl, `/edge/outbox/${id}/retry`, token, { method: 'POST' })
      setNotice('Event requeued for safe retry with preserved event ID.')
      await loadSync()
    } catch (err) { setError(err instanceof Error ? err.message : 'Retry failed') }
  }

  const toggleScope = (list: string[], value: string, setter: (next: string[]) => void) => {
    setter(list.includes(value) ? list.filter((x) => x !== value) : [...list, value])
  }

  return (
    <div className="edge-sync-workspace">
      <div className="patient-tabs appointment-tabs">
        <button className={tab === 'sync' ? 'patient-tab-active' : ''} onClick={() => setTab('sync')}><RefreshCw size={15} />Sync dashboard</button>
        {canExchange && <button className={tab === 'conflicts' ? 'patient-tab-active' : ''} onClick={() => setTab('conflicts')}><GitCompare size={15} />Conflict review</button>}
        {canExchange && <button className={tab === 'exchange' ? 'patient-tab-active' : ''} onClick={() => setTab('exchange')}><FileSearch size={15} />Cross-hospital exchange</button>}
        {canConsent && <button className={tab === 'consents' ? 'patient-tab-active' : ''} onClick={() => setTab('consents')}><ShieldCheck size={15} />Consent management</button>}
      </div>

      {notice && <div className="success-banner"><span>{notice}</span><button className="icon-plain" onClick={() => setNotice('')}>×</button></div>}

      {tab === 'sync' && (
        <>
          <div className="metric-grid appointment-metrics">
            <article className="metric-card"><div><small>Pending</small><strong>{status?.outbox.pending ?? '—'}</strong></div></article>
            <article className="metric-card"><div><small>Synced</small><strong>{status?.outbox.synced ?? '—'}</strong></div></article>
            <article className="metric-card"><div><small>Failed</small><strong>{status?.outbox.failed ?? '—'}</strong></div></article>
            <article className="metric-card"><div><small>Conflicts</small><strong>{status?.outbox.conflict ?? '—'}</strong></div></article>
            <article className="metric-card">
              <div>
                <small>Node state</small>
                <span className={`connectivity-badge connectivity-${(status?.connectivityStatus ?? 'unknown').toLowerCase()}`}>
                  {status?.connectivityStatus === 'ONLINE' ? <Cloud size={12} /> : <CloudOff size={12} />}{status?.connectivityStatus ?? 'UNKNOWN'}
                </span>
              </div>
            </article>
          </div>
          <section className="panel data-panel">
            <div className="table-toolbar">
              <strong>Outbox events (pending, failed, conflict, synced)</strong>
              <div className="appointment-actions">
                <select value={outboxFilter} onChange={(e) => setOutboxFilter(e.target.value)}>
                  <option value="">All</option><option value="PENDING">PENDING</option><option value="FAILED">FAILED</option>
                  <option value="CONFLICT">CONFLICT</option><option value="SYNCED">SYNCED</option>
                </select>
                {isAdmin && <button className="primary-button" onClick={() => void api(baseUrl, '/edge/sync-now', token, { method: 'POST' }).then(loadSync).catch((e) => setError(e.message))}>Sync now</button>}
              </div>
            </div>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Event</th><th>Entity / Ver</th><th>Status / Ack</th><th>Attempts</th><th>Created</th><th>Action</th></tr></thead>
                <tbody>
                  {outbox.map((row) => (
                    <tr key={row.id}>
                      <td><strong>{row.event_type}</strong>{row.last_error && <small className="outbox-error">{row.last_error_code}: {row.last_error}</small>}</td>
                      <td><code>{row.entity_type}:{row.entity_id.slice(0, 8)}</code> · v{row.record_version}</td>
                      <td><span className={`status-tag outbox-tag-${row.status.toLowerCase()}`}>{row.status}{row.ack_status ? ` · ${row.ack_status}` : ''}</span></td>
                      <td>{row.attempts}</td>
                      <td>{new Date(row.created_at).toLocaleString()}</td>
                      <td>{isAdmin && row.status === 'FAILED' && <button className="text-action" onClick={() => void retryEvent(row.id)}>Retry</button>}</td>
                    </tr>
                  ))}
                  {outbox.length === 0 && <tr><td colSpan={6} className="empty-table">No events found.</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {tab === 'conflicts' && (
        <section className="panel appointment-form-panel">
          <div className="panel-head"><div><h2>Version conflict review</h2><p>Conflicting updates are preserved side-by-side and never silently overwritten.</p></div></div>
          {conflicts.length === 0 && <div className="empty-table">No conflicts recorded for this hospital.</div>}
          <div className="availability-list">
            {conflicts.map((c) => (
              <div className="conflict-card" key={c.id}>
                <div className="conflict-head">
                  <strong><AlertTriangle size={15} /> {c.entity_type}:{c.entity_id.slice(0, 8)} · {c.reason}</strong>
                  <span className={`status-tag status-tag-${c.status.toLowerCase()}`}>{c.status}</span>
                </div>
                <div className="conflict-compare">
                  <div><small>Cloud current (v{c.current_version})</small><pre>{JSON.stringify(c.current_snapshot, null, 2)}</pre></div>
                  <div><small>Incoming edge event (v{c.incoming_version})</small><pre>{JSON.stringify(c.incoming_snapshot, null, 2)}</pre></div>
                </div>
                {c.status === 'OPEN' && isAdmin && (
                  <div className="inline-form">
                    <input placeholder="Resolution note (audited)" value={noteById[c.id] ?? ''} onChange={(e) => setNoteById({ ...noteById, [c.id]: e.target.value })} />
                    <button className="primary-button" onClick={() => void resolveConflict(c.id, 'RESOLVED')}><Check size={14} />Mark resolved</button>
                    <button className="secondary-button text-action-danger" onClick={() => void resolveConflict(c.id, 'REJECTED')}><X size={14} />Reject</button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {tab === 'exchange' && (
        <section className="panel appointment-form-panel">
          <div className="panel-head"><div><h2>Cross-hospital patient search &amp; exchange</h2><p>Searches minimal MPI metadata only. Clinical records require active consent at both cloud and source edge.</p></div></div>
          <form className="inline-form" onSubmit={(e) => void runSearch(e)}>
            <input placeholder="External patient ID or initials..." value={searchQ} onChange={(e) => setSearchQ(e.target.value)} />
            <input placeholder="Purpose (e.g. continuity_of_care)" value={exchangePurpose} onChange={(e) => setExchangePurpose(e.target.value)} required />
            <div className="scope-pills">
              {scopes.map((s) => (
                <button type="button" key={s} className={`slot-chip ${exchangeScope.includes(s) ? 'slot-chip-selected' : ''}`} onClick={() => toggleScope(exchangeScope, s, setExchangeScope)}>{s}</button>
              ))}
            </div>
            <button className="primary-button">Search MPI</button>
          </form>
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table>
              <thead><tr><th>Identifier</th><th>Hospital</th><th>Initials / DOB Year</th><th>Identity status</th><th>Action</th></tr></thead>
              <tbody>
                {mpiRows.map((m) => (
                  <tr key={`${m.hospital_id}-${m.local_patient_id}`}>
                    <td><code>{m.local_patient_identifier}</code></td>
                    <td>{m.hospital_name}</td>
                    <td>{m.display_initials ?? '—'} · {m.birth_year ?? '—'} ({m.gender ?? 'unknown'})</td>
                    <td><span className="status-tag">{m.identity_status}</span></td>
                    <td><button className="primary-button" onClick={() => void requestRecord(m)}>Request record</button></td>
                  </tr>
                ))}
                {mpiRows.length === 0 && <tr><td colSpan={5} className="empty-table">No external patients matched. Run a search above.</td></tr>}
              </tbody>
            </table>
          </div>
          {sharedRecord && (
            <div className="shared-record-box">
              <h3>Shared record (consent-verified: {sharedRecord.grantedScope.join(', ')})</h3>
              <pre>{JSON.stringify(sharedRecord.record, null, 2)}</pre>
            </div>
          )}
        </section>
      )}

      {tab === 'consents' && (
        <section className="panel appointment-form-panel">
          <div className="panel-head"><div><h2>Patient consent management</h2><p>Create or revoke purpose-bound sharing consents. Syncs transactionally via local outbox.</p></div></div>
          <form className="form-grid" onSubmit={(e) => void createConsent(e)}>
            <label className="field-label">Patient<select required value={consentForm.patientId} onChange={(e) => setConsentForm({ ...consentForm, patientId: e.target.value })}><option value="">Select patient</option>{patients.map((p) => <option key={p.id} value={p.id}>{p.first_name} {p.last_name} · {p.patient_identifier}</option>)}</select></label>
            <label className="field-label">Grantee hospital<select value={consentForm.granteeHospitalId} onChange={(e) => setConsentForm({ ...consentForm, granteeHospitalId: e.target.value })}>{hospitals.filter((h) => h.id !== hospitalId).map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}</select></label>
            <label className="field-label">Purpose<input required value={consentForm.purpose} onChange={(e) => setConsentForm({ ...consentForm, purpose: e.target.value })} /></label>
            <div className="slot-picker-block">
              <div className="scope-pills">
                {scopes.map((s) => (
                  <button type="button" key={s} className={`slot-chip ${consentForm.scope.includes(s) ? 'slot-chip-selected' : ''}`} onClick={() => toggleScope(consentForm.scope, s, (next) => setConsentForm({ ...consentForm, scope: next }))}>{s}</button>
                ))}
              </div>
            </div>
            <button className="primary-button" disabled={consentForm.scope.length === 0}>Grant consent</button>
          </form>
          <div className="table-wrap" style={{ marginTop: 14 }}>
            <table>
              <thead><tr><th>Patient</th><th>Grantee</th><th>Purpose</th><th>Scope</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>
                {consents.map((c) => (
                  <tr key={c.id}>
                    <td><strong>{c.first_name} {c.last_name}</strong><small style={{ display: 'block' }}>{c.patient_identifier}</small></td>
                    <td>{hospitals.find((h) => h.id === c.grantee_hospital_id)?.name ?? c.grantee_hospital_id.slice(0, 8)}</td>
                    <td>{c.purpose}</td>
                    <td>{c.scope.join(', ')}</td>
                    <td><span className={`status-tag status-tag-${c.status.toLowerCase()}`}>{c.status}</span></td>
                    <td>{c.status === 'ACTIVE' && <button className="text-action text-action-danger" onClick={() => void revokeConsent(c.id)}>Revoke</button>}</td>
                  </tr>
                ))}
                {consents.length === 0 && <tr><td colSpan={6} className="empty-table">No consents created yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  )
}
