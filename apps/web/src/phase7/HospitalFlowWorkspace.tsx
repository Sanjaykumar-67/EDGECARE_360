import { useCallback, useEffect, useState } from 'react'
import { Activity, AlertCircle, BedDouble, CalendarClock, Plus, RefreshCw, Repeat } from 'lucide-react'

type Props = { baseUrl: string; token: string; role: string; setError: (msg: string) => void }
type Tab = 'dashboard' | 'emergency' | 'beds' | 'admissions' | 'shifts'

type Dashboard = {
  emergency: { active_cases: number; waiting_cases: number; critical_cases: number; avg_wait_minutes: number; avg_response_minutes: number }
  beds: { total: number; available: number; occupied: number; reserved: number; cleaning: number; out_of_service: number; utilizationPercent: number }
  departmentWorkload: Array<{ id: string; name: string; active_emergency: number }>
  shiftsToday: number
}
type EmergencyCase = {
  id: string; case_code: string; patient_identifier: string | null; patient_first_name: string | null; patient_last_name: string | null
  is_unidentified: boolean; temp_patient_label: string | null; urgency_category: string; status: string
  assigned_doctor_id: string | null; assigned_doctor_name: string | null; department_name: string | null
  chief_complaint: string | null; wait_minutes: number; arrived_at: string
}
type Ward = { id: string; code: string; name: string; ward_type: string; capacity: number; bed_count: number; available_beds: number; occupied_beds: number }
type Bed = { id: string; ward_id: string; ward_name: string; bed_number: string; bed_type: string; status: string; occupant_first_name: string | null; occupant_last_name: string | null }
type Admission = {
  id: string; ward_name: string; bed_number: string; bed_type: string; status: string
  patient_first_name: string | null; patient_last_name: string | null; case_code: string | null; temp_patient_label: string | null; admitted_at: string; discharged_at: string | null
}
type Shift = { id: string; full_name: string; role_key: string; department_name: string | null; shift_date: string; starts_at: string; ends_at: string; shift_role: string; status: string }
type Opt = { id: string; full_name?: string; first_name?: string; last_name?: string; patient_identifier?: string; name?: string }

async function api<T>(base: string, path: string, token: string, init: RequestInit = {}): Promise<T> {
  const h = new Headers(init.headers)
  if (init.body && !h.has('content-type')) h.set('content-type', 'application/json')
  h.set('authorization', `Bearer ${token}`)
  const r = await fetch(`${base}/api/v1${path}`, { ...init, headers: h, credentials: 'include' })
  const b = r.status === 204 ? undefined : await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(b?.error?.message ?? `Request failed (${r.status})`)
  return b as T
}

export default function HospitalFlowWorkspace({ baseUrl, token, role, setError }: Props) {
  const isAdmin = role === 'hospital_admin'
  const isClinical = ['hospital_admin', 'doctor', 'nurse'].includes(role)
  const [tab, setTab] = useState<Tab>('dashboard')
  const [notice, setNotice] = useState('')
  const [dash, setDash] = useState<Dashboard | null>(null)
  const [cases, setCases] = useState<EmergencyCase[]>([])
  const [wards, setWards] = useState<Ward[]>([])
  const [beds, setBeds] = useState<Bed[]>([])
  const [admissions, setAdmissions] = useState<Admission[]>([])
  const [shifts, setShifts] = useState<Shift[]>([])
  const [doctors, setDoctors] = useState<Opt[]>([])
  const [patients, setPatients] = useState<Opt[]>([])
  const [departments, setDepartments] = useState<Opt[]>([])
  const [users, setUsers] = useState<Opt[]>([])

  const [caseForm, setCaseForm] = useState({ patientId: '', isUnidentified: false, tempPatientLabel: '', departmentId: '', urgencyCategory: 'UNASSIGNED', chiefComplaint: '' })
  const [wardForm, setWardForm] = useState({ code: '', name: '', wardType: 'GENERAL', capacity: 10, departmentId: '' })
  const [bedForm, setBedForm] = useState({ wardId: '', bedNumber: '', bedType: 'STANDARD' })
  const [admitForm, setAdmitForm] = useState({ patientId: '', emergencyCaseId: '', bedId: '', admissionReason: '' })
  const [transferTarget, setTransferTarget] = useState<Record<string, string>>({})
  const [shiftForm, setShiftForm] = useState({ userId: '', departmentId: '', shiftDate: new Date().toISOString().slice(0, 10), startsAt: '08:00', endsAt: '16:00', shiftRole: 'STAFF' })

  const loadAll = useCallback(async () => {
    try {
      const [d, ec, w, b, a, s] = await Promise.all([
        api<Dashboard>(baseUrl, '/hospitalflow/dashboard', token),
        api<{ data: EmergencyCase[] }>(baseUrl, '/hospitalflow/emergency-cases', token),
        api<{ data: Ward[] }>(baseUrl, '/hospitalflow/wards', token),
        api<{ data: Bed[] }>(baseUrl, '/hospitalflow/beds', token),
        api<{ data: Admission[] }>(baseUrl, '/hospitalflow/admissions', token),
        api<{ data: Shift[] }>(baseUrl, '/hospitalflow/shifts', token)
      ])
      setDash(d); setCases(ec.data); setWards(w.data); setBeds(b.data); setAdmissions(a.data); setShifts(s.data)
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to load HospitalFlow data') }
  }, [baseUrl, token, setError])

  useEffect(() => {
    void loadAll()
    void Promise.all([
      api<{ data: Opt[] }>(baseUrl, '/doctors', token),
      api<{ data: Opt[] }>(baseUrl, '/patients', token),
      api<{ data: Opt[] }>(baseUrl, '/admin/departments', token),
      ...(isAdmin ? [api<{ data: Opt[] }>(baseUrl, '/admin/users', token)] : [])
    ]).then(([docs, pats, depts, u]) => {
      setDoctors(docs.data); setPatients(pats.data); setDepartments(depts.data)
      if (u) setUsers(u.data)
    }).catch(() => undefined)
  }, [baseUrl, token, isAdmin, loadAll])

  const act = async (fn: () => Promise<unknown>, okMsg: string) => {
    setError(''); setNotice('')
    try { await fn(); setNotice(okMsg); await loadAll() }
    catch (e) { setError(e instanceof Error ? e.message : 'Action failed') }
  }

  const availableBeds = beds.filter((b) => b.status === 'AVAILABLE')

  return (
    <div className="edge-sync-workspace">
      <div className="patient-tabs appointment-tabs">
        <button className={tab === 'dashboard' ? 'patient-tab-active' : ''} onClick={() => setTab('dashboard')}><Activity size={15} />Dashboard</button>
        <button className={tab === 'emergency' ? 'patient-tab-active' : ''} onClick={() => setTab('emergency')}><AlertCircle size={15} />Emergency queue</button>
        <button className={tab === 'beds' ? 'patient-tab-active' : ''} onClick={() => setTab('beds')}><BedDouble size={15} />Wards &amp; beds</button>
        <button className={tab === 'admissions' ? 'patient-tab-active' : ''} onClick={() => setTab('admissions')}><Repeat size={15} />Admissions &amp; transfers</button>
        <button className={tab === 'shifts' ? 'patient-tab-active' : ''} onClick={() => setTab('shifts')}><CalendarClock size={15} />Staff shifts</button>
      </div>

      {notice && <div className="success-banner"><span>{notice}</span><button className="icon-plain" onClick={() => setNotice('')}>×</button></div>}

      {tab === 'dashboard' && (
        <>
          <div className="offline-alert-card" style={{ background: '#f2f8f5', borderColor: '#9bc8ba', color: '#1d725f' }}>
            <AlertCircle size={18} />
            <div><strong>Staff-confirmed workflow only</strong><p>Urgency categories and bed suggestions are entered/confirmed by authorized hospital staff. EdgeCare 360 does not perform automated clinical diagnosis or autonomous triage.</p></div>
          </div>
          <div className="metric-grid appointment-metrics">
            <article className="metric-card"><div><small>Active ER cases</small><strong>{dash?.emergency.active_cases ?? '—'}</strong></div></article>
            <article className="metric-card"><div><small>Critical</small><strong>{dash?.emergency.critical_cases ?? '—'}</strong></div></article>
            <article className="metric-card"><div><small>Avg wait (min)</small><strong>{dash?.emergency.avg_wait_minutes ?? '—'}</strong></div></article>
            <article className="metric-card"><div><small>Bed utilization</small><strong>{dash ? `${dash.beds.utilizationPercent}%` : '—'}</strong></div></article>
            <article className="metric-card"><div><small>Available beds</small><strong>{dash?.beds.available ?? '—'} / {dash?.beds.total ?? '—'}</strong></div></article>
          </div>
          <section className="panel data-panel">
            <div className="table-toolbar"><strong>Department emergency workload</strong><button className="icon-plain" onClick={() => void loadAll()}><RefreshCw size={16} /></button></div>
            <div className="table-wrap"><table><thead><tr><th>Department</th><th>Active emergency cases</th></tr></thead><tbody>
              {dash?.departmentWorkload.map((d) => <tr key={d.id}><td><strong>{d.name}</strong></td><td>{d.active_emergency}</td></tr>)}
              {(!dash || dash.departmentWorkload.length === 0) && <tr><td colSpan={2} className="empty-table">No active departments.</td></tr>}
            </tbody></table></div>
          </section>
        </>
      )}

      {tab === 'emergency' && (
        <>
          <section className="panel appointment-form-panel">
            <div className="panel-head"><div><h2>Register emergency case</h2><p>Associate a known patient or register as unidentified. Changes save locally and queue to the sync outbox.</p></div></div>
            <form className="form-grid" onSubmit={(e) => { e.preventDefault(); void act(() => api(baseUrl, '/hospitalflow/emergency-cases', token, { method: 'POST', body: JSON.stringify({ patientId: caseForm.isUnidentified ? undefined : (caseForm.patientId || undefined), isUnidentified: caseForm.isUnidentified, tempPatientLabel: caseForm.tempPatientLabel || undefined, departmentId: caseForm.departmentId || undefined, urgencyCategory: isClinical ? caseForm.urgencyCategory : 'UNASSIGNED', chiefComplaint: caseForm.chiefComplaint || undefined }) }), 'Emergency case registered locally.') }}>
              <label className="field-label">Patient<select disabled={caseForm.isUnidentified} value={caseForm.patientId} onChange={(e) => setCaseForm({ ...caseForm, patientId: e.target.value })}><option value="">Select patient</option>{patients.map((p) => <option key={p.id} value={p.id}>{p.first_name} {p.last_name} · {p.patient_identifier}</option>)}</select></label>
              <label className="field-label" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}><input type="checkbox" checked={caseForm.isUnidentified} onChange={(e) => setCaseForm({ ...caseForm, isUnidentified: e.target.checked })} />Unidentified patient</label>
              {caseForm.isUnidentified && <label className="field-label">Temporary label<input placeholder="e.g. Trauma-Male-1" value={caseForm.tempPatientLabel} onChange={(e) => setCaseForm({ ...caseForm, tempPatientLabel: e.target.value })} /></label>}
              <label className="field-label">Department<select value={caseForm.departmentId} onChange={(e) => setCaseForm({ ...caseForm, departmentId: e.target.value })}><option value="">Unassigned</option>{departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
              {isClinical && <label className="field-label">Staff-assigned urgency<select value={caseForm.urgencyCategory} onChange={(e) => setCaseForm({ ...caseForm, urgencyCategory: e.target.value })}><option value="UNASSIGNED">Unassigned</option><option value="CRITICAL">CRITICAL</option><option value="HIGH">HIGH</option><option value="MEDIUM">MEDIUM</option><option value="LOW">LOW</option></select></label>}
              <label className="field-label">Chief complaint<input value={caseForm.chiefComplaint} onChange={(e) => setCaseForm({ ...caseForm, chiefComplaint: e.target.value })} /></label>
              <button className="primary-button"><Plus size={15} />Register case</button>
            </form>
          </section>
          <section className="panel data-panel">
            <div className="table-toolbar"><strong>Emergency queue ({cases.length})</strong></div>
            <div className="table-wrap"><table><thead><tr><th>Code</th><th>Patient</th><th>Urgency</th><th>Status</th><th>Doctor</th><th>Wait (m)</th><th>Actions</th></tr></thead><tbody>
              {cases.map((c) => (
                <tr key={c.id}>
                  <td><code>{c.case_code}</code></td>
                  <td>{c.is_unidentified ? <em>{c.temp_patient_label ?? 'Unidentified'}</em> : `${c.patient_first_name ?? ''} ${c.patient_last_name ?? ''}`}</td>
                  <td><span className={`status-tag urgency-${c.urgency_category.toLowerCase()}`}>{c.urgency_category}</span></td>
                  <td><span className="status-tag">{c.status}</span></td>
                  <td>{c.assigned_doctor_name ?? '—'}</td>
                  <td>{c.wait_minutes}</td>
                  <td>{isClinical && (
                    <div className="appointment-row-actions">
                      <select defaultValue={c.assigned_doctor_id ?? ''} onChange={(e) => e.target.value && void act(() => api(baseUrl, `/hospitalflow/emergency-cases/${c.id}`, token, { method: 'PATCH', body: JSON.stringify({ assignedDoctorId: e.target.value, status: 'ASSIGNED' }) }), 'Doctor assigned.')}>
                        <option value="">Assign doctor</option>{doctors.map((d) => <option key={d.id} value={d.id}>{d.full_name}</option>)}
                      </select>
                      {c.status !== 'IN_TREATMENT' && c.status !== 'DISCHARGED' && <button className="text-action" onClick={() => void act(() => api(baseUrl, `/hospitalflow/emergency-cases/${c.id}`, token, { method: 'PATCH', body: JSON.stringify({ status: 'IN_TREATMENT' }) }), 'Case moved to treatment.')}>Treat</button>}
                      {c.status !== 'DISCHARGED' && <button className="text-action" onClick={() => void act(() => api(baseUrl, `/hospitalflow/emergency-cases/${c.id}`, token, { method: 'PATCH', body: JSON.stringify({ status: 'DISCHARGED' }) }), 'Case discharged.')}>Discharge</button>}
                    </div>
                  )}</td>
                </tr>
              ))}
              {cases.length === 0 && <tr><td colSpan={7} className="empty-table">No emergency cases in queue.</td></tr>}
            </tbody></table></div>
          </section>
        </>
      )}

      {tab === 'beds' && (
        <>
          {isAdmin && (
            <section className="panel appointment-form-panel">
              <div className="panel-head"><div><h2>Create ward / bed</h2><p>Hospital-local ward and bed inventory.</p></div></div>
              <form className="inline-form" onSubmit={(e) => { e.preventDefault(); void act(() => api(baseUrl, '/hospitalflow/wards', token, { method: 'POST', body: JSON.stringify({ ...wardForm, capacity: Number(wardForm.capacity), departmentId: wardForm.departmentId || undefined }) }), 'Ward created.') }}>
                <input required placeholder="Ward code" value={wardForm.code} onChange={(e) => setWardForm({ ...wardForm, code: e.target.value })} />
                <input required placeholder="Ward name" value={wardForm.name} onChange={(e) => setWardForm({ ...wardForm, name: e.target.value })} />
                <select value={wardForm.wardType} onChange={(e) => setWardForm({ ...wardForm, wardType: e.target.value })}><option>GENERAL</option><option>ICU</option><option>EMERGENCY</option><option>PEDIATRIC</option><option>SURGICAL</option><option>ISOLATION</option></select>
                <input type="number" min="1" value={wardForm.capacity} onChange={(e) => setWardForm({ ...wardForm, capacity: Number(e.target.value) })} style={{ width: 80 }} />
                <button className="primary-button">Add ward</button>
              </form>
              <form className="inline-form" style={{ marginTop: 10 }} onSubmit={(e) => { e.preventDefault(); void act(() => api(baseUrl, '/hospitalflow/beds', token, { method: 'POST', body: JSON.stringify(bedForm) }), 'Bed created.') }}>
                <select required value={bedForm.wardId} onChange={(e) => setBedForm({ ...bedForm, wardId: e.target.value })}><option value="">Select ward</option>{wards.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>
                <input required placeholder="Bed number (e.g. A-101)" value={bedForm.bedNumber} onChange={(e) => setBedForm({ ...bedForm, bedNumber: e.target.value })} />
                <select value={bedForm.bedType} onChange={(e) => setBedForm({ ...bedForm, bedType: e.target.value })}><option>STANDARD</option><option>ICU</option><option>EMERGENCY</option><option>VENTILATOR</option><option>ISOLATION</option><option>PEDIATRIC</option></select>
                <button className="primary-button">Add bed</button>
              </form>
            </section>
          )}
          <section className="panel data-panel">
            <div className="table-toolbar"><strong>Bed availability ({beds.length} beds across {wards.length} wards)</strong></div>
            <div className="table-wrap"><table><thead><tr><th>Ward</th><th>Bed</th><th>Type</th><th>Status</th><th>Occupant</th><th>Action</th></tr></thead><tbody>
              {beds.map((b) => (
                <tr key={b.id}>
                  <td>{b.ward_name}</td><td><strong>{b.bed_number}</strong></td><td>{b.bed_type}</td>
                  <td><span className={`status-tag bed-tag-${b.status.toLowerCase()}`}>{b.status}</span></td>
                  <td>{b.occupant_first_name ? `${b.occupant_first_name} ${b.occupant_last_name}` : '—'}</td>
                  <td>{isClinical && b.status !== 'OCCUPIED' && (
                    <select value={b.status} onChange={(e) => void act(() => api(baseUrl, `/hospitalflow/beds/${b.id}/status`, token, { method: 'PATCH', body: JSON.stringify({ status: e.target.value }) }), 'Bed status updated.')}>
                      <option>AVAILABLE</option><option>RESERVED</option><option>CLEANING</option><option>OUT_OF_SERVICE</option>
                    </select>
                  )}</td>
                </tr>
              ))}
              {beds.length === 0 && <tr><td colSpan={6} className="empty-table">No beds configured yet.</td></tr>}
            </tbody></table></div>
          </section>
        </>
      )}

      {tab === 'admissions' && (
        <>
          {isClinical && (
            <section className="panel appointment-form-panel">
              <div className="panel-head"><div><h2>Admit patient (staff-confirmed)</h2><p>Transactional row-locked allocation prevents double-booking the same bed.</p></div></div>
              <form className="form-grid" onSubmit={(e) => { e.preventDefault(); void act(() => api(baseUrl, '/hospitalflow/admissions', token, { method: 'POST', body: JSON.stringify({ patientId: admitForm.patientId || undefined, emergencyCaseId: admitForm.emergencyCaseId || undefined, bedId: admitForm.bedId, admissionReason: admitForm.admissionReason || undefined, staffConfirmed: true }) }), 'Patient admitted and bed marked OCCUPIED.') }}>
                <label className="field-label">Patient<select value={admitForm.patientId} onChange={(e) => setAdmitForm({ ...admitForm, patientId: e.target.value })}><option value="">Select patient</option>{patients.map((p) => <option key={p.id} value={p.id}>{p.first_name} {p.last_name}</option>)}</select></label>
                <label className="field-label">ER Case (optional)<select value={admitForm.emergencyCaseId} onChange={(e) => setAdmitForm({ ...admitForm, emergencyCaseId: e.target.value })}><option value="">None</option>{cases.filter((c) => !['ADMITTED','DISCHARGED','CLOSED'].includes(c.status)).map((c) => <option key={c.id} value={c.id}>{c.case_code}</option>)}</select></label>
                <label className="field-label">Available bed<select required value={admitForm.bedId} onChange={(e) => setAdmitForm({ ...admitForm, bedId: e.target.value })}><option value="">Select bed</option>{availableBeds.map((b) => <option key={b.id} value={b.id}>{b.ward_name} · {b.bed_number} ({b.bed_type})</option>)}</select></label>
                <label className="field-label">Reason<input value={admitForm.admissionReason} onChange={(e) => setAdmitForm({ ...admitForm, admissionReason: e.target.value })} /></label>
                <button className="primary-button">Confirm admission</button>
              </form>
            </section>
          )}
          <section className="panel data-panel">
            <div className="table-toolbar"><strong>Admissions &amp; transfer history ({admissions.length})</strong></div>
            <div className="table-wrap"><table><thead><tr><th>Patient / Case</th><th>Ward &amp; Bed</th><th>Status</th><th>Admitted</th><th>Actions</th></tr></thead><tbody>
              {admissions.map((a) => (
                <tr key={a.id}>
                  <td>{a.patient_first_name ? `${a.patient_first_name} ${a.patient_last_name}` : (a.temp_patient_label ?? a.case_code ?? '—')}</td>
                  <td>{a.ward_name} · <strong>{a.bed_number}</strong></td>
                  <td><span className="status-tag">{a.status}</span></td>
                  <td>{new Date(a.admitted_at).toLocaleString()}</td>
                  <td>{isClinical && a.status === 'ACTIVE' && (
                    <div className="appointment-row-actions">
                      <select value={transferTarget[a.id] ?? ''} onChange={(e) => setTransferTarget({ ...transferTarget, [a.id]: e.target.value })}><option value="">Transfer to…</option>{availableBeds.map((b) => <option key={b.id} value={b.id}>{b.ward_name} · {b.bed_number}</option>)}</select>
                      <button className="text-action" disabled={!transferTarget[a.id]} onClick={() => void act(() => api(baseUrl, `/hospitalflow/admissions/${a.id}/transfer`, token, { method: 'POST', body: JSON.stringify({ toBedId: transferTarget[a.id], reason: 'Staff-initiated transfer' }) }), 'Patient transferred atomically.')}>Transfer</button>
                      <button className="text-action text-action-danger" onClick={() => void act(() => api(baseUrl, `/hospitalflow/admissions/${a.id}/discharge`, token, { method: 'POST', body: JSON.stringify({ dischargeNotes: 'Discharged via HospitalFlow' }) }), 'Patient discharged; bed set to CLEANING.')}>Discharge</button>
                    </div>
                  )}</td>
                </tr>
              ))}
              {admissions.length === 0 && <tr><td colSpan={5} className="empty-table">No admissions recorded.</td></tr>}
            </tbody></table></div>
          </section>
        </>
      )}

      {tab === 'shifts' && (
        <>
          {isAdmin && (
            <section className="panel appointment-form-panel">
              <div className="panel-head"><div><h2>Schedule staff shift</h2></div></div>
              <form className="inline-form" onSubmit={(e) => { e.preventDefault(); void act(() => api(baseUrl, '/hospitalflow/shifts', token, { method: 'POST', body: JSON.stringify({ ...shiftForm, departmentId: shiftForm.departmentId || undefined }) }), 'Shift scheduled.') }}>
                <select required value={shiftForm.userId} onChange={(e) => setShiftForm({ ...shiftForm, userId: e.target.value })}><option value="">Select staff</option>{users.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}</select>
                <select value={shiftForm.departmentId} onChange={(e) => setShiftForm({ ...shiftForm, departmentId: e.target.value })}><option value="">Department</option>{departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>
                <input type="date" required value={shiftForm.shiftDate} onChange={(e) => setShiftForm({ ...shiftForm, shiftDate: e.target.value })} />
                <input type="time" required value={shiftForm.startsAt} onChange={(e) => setShiftForm({ ...shiftForm, startsAt: e.target.value })} />
                <input type="time" required value={shiftForm.endsAt} onChange={(e) => setShiftForm({ ...shiftForm, endsAt: e.target.value })} />
                <button className="primary-button">Add shift</button>
              </form>
            </section>
          )}
          <section className="panel data-panel">
            <div className="table-toolbar"><strong>Staff shifts ({shifts.length})</strong></div>
            <div className="table-wrap"><table><thead><tr><th>Staff</th><th>Department</th><th>Date</th><th>Hours</th><th>Status</th></tr></thead><tbody>
              {shifts.map((s) => (
                <tr key={s.id}><td><strong>{s.full_name}</strong></td><td>{s.department_name ?? '—'}</td><td>{s.shift_date.slice(0, 10)}</td><td>{s.starts_at.slice(0, 5)}–{s.ends_at.slice(0, 5)}</td><td><span className="status-tag">{s.status}</span></td></tr>
              ))}
              {shifts.length === 0 && <tr><td colSpan={5} className="empty-table">No shifts scheduled.</td></tr>}
            </tbody></table></div>
          </section>
        </>
      )}
    </div>
  )
}
