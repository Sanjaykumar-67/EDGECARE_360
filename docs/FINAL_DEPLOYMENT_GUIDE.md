# EdgeCare 360 — Final Deployment Guide

## Prerequisites
- Windows 11 with Docker Desktop (Linux container engine, Compose v2)
- Node.js >= 22 and npm (for local builds and test execution)

## 1. Environment Setup
1. Copy `.env.example` to `.env` if not already present.
2. Set unique random passwords for all database users and bootstrap admins (`CLOUD_BOOTSTRAP_ADMIN_PASSWORD`, `HOSPITAL_A/B/C_BOOTSTRAP_ADMIN_PASSWORD`, and `AUTH_JWT_SECRET` >= 32 chars).
3. Never commit `.env` or expose real credentials.

## 2. Build & Start Fresh Docker Images
```powershell
docker compose up -d --build
docker compose ps
```
All 9 containers should report `Up` / `healthy`. Persistent database volumes (`*-db-data`) and lab report volumes (`*-labs`) survive container restarts and recreations.

## 3. Run Database Migrations
Apply Cloud migrations (`apps/cloud-api/migrations`) to `cloud-db` and Edge migrations (`apps/edge-server/migrations`) to `hospital-a-db`, `hospital-b-db`, and `hospital-c-db` using `node-pg-migrate up -m migrations` (see `README.md` or run against each DB network).

## 4. Verify Health Endpoints
```powershell
foreach ($url in @(
  "http://localhost:5173/cloud/api/v1/health",
  "http://localhost:5173/hospital-a/api/v1/health",
  "http://localhost:5173/hospital-b/api/v1/health",
  "http://localhost:5173/hospital-c/api/v1/health"
)) { Invoke-RestMethod $url }
```

## 5. Run Local Builds, Lint, and Unit Tests
```powershell
npm run build
npm run lint --workspace=@edgecare/web
npm test --workspace=@edgecare/api-core
```

## 6. Run Live Integration Tests (Synthetic Data Only)
Run sequentially (`--test-concurrency=1`) so container-stop tests do not interfere with one another:
```powershell
$env:PHASE3_INTEGRATION = "1"; node --test packages/api-core/test/phase3.integration.test.mjs
$env:PHASE4_INTEGRATION = "1"; node --test packages/api-core/test/phase4.integration.test.mjs
$env:PHASE5_INTEGRATION = "1"; node --test packages/api-core/test/phase5.offline.test.mjs
$env:PHASE6_INTEGRATION = "1"; node --test packages/api-core/test/phase6.integration.test.mjs
$env:PHASE7_INTEGRATION = "1"; node --test packages/api-core/test/phase7.integration.test.mjs
$env:PHASE8_INTEGRATION = "1"; node --test packages/api-core/test/phase8.integration.test.mjs
$env:PHASE9_INTEGRATION = "1"; node --test packages/api-core/test/phase9.e2e.test.mjs
```

## 7. Run Performance Benchmark
```powershell
node packages/api-core/scripts/bench-final.mjs
```

## 8. Stop Without Data Loss
```powershell
docker compose down
```
*(Do NOT add `--volumes` unless you intentionally want to erase all databases and lab files.)*
