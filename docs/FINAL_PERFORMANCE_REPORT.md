# EdgeCare 360 — Final Performance Report

**Date:** 2026-12-26  
**Script:** `packages/api-core/scripts/bench-final.mjs`  
**Environment:** Docker Desktop (Windows 11) via `http://localhost:5173` Nginx same-origin proxy (loopback, 0 ms simulated WAN)  
**Methodology:** 5 warm-up requests + 40 sequential timed requests per endpoint.

## Measured Results (`2026-12-26T06:44:51.068Z`)

| Endpoint | Warm-up | Samples | Success Rate | Min (ms) | Median (ms) | Avg (ms) | P95 (ms) | Max (ms) | Throughput (req/s) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Edge A `GET /api/v1/patients` | 5 | 40 | 100.0% | 7.92 | 11.48 | 12.57 | 23.59 | 25.17 | 79.50 |
| Edge A `GET /api/v1/edge/status` | 5 | 40 | 100.0% | 7.34 | 9.89 | 10.13 | 15.80 | 16.00 | 98.51 |
| Cloud `GET /api/v1/sync/events` | 5 | 40 | 100.0% | 9.59 | 13.23 | 14.26 | 23.89 | 29.07 | 70.11 |
| Cloud `GET /api/v1/analytics/overview` | 5 | 40 | 100.0% | 9.77 | 15.02 | 15.07 | 21.07 | 25.75 | 66.35 |

## Single End-to-End Sync Probe
- Local edge patient write (`POST /api/v1/patients`): **36.95 ms** (`HTTP 201`)
- Local write + forced cloud sync round-trip (`POST /api/v1/edge/sync-now`): **108.78 ms**

## Interpretation (Honest Assessment)
- **Local edge read vs. cloud ledger read:** On Docker Desktop loopback, `GET /api/v1/patients` (`11.48 ms` median) is only modestly faster than `GET /api/v1/sync/events` (`13.23 ms` median) because there is no real WAN latency between client and cloud.
- **Cloud analytics overhead:** `GET /api/v1/analytics/overview` (`15.02 ms` median, `66.35 req/s`) is slower because it executes multiple aggregation queries and edge heartbeat checks across all hospitals.
- **Latency categories:**
  1. *Local edge processing*: ~10–37 ms (continues even when cloud is offline).
  2. *Edge-to-cloud sync round-trip*: ~109 ms on loopback (background async, never blocks clinical writes).
  3. *Real WAN impact*: In geographically separated deployments, cloud RTT grows significantly while local LAN edge latency stays low and resilient during outages.
