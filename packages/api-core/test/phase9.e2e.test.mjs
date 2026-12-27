import assert from 'node:assert/strict'
import { execFileSync, execSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import dotenv from 'dotenv'
dotenv.config({ path: new URL('../../../.env', import.meta.url) })

const enabled = process.env.PHASE9_INTEGRATION === '1'
const baseCloud = 'http://localhost:5173/cloud'
const baseA = 'http://localhost:5173/hospital-a'
const baseB = 'http://localhost:5173/hospital-b'
const hospA = '10000000-0000-4000-8000-000000000001'
const hospB = '10000000-0000-4000-8000-000000000002'

async function api(baseUrl, path, token, init = {}) {
  const headers = new Headers(init.headers)
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json')
  if (token) headers.set('authorization', `Bearer ${token}`)
  const response = await fetch(`${baseUrl}/api/v1${path}`, { ...init, headers, credentials: 'include' })
  const body = response.status === 204 ? undefined : await response.json().catch(() => ({}))
  return { response, body }
}
function psqlScalar(container, sql) {
  return execFileSync('docker', ['exec', '-i', container, 'sh', '-c', 'psql -U postgres -d "$POSTGRES_DB" -t -A'], { input: sql, encoding: 'utf8' }).trim()
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)) }
function futureWeekday() {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() + 4)
  d.setUTCHours(10, 0, 0, 0)
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1)
  return d
}

test('Phase 9 complete end-to-end workflow + offline recovery', { skip: !enabled }, async () => {
  const saEmail = process.env.SUPER_ADMIN_EMAIL ?? 'super-admin@edgecare.test'
  const saPw = process.env.CLOUD_BOOTSTRAP_ADMIN_PASSWORD
  const pwA = process.env.HOSPITAL_A_BOOTSTRAP_ADMIN_PASSWORD
  const pwB = process.env.HOSPITAL_B_BOOTSTRAP_ADMIN_PASSWORD
  assert.ok(saPw && pwA && pwB, 'Missing bootstrap admin passwords in .env')

  const s = randomUUID().slice(0, 6)
  const synthPw = 'phase9-e2e-synthetic-2026'

  // 1. Authenticate Super Admin + Hospital A/B Admins
  const saToken = (await api(baseCloud, '/auth/login', undefined, { method: 'POST', body: JSON.stringify({ email: saEmail, password: saPw }) })).body.accessToken
  const adminA = (await api(baseA, '/auth/login', undefined, { method: 'POST', body: JSON.stringify({ email: 'admin@hospital-a.test', password: pwA }) })).body.accessToken
  const adminB = (await api(baseB, '/auth/login', undefined, { method: 'POST', body: JSON.stringify({ email: 'admin@hospital-b.test', password: pwB }) })).body.accessToken
  assert.ok(saToken && adminA && adminB)

  // 2. Hospital Admin A creates department, doctor, and receptionist
  const dept = (await api(baseA, '/admin/departments', adminA, { method: 'POST', body: JSON.stringify({ code: `P9-${s}`, name: `Cardiology ${s}` }) })).body.department
  const docUser = (await api(baseA, '/admin/users', adminA, { method: 'POST', body: JSON.stringify({ email: `p9-doc-${s}@example.test`, fullName: `Dr. P9 ${s}`, temporaryPassword: synthPw, role: 'doctor', departmentId: dept.id }) })).body.user
  const recUser = (await api(baseA, '/admin/users', adminA, { method: 'POST', body: JSON.stringify({ email: `p9-rec-${s}@example.test`, fullName: `Rec P9 ${s}`, temporaryPassword: synthPw, role: 'receptionist', departmentId: dept.id }) })).body.user
  assert.ok(dept?.id && docUser?.id && recUser?.id)

  const docToken = (await api(baseA, '/auth/login', undefined, { method: 'POST', body: JSON.stringify({ email: `p9-doc-${s}@example.test`, password: synthPw }) })).body.accessToken
  const recToken = (await api(baseA, '/auth/login', undefined, { method: 'POST', body: JSON.stringify({ email: `p9-rec-${s}@example.test`, password: synthPw }) })).body.accessToken

  // 3. Receptionist registers a patient at Hospital A
  const patientRes = await api(baseA, '/patients', recToken, {
    method: 'POST',
    body: JSON.stringify({ firstName: 'E2E', lastName: `Patient-${s}`, dateOfBirth: '1988-03-19', gender: 'female', email: `p9-pt-${s}@example.test` })
  })
  assert.equal(patientRes.response.status, 201)
  const patientId = patientRes.body.patient.id
  const patientIdent = patientRes.body.patient.patient_identifier

  // 4. Doctor sets availability; Receptionist books an appointment
  const slot = futureWeekday()
  assert.equal((await api(baseA, `/doctors/${docUser.id}/availability`, docToken, { method: 'POST', body: JSON.stringify({ departmentId: dept.id, weekday: slot.getUTCDay(), startsAt: '08:00', endsAt: '16:00' }) })).response.status, 201)
  const appt = await api(baseA, '/appointments', recToken, {
    method: 'POST',
    body: JSON.stringify({ patientId, doctorId: docUser.id, departmentId: dept.id, startsAt: slot.toISOString(), durationMinutes: 30, reason: 'E2E checkup' })
  })
  assert.equal(appt.response.status, 201)

  // 5-6. Doctor creates consultation encounter and prescription
  const enc = await api(baseA, `/patients/${patientId}/encounters`, docToken, {
    method: 'POST',
    body: JSON.stringify({ encounterType: 'consultation', chiefComplaint: 'Mild fatigue', diagnosis: 'Normal sinus rhythm (synthetic)' })
  })
  assert.equal(enc.response.status, 201)
  const rx = await api(baseA, `/patients/${patientId}/prescriptions`, docToken, {
    method: 'POST',
    body: JSON.stringify({ encounterId: enc.body.encounter.id, instructions: 'Synthetic hydration', items: [{ medicineName: 'Vitamin D3', dosage: '1000 IU', frequency: 'Daily', duration: '30 days' }] })
  })
  assert.equal(rx.response.status, 201)

  // 7-8. Create ward/bed and admit patient
  const ward = (await api(baseA, '/hospitalflow/wards', adminA, { method: 'POST', body: JSON.stringify({ code: `P9W-${s}`, name: `Ward P9 ${s}`, wardType: 'GENERAL', capacity: 2, departmentId: dept.id }) })).body.ward
  const bed = (await api(baseA, '/hospitalflow/beds', adminA, { method: 'POST', body: JSON.stringify({ wardId: ward.id, bedNumber: `101-${s}`, bedType: 'STANDARD' }) })).body.bed
  const adm = await api(baseA, '/hospitalflow/admissions', adminA, { method: 'POST', body: JSON.stringify({ patientId, bedId: bed.id, admissionReason: 'Observation', staffConfirmed: true }) })
  assert.equal(adm.response.status, 201)

  // 9. Hospital A grants consent for Hospital B & synchronizes permitted metadata to cloud
  const consent = await api(baseA, '/edge/consents', adminA, {
    method: 'POST',
    body: JSON.stringify({ patientId, granteeHospitalId: hospB, purpose: 'continuity_of_care', scope: ['demographics', 'encounters', 'prescriptions'] })
  })
  assert.equal(consent.response.status, 201)
  await api(baseA, '/edge/sync-now', adminA, { method: 'POST' })
  assert.equal(psqlScalar('edgecare-360-cloud-db-1', `SELECT COUNT(*) FROM global_patient_index WHERE local_patient_id = '${patientId}';`), '1')

  // 10-12. Hospital B searches MPI & retrieves authorized external records
  const search = await api(baseB, `/edge/exchange/search?q=${encodeURIComponent(patientIdent)}`, adminB)
  assert.equal(search.response.status, 200)
  assert.ok(search.body.data.some((r) => r.local_patient_id === patientId))
  const exch = await api(baseB, '/edge/exchange/request', adminB, {
    method: 'POST',
    body: JSON.stringify({ sourceHospitalId: hospA, localPatientId: patientId, purpose: 'continuity_of_care', requestedScope: ['demographics', 'encounters', 'prescriptions'] })
  })
  assert.equal(exch.response.status, 200)
  assert.equal(exch.body.record.demographics.patient_identifier, patientIdent)
  assert.equal(exch.body.record.encounters.length, 1)
  assert.equal(exch.body.record.prescriptions.length, 1)

  // 13-14. Emergency case registration & queue management
  const ec = await api(baseA, '/hospitalflow/emergency-cases', recToken, { method: 'POST', body: JSON.stringify({ patientId, departmentId: dept.id, chiefComplaint: 'Synthetic ER arrival' }) })
  assert.equal(ec.response.status, 201)
  assert.equal((await api(baseA, `/hospitalflow/emergency-cases/${ec.body.emergencyCase.id}`, docToken, { method: 'PATCH', body: JSON.stringify({ urgencyCategory: 'HIGH', assignedDoctorId: docUser.id, status: 'ASSIGNED' }) })).response.status, 200)

  // 15. Cloud analytics reflects synced statistics
  await api(baseA, '/edge/sync-now', adminA, { method: 'POST' })
  const analytics = await api(baseCloud, '/analytics/overview', saToken)
  assert.equal(analytics.response.status, 200)
  assert.ok(analytics.body.totals.totalPatients >= 1)
  assert.ok(analytics.body.totals.appointments >= 1)
  assert.ok(analytics.body.totals.admissions >= 1)
  assert.ok(analytics.body.totals.emergencyCases >= 1)

  // Part C: Offline & Recovery check
  try {
    execSync('docker compose stop cloud-api', { stdio: 'pipe' })
    await sleep(600)
    const offPt = await api(baseA, '/patients', recToken, {
      method: 'POST',
      body: JSON.stringify({ firstName: 'Offline', lastName: `P9-${s}`, email: `p9-off-${s}@example.test` })
    })
    assert.equal(offPt.response.status, 201, 'Local registration works while cloud is stopped')
    const offId = offPt.body.patient.id
    assert.equal(psqlScalar('edgecare-360-hospital-a-db-1', `SELECT status FROM sync_outbox WHERE entity_id = '${offId}' LIMIT 1;`), 'PENDING')

    const exchBlocked = await api(baseB, '/edge/exchange/request', adminB, {
      method: 'POST',
      body: JSON.stringify({ sourceHospitalId: hospA, localPatientId: patientId, purpose: 'continuity_of_care', requestedScope: ['demographics'] })
    })
    assert.equal(exchBlocked.response.status, 503, 'Cloud-dependent exchange blocked while offline')

    execSync('docker compose start cloud-api', { stdio: 'pipe' })
    for (let i = 0; i < 15; i += 1) {
      try { if ((await fetch(`${baseCloud}/api/v1/health`)).ok) break } catch { /* retry */ }
      await sleep(1000)
    }
    let syncedState = 'PENDING'
    for (let i = 0; i < 12; i += 1) {
      await api(baseA, '/edge/sync-now', adminA, { method: 'POST' })
      syncedState = psqlScalar('edgecare-360-hospital-a-db-1', `SELECT status FROM sync_outbox WHERE entity_id = '${offId}' LIMIT 1;`)
      if (syncedState === 'SYNCED') break
      await sleep(1000)
    }
    assert.equal(syncedState, 'SYNCED')
    assert.equal(psqlScalar('edgecare-360-cloud-db-1', `SELECT COUNT(*) FROM edge_sync_events WHERE entity_id = '${offId}';`), '1')
  } finally {
    execSync('docker compose start cloud-api', { stdio: 'ignore' })
  }
})
