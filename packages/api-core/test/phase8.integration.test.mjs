import assert from 'node:assert/strict'
import test from 'node:test'
import dotenv from 'dotenv'
dotenv.config({ path: new URL('../../../.env', import.meta.url) })

const enabled = process.env.PHASE8_INTEGRATION === '1'
const baseCloud = 'http://localhost:5173/cloud'
const baseA = 'http://localhost:5173/hospital-a'

async function api(baseUrl, path, token, init = {}) {
  const headers = new Headers(init.headers)
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json')
  if (token) headers.set('authorization', `Bearer ${token}`)
  const response = await fetch(`${baseUrl}/api/v1${path}`, { ...init, headers, credentials: 'include' })
  const text = await response.text()
  let body
  try { body = JSON.parse(text) } catch { body = text }
  return { response, body }
}

test('Phase 8 cloud analytics, CSV export, notifications, audit logs, and role boundaries', { skip: !enabled }, async () => {
  const saEmail = process.env.SUPER_ADMIN_EMAIL ?? 'super-admin@edgecare.test'
  const saPassword = process.env.CLOUD_BOOTSTRAP_ADMIN_PASSWORD ?? process.env.SUPER_ADMIN_PASSWORD
  const pwA = process.env.HOSPITAL_A_BOOTSTRAP_ADMIN_PASSWORD
  assert.ok(saPassword && pwA, 'Missing CLOUD_BOOTSTRAP_ADMIN_PASSWORD or HOSPITAL_A_BOOTSTRAP_ADMIN_PASSWORD')

  const saToken = (await api(baseCloud, '/auth/login', undefined, { method: 'POST', body: JSON.stringify({ email: saEmail, password: saPassword }) })).body.accessToken
  const hospToken = (await api(baseA, '/auth/login', undefined, { method: 'POST', body: JSON.stringify({ email: 'admin@hospital-a.test', password: pwA }) })).body.accessToken
  assert.ok(saToken && hospToken)

  // Security boundary: hospital edge token MUST be denied on cloud analytics
  const denied = await api(baseCloud, '/analytics/overview', hospToken)
  assert.ok([401, 403].includes(denied.response.status), `Expected 401/403 for hospital token on cloud analytics, got ${denied.response.status}`)

  // Analytics overview correctness & completeness metadata
  const ov = await api(baseCloud, '/analytics/overview', saToken)
  assert.equal(ov.response.status, 200, 'analytics overview 200')
  assert.ok(ov.body.asOf, 'has asOf timestamp')
  assert.ok(['UP_TO_DATE', 'PARTIAL_OR_DELAYED'].includes(ov.body.dataCompleteness), 'has completeness indicator')
  assert.ok(Array.isArray(ov.body.hospitals) && ov.body.hospitals.length >= 1, 'has hospital metrics')
  assert.ok(typeof ov.body.totals.bedOccupancyPercent === 'number')
  assert.ok(typeof ov.body.totals.totalPatients === 'number')

  // CSV export
  const csv = await api(baseCloud, '/analytics/export', saToken)
  assert.equal(csv.response.status, 200, 'CSV export 200')
  assert.match(String(csv.body), /hospital_code,hospital_name,edge_connectivity,total_patients/)

  // Notifications retrieval & mark-read
  const notifs = await api(baseCloud, '/notifications', saToken)
  assert.equal(notifs.response.status, 200, 'notifications 200')
  assert.ok(Array.isArray(notifs.body.data))
  if (notifs.body.data.length > 0) {
    const firstId = notifs.body.data[0].id
    const readRes = await api(baseCloud, `/notifications/${firstId}/read`, saToken, { method: 'PATCH' })
    assert.equal(readRes.response.status, 200)
    assert.equal(readRes.body.notification.is_read, true)
  }

  // Immutable audit & cross-hospital exchange logs
  const audit = await api(baseCloud, '/analytics/audit?limit=25', saToken)
  assert.equal(audit.response.status, 200, 'audit logs 200')
  assert.ok(Array.isArray(audit.body.auditLogs))
  assert.ok(Array.isArray(audit.body.exchangeLogs))
})
