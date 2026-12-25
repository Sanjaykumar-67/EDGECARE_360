import assert from 'node:assert/strict'
import test from 'node:test'
import { deriveSyncKey, enqueueOutboxEvent } from '../dist/sync/outbox.js'
import { parseServiceConfig } from '../dist/config.js'

test('deriveSyncKey is deterministic and never exposes raw JWT secret', () => {
  const secret = 'this-is-a-synthetic-jwt-secret-longer-than-32-chars'
  const config = parseServiceConfig('edge', 'edge-test', {
    PGHOST: 'localhost',
    PGDATABASE: 'edge_a',
    PGUSER: 'app_a',
    PGPASSWORD: 'pw',
    AUTH_JWT_SECRET: secret,
    HOSPITAL_ID: '10000000-0000-4000-8000-000000000001',
    HOSPITAL_NAME: 'Hospital A',
    EDGE_NODE_ID: '20000000-0000-4000-8000-000000000001',
    CLOUD_API_URL: 'http://cloud-api:9000/'
  })
  const key = deriveSyncKey(config)
  assert.equal(key.length, 64)
  assert.notEqual(key, secret)
  assert.equal(config.cloudApiUrl, 'http://cloud-api:9000')
})

test('enqueueOutboxEvent writes PENDING event using caller transaction client', async () => {
  const queries = []
  const fakeClient = {
    async query(sql, values) {
      queries.push({ sql, values })
      return { rowCount: 1 }
    }
  }
  const eventId = await enqueueOutboxEvent(
    fakeClient,
    {
      role: 'edge',
      serviceName: 'edge-test',
      port: 8001,
      nodeEnv: 'test',
      database: { host: 'db', port: 5432, name: 'd', user: 'u', password: 'p' },
      corsOrigins: [],
      authJwtSecret: 'x'.repeat(40),
      secureCookies: false,
      hospitalId: '10000000-0000-4000-8000-000000000001',
      hospitalName: 'Hospital A',
      edgeNodeId: '20000000-0000-4000-8000-000000000001'
    },
    {
      entityType: 'patient',
      entityId: '30000000-0000-4000-8000-000000000001',
      eventType: 'patient.registered',
      payload: { patientIdentifier: 'PT-100000-ABCD1234', status: 'active' }
    }
  )
  assert.ok(eventId)
  assert.equal(queries.length, 1)
  assert.match(queries[0].sql, /INSERT INTO sync_outbox/)
  assert.match(queries[0].sql, /'PENDING'/)
  assert.equal(queries[0].values[1], '10000000-0000-4000-8000-000000000001')
  assert.equal(queries[0].values[2], '20000000-0000-4000-8000-000000000001')
})
