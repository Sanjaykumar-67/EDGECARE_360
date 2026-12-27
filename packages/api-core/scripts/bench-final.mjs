import { performance } from 'node:perf_hooks'
import dotenv from 'dotenv'
dotenv.config({ path: new URL('../../../.env', import.meta.url) })

const baseCloud = 'http://localhost:5173/cloud'
const baseA = 'http://localhost:5173/hospital-a'
const WARMUP = 5
const SAMPLES = 40

async function login(base, email, password) {
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password })
  })
  const body = await res.json()
  if (!res.ok) throw new Error(`Login failed at ${base}: ${res.status}`)
  return body.accessToken
}

async function measure(label, url, token, n = SAMPLES) {
  for (let i = 0; i < WARMUP; i += 1) {
    const r = await fetch(url, { headers: { authorization: `Bearer ${token}` } })
    await r.arrayBuffer()
  }
  const latencies = []
  let ok = 0
  const tStart = performance.now()
  for (let i = 0; i < n; i += 1) {
    const t0 = performance.now()
    const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } })
    await res.arrayBuffer()
    latencies.push(performance.now() - t0)
    if (res.ok) ok += 1
  }
  const totalSec = (performance.now() - tStart) / 1000
  latencies.sort((a, b) => a - b)
  const avg = latencies.reduce((a, b) => a + b, 0) / latencies.length
  const mid = Math.floor(latencies.length / 2)
  const median = latencies.length % 2 === 0 ? (latencies[mid - 1] + latencies[mid]) / 2 : latencies[mid]
  const p95 = latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))]
  return {
    label,
    warmup: WARMUP,
    samples: n,
    successRate: `${((ok / n) * 100).toFixed(1)}%`,
    minMs: Number(latencies[0].toFixed(2)),
    medianMs: Number(median.toFixed(2)),
    avgMs: Number(avg.toFixed(2)),
    p95Ms: Number(p95.toFixed(2)),
    maxMs: Number(latencies[latencies.length - 1].toFixed(2)),
    throughputRps: Number((n / totalSec).toFixed(2))
  }
}

const saToken = await login(baseCloud, 'super-admin@edgecare.test', process.env.CLOUD_BOOTSTRAP_ADMIN_PASSWORD)
const aToken = await login(baseA, 'admin@hospital-a.test', process.env.HOSPITAL_A_BOOTSTRAP_ADMIN_PASSWORD)

const results = [
  await measure('Edge A GET /api/v1/patients', `${baseA}/api/v1/patients`, aToken),
  await measure('Edge A GET /api/v1/edge/status', `${baseA}/api/v1/edge/status`, aToken),
  await measure('Cloud GET /api/v1/sync/events', `${baseCloud}/api/v1/sync/events?limit=50`, saToken),
  await measure('Cloud GET /api/v1/analytics/overview', `${baseCloud}/api/v1/analytics/overview`, saToken)
]

const tWrite = performance.now()
const ptRes = await fetch(`${baseA}/api/v1/patients`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${aToken}` },
  body: JSON.stringify({ firstName: 'BenchFinal', lastName: `T-${Date.now()}`, email: `bf-${Date.now()}@example.test` })
})
const localWriteMs = Number((performance.now() - tWrite).toFixed(2))
await fetch(`${baseA}/api/v1/edge/sync-now`, { method: 'POST', headers: { authorization: `Bearer ${aToken}` } })
const syncRoundTripMs = Number((performance.now() - tWrite).toFixed(2))

console.log(JSON.stringify({
  environment: 'Docker Desktop (Windows 11) via localhost:5173 nginx same-origin proxy (loopback, 0 ms simulated WAN)',
  timestamp: new Date().toISOString(),
  results,
  syncProbe: { localWriteStatus: ptRes.status, localWriteMs, localWritePlusSyncMs: syncRoundTripMs }
}, null, 2))
