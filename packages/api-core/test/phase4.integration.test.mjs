import assert from 'node:assert/strict'
import test from 'node:test'
import dotenv from 'dotenv'
dotenv.config({ path: new URL('../../../.env', import.meta.url) })

const enabled = process.env.PHASE4_INTEGRATION === '1'
const cloudUrl = process.env.PHASE4_CLOUD_URL ?? 'http://localhost:5173/cloud'
const cloudEmail = process.env.SUPER_ADMIN_EMAIL ?? 'superadmin@edgecare.test'
const cloudPassword = process.env.SUPER_ADMIN_PASSWORD

const hospitals = [
  { id: 'a', tz: 'UTC' },
  { id: 'b', tz: 'America/New_York' },
  { id: 'c', tz: 'Asia/Kolkata' }
].map(({ id, tz }) => ({
  id,
  tz,
  baseUrl: process.env[`PHASE4_HOSPITAL_${id.toUpperCase()}_URL`] ?? `http://localhost:5173/hospital-${id}`,
  email: process.env[`PHASE4_HOSPITAL_${id.toUpperCase()}_EMAIL`] ?? `admin@hospital-${id}.test`,
  password: process.env[`HOSPITAL_${id.toUpperCase()}_BOOTSTRAP_ADMIN_PASSWORD`]
}))

function localHourToUtc(dayDate, localHour, timeZone) {
  // Find the UTC timestamp matching localHour:00 on dayDate in the target IANA timezone
  const ymd = dayDate.toISOString().slice(0, 10)
  for (let offsetH = -12; offsetH <= 14; offsetH += 0.5) {
    const candidate = new Date(Date.parse(`${ymd}T${String(localHour).padStart(2, '0')}:00:00.000Z`) - offsetH * 3_600_000)
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(candidate)
    const m = Object.fromEntries(parts.map((p) => [p.type, p.value]))
    const hh = m.hour === '24' ? '00' : m.hour
    if (`${m.year}-${m.month}-${m.day}` === ymd && hh === String(localHour).padStart(2, '0') && m.minute === '00') {
      return candidate
    }
  }
  return new Date(`${ymd}T${String(localHour).padStart(2, '0')}:00:00.000Z`)
}

async function api(baseUrl, path, token, init = {}) {
  const headers = new Headers(init.headers)
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json')
  if (token) headers.set('authorization', `Bearer ${token}`)
  const response = await fetch(`${baseUrl}/api/v1${path}`, { ...init, headers, credentials: 'include' })
  const body = response.status === 204 ? undefined : await response.json().catch(() => ({}))
  return { response, body }
}

function futureWeekday(offsetDays = 3) {
  const date = new Date()
  date.setUTCDate(date.getUTCDate() + offsetDays)
  date.setUTCHours(0, 0, 0, 0)
  while (date.getUTCDay() === 0 || date.getUTCDay() === 6) date.setUTCDate(date.getUTCDate() + 1)
  return date
}

const SYNTHETIC_PASSWORD = 'phase4-synthetic-password-2026'

test('Phase 4 appointment operations remain isolated at each hospital edge', { skip: !enabled }, async () => {
  // Verify Cloud Super Admin token is rejected on Hospital A edge appointment endpoints
  if (cloudPassword) {
    const cloudLogin = await api(cloudUrl, '/auth/login', undefined, {
      method: 'POST',
      body: JSON.stringify({ email: cloudEmail, password: cloudPassword })
    })
    assert.equal(cloudLogin.response.status, 200, 'super_admin cloud login')
    const denied = await api(
      hospitals[0].baseUrl,
      `/appointments?from=${encodeURIComponent(futureWeekday().toISOString())}&to=${encodeURIComponent(futureWeekday(5).toISOString())}`,
      cloudLogin.body.accessToken
    )
    assert.ok([401, 403].includes(denied.response.status), `super_admin must be denied on edge appointments, got ${denied.response.status}`)
  }

  for (const hospital of hospitals) {
    assert.ok(hospital.password, `Missing HOSPITAL_${hospital.id.toUpperCase()}_BOOTSTRAP_ADMIN_PASSWORD`)
    const login = await api(hospital.baseUrl, '/auth/login', undefined, {
      method: 'POST',
      body: JSON.stringify({ email: hospital.email, password: hospital.password })
    })
    assert.equal(login.response.status, 200, `${hospital.id}: admin login`)
    const adminToken = login.body.accessToken
    const suffix = `${hospital.id}-${crypto.randomUUID().slice(0, 8)}`

    // Create two departments to verify doctor-department mismatch
    const deptA = await api(hospital.baseUrl, '/admin/departments', adminToken, {
      method: 'POST',
      body: JSON.stringify({ code: `P4A-${suffix}`, name: `Phase4 Dept A ${suffix}` })
    })
    assert.equal(deptA.response.status, 201)
    const departmentId = deptA.body.department.id

    const deptB = await api(hospital.baseUrl, '/admin/departments', adminToken, {
      method: 'POST',
      body: JSON.stringify({ code: `P4B-${suffix}`, name: `Phase4 Dept B ${suffix}` })
    })
    assert.equal(deptB.response.status, 201)
    const otherDeptId = deptB.body.department.id

    // Create doctor, second doctor, receptionist, nurse, linked patient, and unlinked patient
    const doctorEmail = `doc1-${suffix}@example.test`
    const doctor = await api(hospital.baseUrl, '/admin/users', adminToken, {
      method: 'POST',
      body: JSON.stringify({ email: doctorEmail, fullName: 'Synthetic Phase4 Doctor 1', temporaryPassword: SYNTHETIC_PASSWORD, role: 'doctor', departmentId, specialty: 'General' })
    })
    assert.equal(doctor.response.status, 201)
    const doctorId = doctor.body.user.id

    const doctor2Email = `doc2-${suffix}@example.test`
    const doctor2 = await api(hospital.baseUrl, '/admin/users', adminToken, {
      method: 'POST',
      body: JSON.stringify({ email: doctor2Email, fullName: 'Synthetic Phase4 Doctor 2', temporaryPassword: SYNTHETIC_PASSWORD, role: 'doctor', departmentId: otherDeptId, specialty: 'Pediatrics' })
    })
    assert.equal(doctor2.response.status, 201)
    const doctor2Id = doctor2.body.user.id

    const recepEmail = `recep-${suffix}@example.test`
    const recep = await api(hospital.baseUrl, '/admin/users', adminToken, {
      method: 'POST',
      body: JSON.stringify({ email: recepEmail, fullName: 'Synthetic Receptionist', temporaryPassword: SYNTHETIC_PASSWORD, role: 'receptionist', departmentId })
    })
    assert.equal(recep.response.status, 201)

    const nurseEmail = `nurse-${suffix}@example.test`
    const nurse = await api(hospital.baseUrl, '/admin/users', adminToken, {
      method: 'POST',
      body: JSON.stringify({ email: nurseEmail, fullName: 'Synthetic Nurse', temporaryPassword: SYNTHETIC_PASSWORD, role: 'nurse', departmentId })
    })
    assert.equal(nurse.response.status, 201)

    const patientEmail = `pat1-${suffix}@example.test`
    const patient = await api(hospital.baseUrl, '/patients', adminToken, {
      method: 'POST',
      body: JSON.stringify({ firstName: 'Synthetic', lastName: `Linked-${suffix}`, email: patientEmail })
    })
    assert.equal(patient.response.status, 201)
    const patientId = patient.body.patient.id

    const patientUser = await api(hospital.baseUrl, '/admin/users', adminToken, {
      method: 'POST',
      body: JSON.stringify({ email: patientEmail, fullName: 'Synthetic Linked Patient', temporaryPassword: SYNTHETIC_PASSWORD, role: 'patient' })
    })
    assert.equal(patientUser.response.status, 201)

    const unlinkedEmail = `pat2-${suffix}@example.test`
    const unlinkedUser = await api(hospital.baseUrl, '/admin/users', adminToken, {
      method: 'POST',
      body: JSON.stringify({ email: unlinkedEmail, fullName: 'Synthetic Unlinked Patient', temporaryPassword: SYNTHETIC_PASSWORD, role: 'patient' })
    })
    assert.equal(unlinkedUser.response.status, 201)

    // Link only pat1
    const link = await api(hospital.baseUrl, '/appointments/patient-links', adminToken, {
      method: 'POST',
      body: JSON.stringify({ patientId, userId: patientUser.body.user.id })
    })
    assert.equal(link.response.status, 201)

    const linksList = await api(hospital.baseUrl, '/appointments/patient-links', adminToken)
    assert.equal(linksList.response.status, 200)
    assert.ok(linksList.body.data.some((l) => l.patient_id === patientId && l.user_id === patientUser.body.user.id))

    // Log in secondary role users
    const [doctorLogin, recepLogin, nurseLogin, patientLogin, unlinkedLogin] = await Promise.all([
      api(hospital.baseUrl, '/auth/login', undefined, { method: 'POST', body: JSON.stringify({ email: doctorEmail, password: SYNTHETIC_PASSWORD }) }),
      api(hospital.baseUrl, '/auth/login', undefined, { method: 'POST', body: JSON.stringify({ email: recepEmail, password: SYNTHETIC_PASSWORD }) }),
      api(hospital.baseUrl, '/auth/login', undefined, { method: 'POST', body: JSON.stringify({ email: nurseEmail, password: SYNTHETIC_PASSWORD }) }),
      api(hospital.baseUrl, '/auth/login', undefined, { method: 'POST', body: JSON.stringify({ email: patientEmail, password: SYNTHETIC_PASSWORD }) }),
      api(hospital.baseUrl, '/auth/login', undefined, { method: 'POST', body: JSON.stringify({ email: unlinkedEmail, password: SYNTHETIC_PASSWORD }) })
    ])
    const doctorToken = doctorLogin.body.accessToken
    const recepToken = recepLogin.body.accessToken
    const nurseToken = nurseLogin.body.accessToken
    const patientToken = patientLogin.body.accessToken
    const unlinkedToken = unlinkedLogin.body.accessToken

    // Invalid UUID returns 400 (not 500)
    const badUuid = await api(hospital.baseUrl, '/appointments/not-a-uuid', adminToken)
    assert.equal(badUuid.response.status, 400, `${hospital.id}: invalid UUID should return 400`)

    // Availability create -> update (PATCH) -> verify -> doctor2 denied
    const day = futureWeekday(3)
    const weekday = day.getUTCDay()
    const createdAvail = await api(hospital.baseUrl, `/doctors/${doctorId}/availability`, doctorToken, {
      method: 'POST',
      body: JSON.stringify({ departmentId, weekday, startsAt: '09:00', endsAt: '12:00' })
    })
    assert.equal(createdAvail.response.status, 201, `${hospital.id}: doctor creates own availability`)
    const availId = createdAvail.body.availability.id

    const updatedAvail = await api(hospital.baseUrl, `/doctors/${doctorId}/availability/${availId}`, doctorToken, {
      method: 'PATCH',
      body: JSON.stringify({ endsAt: '14:00' })
    })
    assert.equal(updatedAvail.response.status, 200, `${hospital.id}: doctor updates own availability`)
    assert.equal(String(updatedAvail.body.availability.ends_at).slice(0, 5), '14:00')

    const doctorCrossAvail = await api(hospital.baseUrl, `/doctors/${doctor2Id}/availability`, doctorToken)
    assert.equal(doctorCrossAvail.response.status, 403, `${hospital.id}: doctor cannot view another doctor's availability`)

    const recepAvailDenied = await api(hospital.baseUrl, `/doctors/${doctorId}/availability`, recepToken, {
      method: 'POST',
      body: JSON.stringify({ departmentId, weekday, startsAt: '15:00', endsAt: '16:00' })
    })
    assert.equal(recepAvailDenied.response.status, 403, `${hospital.id}: receptionist cannot create availability`)

    // Validation failures (computed in each hospital's configured IANA timezone)
    const slot = localHourToUtc(day, 10, hospital.tz)
    const outsideSlot = localHourToUtc(day, 18, hospital.tz)
    const booking = { patientId, doctorId, departmentId, startsAt: slot.toISOString(), durationMinutes: 30, reason: 'Synthetic consultation' }

    const invalidPatient = await api(hospital.baseUrl, '/appointments', recepToken, {
      method: 'POST',
      body: JSON.stringify({ ...booking, patientId: crypto.randomUUID() })
    })
    assert.equal(invalidPatient.response.status, 400, `${hospital.id}: invalid patient rejected`)

    const deptMismatch = await api(hospital.baseUrl, '/appointments', recepToken, {
      method: 'POST',
      body: JSON.stringify({ ...booking, departmentId: otherDeptId })
    })
    assert.equal(deptMismatch.response.status, 400, `${hospital.id}: doctor-department mismatch rejected`)

    const outsideAvail = await api(hospital.baseUrl, '/appointments', recepToken, {
      method: 'POST',
      body: JSON.stringify({ ...booking, startsAt: outsideSlot.toISOString() })
    })
    assert.equal(outsideAvail.response.status, 409, `${hospital.id}: outside availability rejected`)

    const nurseBookDenied = await api(hospital.baseUrl, '/appointments', nurseToken, {
      method: 'POST',
      body: JSON.stringify(booking)
    })
    assert.equal(nurseBookDenied.response.status, 403, `${hospital.id}: nurse cannot book`)

    // Concurrent booking protection: exactly one 201 and one 409
    const concurrent = await Promise.all([
      api(hospital.baseUrl, '/appointments', recepToken, { method: 'POST', body: JSON.stringify(booking) }),
      api(hospital.baseUrl, '/appointments', adminToken, { method: 'POST', body: JSON.stringify({ ...booking, reason: 'Concurrent conflict attempt' }) })
    ])
    assert.deepEqual(concurrent.map((r) => r.response.status).sort(), [201, 409], `${hospital.id}: concurrent overlap`)
    const appointment = concurrent.find((r) => r.response.status === 201).body.appointment

    // Schedule retrieval + search + summary
    const from = new Date(day)
    const to = new Date(day); to.setUTCDate(to.getUTCDate() + 1)
    const list = await api(
      hospital.baseUrl,
      `/appointments?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}&doctorId=${doctorId}&departmentId=${departmentId}&search=${encodeURIComponent(suffix)}`,
      adminToken
    )
    assert.equal(list.response.status, 200)
    assert.equal(list.body.data.length, 1)
    assert.equal(list.body.total, 1)

    const summary = await api(hospital.baseUrl, '/appointments/summary', adminToken)
    assert.equal(summary.response.status, 200)
    assert.ok(typeof summary.body.upcoming === 'number')

    const doctorSchedule = await api(
      hospital.baseUrl,
      `/doctors/${doctorId}/schedule?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`,
      doctorToken
    )
    assert.equal(doctorSchedule.response.status, 200)
    assert.equal(doctorSchedule.body.appointments.length, 1)

    // Invalid status transition rejected (SCHEDULED -> COMPLETED)
    const badTransition = await api(hospital.baseUrl, `/appointments/${appointment.id}/status`, adminToken, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'COMPLETED' })
    })
    assert.equal(badTransition.response.status, 409, `${hospital.id}: arbitrary status jump rejected`)

    // Valid transition SCHEDULED -> CONFIRMED
    const confirm = await api(hospital.baseUrl, `/appointments/${appointment.id}/status`, recepToken, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'CONFIRMED' })
    })
    assert.equal(confirm.response.status, 200)

    // Linked patient sees own appointment; unlinked patient sees 0 and 404
    const selfView = await api(hospital.baseUrl, `/appointments?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`, patientToken)
    assert.equal(selfView.response.status, 200)
    assert.equal(selfView.body.data.length, 1)

    const unlinkedList = await api(hospital.baseUrl, `/appointments?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`, unlinkedToken)
    assert.equal(unlinkedList.response.status, 200)
    assert.equal(unlinkedList.body.data.length, 0)

    const unlinkedDetail = await api(hospital.baseUrl, `/appointments/${appointment.id}`, unlinkedToken)
    assert.equal(unlinkedDetail.response.status, 404, `${hospital.id}: unlinked patient denied appointment detail`)

    // Cancel without reason rejected (400)
    const missingReason = await api(hospital.baseUrl, `/appointments/${appointment.id}/cancel`, patientToken, {
      method: 'PATCH',
      body: JSON.stringify({ reason: '   ' })
    })
    assert.equal(missingReason.response.status, 400, `${hospital.id}: blank cancel reason rejected`)

    // Nurse cannot cancel
    const nurseCancel = await api(hospital.baseUrl, `/appointments/${appointment.id}/cancel`, nurseToken, {
      method: 'PATCH',
      body: JSON.stringify({ reason: 'Nurse attempt' })
    })
    assert.equal(nurseCancel.response.status, 409, `${hospital.id}: nurse cancel rejected`)

    // Patient cancels with reason -> history records it
    const cancelled = await api(hospital.baseUrl, `/appointments/${appointment.id}/cancel`, patientToken, {
      method: 'PATCH',
      body: JSON.stringify({ reason: 'Patient requested reschedule' })
    })
    assert.equal(cancelled.response.status, 200)
    assert.equal(cancelled.body.appointment.status, 'CANCELLED')

    const detail = await api(hospital.baseUrl, `/appointments/${appointment.id}`, adminToken)
    assert.equal(detail.response.status, 200)
    assert.ok(detail.body.history.length >= 3, `${hospital.id}: expected created, status_changed, cancelled history`)
    assert.equal(detail.body.history.at(-1).reason, 'Patient requested reschedule')

    // Terminal status (CANCELLED) does NOT block re-booking the same slot
    const rebook = await api(hospital.baseUrl, '/appointments', recepToken, {
      method: 'POST',
      body: JSON.stringify({ ...booking, reason: 'Rebooked after cancellation' })
    })
    assert.equal(rebook.response.status, 201, `${hospital.id}: cancelled slot can be rebooked`)

    // Full consultation workflow: CONFIRMED -> CHECKED_IN (nurse) -> IN_PROGRESS (doctor) -> COMPLETED (doctor)
    const rebookId = rebook.body.appointment.id
    assert.equal((await api(hospital.baseUrl, `/appointments/${rebookId}/status`, recepToken, { method: 'PATCH', body: JSON.stringify({ status: 'CONFIRMED' }) })).response.status, 200)
    assert.equal((await api(hospital.baseUrl, `/appointments/${rebookId}/status`, nurseToken, { method: 'PATCH', body: JSON.stringify({ status: 'CHECKED_IN' }) })).response.status, 200)
    assert.equal((await api(hospital.baseUrl, `/appointments/${rebookId}/status`, doctorToken, { method: 'PATCH', body: JSON.stringify({ status: 'IN_PROGRESS' }) })).response.status, 200)
    assert.equal((await api(hospital.baseUrl, `/appointments/${rebookId}/status`, recepToken, { method: 'PATCH', body: JSON.stringify({ status: 'COMPLETED' }) })).response.status, 409)
    assert.equal((await api(hospital.baseUrl, `/appointments/${rebookId}/status`, doctorToken, { method: 'PATCH', body: JSON.stringify({ status: 'COMPLETED' }) })).response.status, 200)

    // Cross-hospital isolation
    const foreign = hospitals.find((c) => c.id !== hospital.id)
    assert.ok(foreign.password)
    const foreignLogin = await api(foreign.baseUrl, '/auth/login', undefined, {
      method: 'POST',
      body: JSON.stringify({ email: foreign.email, password: foreign.password })
    })
    assert.equal(foreignLogin.response.status, 200)
    const isolated = await api(foreign.baseUrl, `/appointments/${rebookId}`, foreignLogin.body.accessToken)
    assert.equal(isolated.response.status, 404, `${hospital.id}: cross-hospital access must return 404`)
  }
})
