import assert from 'node:assert/strict'
import { execFileSync, execSync } from 'node:child_process'
import test from 'node:test'
import dotenv from 'dotenv'
dotenv.config({ path: new URL('../../../.env', import.meta.url) })

const enabled = process.env.PHASE5_INTEGRATION === '1'
const baseA = 'http://localhost:5173/hospital-a'
const baseB = 'http://localhost:5173/hospital-b'
const baseCloud = 'http://localhost:5173/cloud'

async function api(baseUrl, path, token, init = {}) {
  const headers = new Headers(init.headers)
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json')
  if (token) headers.set('authorization', `Bearer ${token}`)
  const response = await fetch(`${baseUrl}/api/v1${path}`, { ...init, headers, credentials: 'include' })
  const body = response.status === 204 ? undefined : await response.json().catch(() => ({}))
  return { response, body }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function psqlScalar(container, sql) {
  return execFileSync(
    'docker',
    ['exec', '-i', container, 'sh', '-c', 'psql -U postgres -d "$POSTGRES_DB" -t -A'],
    { input: sql, encoding: 'utf8' }
  ).trim()
}

test('Phase 5 live edge autonomy, offline outbox queuing, and cloud recovery sync', { skip: !enabled }, async () => {
  const pwA = process.env.HOSPITAL_A_BOOTSTRAP_ADMIN_PASSWORD
  const pwB = process.env.HOSPITAL_B_BOOTSTRAP_ADMIN_PASSWORD
  assert.ok(pwA && pwB, 'Missing Hospital A/B bootstrap admin passwords in .env')

  // 1. Login at Hospital A and Hospital B while cloud is ONLINE
  const loginA = await api(baseA, '/auth/login', undefined, { method: 'POST', body: JSON.stringify({ email: 'admin@hospital-a.test', password: pwA }) })
  assert.equal(loginA.response.status, 200, 'Hospital A admin login')
  const tokenA = loginA.body.accessToken

  const loginB = await api(baseB, '/auth/login', undefined, { method: 'POST', body: JSON.stringify({ email: 'admin@hospital-b.test', password: pwB }) })
  assert.equal(loginB.response.status, 200, 'Hospital B admin login')
  const tokenB = loginB.body.accessToken

  // Trigger sync check so Hospital A is ONLINE
  const onlineStatus = await api(baseA, '/edge/sync-now', tokenA, { method: 'POST' })
  assert.equal(onlineStatus.response.status, 200)
  assert.equal(onlineStatus.body.connectivityStatus, 'ONLINE', 'Hospital A should detect cloud ONLINE')

  // 2. Register Patient 1 at Hospital A while ONLINE
  const suffix1 = crypto.randomUUID().slice(0, 8)
  const p1 = await api(baseA, '/patients', tokenA, {
    method: 'POST',
    body: JSON.stringify({ firstName: 'OnlineEdge', lastName: `P5-${suffix1}`, email: `p5-online-${suffix1}@example.test` })
  })
  assert.equal(p1.response.status, 201, 'Register Patient 1 online')
  const p1Id = p1.body.patient.id

  // Confirm Patient 1 exists in Hospital A's DB and syncs to cloud ledger
  assert.equal(psqlScalar('edgecare-360-hospital-a-db-1', `SELECT COUNT(*) FROM patients WHERE id = '${p1Id}';`), '1')
  const sync1 = await api(baseA, '/edge/sync-now', tokenA, { method: 'POST' })
  assert.equal(sync1.response.status, 200)
  assert.equal(psqlScalar('edgecare-360-hospital-a-db-1', `SELECT status FROM sync_outbox WHERE entity_id = '${p1Id}' ORDER BY created_at DESC LIMIT 1;`), 'SYNCED')
  assert.equal(psqlScalar('edgecare-360-cloud-db-1', `SELECT COUNT(*) FROM edge_sync_events WHERE entity_id = '${p1Id}';`), '1')

  // 3. Confirm Hospital B cannot read Patient 1 via API OR reach Hospital A's DB container
  const crossApi = await api(baseB, `/patients/${p1Id}`, tokenB)
  assert.equal(crossApi.response.status, 404, 'Hospital B must get 404 for Hospital A patient')
  let dbIsolated = false
  try {
    execSync(`docker exec edgecare-360-hospital-b-edge-1 node -e "import('node:dns/promises').then(d=>d.lookup('hospital-a-db').then(()=>process.exit(1)).catch(()=>process.exit(0)))"`, { stdio: 'ignore' })
    dbIsolated = true
  } catch {
    dbIsolated = false
  }
  assert.equal(dbIsolated, true, 'Hospital B edge must NOT resolve hospital-a-db')

  // 4. STOP the cloud API container!
  try {
    execSync('docker compose stop cloud-api', { stdio: 'pipe' })
    await sleep(1000)

    let offlineStatus = await api(baseA, '/edge/sync-now', tokenA, { method: 'POST' })
    for (let i = 0; i < 6 && offlineStatus.body.connectivityStatus !== 'OFFLINE'; i += 1) {
      await sleep(1000)
      offlineStatus = await api(baseA, '/edge/sync-now', tokenA, { method: 'POST' })
    }
    assert.equal(offlineStatus.response.status, 200)
    assert.equal(offlineStatus.body.connectivityStatus, 'OFFLINE', 'Hospital A should detect cloud OFFLINE')

    // 5. Register Patient 2 at Hospital A while cloud-api is STOPPED
    const suffix2 = crypto.randomUUID().slice(0, 8)
    const p2 = await api(baseA, '/patients', tokenA, {
      method: 'POST',
      body: JSON.stringify({ firstName: 'OfflineEdge', lastName: `P5-${suffix2}`, email: `p5-offline-${suffix2}@example.test` })
    })
    assert.equal(p2.response.status, 201, 'Register Patient 2 OFFLINE at Hospital A must succeed!')
    const p2Id = p2.body.patient.id

    // 6. Verify Patient 2 is saved in Hospital A's DB
    assert.equal(psqlScalar('edgecare-360-hospital-a-db-1', `SELECT COUNT(*) FROM patients WHERE id = '${p2Id}';`), '1')

    // 7. Verify outbox event remains PENDING locally and NOT yet in cloud ledger
    const outboxAfterOffline = await api(baseA, '/edge/outbox?status=PENDING', tokenA)
    assert.equal(outboxAfterOffline.response.status, 200)
    assert.ok(outboxAfterOffline.body.data.some((row) => row.entity_id === p2Id && row.status === 'PENDING'), 'Outbox must show Patient 2 PENDING')
    assert.equal(psqlScalar('edgecare-360-cloud-db-1', `SELECT COUNT(*) FROM edge_sync_events WHERE entity_id = '${p2Id}';`), '0')

    // 8. RESTART the cloud API container!
    execSync('docker compose start cloud-api', { stdio: 'pipe' })
    // Wait until cloud-api health responds OK
    let healthy = false
    for (let i = 0; i < 15; i += 1) {
      try {
        const res = await fetch(`${baseCloud}/api/v1/health`)
        if (res.ok) { healthy = true; break }
      } catch { /* retrying */ }
      await sleep(1000)
    }
    assert.equal(healthy, true, 'Cloud API should restart cleanly')

    // 9. Verify sync worker detects ONLINE and processes Patient 2's pending event!
    const recovered = await api(baseA, '/edge/sync-now', tokenA, { method: 'POST' })
    assert.equal(recovered.response.status, 200)
    assert.equal(recovered.body.connectivityStatus, 'ONLINE', 'Hospital A should return ONLINE')
    assert.equal(psqlScalar('edgecare-360-hospital-a-db-1', `SELECT status FROM sync_outbox WHERE entity_id = '${p2Id}' ORDER BY created_at DESC LIMIT 1;`), 'SYNCED')
    assert.equal(psqlScalar('edgecare-360-cloud-db-1', `SELECT COUNT(*) FROM edge_sync_events WHERE entity_id = '${p2Id}';`), '1')
  } finally {
    // Always guarantee cloud-api is left running
    execSync('docker compose start cloud-api', { stdio: 'ignore' })
  }
})
