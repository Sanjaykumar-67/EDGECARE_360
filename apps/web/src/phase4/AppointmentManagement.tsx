import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  CalendarDays, Check, ChevronLeft, ChevronRight, Clock3, Eye, Link2,
  Pencil, Plus, RefreshCw, Search, Trash2, X
} from 'lucide-react'

type Props = {
  baseUrl: string
  token: string
  role: string
  userId: string
  setError: (message: string) => void
}

type Appointment = {
  id: string
  patient_id: string
  doctor_id: string
  department_id: string
  starts_at: string
  ends_at: string
  duration_minutes: number
  status: string
  reason?: string | null
  version?: number
  patient_identifier?: string
  patient_first_name?: string
  patient_last_name?: string
  patient_phone?: string | null
  patient_email?: string | null
  doctor_name?: string
  department_name?: string
}

type HistoryEntry = {
  id: string
  action: string
  previous_status: string | null
  new_status: string | null
  reason: string | null
  actor_user_id: string | null
  actor_name: string | null
  created_at: string
}

type Summary = {
  today: number
  upcoming: number
  completed: number
  cancelled: number
  inProgress: number
  scheduled: number
  confirmed: number
  checkedIn: number
  noShow: number
}

type Option = {
  id: string
  full_name?: string
  first_name?: string
  last_name?: string
  patient_identifier?: string
  name?: string
  email?: string
  role_key?: string
  department_id?: string | null
  department_name?: string | null
  specialty?: string | null
  status?: string
}

type Availability = {
  id: string
  doctor_id?: string
  department_id: string
  weekday: number
  starts_at: string
  ends_at: string
  department_name?: string
  status: 'active' | 'inactive'
}

type PatientLink = {
  id: string
  patient_id: string
  user_id: string
  patient_identifier: string
  patient_first_name: string
  patient_last_name: string
  patient_email: string
  user_full_name: string
  user_email: string
  created_at: string
}

type ActiveTab = 'schedule' | 'book' | 'availability' | 'links'

const weekdayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const allStatuses = ['SCHEDULED', 'CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'NO_SHOW'] as const

async function api<T>(base: string, path: string, token: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json')
  headers.set('authorization', `Bearer ${token}`)
  const response = await fetch(`${base}/api/v1${path}`, { ...init, headers, credentials: 'include' })
  const body = response.status === 204 ? undefined : await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body?.error?.message ?? `Request failed (${response.status})`)
  return body as T
}

function utcDateValue(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function utcDateRange(day: string, week: boolean): { from: string; to: string; days: string[] } {
  const from = new Date(`${day}T00:00:00.000Z`)
  if (week) {
    const shift = (from.getUTCDay() + 6) % 7
    from.setUTCDate(from.getUTCDate() - shift)
  }
  const count = week ? 7 : 1
  const to = new Date(from)
  to.setUTCDate(to.getUTCDate() + count)
  const days: string[] = []
  for (let i = 0; i < count; i += 1) {
    const d = new Date(from)
    d.setUTCDate(d.getUTCDate() + i)
    days.push(utcDateValue(d))
  }
  return { from: from.toISOString(), to: to.toISOString(), days }
}

function shiftDate(day: string, deltaDays: number): string {
  const d = new Date(`${day}T00:00:00.000Z`)
  d.setUTCDate(d.getUTCDate() + deltaDays)
  return utcDateValue(d)
}

function formatUtcTime(iso: string): string {
  return `${new Date(iso).toISOString().slice(11, 16)} UTC`
}

function timeToMinutes(hhmm: string): number {
  const [h, m] = hhmm.slice(0, 5).split(':').map(Number)
  return h * 60 + m
}

function minutesToTime(total: number): string {
  const h = String(Math.floor(total / 60)).padStart(2, '0')
  const m = String(total % 60).padStart(2, '0')
  return `${h}:${m}`
}

function roleNextStatuses(role: string, current: string): string[] {
  if (role === 'hospital_admin') {
    return ({
      SCHEDULED: ['CONFIRMED', 'NO_SHOW'],
      CONFIRMED: ['CHECKED_IN', 'NO_SHOW'],
      CHECKED_IN: ['IN_PROGRESS', 'NO_SHOW'],
      IN_PROGRESS: ['COMPLETED']
    }[current] ?? [])
  }
  if (role === 'receptionist') {
    return ({
      SCHEDULED: ['CONFIRMED'],
      CONFIRMED: ['CHECKED_IN', 'NO_SHOW'],
      CHECKED_IN: ['NO_SHOW']
    }[current] ?? [])
  }
  if (role === 'nurse') {
    return ({
      CONFIRMED: ['CHECKED_IN'],
      CHECKED_IN: ['IN_PROGRESS']
    }[current] ?? [])
  }
  if (role === 'doctor') {
    return ({
      SCHEDULED: ['CONFIRMED'],
      CONFIRMED: ['CHECKED_IN', 'IN_PROGRESS'],
      CHECKED_IN: ['IN_PROGRESS'],
      IN_PROGRESS: ['COMPLETED']
    }[current] ?? [])
  }
  return []
}

function roleCanCancel(role: string, status: string): boolean {
  if (role === 'hospital_admin' || role === 'receptionist') {
    return ['SCHEDULED', 'CONFIRMED', 'CHECKED_IN'].includes(status)
  }
  if (role === 'patient') {
    return ['SCHEDULED', 'CONFIRMED'].includes(status)
  }
  return false
}

export default function AppointmentManagement({ baseUrl, token, role, userId, setError }: Props) {
  const isPatient = role === 'patient'
  const isDoctor = role === 'doctor'
  const isAdmin = role === 'hospital_admin'
  const canBook = ['hospital_admin', 'receptionist'].includes(role)
  const canManageAvailability = ['hospital_admin', 'doctor'].includes(role)

  const [tab, setTab] = useState<ActiveTab>('schedule')
  const [day, setDay] = useState(utcDateValue(new Date()))
  const [weekly, setWeekly] = useState(false)
  const [doctorFilter, setDoctorFilter] = useState(isDoctor ? userId : '')
  const [departmentFilter, setDepartmentFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)

  const [summary, setSummary] = useState<Summary | null>(null)
  const [appointments, setAppointments] = useState<Appointment[]>([])
  const [patientHistoryAppointments, setPatientHistoryAppointments] = useState<Appointment[]>([])
  const [total, setTotal] = useState(0)

  const [doctors, setDoctors] = useState<Option[]>([])
  const [patients, setPatients] = useState<Option[]>([])
  const [departments, setDepartments] = useState<Option[]>([])
  const [staffUsers, setStaffUsers] = useState<Option[]>([])
  const [patientLinks, setPatientLinks] = useState<PatientLink[]>([])

  // Availability management state
  const [availDoctorId, setAvailDoctorId] = useState(isDoctor ? userId : '')
  const [availability, setAvailability] = useState<Availability[]>([])
  const [availForm, setAvailForm] = useState({
    departmentId: '',
    weekday: String(new Date().getUTCDay()),
    startsAt: '09:00',
    endsAt: '17:00',
    status: 'active' as 'active' | 'inactive'
  })
  const [editingAvailId, setEditingAvailId] = useState<string | null>(null)

  // Booking state
  const [bookForm, setBookForm] = useState({
    patientId: '',
    doctorId: '',
    departmentId: '',
    date: shiftDate(utcDateValue(new Date()), 1),
    time: '',
    durationMinutes: 30,
    reason: ''
  })
  const [bookReview, setBookReview] = useState(false)
  const [bookDoctorAvail, setBookDoctorAvail] = useState<Availability[]>([])
  const [bookDoctorBooked, setBookDoctorBooked] = useState<Appointment[]>([])
  const [slotsLoading, setSlotsLoading] = useState(false)

  // Detail & history modal
  const [selectedDetail, setSelectedDetail] = useState<{ appointment: Appointment; history: HistoryEntry[] } | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)

  // Cancel modal
  const [cancelTarget, setCancelTarget] = useState<Appointment | null>(null)
  const [cancelReason, setCancelReason] = useState('')

  // Patient link form
  const [linkForm, setLinkForm] = useState({ patientId: '', userId: '' })

  const loadSummary = useCallback(async () => {
    try {
      const data = await api<Summary>(baseUrl, '/appointments/summary', token)
      setSummary(data)
    } catch {
      // summary card error is non-fatal
    }
  }, [baseUrl, token])

  const loadAppointments = useCallback(async () => {
    setLoading(true)
    try {
      if (isPatient) {
        const now = new Date()
        const pastFrom = new Date(now); pastFrom.setUTCDate(pastFrom.getUTCDate() - 30)
        const futureTo = new Date(now); futureTo.setUTCDate(futureTo.getUTCDate() + 30)
        const [pastRes, futureRes] = await Promise.all([
          api<{ data: Appointment[]; total: number }>(baseUrl, `/appointments?from=${encodeURIComponent(pastFrom.toISOString())}&to=${encodeURIComponent(now.toISOString())}&limit=100`, token),
          api<{ data: Appointment[]; total: number }>(baseUrl, `/appointments?from=${encodeURIComponent(now.toISOString())}&to=${encodeURIComponent(futureTo.toISOString())}&limit=100`, token)
        ])
        setAppointments(futureRes.data)
        setPatientHistoryAppointments(pastRes.data)
        setTotal(futureRes.data.length + pastRes.data.length)
      } else {
        const range = utcDateRange(day, weekly)
        const params = new URLSearchParams({ from: range.from, to: range.to, limit: '200' })
        if (doctorFilter) params.set('doctorId', doctorFilter)
        if (departmentFilter) params.set('departmentId', departmentFilter)
        if (statusFilter) params.set('status', statusFilter)
        if (searchQuery.trim()) params.set('search', searchQuery.trim())
        const res = await api<{ data: Appointment[]; total: number }>(baseUrl, `/appointments?${params}`, token)
        setAppointments(res.data)
        setTotal(res.total ?? res.data.length)
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load appointments')
    } finally {
      setLoading(false)
    }
  }, [baseUrl, token, isPatient, day, weekly, doctorFilter, departmentFilter, statusFilter, searchQuery, setError])

  const loadAvailability = useCallback(async (id: string) => {
    if (!id || !canManageAvailability) return
    const result = await api<{ data: Availability[] }>(baseUrl, `/doctors/${id}/availability`, token)
    setAvailability(result.data)
  }, [baseUrl, token, canManageAvailability])

  const loadPatientLinks = useCallback(async () => {
    if (!isAdmin) return
    const result = await api<{ data: PatientLink[] }>(baseUrl, '/appointments/patient-links', token)
    setPatientLinks(result.data)
  }, [baseUrl, token, isAdmin])

  useEffect(() => {
    void loadSummary()
  }, [loadSummary])

  useEffect(() => {
    void loadAppointments()
  }, [loadAppointments])

  useEffect(() => {
    if (isPatient) return
    let alive = true
    const calls: Promise<{ data: Option[] }>[] = [
      api<{ data: Option[] }>(baseUrl, '/doctors', token),
      api<{ data: Option[] }>(baseUrl, '/admin/departments', token)
    ]
    if (canBook) calls.push(api<{ data: Option[] }>(baseUrl, '/patients', token))
    if (isAdmin) calls.push(api<{ data: Option[] }>(baseUrl, '/admin/users', token))

    void Promise.all(calls).then((results) => {
      if (!alive) return
      const docList = results[0].data
      const deptList = results[1].data
      setDoctors(docList)
      setDepartments(deptList)
      if (canBook && results[2]) setPatients(results[2].data)
      if (isAdmin && results[3]) setStaffUsers(results[3].data)
      if (docList.length && !availDoctorId) {
        setAvailDoctorId(isDoctor ? userId : docList[0].id)
      }
      if (docList.length && !bookForm.doctorId) {
        const firstDoc = docList[0]
        setBookForm((prev) => ({
          ...prev,
          doctorId: firstDoc.id,
          departmentId: firstDoc.department_id ?? deptList[0]?.id ?? ''
        }))
      }
    }).catch((caught: unknown) => {
      setError(caught instanceof Error ? caught.message : 'Could not load scheduling directories')
    })
    return () => { alive = false }
  }, [baseUrl, token, isPatient, canBook, isAdmin, isDoctor, userId, setError])

  useEffect(() => {
    if (tab === 'availability' && availDoctorId) {
      void loadAvailability(availDoctorId).catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : 'Could not load doctor availability')
      )
    }
  }, [tab, availDoctorId, loadAvailability, setError])

  useEffect(() => {
    if (tab === 'links' && isAdmin) {
      void loadPatientLinks().catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : 'Could not load patient account links')
      )
    }
  }, [tab, isAdmin, loadPatientLinks, setError])

  // Load real availability & booked appointments for selected doctor/date in Booking tab
  useEffect(() => {
    if (tab !== 'book' || !bookForm.doctorId || !bookForm.date) return
    let alive = true
    setSlotsLoading(true)
    const from = `${bookForm.date}T00:00:00.000Z`
    const to = `${shiftDate(bookForm.date, 1)}T00:00:00.000Z`
    void api<{ availability: Availability[]; appointments: Appointment[] }>(
      baseUrl,
      `/doctors/${bookForm.doctorId}/schedule?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      token
    ).then((res) => {
      if (!alive) return
      setBookDoctorAvail(res.availability)
      setBookDoctorBooked(res.appointments)
    }).catch(() => {
      if (!alive) return
      setBookDoctorAvail([])
      setBookDoctorBooked([])
    }).finally(() => {
      if (alive) setSlotsLoading(false)
    })
    return () => { alive = false }
  }, [tab, baseUrl, token, bookForm.doctorId, bookForm.date])

  // Compute genuinely bookable UTC time slots from active doctor availability minus existing blocking appointments
  const availableSlots = useMemo(() => {
    if (!bookForm.date || !bookForm.departmentId || !bookForm.durationMinutes) return []
    const targetDay = new Date(`${bookForm.date}T00:00:00.000Z`)
    const weekday = targetDay.getUTCDay()
    const step = 15
    const nowMs = Date.now()
    const windows = bookDoctorAvail.filter(
      (w) => w.status === 'active' && Number(w.weekday) === weekday && w.department_id === bookForm.departmentId
    )
    const blocking = bookDoctorBooked.filter((a) => !['CANCELLED', 'NO_SHOW', 'COMPLETED'].includes(a.status))
    const slots: string[] = []
    for (const w of windows) {
      const startMin = timeToMinutes(w.starts_at)
      const endMin = timeToMinutes(w.ends_at)
      for (let m = startMin; m + bookForm.durationMinutes <= endMin; m += step) {
        const hhmm = minutesToTime(m)
        const slotStart = Date.parse(`${bookForm.date}T${hhmm}:00.000Z`)
        const slotEnd = slotStart + bookForm.durationMinutes * 60_000
        if (slotStart <= nowMs) continue
        const conflicts = blocking.some((a) => slotStart < Date.parse(a.ends_at) && slotEnd > Date.parse(a.starts_at))
        if (!conflicts) slots.push(hhmm)
      }
    }
    return [...new Set(slots)]
  }, [bookDoctorAvail, bookDoctorBooked, bookForm.date, bookForm.departmentId, bookForm.durationMinutes])

  const openDetail = async (appointmentId: string) => {
    setDetailLoading(true)
    setError('')
    try {
      const detail = await api<{ appointment: Appointment; history: HistoryEntry[] }>(
        baseUrl,
        `/appointments/${appointmentId}`,
        token
      )
      setSelectedDetail(detail)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load appointment details')
    } finally {
      setDetailLoading(false)
    }
  }

  const refreshAll = async () => {
    await Promise.all([loadAppointments(), loadSummary()])
    if (selectedDetail) await openDetail(selectedDetail.appointment.id)
  }

  const submitBooking = async () => {
    setBusy(true); setError(''); setNotice('')
    try {
      const startsAt = `${bookForm.date}T${bookForm.time}:00.000Z`
      await api(baseUrl, '/appointments', token, {
        method: 'POST',
        body: JSON.stringify({
          patientId: bookForm.patientId,
          doctorId: bookForm.doctorId,
          departmentId: bookForm.departmentId,
          startsAt,
          durationMinutes: Number(bookForm.durationMinutes),
          reason: bookForm.reason.trim() || undefined
        })
      })
      setNotice('Appointment booked successfully.')
      setBookReview(false)
      setBookForm((prev) => ({ ...prev, time: '', reason: '' }))
      setDay(bookForm.date)
      setTab('schedule')
      await refreshAll()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Booking failed')
    } finally {
      setBusy(false)
    }
  }

  const saveAvailability = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!availDoctorId) return
    setBusy(true); setError(''); setNotice('')
    try {
      if (editingAvailId) {
        await api(baseUrl, `/doctors/${availDoctorId}/availability/${editingAvailId}`, token, {
          method: 'PATCH',
          body: JSON.stringify({
            departmentId: availForm.departmentId,
            weekday: Number(availForm.weekday),
            startsAt: availForm.startsAt,
            endsAt: availForm.endsAt,
            status: availForm.status
          })
        })
        setNotice('Availability window updated.')
      } else {
        await api(baseUrl, `/doctors/${availDoctorId}/availability`, token, {
          method: 'POST',
          body: JSON.stringify({
            departmentId: availForm.departmentId,
            weekday: Number(availForm.weekday),
            startsAt: availForm.startsAt,
            endsAt: availForm.endsAt,
            status: availForm.status
          })
        })
        setNotice('Availability window added.')
      }
      setEditingAvailId(null)
      await loadAvailability(availDoctorId)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Availability update failed')
    } finally {
      setBusy(false)
    }
  }

  const toggleAvailabilityStatus = async (item: Availability) => {
    setError(''); setNotice('')
    try {
      await api(baseUrl, `/doctors/${availDoctorId}/availability/${item.id}`, token, {
        method: 'PATCH',
        body: JSON.stringify({ status: item.status === 'active' ? 'inactive' : 'active' })
      })
      setNotice(`Availability marked ${item.status === 'active' ? 'inactive' : 'active'}.`)
      await loadAvailability(availDoctorId)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not update availability status')
    }
  }

  const deactivateAvailability = async (item: Availability) => {
    setError(''); setNotice('')
    try {
      await api(baseUrl, `/doctors/${availDoctorId}/availability/${item.id}`, token, { method: 'DELETE' })
      setNotice('Availability window deactivated.')
      await loadAvailability(availDoctorId)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not deactivate availability')
    }
  }

  const changeStatus = async (appointment: Appointment, status: string) => {
    setError(''); setNotice('')
    try {
      await api(baseUrl, `/appointments/${appointment.id}/status`, token, {
        method: 'PATCH',
        body: JSON.stringify({ status })
      })
      setNotice(`Appointment marked ${status.replaceAll('_', ' ')}.`)
      await refreshAll()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Status update failed')
    }
  }

  const confirmCancel = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!cancelTarget) return
    if (!cancelReason.trim()) {
      setError('A cancellation reason is required.')
      return
    }
    setBusy(true); setError(''); setNotice('')
    try {
      await api(baseUrl, `/appointments/${cancelTarget.id}/cancel`, token, {
        method: 'PATCH',
        body: JSON.stringify({ reason: cancelReason.trim() })
      })
      setNotice('Appointment cancelled and recorded in history.')
      setCancelTarget(null)
      setCancelReason('')
      await refreshAll()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Cancellation failed')
    } finally {
      setBusy(false)
    }
  }

  const createPatientLink = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true); setError(''); setNotice('')
    try {
      await api(baseUrl, '/appointments/patient-links', token, {
        method: 'POST',
        body: JSON.stringify(linkForm)
      })
      setNotice('Patient account linked successfully.')
      setLinkForm({ patientId: '', userId: '' })
      await loadPatientLinks()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not link patient account')
    } finally {
      setBusy(false)
    }
  }

  const rangeInfo = utcDateRange(day, weekly)
  const patientUsers = staffUsers.filter((u) => u.role_key === 'patient' && u.status === 'active')
  const selectedPatient = patients.find((p) => p.id === bookForm.patientId)
  const selectedDoctor = doctors.find((d) => d.id === bookForm.doctorId)
  const selectedDepartment = departments.find((d) => d.id === bookForm.departmentId)

  const renderAppointmentRow = (appointment: Appointment) => (
    <article className="appointment-item" key={appointment.id}>
      <div className="appointment-time">
        <strong>{formatUtcTime(appointment.starts_at)}</strong>
        <small>{appointment.starts_at.slice(0, 10)} · {appointment.duration_minutes}m</small>
      </div>
      <div className="appointment-summary">
        <strong>{isPatient ? appointment.doctor_name : `${appointment.patient_first_name} ${appointment.patient_last_name}`}</strong>
        <small>{appointment.patient_identifier} · {appointment.doctor_name} · {appointment.department_name}</small>
        {appointment.reason && <p>{appointment.reason}</p>}
      </div>
      <span className={`status-tag status-tag-${appointment.status.toLowerCase()}`}>
        {appointment.status.replaceAll('_', ' ')}
      </span>
      <div className="appointment-row-actions">
        <button className="text-action" onClick={() => void openDetail(appointment.id)}>
          <Eye size={14} />Details
        </button>
        {roleNextStatuses(role, appointment.status).map((next) => (
          <button className="text-action" key={next} onClick={() => void changeStatus(appointment, next)}>
            <Check size={14} />{next.replaceAll('_', ' ')}
          </button>
        ))}
        {roleCanCancel(role, appointment.status) && (
          <button className="text-action text-action-danger" onClick={() => { setCancelTarget(appointment); setCancelReason('') }}>
            <X size={14} />Cancel
          </button>
        )}
      </div>
    </article>
  )

  return (
    <div className="appointment-workspace">
      {/* Summary Dashboard Cards */}
      <div className="metric-grid appointment-metrics">
        <article className="metric-card"><div><small>Today (UTC)</small><strong>{summary ? summary.today : '—'}</strong></div></article>
        <article className="metric-card"><div><small>Upcoming</small><strong>{summary ? summary.upcoming : '—'}</strong></div></article>
        <article className="metric-card"><div><small>In progress</small><strong>{summary ? summary.inProgress : '—'}</strong></div></article>
        <article className="metric-card"><div><small>Completed</small><strong>{summary ? summary.completed : '—'}</strong></div></article>
        <article className="metric-card"><div><small>Cancelled</small><strong>{summary ? summary.cancelled : '—'}</strong></div></article>
      </div>

      {/* Role-aware navigation tabs */}
      <div className="patient-tabs appointment-tabs">
        <button className={tab === 'schedule' ? 'patient-tab-active' : ''} onClick={() => setTab('schedule')}>
          <CalendarDays size={16} />{isPatient ? 'My appointments' : isDoctor ? 'My daily schedule' : 'Schedule & calendar'}
        </button>
        {canBook && (
          <button className={tab === 'book' ? 'patient-tab-active' : ''} onClick={() => { setTab('book'); setBookReview(false) }}>
            <Plus size={16} />Book appointment
          </button>
        )}
        {canManageAvailability && (
          <button className={tab === 'availability' ? 'patient-tab-active' : ''} onClick={() => setTab('availability')}>
            <Clock3 size={16} />Doctor availability
          </button>
        )}
        {isAdmin && (
          <button className={tab === 'links' ? 'patient-tab-active' : ''} onClick={() => setTab('links')}>
            <Link2 size={16} />Patient links
          </button>
        )}
      </div>

      {notice && (
        <div className="success-banner">
          <span>{notice}</span>
          <button className="icon-plain" onClick={() => setNotice('')}>×</button>
        </div>
      )}

      {/* SCHEDULE / CALENDAR TAB */}
      {tab === 'schedule' && (
        <>
          {!isPatient && (
            <section className="appointment-toolbar panel">
              <div className="appointment-range">
                <button className="icon-plain" aria-label="Previous period" onClick={() => setDay(shiftDate(day, weekly ? -7 : -1))}>
                  <ChevronLeft size={18} />
                </button>
                <label className="field-label">
                  Schedule date (UTC)
                  <input type="date" value={day} onChange={(e) => setDay(e.target.value)} />
                </label>
                <button className="icon-plain" aria-label="Next period" onClick={() => setDay(shiftDate(day, weekly ? 7 : 1))}>
                  <ChevronRight size={18} />
                </button>
                <div className="segmented-control">
                  <button className={!weekly ? 'mode-selected' : ''} onClick={() => setWeekly(false)}>Day</button>
                  <button className={weekly ? 'mode-selected' : ''} onClick={() => setWeekly(true)}>Week</button>
                </div>
              </div>
              <div className="appointment-actions">
                {!isDoctor && (
                  <label className="field-label">
                    Doctor
                    <select value={doctorFilter} onChange={(e) => setDoctorFilter(e.target.value)}>
                      <option value="">All doctors</option>
                      {doctors.map((d) => <option key={d.id} value={d.id}>{d.full_name}</option>)}
                    </select>
                  </label>
                )}
                <label className="field-label">
                  Department
                  <select value={departmentFilter} onChange={(e) => setDepartmentFilter(e.target.value)}>
                    <option value="">All departments</option>
                    {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </label>
                <label className="field-label">
                  Status
                  <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                    <option value="">All statuses</option>
                    {allStatuses.map((s) => <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>)}
                  </select>
                </label>
                <label className="field-label appointment-search">
                  Search
                  <div className="search-input-wrap">
                    <Search size={14} />
                    <input
                      placeholder="Patient, ID, reason..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                    />
                  </div>
                </label>
                {canBook && (
                  <button className="primary-button" onClick={() => { setTab('book'); setBookReview(false) }}>
                    <Plus size={16} />Quick book
                  </button>
                )}
              </div>
            </section>
          )}

          {isPatient ? (
            <>
              <section className="panel data-panel">
                <div className="panel-head">
                  <div>
                    <h2>Upcoming appointments</h2>
                    <p>{appointments.length} upcoming within the next 30 days · linked exclusively to your patient account</p>
                  </div>
                  <button className="icon-plain" aria-label="Refresh appointments" onClick={() => void refreshAll()}>
                    <RefreshCw size={17} />
                  </button>
                </div>
                <div className="appointment-list">
                  {loading ? <div className="empty-table">Loading appointments…</div> : appointments.map(renderAppointmentRow)}
                  {!loading && appointments.length === 0 && <div className="empty-table">No upcoming appointments linked to your account.</div>}
                </div>
              </section>
              <section className="panel data-panel">
                <div className="panel-head">
                  <div>
                    <h2>Previous appointments</h2>
                    <p>{patientHistoryAppointments.length} past appointments in the last 30 days</p>
                  </div>
                </div>
                <div className="appointment-list">
                  {patientHistoryAppointments.map(renderAppointmentRow)}
                  {patientHistoryAppointments.length === 0 && <div className="empty-table">No previous appointments found.</div>}
                </div>
              </section>
            </>
          ) : (
            <section className="panel data-panel">
              <div className="panel-head">
                <div>
                  <h2>{isDoctor ? 'My consultation schedule' : weekly ? 'Weekly appointment schedule' : 'Daily appointment schedule'}</h2>
                  <p>
                    {loading ? 'Loading schedule…' : `${total} appointment${total === 1 ? '' : 's'} · ${rangeInfo.from.slice(0, 10)}${weekly ? ` to ${shiftDate(rangeInfo.to.slice(0, 10), -1)}` : ''} (UTC)`}
                  </p>
                </div>
                <button className="icon-plain" aria-label="Refresh appointments" onClick={() => void refreshAll()}>
                  <RefreshCw size={17} />
                </button>
              </div>
              {weekly ? (
                <div className="week-schedule-grid">
                  {rangeInfo.days.map((d) => {
                    const dayItems = appointments.filter((a) => a.starts_at.slice(0, 10) === d)
                    const labelDate = new Date(`${d}T00:00:00.000Z`)
                    return (
                      <div className="week-day-column" key={d}>
                        <div className="week-day-head">
                          <strong>{weekdayNames[labelDate.getUTCDay()].slice(0, 3)}</strong>
                          <span>{d}</span>
                          <small>{dayItems.length}</small>
                        </div>
                        {dayItems.length === 0 && <div className="week-day-empty">No bookings</div>}
                        {dayItems.map((item) => (
                          <button className="week-slot-card" key={item.id} onClick={() => void openDetail(item.id)}>
                            <strong>{formatUtcTime(item.starts_at).replace(' UTC', '')}</strong>
                            <span>{item.patient_first_name} {item.patient_last_name}</span>
                            <small>{item.doctor_name}</small>
                            <span className={`status-tag status-tag-${item.status.toLowerCase()}`}>
                              {item.status.replaceAll('_', ' ')}
                            </span>
                          </button>
                        ))}
                      </div>
                    )
                  })}
                </div>
              ) : (
                <div className="appointment-list">
                  {loading ? <div className="empty-table">Loading appointments…</div> : appointments.map(renderAppointmentRow)}
                  {!loading && appointments.length === 0 && <div className="empty-table">No appointments match the current schedule filters.</div>}
                </div>
              )}
            </section>
          )}
        </>
      )}

      {/* BOOK APPOINTMENT TAB */}
      {tab === 'book' && canBook && (
        <section className="panel appointment-form-panel">
          <div className="panel-head">
            <div>
              <h2>Book appointment</h2>
              <p>Only time slots within the doctor&apos;s active UTC availability without existing conflicts are shown.</p>
            </div>
          </div>

          {!bookReview ? (
            <form
              className="form-grid"
              onSubmit={(e) => {
                e.preventDefault()
                if (!bookForm.time) {
                  setError('Please select an available time slot.')
                  return
                }
                setError('')
                setBookReview(true)
              }}
            >
              <label className="field-label">
                Patient
                <select required value={bookForm.patientId} onChange={(e) => setBookForm({ ...bookForm, patientId: e.target.value })}>
                  <option value="">Select patient</option>
                  {patients.map((p) => (
                    <option key={p.id} value={p.id}>{p.first_name} {p.last_name} · {p.patient_identifier}</option>
                  ))}
                </select>
              </label>

              <label className="field-label">
                Doctor
                <select
                  required
                  value={bookForm.doctorId}
                  onChange={(e) => {
                    const doc = doctors.find((d) => d.id === e.target.value)
                    setBookForm({
                      ...bookForm,
                      doctorId: e.target.value,
                      departmentId: doc?.department_id ?? bookForm.departmentId,
                      time: ''
                    })
                  }}
                >
                  <option value="">Select doctor</option>
                  {doctors.map((d) => (
                    <option key={d.id} value={d.id}>{d.full_name}{d.department_name ? ` · ${d.department_name}` : ''}</option>
                  ))}
                </select>
              </label>

              <label className="field-label">
                Department
                <select
                  required
                  value={bookForm.departmentId}
                  onChange={(e) => setBookForm({ ...bookForm, departmentId: e.target.value, time: '' })}
                >
                  <option value="">Select department</option>
                  {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              </label>

              <label className="field-label">
                Date (UTC)
                <input
                  type="date"
                  required
                  min={utcDateValue(new Date())}
                  value={bookForm.date}
                  onChange={(e) => setBookForm({ ...bookForm, date: e.target.value, time: '' })}
                />
              </label>

              <label className="field-label">
                Duration (minutes)
                <select
                  value={bookForm.durationMinutes}
                  onChange={(e) => setBookForm({ ...bookForm, durationMinutes: Number(e.target.value), time: '' })}
                >
                  {[15, 20, 30, 45, 60, 90, 120].map((m) => <option key={m} value={m}>{m} minutes</option>)}
                </select>
              </label>

              <label className="field-label">
                Reason for visit
                <input
                  maxLength={1000}
                  placeholder="e.g. Follow-up consultation"
                  value={bookForm.reason}
                  onChange={(e) => setBookForm({ ...bookForm, reason: e.target.value })}
                />
              </label>

              <div className="slot-picker-block">
                <div className="slot-picker-label">
                  <strong>Available time slots (UTC)</strong>
                  <small>
                    {slotsLoading
                      ? 'Checking doctor availability…'
                      : `${availableSlots.length} bookable slot${availableSlots.length === 1 ? '' : 's'} on ${bookForm.date}`}
                  </small>
                </div>
                {availableSlots.length > 0 ? (
                  <div className="slot-grid">
                    {availableSlots.map((slot) => (
                      <button
                        type="button"
                        key={slot}
                        className={`slot-chip ${bookForm.time === slot ? 'slot-chip-selected' : ''}`}
                        onClick={() => setBookForm({ ...bookForm, time: slot })}
                      >
                        {slot}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="empty-table">
                    {slotsLoading
                      ? 'Loading slots…'
                      : 'No available time slots for this doctor/department/date. Configure availability first or pick another date.'}
                  </div>
                )}
              </div>

              <div className="form-submit-row">
                <button className="primary-button" type="submit" disabled={!bookForm.time || slotsLoading}>
                  Review booking
                </button>
              </div>
            </form>
          ) : (
            <div className="booking-review-card">
              <h3>Confirm appointment details</h3>
              <dl className="detail-grid">
                <div><dt>Patient</dt><dd>{selectedPatient ? `${selectedPatient.first_name} ${selectedPatient.last_name} (${selectedPatient.patient_identifier})` : '—'}</dd></div>
                <div><dt>Doctor</dt><dd>{selectedDoctor?.full_name ?? '—'}</dd></div>
                <div><dt>Department</dt><dd>{selectedDepartment?.name ?? '—'}</dd></div>
                <div><dt>Date &amp; Time</dt><dd>{bookForm.date} at {bookForm.time} UTC</dd></div>
                <div><dt>Duration</dt><dd>{bookForm.durationMinutes} minutes</dd></div>
                <div><dt>Reason</dt><dd>{bookForm.reason || 'Not specified'}</dd></div>
              </dl>
              <div className="form-submit-row">
                <button className="secondary-button" onClick={() => setBookReview(false)} disabled={busy}>Back to edit</button>
                <button className="primary-button" onClick={() => void submitBooking()} disabled={busy}>
                  {busy ? 'Booking…' : 'Confirm booking'}
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* DOCTOR AVAILABILITY TAB */}
      {tab === 'availability' && canManageAvailability && (
        <section className="panel appointment-form-panel">
          <div className="panel-head">
            <div>
              <h2>Doctor availability editor</h2>
              <p>Weekly recurring schedules are evaluated in UTC. Doctors may only edit their own schedule.</p>
            </div>
          </div>

          <form className="inline-form availability-form" onSubmit={(e) => void saveAvailability(e)}>
            <label className="field-label">
              Doctor
              <select
                required
                value={availDoctorId}
                disabled={isDoctor}
                onChange={(e) => { setAvailDoctorId(e.target.value); setEditingAvailId(null) }}
              >
                {doctors.map((d) => <option key={d.id} value={d.id}>{d.full_name}</option>)}
              </select>
            </label>
            <label className="field-label">
              Department
              <select required value={availForm.departmentId} onChange={(e) => setAvailForm({ ...availForm, departmentId: e.target.value })}>
                <option value="">Select department</option>
                {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </label>
            <label className="field-label">
              Weekday
              <select value={availForm.weekday} onChange={(e) => setAvailForm({ ...availForm, weekday: e.target.value })}>
                {weekdayNames.map((name, idx) => <option key={name} value={idx}>{name}</option>)}
              </select>
            </label>
            <label className="field-label">
              From (UTC)
              <input type="time" required value={availForm.startsAt} onChange={(e) => setAvailForm({ ...availForm, startsAt: e.target.value })} />
            </label>
            <label className="field-label">
              To (UTC)
              <input type="time" required value={availForm.endsAt} onChange={(e) => setAvailForm({ ...availForm, endsAt: e.target.value })} />
            </label>
            <label className="field-label">
              Status
              <select value={availForm.status} onChange={(e) => setAvailForm({ ...availForm, status: e.target.value as 'active' | 'inactive' })}>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </label>
            <button className="primary-button" disabled={busy}>
              {editingAvailId ? 'Update window' : 'Add window'}
            </button>
            {editingAvailId && (
              <button
                type="button"
                className="secondary-button"
                onClick={() => { setEditingAvailId(null); setAvailForm({ departmentId: '', weekday: String(new Date().getUTCDay()), startsAt: '09:00', endsAt: '17:00', status: 'active' }) }}
              >
                Cancel edit
              </button>
            )}
          </form>

          <div className="availability-list">
            {availability.length === 0 && <div className="empty-table">No availability windows configured for this doctor.</div>}
            {availability.map((item) => (
              <div className="availability-row" key={item.id}>
                <div className="availability-row-info">
                  <strong>{weekdayNames[item.weekday]}</strong>
                  <span>{item.starts_at.slice(0, 5)}–{item.ends_at.slice(0, 5)} UTC</span>
                  <small>{item.department_name}</small>
                  <span className={`status-tag status-tag-${item.status}`}>{item.status}</span>
                </div>
                <div className="appointment-row-actions">
                  <button
                    className="text-action"
                    onClick={() => {
                      setEditingAvailId(item.id)
                      setAvailForm({
                        departmentId: item.department_id,
                        weekday: String(item.weekday),
                        startsAt: item.starts_at.slice(0, 5),
                        endsAt: item.ends_at.slice(0, 5),
                        status: item.status
                      })
                    }}
                  >
                    <Pencil size={14} />Edit
                  </button>
                  <button className="text-action" onClick={() => void toggleAvailabilityStatus(item)}>
                    {item.status === 'active' ? 'Deactivate' : 'Activate'}
                  </button>
                  <button className="text-action text-action-danger" onClick={() => void deactivateAvailability(item)}>
                    <Trash2 size={14} />Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* PATIENT ACCOUNT LINKS TAB (Hospital Admin only) */}
      {tab === 'links' && isAdmin && (
        <section className="panel appointment-form-panel">
          <div className="panel-head">
            <div>
              <h2>Patient account links</h2>
              <p>Explicit same-hospital link required before a patient account can view appointments.</p>
            </div>
          </div>
          <form className="inline-form" onSubmit={(e) => void createPatientLink(e)}>
            <label className="field-label">
              Patient record
              <select required value={linkForm.patientId} onChange={(e) => setLinkForm({ ...linkForm, patientId: e.target.value })}>
                <option value="">Select patient</option>
                {patients.map((p) => (
                  <option key={p.id} value={p.id}>{p.first_name} {p.last_name} · {p.patient_identifier}{p.email ? ` (${p.email})` : ''}</option>
                ))}
              </select>
            </label>
            <label className="field-label">
              Patient user account
              <select required value={linkForm.userId} onChange={(e) => setLinkForm({ ...linkForm, userId: e.target.value })}>
                <option value="">Select account</option>
                {patientUsers.map((u) => (
                  <option key={u.id} value={u.id}>{u.full_name} ({u.email})</option>
                ))}
              </select>
            </label>
            <button className="primary-button" disabled={busy}>{busy ? 'Linking…' : 'Link account'}</button>
          </form>

          <div className="table-wrap" style={{ marginTop: '14px' }}>
            <table>
              <thead>
                <tr><th>Patient</th><th>Identifier</th><th>User account</th><th>Linked at</th></tr>
              </thead>
              <tbody>
                {patientLinks.map((link) => (
                  <tr key={link.id}>
                    <td><strong>{link.patient_first_name} {link.patient_last_name}</strong></td>
                    <td>{link.patient_identifier}</td>
                    <td>{link.user_full_name} · {link.user_email}</td>
                    <td>{new Date(link.created_at).toLocaleString()}</td>
                  </tr>
                ))}
                {patientLinks.length === 0 && <tr><td colSpan={4} className="empty-table">No explicit patient account links created yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* APPOINTMENT DETAILS & HISTORY MODAL */}
      {(selectedDetail || detailLoading) && (
        <div className="modal-backdrop" onClick={() => setSelectedDetail(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="panel-head">
              <div>
                <h2>Appointment details</h2>
                <p>{detailLoading ? 'Loading…' : `ID: ${selectedDetail?.appointment.id}`}</p>
              </div>
              <button className="icon-plain" aria-label="Close details" onClick={() => setSelectedDetail(null)}>
                <X size={18} />
              </button>
            </div>
            {selectedDetail && (
              <>
                <dl className="detail-grid">
                  <div><dt>Patient</dt><dd>{selectedDetail.appointment.patient_first_name} {selectedDetail.appointment.patient_last_name} ({selectedDetail.appointment.patient_identifier})</dd></div>
                  <div><dt>Doctor</dt><dd>{selectedDetail.appointment.doctor_name}</dd></div>
                  <div><dt>Department</dt><dd>{selectedDetail.appointment.department_name}</dd></div>
                  <div><dt>Date &amp; Time</dt><dd>{selectedDetail.appointment.starts_at.slice(0, 10)} · {formatUtcTime(selectedDetail.appointment.starts_at)}</dd></div>
                  <div><dt>Duration</dt><dd>{selectedDetail.appointment.duration_minutes} minutes</dd></div>
                  <div><dt>Status</dt><dd><span className={`status-tag status-tag-${selectedDetail.appointment.status.toLowerCase()}`}>{selectedDetail.appointment.status.replaceAll('_', ' ')}</span></dd></div>
                  <div className="detail-span-2"><dt>Reason</dt><dd>{selectedDetail.appointment.reason || 'Not specified'}</dd></div>
                </dl>

                <div className="appointment-row-actions modal-actions">
                  {roleNextStatuses(role, selectedDetail.appointment.status).map((next) => (
                    <button className="primary-button" key={next} onClick={() => void changeStatus(selectedDetail.appointment, next)}>
                      <Check size={14} />Mark {next.replaceAll('_', ' ')}
                    </button>
                  ))}
                  {roleCanCancel(role, selectedDetail.appointment.status) && (
                    <button
                      className="secondary-button text-action-danger"
                      onClick={() => { setCancelTarget(selectedDetail.appointment); setCancelReason('') }}
                    >
                      <X size={14} />Cancel appointment
                    </button>
                  )}
                </div>

                <h3 className="modal-section-title">Status history</h3>
                <div className="history-list">
                  {selectedDetail.history.map((h) => (
                    <article key={h.id}>
                      <strong>{h.action.replaceAll('_', ' ').toUpperCase()}: {h.previous_status ? `${h.previous_status} → ` : ''}{h.new_status}</strong>
                      <span>{new Date(h.created_at).toLocaleString()} · {h.actor_name ?? 'System'}</span>
                      {h.reason && <p>Reason: {h.reason}</p>}
                    </article>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* CANCELLATION REASON DIALOG */}
      {cancelTarget && (
        <div className="modal-backdrop" onClick={() => setCancelTarget(null)}>
          <div className="modal-card modal-card-sm" onClick={(e) => e.stopPropagation()}>
            <div className="panel-head">
              <div>
                <h2>Cancel appointment</h2>
                <p>A reason is required and will be logged in appointment history and audit.</p>
              </div>
              <button className="icon-plain" aria-label="Close cancel dialog" onClick={() => setCancelTarget(null)}>
                <X size={18} />
              </button>
            </div>
            <form onSubmit={(e) => void confirmCancel(e)} className="cancel-form">
              <p className="cancel-summary">
                <strong>{cancelTarget.patient_first_name} {cancelTarget.patient_last_name}</strong> with <strong>{cancelTarget.doctor_name}</strong> on {cancelTarget.starts_at.slice(0, 10)} at {formatUtcTime(cancelTarget.starts_at)}
              </p>
              <label className="field-label">
                Cancellation reason (required)
                <textarea
                  required
                  rows={3}
                  maxLength={1000}
                  placeholder="Enter reason for cancelling this appointment…"
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                />
              </label>
              <div className="form-submit-row">
                <button type="button" className="secondary-button" onClick={() => setCancelTarget(null)} disabled={busy}>Keep appointment</button>
                <button type="submit" className="primary-button danger-button" disabled={busy || !cancelReason.trim()}>
                  {busy ? 'Cancelling…' : 'Confirm cancellation'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
