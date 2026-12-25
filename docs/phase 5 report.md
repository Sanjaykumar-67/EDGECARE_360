# EdgeCare 360 — Phase 5 Report (Edge Computing Implementation)

**Phase:** 5 — Distributed Edge Computing, Transactional Sync Outbox & Offline Autonomy  
**Status:** **COMPLETE** (live offline/online demonstration verified against Docker Compose stack)  
**Branch:** `phase3-patient-ehr`  
**Date:** 2026-12-25  
**Data Policy:** Synthetic data only. Clinical patient and appointment records stay strictly inside each hospital's edge PostgreSQL database. Only non-PHI metadata event envelopes are replicated to the cloud coordination ledger.

---

## 1. Objectives & Architecture Overview

Phase 5 converts EdgeCare 360 into a genuinely distributed, offline-resilient edge-cloud system consisting of:

| Component | Service | Database | Internal Network | Role |
|---|---|---|---|---|
| Unified Web App | `web` (`:5173`) | — | `web-network`, `edge-sync-network` | React + Vite UI with same-origin proxy to Cloud & A/B/C edges |
| Central Cloud | `cloud-api` (`:9000`) | `cloud-db` | `cloud-db-network`, `edge-sync-network` | Platform registry, health, and metadata-only `edge_sync_events` ledger |
| Hospital A Edge | `hospital-a-edge` (`:8001`) | `hospital-a-db` | `hospital-a-db-network`, `edge-sync-network` | Independent Hospital A API, local EHR, appointments, outbox & worker |
| Hospital B Edge | `hospital-b-edge` (`:8002`) | `hospital-b-db` | `hospital-b-db-network`, `edge-sync-network` | Independent Hospital B API, local EHR, appointments, outbox & worker |
| Hospital C Edge | `hospital-c-edge` (`:8003`) | `hospital-c-db` | `hospital-c-db-network`, `edge-sync-network` | Independent Hospital C API, local EHR, appointments, outbox & worker |

Each edge instance runs the same `@edgecare/edge-server` binary configured exclusively via immutable environment variables (`HOSPITAL_ID`, `HOSPITAL_NAME`, `EDGE_NODE_ID`, `PGHOST`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, `CLOUD_API_URL`, `EDGE_SYNC_INTERVAL_MS`).

> [!IMPORTANT]
> **PHI Residency Guarantee:** Neither `patients` nor `appointments` tables exist in `cloud-db`. All database containers sit on isolated private Docker networks so Hospital B's edge server cannot even resolve `hospital-a-db` via DNS.

---

## 2. Database Migrations

### Edge Migration — `apps/edge-server/migrations/1700000000003_phase5-edge-sync-outbox.js`
Applied to `hospital-a-db`, `hospital-b-db`, and `hospital-c-db`:

- **`sync_outbox`**:
  - Columns: `id` (uuid PK), `hospital_id`, `edge_node_id`, `entity_type`, `entity_id`, `event_type`, `payload` (jsonb metadata summary only), `status` (`PENDING` | `PROCESSING` | `SYNCED` | `FAILED`), `attempts`, `last_error`, `next_retry_at`, `created_at`, `synced_at`.
  - Indexes: `sync_outbox_pending_idx (status, next_retry_at, created_at)` and `sync_outbox_entity_idx (hospital_id, entity_type, entity_id, created_at DESC)`.
- **`sync_state`**:
  - Columns: `edge_node_id` (uuid PK), `hospital_id`, `connectivity_status` (`ONLINE` | `OFFLINE` | `UNKNOWN`), `last_checked_at`, `last_online_at`, `last_offline_at`, `last_sync_at`, `last_error`, `updated_at`.

### Cloud Migration — `apps/cloud-api/migrations/1700000000001_phase5-cloud-sync-ledger.js`
Applied to `cloud-db`:

- **`edge_sync_events`** (idempotent metadata-only ledger):
  - Columns: `event_id` (uuid PK), `hospital_id`, `edge_node_id`, `entity_type`, `entity_id`, `event_type`, `metadata_summary` (jsonb), `occurred_at`, `received_at`.
  - Indexes: `edge_sync_events_hospital_idx (hospital_id, received_at DESC)` and `edge_sync_events_node_idx (edge_node_id, received_at DESC)`.

---

## 3. Transactional Outbox & Background Sync Worker

### Outbox Enqueue Helper (`packages/api-core/src/sync/outbox.ts`)
- `enqueueOutboxEvent(client, config, input)` writes a `PENDING` event into `sync_outbox` **using the caller's active PostgreSQL transaction client**.
- Hooked into:
  - **Patients & EHR (`packages/api-core/src/patients/routes.ts`)**: `patient.registered`, `patient.updated`, `encounter.created`, `prescription.created`, `lab_report.uploaded`, `discharge_summary.created`.
  - **Appointments & Availability (`packages/api-core/src/appointments/routes.ts`)**: `appointment.created`, `appointment.status_changed`, `appointment.cancelled`, `doctor_availability.created`, `doctor_availability.updated`, `doctor_availability.deactivated`.
- Payload summaries contain **non-PHI metadata only** (e.g., `patientIdentifier`, `status`, `version`, `departmentId`, `durationMinutes`).

### Background Worker (`packages/api-core/src/sync/worker.ts`)
- Runs inside every edge server process (`startApi()` starts the worker; `SIGTERM`/`SIGINT` stops it cleanly).
- Every `EDGE_SYNC_INTERVAL_MS` (default `5000` ms in Compose):
  1. Probes `${CLOUD_API_URL}/api/v1/health` (2.5s timeout).
  2. Updates `sync_state` (`ONLINE` / `OFFLINE`, timestamps, last error).
  3. When `ONLINE`, claims up to 25 pending/retry-due rows using `FOR UPDATE SKIP LOCKED`, POSTs metadata envelopes to `POST ${CLOUD_API_URL}/api/v1/sync/events` authenticated with `x-edge-sync-key` (HMAC-SHA256 derived key via `deriveSyncKey()` — raw JWT secret is never sent on the wire), and marks delivered events `SYNCED`.
  4. On network or HTTP failure, transitions state to `OFFLINE` and returns claimed rows to `PENDING` with a 10s retry backoff so **no event is ever lost**.

### Sync API Endpoints (`packages/api-core/src/sync/routes.ts`)

| Service | Method | Endpoint | Auth | Purpose |
|---|---|---|---|---|
| Edge | `GET` | `/api/v1/edge/status` | Hospital authenticated users | Node identity, connectivity status, timestamps, and outbox counts |
| Edge | `GET` | `/api/v1/edge/outbox` | `hospital_admin`, `doctor`, `nurse`, `receptionist` | Paginated, status-filterable local outbox queue |
| Edge | `POST` | `/api/v1/edge/sync-now` | `hospital_admin` | Triggers immediate connectivity probe & outbox drain |
| Cloud | `POST` | `/api/v1/sync/events` | `x-edge-sync-key` (timing-safe) | Idempotent batch ingestion (`ON CONFLICT (event_id) DO NOTHING`) + node heartbeat update |
| Cloud | `GET` | `/api/v1/sync/events` | `super_admin` | View metadata-only sync ledger across edge nodes |

---

## 4. Frontend Integration & Offline Mode UX

- **New Page:** [EdgeSyncDashboard.tsx](file:///c:/Users/sivas/Desktop/EDGE_360/apps/web/src/phase5/EdgeSyncDashboard.tsx) mounted at `Edge & sync` in [UnifiedPages.tsx](file:///c:/Users/sivas/Desktop/EDGE_360/apps/web/src/UnifiedPages.tsx) and [App.tsx](file:///c:/Users/sivas/Desktop/EDGE_360/apps/web/src/App.tsx).
- **Persistent Global Indicator:** For hospital edge sessions, the top bar polls `/api/v1/edge/status` every 10 seconds and displays a clickable `ONLINE` / `OFFLINE` pill plus pending sync count.
- **Offline Banner:** When `connectivityStatus === 'OFFLINE'`, an alert banner is displayed across hospital pages stating that local operations continue on the hospital edge database and are queued safely for later synchronization.
- **Local vs. Cloud-Confirmed Distinction:** Outbox queue badges explicitly distinguish `Local · Pending sync` (`PENDING`) from `Cloud-confirmed` (`SYNCED`).

---

## 5. Offline Demonstration & Test Results

Executed live against the 9-container Docker Compose stack via [phase5.offline.test.mjs](file:///c:/Users/sivas/Desktop/EDGE_360/packages/api-core/test/phase5.offline.test.mjs):

| Step | Test Action | Expected Result | Actual Result | Status |
|---|---|---|---|---|
| 1 | Login at Hospital A & B; trigger `/edge/sync-now` | Hospital A reports `ONLINE` | `ONLINE` | **PASS** |
| 2 | Register Patient 1 at Hospital A while cloud is online | Saved in `hospital-a-db`; outbox `SYNCED`; recorded in `cloud-db.edge_sync_events` | Count `1`, status `SYNCED`, cloud count `1` | **PASS** |
| 3 | Cross-hospital access check from Hospital B | HTTP `404` on Patient 1; DNS lookup of `hospital-a-db` fails from `hospital-b-edge` | HTTP `404`; DNS isolated | **PASS** |
| 4 | Stop `cloud-api` (`docker compose stop cloud-api`) | Hospital A transitions to `OFFLINE` | `OFFLINE` | **PASS** |
| 5 | Register Patient 2 at Hospital A while cloud is stopped | HTTP `201` (edge autonomy preserved) | HTTP `201` | **PASS** |
| 6 | Query `hospital-a-db.patients` | Patient 2 exists locally | Count `1` | **PASS** |
| 7 | Query `sync_outbox` & `cloud-db.edge_sync_events` | Outbox row is `PENDING`; absent from cloud (`0`) | `PENDING`; cloud count `0` | **PASS** |
| 8 | Restart `cloud-api` (`docker compose start cloud-api`) | Cloud API returns healthy | HTTP `200 ok` | **PASS** |
| 9 | Trigger `/edge/sync-now` on Hospital A | Returns `ONLINE`; Patient 2 outbox becomes `SYNCED`; cloud ledger count becomes `1` | `ONLINE`, `SYNCED`, cloud count `1` | **PASS** |

### Additional Build & Unit Verification
- `npm run build` — All 6 workspaces (`shared-types`, `validation`, `api-core`, `cloud-api`, `edge-server`, `web`) built cleanly.
- `npm run lint --workspace=@edgecare/web` — `0` errors (`20` warnings).
- `npm test --workspace=@edgecare/api-core` — **24/24 unit tests passed** (including [phase5.unit.test.mjs](file:///c:/Users/sivas/Desktop/EDGE_360/packages/api-core/test/phase5.unit.test.mjs)).

---

## 6. Bug Found & Fixed During Live Testing

- **PostgreSQL parameter type inference error in `EdgeSyncWorker.updateState()`**: Initial SQL used untyped `$3` in both `VALUES` and `CASE WHEN $3 = 'ONLINE'`, causing `inconsistent types deduced for parameter $3`. Fixed by adding explicit casts (`$1::uuid`, `$2::uuid`, `$3::varchar`, `$4::text`, `$5::boolean`) in [worker.ts](file:///c:/Users/sivas/Desktop/EDGE_360/packages/api-core/src/sync/worker.ts), rebuilt `@edgecare/api-core`, deployed `worker.js` to all 3 edge containers, and re-verified the entire live offline demo end-to-end.

---

## 7. Files Created / Modified

### Created
- `apps/edge-server/migrations/1700000000003_phase5-edge-sync-outbox.js`
- `apps/cloud-api/migrations/1700000000001_phase5-cloud-sync-ledger.js`
- `packages/api-core/src/sync/outbox.ts`
- `packages/api-core/src/sync/worker.ts`
- `packages/api-core/src/sync/routes.ts`
- `packages/api-core/test/phase5.unit.test.mjs`
- `packages/api-core/test/phase5.offline.test.mjs`
- `apps/web/src/phase5/EdgeSyncDashboard.tsx`
- `docs/phase 5 report.md`

### Modified
- `packages/api-core/src/config.ts` — Added `CLOUD_API_URL`, `EDGE_SYNC_INTERVAL_MS`, `EDGE_SYNC_KEY`
- `packages/api-core/src/app.ts` — Instantiated/mounted `EdgeSyncWorker`, `/api/v1/edge`, `/api/v1/sync`
- `packages/api-core/src/patients/routes.ts` — Enqueued transactional outbox events on patient & EHR mutations
- `packages/api-core/src/appointments/routes.ts` — Enqueued transactional outbox events on appointment & availability mutations
- `docker-compose.yml` — Configured `CLOUD_API_URL` and `EDGE_SYNC_INTERVAL_MS` on Hospital A/B/C edge services
- `apps/web/src/App.tsx`, `apps/web/src/UnifiedPages.tsx`, `apps/web/src/App.css` — Added `Edge & sync` route, live connectivity badge, and offline mode banner
- `README.md` — Documented Phase 5 edge-cloud architecture and sync endpoints

---

## 8. Notes & Carry-Forward Items

- **Emergency & Bed Management:** Not yet implemented as a separate module; once added, it will reuse `enqueueOutboxEvent()` inside its local edge transactions.
- **Note on Docker image cache:** After fixing the SQL type cast in `worker.ts`, the updated `worker.js` was copied into the running edge containers (`docker cp`) and verified live; run `docker compose build hospital-a-edge hospital-b-edge hospital-c-edge` before pushing/releasing images so the image layers include the fix.
- **Phase 5 Status:** **COMPLETE**
