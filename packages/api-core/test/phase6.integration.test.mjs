import assert from 'node:assert/strict'
import { execFileSync, execSync } from 'node:child_process'
import { createHmac, randomUUID } from 'node:crypto'
import test from 'node:test'
import dotenv from 'dotenv'
dotenv.config({ path: new URL('../../../.env', import.meta.url) })

const enabled = process.env.PHASE6_INTEGRATION === '1'
const baseA = 'http://localhost:5173/hospital-a'
const baseB = 'http://localhost:5173/hospital-b'
const baseCloud = 'http://localhost:5173/cloud'
const hospA = '10000000-0000-4000-8000-000000000001'
const hospB = '10000000-0000-4000-8000-000000000002'
const nodeA = '20000000-0000-4000-8000-000000000001'

function syncKey() {
  return createHmac('sha256', process.env.AUTH_JWT_SECRET).update('edgecare-360-edge-sync-v1').digest('hex')
}

async function api(baseUrl, path, token, init = {}) {
  const headers = new Headers(init.headers)
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json')
  if (token) headers.set('authorization', `Bearer ${token}`)
  const response = await fetch(`${baseUrl}/api/v1${path}`, { ...init, headers, credentials: 'include' })
  const body = response.status === 204 ? undefined : await response.json().catch(() => ({}))
  return { response, body }
}

function psqlScalar(container, sql) {
  return execFileSync(
    'docker',
    ['exec', '-i', container, 'sh', '-c', 'psql -U postgres -d "$POSTGRES_DB" -t -A'],
    { input: sql, encoding: 'utf8' }
  ).trim()
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)) }

test('Phase 6 MedSync scenarios 1-6', { skip: !enabled }, async () => {
  const pwA = process.env.HOSPITAL_A_BOOTSTRAP_ADMIN_PASSWORD
  const pwB = process.env.HOSPITAL_B_BOOTSTRAP_ADMIN_PASSWORD
  assert.ok(pwA && pwB, 'Missing bootstrap admin passwords')

  const tokenA = (await api(baseA, '/auth/login', undefined, { method: 'POST', body: JSON.stringify({ email: 'admin@hospital-a.test', password: pwA }) })).body.accessToken
  const tokenB = (await api(baseB, '/auth/login', undefined, { method: 'POST', body: JSON.stringify({ email: 'admin@hospital-b.test', password: pwB }) })).body.accessToken
  assert.ok(tokenA && tokenB)

  // Scenario 1: Register patient + encounter at Hospital A and sync MPI index to cloud
  const s1 = randomUUID().slice(0, 8)
  const p1 = await api(baseA, '/patients', tokenA, {
    method: 'POST',
    body: JSON.stringify({ firstName: 'MedSync', lastName: `One-${s1}`, dateOfBirth: '1991-05-14', gender: 'female', email: `ms1-${s1}@example.test` })
  })
  assert.equal(p1.response.status, 201, 'S1 register patient')
  const p1Id = p1.body.patient.id
  const p1Identifier = p1.body.patient.patient_identifier

  const enc1 = await api(baseA, `/patients/${p1Id}/encounters`, tokenA, {
    method: 'POST',
    body: JSON.stringify({ encounterType: 'consultation', chiefComplaint: 'Synthetic checkup', diagnosis: 'Normal' })
  })
  assert.equal(enc1.response.status, 201, 'S1 encounter')

  await api(baseA, '/edge/sync-now', tokenA, { method: 'POST' })
  assert.equal(psqlScalar('edgecare-360-cloud-db-1', `SELECT COUNT(*) FROM global_patient_index WHERE local_patient_id = '${p1Id}';`), '1', 'S1 MPI index synced')

  // Scenario 3: Duplicate event delivery returns DUPLICATE without duplicating cloud rows
  const { computePayloadHash } = await import('../dist/sync/outbox.js')
  const dupId = randomUUID()
  const dupPayload = { patientIdentifier: 'DUP-TEST', status: 'active' }
  const dupEnvelope = {
    eventId: dupId, hospitalId: hospA, edgeNodeId: nodeA,
    entityType: 'patient', entityId: randomUUID(), eventType: 'patient.registered',
    schemaVersion: 1, recordVersion: 1, baseVersion: 0,
    payloadHash: computePayloadHash(dupPayload), metadataSummary: dupPayload,
    occurredAt: new Date().toISOString()
  }
  const headers = { 'x-edge-sync-key': syncKey() }
  const firstSend = await api(baseCloud, '/sync/events', undefined, { method: 'POST', headers, body: JSON.stringify({ events: [dupEnvelope] }) })
  const secondSend = await api(baseCloud, '/sync/events', undefined, { method: 'POST', headers, body: JSON.stringify({ events: [dupEnvelope] }) })
  assert.equal(firstSend.body.acks[0].outcome, 'ACCEPTED', 'S3 first send ACCEPTED')
  assert.equal(secondSend.body.acks[0].outcome, 'DUPLICATE', 'S3 retry returns DUPLICATE')
  assert.equal(psqlScalar('edgecare-360-cloud-db-1', `SELECT COUNT(*) FROM edge_sync_events WHERE event_id = '${dupId}';`), '1', 'S3 single inbox row')

  // Scenario 3b: Tampered payload with reused event_id is REJECTED
  const tampered = await api(baseCloud, '/sync/events', undefined, {
    method: 'POST', headers,
    body: JSON.stringify({ events: [{ ...dupEnvelope, metadataSummary: { patientIdentifier: 'TAMPERED', status: 'active' }, payloadHash: computePayloadHash({ patientIdentifier: 'TAMPERED', status: 'active' }) }] })
  })
  assert.equal(tampered.body.acks[0].outcome, 'REJECTED', 'S3b tampered payload rejected')
  assert.equal(tampered.body.acks[0].errorCode, 'PAYLOAD_HASH_MISMATCH')

  // Scenario 5: Version conflict detection & preservation (no silent overwrite)
  const conflictEntity = randomUUID()
  const v1Payload = { note: 'v1' }
  const v2Payload = { note: 'v2-stale-base' }
  const c1 = await api(baseCloud, '/sync/events', undefined, {
    method: 'POST', headers,
    body: JSON.stringify({ events: [{ ...dupEnvelope, eventId: randomUUID(), entityId: conflictEntity, recordVersion: 2, baseVersion: 1, payloadHash: computePayloadHash(v1Payload), metadataSummary: v1Payload }] })
  })
  assert.equal(c1.body.acks[0].outcome, 'ACCEPTED')
  const c2 = await api(baseCloud, '/sync/events', undefined, {
    method: 'POST', headers,
    body: JSON.stringify({ events: [{ ...dupEnvelope, eventId: randomUUID(), entityId: conflictEntity, recordVersion: 2, baseVersion: 1, payloadHash: computePayloadHash(v2Payload), metadataSummary: v2Payload }] })
  })
  assert.equal(c2.body.acks[0].outcome, 'CONFLICT', 'S5 competing update produces CONFLICT')
  assert.equal(psqlScalar('edgecare-360-cloud-db-1', `SELECT COUNT(*) FROM sync_conflicts WHERE entity_id = '${conflictEntity}' AND status = 'OPEN';`), '1', 'S5 conflict stored')
  const curSnap = psqlScalar('edgecare-360-cloud-db-1', `SELECT projection->>'note' FROM sync_aggregates WHERE entity_id = '${conflictEntity}';`)
  assert.equal(curSnap, 'v1', 'S5 no silent overwrite')

  // Scenario 4: Cross-hospital record exchange (denied without consent, granted with consent, denied after revoke)
  const search = await api(baseB, `/edge/exchange/search?q=${encodeURIComponent(p1Identifier)}`, tokenB)
  assert.equal(search.response.status, 200)
  assert.ok(search.body.data.some((r) => r.local_patient_id === p1Id), 'S4 Hospital B finds MPI entry')

  const deniedNoConsent = await api(baseB, '/edge/exchange/request', tokenB, {
    method: 'POST',
    body: JSON.stringify({ sourceHospitalId: hospA, localPatientId: p1Id, purpose: 'continuity_of_care', requestedScope: ['demographics', 'encounters'] })
  })
  assert.equal(deniedNoConsent.response.status, 403, 'S4 denied without consent')

  const grantedConsent = await api(baseA, '/edge/consents', tokenA, {
    method: 'POST',
    body: JSON.stringify({ patientId: p1Id, granteeHospitalId: hospB, purpose: 'continuity_of_care', scope: ['demographics', 'encounters'] })
  })
  assert.equal(grantedConsent.response.status, 201, 'S4 consent created at Hospital A')
  const consentId = grantedConsent.body.consent.id
  await api(baseA, '/edge/sync-now', tokenA, { method: 'POST' })

  const exchanged = await api(baseB, '/edge/exchange/request', tokenB, {
    method: 'POST',
    body: JSON.stringify({ sourceHospitalId: hospA, localPatientId: p1Id, purpose: 'continuity_of_care', requestedScope: ['demographics', 'encounters'] })
  })
  assert.equal(exchanged.response.status, 200, 'S4 exchange granted with active consent')
  assert.equal(exchanged.body.record.demographics.patient_identifier, p1Identifier)
  assert.equal(exchanged.body.record.encounters.length, 1)

  const revoked = await api(baseA, `/edge/consents/${consentId}/revoke`, tokenA, { method: 'PATCH' })
  assert.equal(revoked.response.status, 200, 'S4 consent revoked')
  await api(baseA, '/edge/sync-now', tokenA, { method: 'POST' })

  const deniedAfterRevoke = await api(baseB, '/edge/exchange/request', tokenB, {
    method: 'POST',
    body: JSON.stringify({ sourceHospitalId: hospA, localPatientId: p1Id, purpose: 'continuity_of_care', requestedScope: ['demographics'] })
  })
  assert.equal(deniedAfterRevoke.response.status, 403, 'S4 denied after revocation')

  // Scenario 2 & 6: Disconnect cloud, create local record, RESTART edge server, verify outbox survives, restore cloud & sync
  try {
    execSync('docker compose stop cloud-api', { stdio: 'pipe' })
    await sleep(800)

    const s2 = randomUUID().slice(0, 8)
    const p2 = await api(baseA, '/patients', tokenA, {
      method: 'POST',
      body: JSON.stringify({ firstName: 'RestartSafe', lastName: `Two-${s2}`, dateOfBirth: '1985-08-22', gender: 'male', email: `ms2-${s2}@example.test` })
    })
    assert.equal(p2.response.status, 201, 'S2 offline patient registration')
    const p2Id = p2.body.patient.id

    // Scenario 6: Restart Hospital A edge while event is PENDING
    execSync('docker compose restart hospital-a-edge', { stdio: 'pipe' })
    let edgeReady = false
    for (let i = 0; i < 15; i += 1) {
      try { if ((await fetch(`${baseA}/api/v1/health`)).ok) { edgeReady = true; break } } catch { /* retry */ }
      await sleep(1000)
    }
    assert.equal(edgeReady, true, 'S6 edge server restarted healthy')
    assert.equal(psqlScalar('edgecare-360-hospital-a-db-1', `SELECT status FROM sync_outbox WHERE entity_id = '${p2Id}' ORDER BY created_at DESC LIMIT 1;`), 'PENDING', 'S6 outbox survived restart')

    // Restore cloud and verify eventual sync
    execSync('docker compose start cloud-api', { stdio: 'pipe' })
    let cloudReady = false
    for (let i = 0; i < 15; i += 1) {
      try { if ((await fetch(`${baseCloud}/api/v1/health`)).ok) { cloudReady = true; break } } catch { /* retry */ }
      await sleep(1000)
    }
    assert.equal(cloudReady, true, 'S2 cloud restarted healthy')

    const tokenA2 = (await api(baseA, '/auth/login', undefined, { method: 'POST', body: JSON.stringify({ email: 'admin@hospital-a.test', password: pwA }) })).body.accessToken
    await api(baseA, '/edge/sync-now', tokenA2, { method: 'POST' })
    assert.equal(psqlScalar('edgecare-360-hospital-a-db-1', `SELECT status FROM sync_outbox WHERE entity_id = '${p2Id}' ORDER BY created_at DESC LIMIT 1;`), 'SYNCED', 'S2/S6 synced after recovery')
    assert.equal(psqlScalar('edgecare-360-cloud-db-1', `SELECT COUNT(*) FROM global_patient_index WHERE local_patient_id = '${p2Id}';`), '1', 'S2/S6 MPI indexed after recovery')
  } finally {
    execSync('docker compose start cloud-api', { stdio: 'ignore' })
  }
})
