import { performance } from 'node:perf_hooks'
import dotenv from 'dotenv'
dotenv.config({ path: new URL('../../../.env', import.meta.url) })

const baseCloud = 'http://localhost:5173/cloud'
const baseA = 'http://localhost:5173/hospital-a'
const ITERATIONS = 30

async function login(base, email, password) {
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password })
  })
  const body = await res.json()
  if (!res.ok) throw new Error(`Login failed at ${base}: ${res.status}`)
  return body.accessToken
}

async function measure(label, url, token, n = ITERATIONS) {
  const latencies = []
  let ok = 0
  const tStart = performance.now()
  for (let i = 0; i < n; i += 1) {
    const t0 = performance.now()
    const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } })
    await res.arrayBuffer()
    const dt = performance.now() - t0
    latencies.push(dt)
    if (res.ok) ok += 1
  }
  const totalSec = (performance.now() - tStart) / 1000
  latencies.sort((a, b) => a - b)
  const avg = latencies.reduce((a, b) => a + b, 0) / latencies.length
  const p95 = latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))]
  return {
    label,
    requests: n,
    successRate: `${((ok / n) * 100).toFixed(1)}%`,
    avgMs: Number(avg.toFixed(2)),
    p95Ms: Number(p95.toFixed(2)),
    throughputRps: Number((n / totalSec).toFixed(2))
  }
}

const saToken = await login(baseCloud, 'super-admin@edgecare.test', process.env.CLOUD_BOOTSTRAP_ADMIN_PASSWORD)
const aToken = await login(baseA, 'admin@hospital-a.test', process.env.HOSPITAL_A_BOOTSTRAP_ADMIN_PASSWORD)

const results = [
  await measure('Edge A /api/v1/patients (local DB)', `${baseA}/api/v1/patients`, aToken),
  await measure('Edge A /api/v1/edge/status (local DB)', `${baseA}/api/v1/edge/status`, aToken),
  await measure('Cloud /api/v1/analytics/overview (aggregated)', `${baseCloud}/api/v1/analytics/overview`, saToken),
  await measure('Cloud /api/v1/sync/events (inbox ledger)', `${baseCloud}/api/v1/sync/events?limit=50`, saToken)
]

// Measure end-to-end sync delay for a newly created local patient event
const tWrite = performance.now()
const ptRes = await fetch(`${baseA}/api/v1/patients`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${aToken}` },
  body: JSON.stringify({ firstName: 'Bench', lastName: `Sync-${Date.now()}`, email: `bench-${Date.now()}@example.test` })
})
const ptOk = ptRes.ok
const localWriteMs = Number((performance.now() - tWrite).toFixed(2))
await fetch(`${baseA}/api/v1/edge/sync-now`, { method: 'POST', headers: { authorization: `Bearer ${aToken}` } })
const syncRoundTripMs = Number((performance.now() - tWrite).toFixed(2))

console.log(JSON.stringify({ environment: 'Docker Desktop localhost:5173 nginx proxy', iterations: ITERATIONS, results, singleSyncProbe: { localWriteOk: ptOk, localWriteMs, syncRoundTripMs } }, null, 2))
