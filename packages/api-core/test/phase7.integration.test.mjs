import assert from 'node:assert/strict'
import { execFileSync, execSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import dotenv from 'dotenv'
dotenv.config({ path: new URL('../../../.env', import.meta.url) })

const enabled = process.env.PHASE7_INTEGRATION === '1'
const baseA = 'http://localhost:5173/hospital-a'
const baseCloud = 'http://localhost:5173/cloud'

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

test('Phase 7 HospitalFlow Edge emergency, beds, concurrent allocation, transfer, discharge, offline sync', { skip: !enabled }, async () => {
  const pwA = process.env.HOSPITAL_A_BOOTSTRAP_ADMIN_PASSWORD
  assert.ok(pwA)
  const token = (await api(baseA, '/auth/login', undefined, { method: 'POST', body: JSON.stringify({ email: 'admin@hospital-a.test', password: pwA }) })).body.accessToken
  const s = randomUUID().slice(0, 6)

  // Dept + Doctor + Ward + 2 Beds
  const dept = (await api(baseA, '/admin/departments', token, { method: 'POST', body: JSON.stringify({ code: `ER-${s}`, name: `Emergency ${s}` }) })).body.department
  const doc = (await api(baseA, '/admin/users', token, { method: 'POST', body: JSON.stringify({ email: `er-doc-${s}@example.test`, fullName: `ER Doc ${s}`, temporaryPassword: 'phase7-synthetic-password-2026', role: 'doctor', departmentId: dept.id }) })).body.user
  const ward = (await api(baseA, '/hospitalflow/wards', token, { method: 'POST', body: JSON.stringify({ code: `W-${s}`, name: `Ward ${s}`, wardType: 'ICU', capacity: 4, departmentId: dept.id }) })).body.ward
  const bed1 = (await api(baseA, '/hospitalflow/beds', token, { method: 'POST', body: JSON.stringify({ wardId: ward.id, bedNumber: `B1-${s}`, bedType: 'ICU' }) })).body.bed
  const bed2 = (await api(baseA, '/hospitalflow/beds', token, { method: 'POST', body: JSON.stringify({ wardId: ward.id, bedNumber: `B2-${s}`, bedType: 'ICU' }) })).body.bed

  // Emergency case (unidentified) + assign urgency/doctor/status
  const ec = await api(baseA, '/hospitalflow/emergency-cases', token, { method: 'POST', body: JSON.stringify({ isUnidentified: true, tempPatientLabel: `Unknown-${s}`, departmentId: dept.id, urgencyCategory: 'CRITICAL', chiefComplaint: 'Synthetic trauma' }) })
  assert.equal(ec.response.status, 201)
  const caseId = ec.body.emergencyCase.id
  assert.equal((await api(baseA, `/hospitalflow/emergency-cases/${caseId}`, token, { method: 'PATCH', body: JSON.stringify({ assignedDoctorId: doc.id, status: 'ASSIGNED' }) })).response.status, 200)

  // Rules-based recommendation requires staff confirmation
  const rec = await api(baseA, '/hospitalflow/recommendations?urgency=CRITICAL', token)
  assert.equal(rec.response.status, 200)
  assert.ok(rec.body.suggestedBeds.length >= 1)

  // Concurrent bed allocation: exactly one 201 and one 409!
  const concurrent = await Promise.all([
    api(baseA, '/hospitalflow/admissions', token, { method: 'POST', body: JSON.stringify({ emergencyCaseId: caseId, bedId: bed1.id, admissionReason: 'Race 1', staffConfirmed: true }) }),
    api(baseA, '/hospitalflow/admissions', token, { method: 'POST', body: JSON.stringify({ emergencyCaseId: caseId, bedId: bed1.id, admissionReason: 'Race 2', staffConfirmed: true }) })
  ])
  assert.deepEqual(concurrent.map((r) => r.response.status).sort(), [201, 409], 'Concurrent bed allocation must reject double-booking')
  const admId = concurrent.find((r) => r.response.status === 201).body.admission.id

  // Transfer bed1 -> bed2 (bed1 becomes CLEANING, bed2 OCCUPIED)
  const tr = await api(baseA, `/hospitalflow/admissions/${admId}/transfer`, token, { method: 'POST', body: JSON.stringify({ toBedId: bed2.id, reason: 'Synthetic transfer' }) })
  assert.equal(tr.response.status, 200)
  assert.equal(psqlScalar('edgecare-360-hospital-a-db-1', `SELECT status FROM beds WHERE id = '${bed1.id}';`), 'CLEANING')
  assert.equal(psqlScalar('edgecare-360-hospital-a-db-1', `SELECT status FROM beds WHERE id = '${bed2.id}';`), 'OCCUPIED')

  // Discharge -> bed2 becomes CLEANING
  assert.equal((await api(baseA, `/hospitalflow/admissions/${admId}/discharge`, token, { method: 'POST', body: JSON.stringify({ dischargeNotes: 'Recovered' }) })).response.status, 200)
  assert.equal(psqlScalar('edgecare-360-hospital-a-db-1', `SELECT status FROM beds WHERE id = '${bed2.id}';`), 'CLEANING')

  // Staff shift
  const shift = await api(baseA, '/hospitalflow/shifts', token, { method: 'POST', body: JSON.stringify({ userId: doc.id, departmentId: dept.id, shiftDate: new Date().toISOString().slice(0, 10), startsAt: '08:00', endsAt: '16:00', shiftRole: 'DOCTOR' }) })
  assert.equal(shift.response.status, 201)

  // Offline local ER case creation -> cloud reconnect sync
  try {
    execSync('docker compose stop cloud-api', { stdio: 'pipe' })
    await sleep(600)
    const offCase = await api(baseA, '/hospitalflow/emergency-cases', token, { method: 'POST', body: JSON.stringify({ isUnidentified: true, tempPatientLabel: `Offline-${s}`, urgencyCategory: 'HIGH' }) })
    assert.equal(offCase.response.status, 201, 'Offline ER registration must succeed locally')
    const offId = offCase.body.emergencyCase.id
    assert.equal(psqlScalar('edgecare-360-hospital-a-db-1', `SELECT status FROM sync_outbox WHERE entity_id = '${offId}' LIMIT 1;`), 'PENDING')

    execSync('docker compose start cloud-api', { stdio: 'pipe' })
    for (let i = 0; i < 15; i += 1) {
      try { if ((await fetch(`${baseCloud}/api/v1/health`)).ok) break } catch { /* retry */ }
      await sleep(1000)
    }
    await api(baseA, '/edge/sync-now', token, { method: 'POST' })
    assert.equal(psqlScalar('edgecare-360-hospital-a-db-1', `SELECT status FROM sync_outbox WHERE entity_id = '${offId}' LIMIT 1;`), 'SYNCED')
  } finally {
    execSync('docker compose start cloud-api', { stdio: 'ignore' })
  }
})
