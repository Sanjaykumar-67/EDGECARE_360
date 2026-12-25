import assert from 'node:assert/strict'
import test from 'node:test'
import dotenv from 'dotenv'

dotenv.config({ path: new URL('../../../.env', import.meta.url) })

const enabled = process.env.PHASE3_INTEGRATION === '1'
const hospitals = ['a', 'b', 'c'].map((id) => ({
  id,
  baseUrl: process.env[`PHASE3_HOSPITAL_${id.toUpperCase()}_URL`] ?? `http://localhost:5173/hospital-${id}`,
  email: process.env[`PHASE3_HOSPITAL_${id.toUpperCase()}_EMAIL`] ?? `admin@hospital-${id}.test`,
  password: process.env[`HOSPITAL_${id.toUpperCase()}_BOOTSTRAP_ADMIN_PASSWORD`]
}))

async function api(baseUrl, path, token, init = {}) {
  const headers = new Headers(init.headers)
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json')
  if (token) headers.set('authorization', `Bearer ${token}`)
  const response = await fetch(`${baseUrl}/api/v1${path}`, { ...init, headers })
  const body = response.headers.get('content-type')?.includes('application/json')
    ? await response.json()
    : await response.text()
  return { response, body }
}

test('Phase 3 synthetic patient workflows remain local to each hospital edge', { skip: !enabled }, async () => {
  for (const hospital of hospitals) {
    assert.ok(hospital.password, `Missing HOSPITAL_${hospital.id.toUpperCase()}_BOOTSTRAP_ADMIN_PASSWORD`)
    const login = await api(hospital.baseUrl, '/auth/login', undefined, {
      method: 'POST',
      body: JSON.stringify({ email: hospital.email, password: hospital.password })
    })
    assert.equal(login.response.status, 200, `${hospital.id}: admin login failed`)
    const token = login.body.accessToken
    const suffix = `${hospital.id}-${crypto.randomUUID()}`
    const registration = await api(hospital.baseUrl, '/patients', token, {
      method: 'POST',
      body: JSON.stringify({ firstName: 'Synthetic', lastName: `Phase3 ${suffix}`, gender: 'unknown' })
    })
    assert.equal(registration.response.status, 201, `${hospital.id}: patient registration failed`)
    const patientId = registration.body.patient.id
    assert.match(registration.body.patient.patient_identifier, /^PT-[A-F0-9]{6}-[A-F0-9]{8}$/)

    const encounter = await api(hospital.baseUrl, `/patients/${patientId}/encounters`, token, {
      method: 'POST', body: JSON.stringify({ chiefComplaint: 'Synthetic integration test' })
    })
    assert.equal(encounter.response.status, 201, `${hospital.id}: encounter creation failed`)
    const encounterId = encounter.body.encounter.id

    const prescription = await api(hospital.baseUrl, `/patients/${patientId}/prescriptions`, token, {
      method: 'POST',
      body: JSON.stringify({ encounterId, items: [{ medicineName: 'Synthetic test medicine', dosage: '1 tablet', frequency: 'once daily', duration: '1 day' }] })
    })
    assert.equal(prescription.response.status, 201, `${hospital.id}: prescription creation failed`)

    const labContent = Buffer.alloc(1_200_000, 'x')
    const lab = await api(hospital.baseUrl, `/patients/${patientId}/lab-reports`, token, {
      method: 'POST',
      body: JSON.stringify({ encounterId, title: 'Synthetic report', reportType: 'integration', mimeType: 'text/plain', fileName: 'synthetic.txt', contentBase64: labContent.toString('base64') })
    })
    assert.equal(lab.response.status, 201, `${hospital.id}: lab upload failed`)

    const discharge = await api(hospital.baseUrl, `/patients/${patientId}/discharge-summaries`, token, {
      method: 'POST', body: JSON.stringify({ encounterId, summary: 'Synthetic integration discharge' })
    })
    assert.equal(discharge.response.status, 201, `${hospital.id}: discharge creation failed`)

    const history = await api(hospital.baseUrl, `/patients/${patientId}/history`, token)
    assert.equal(history.response.status, 200, `${hospital.id}: history read failed`)
    assert.equal(history.body.encounters.length, 1)
    assert.equal(history.body.prescriptions.length, 1)
    assert.equal(history.body.labReports.length, 1)
    assert.equal(history.body.dischargeSummaries.length, 1)

    const download = await fetch(`${hospital.baseUrl}/api/v1/patients/lab-reports/${lab.body.labReport.id}/download`, {
      headers: { authorization: `Bearer ${token}` }
    })
    assert.equal(download.status, 200, `${hospital.id}: lab download failed`)
    assert.equal((await download.arrayBuffer()).byteLength, labContent.length)

    const foreign = hospitals.find((candidate) => candidate.id !== hospital.id)
    const foreignLogin = await api(foreign.baseUrl, '/auth/login', undefined, {
      method: 'POST',
      body: JSON.stringify({ email: foreign.email, password: foreign.password })
    })
    assert.equal(foreignLogin.response.status, 200, `${foreign.id}: admin login failed`)
    const isolated = await api(foreign.baseUrl, `/patients/${patientId}`, foreignLogin.body.accessToken)
    assert.equal(isolated.response.status, 404, `${hospital.id} patient was visible to ${foreign.id}`)
  }
})