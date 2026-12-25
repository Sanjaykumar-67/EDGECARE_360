import assert from 'node:assert/strict'
import test from 'node:test'
import { createApi } from '../dist/index.js'

const config = {
  role: 'edge',
  serviceName: 'test-edge',
  port: 0,
  nodeEnv: 'test',
  database: {
    host: '127.0.0.1',
    port: 1,
    name: 'unavailable',
    user: 'test',
    password: 'test'
  },
  corsOrigins: ['http://localhost:5173'],
  hospitalId: '10000000-0000-4000-8000-000000000001',
  hospitalName: 'Test Hospital',
  edgeNodeId: '20000000-0000-4000-8000-000000000001'
}

async function withServer(handler) {
  const { app, pool } = createApi(config)
  const server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  const address = server.address()
  try {
    return await handler(`http://127.0.0.1:${address.port}`)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    await pool.end()
  }
}

test('liveness does not depend on PostgreSQL availability', async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/health`)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { status: 'ok', service: 'test-edge' })
  })
})

test('API readiness reports degraded when PostgreSQL cannot be reached', async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/v1/health`)
    assert.equal(response.status, 503)
    const body = await response.json()
    assert.equal(body.status, 'degraded')
    assert.equal(body.role, 'edge')
    assert.equal(body.hospitalName, 'Test Hospital')
    assert.equal(body.dependencies.database.status, 'disconnected')
  })
})

test('CORS rejects an unconfigured browser origin', async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/health`, { headers: { Origin: 'https://untrusted.example' } })
    assert.equal(response.status, 403)
    assert.equal((await response.json()).error.code, 'CORS_ORIGIN_DENIED')
  })
})
