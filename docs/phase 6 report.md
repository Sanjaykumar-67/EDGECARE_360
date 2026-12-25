# EdgeCare 360 — Phase 6 Report (MedSync & Distributed Medical Record Synchronization)

**Phase:** 6 — MedSync, Reliable Edge-Cloud Sync, Versioning/Conflicts, Global Patient Identity & Consent-Controlled Record Exchange  
**Status:** **COMPLETE** (all 6 required live integration scenarios verified against the 9-container Docker stack)  
**Branch:** `phase3-patient-ehr`  
**Date:** 2026-12-25  
**Design Alignment:** Implemented strictly per [SYNC_DESIGN.md](SYNC_DESIGN.md). No database copying, no direct edge-to-edge DB access, no silent last-write-wins overwrites, and no auto-merging of uncertain patient identities.

---

## 1. Recovery Note

Before Phase 6 began, uncommitted Phase 5 work was found in `git stash@{0}` (`On phase3-patient-ehr: combining`). It was safely restored via `git stash apply "stash@{0}"` without deleting the stash backup.

---

## 2. Architecture Summary

| Layer | Migration | Tables Added / Extended |
|---|---|---|
| **Edge (Hospitals A, B, C)** | `apps/edge-server/migrations/1700000000004_phase6-medsync-edge.js` | Extended `sync_outbox` (`schema_version`, `record_version`, `base_version`, `payload_hash`, `last_error_code`, `lease_until`, `ack_status`, `acknowledged_at`, `CONFLICT` state); added `patient_consents` |
| **Cloud Control Plane** | `apps/cloud-api/migrations/1700000000002_phase6-medsync-cloud.js` | Extended `edge_sync_events` (inbox ack/version/hash columns); added `sync_aggregates`, `sync_conflicts`, `global_patient_index`, `patient_identity_links`, `cloud_consents`, `record_exchange_logs` |

All 4 live databases (`cloud-db`, `hospital-a-db`, `hospital-b-db`, `hospital-c-db`) migrated cleanly.

---

## 3. Implemented Capabilities

### Part A — Reliable Edge-to-Cloud Synchronization
- **Transactional Outbox (`packages/api-core/src/sync/outbox.ts`)**: Generates immutable UUID `event_id`, canonical SHA-256 `payload_hash` (`computePayloadHash()`), `schema_version`, `record_version`, and `base_version` inside the caller's PostgreSQL transaction.
- **Worker with Exponential Backoff & Lease Recovery (`packages/api-core/src/sync/worker.ts`)**:
  - Claims due rows with `FOR UPDATE SKIP LOCKED` and a 30s `lease_until`.
  - On startup/restart, reclaims expired `PROCESSING` leases back to `PENDING` without losing events.
  - Uses bounded exponential backoff with jitter (`computeBackoffSeconds()`) for transient network/5xx/429 errors.
  - Processes per-event cloud acknowledgements: `ACCEPTED`/`DUPLICATE` → `SYNCED`, `CONFLICT` → `CONFLICT`, `REJECTED` (4xx/hash mismatch) → `FAILED`.
  - Manual retry endpoint (`POST /api/v1/edge/outbox/:eventId/retry`) preserves the immutable `event_id`.
- **Idempotent Cloud Inbox (`POST /api/v1/sync/events`)**:
  - Authenticated via timing-safe HMAC-derived `x-edge-sync-key`.
  - Same `event_id` + same `payload_hash` → returns `DUPLICATE` ack with zero side effects.
  - Same `event_id` + different `payload_hash` → returns `REJECTED` (`PAYLOAD_HASH_MISMATCH`) and writes `sync.payload_tamper_detected` to `cloud_audit_logs`.

### Part B — Versioning & Conflict Management
- `sync_aggregates` tracks the latest accepted `record_version` and snapshot per `(hospital_id, entity_type, entity_id)`.
- Stale `base_version` or competing `record_version <= current_version` inserts a row into `sync_conflicts` preserving both `current_snapshot` and `incoming_snapshot`, **never overwriting** the current projection, and returns `CONFLICT`.
- Authorized reviewers resolve or reject conflicts via `POST /api/v1/sync/conflicts/:conflictId/resolve` (proxied on edges via `POST /api/v1/edge/conflicts/:conflictId/resolve`), audited in `cloud_audit_logs`.

### Part C — Global Patient Identity (MPI)
- `computePatientMatchKey()` hashes `v1|DOB|gender|normalized_contact` — never name alone.
- `global_patient_index` stores only minimal non-PHI index metadata (`local_patient_identifier`, `display_initials`, `birth_year`, `gender`, `match_key`, `identity_status`) while preserving each hospital's original identifier.
- Cross-hospital `match_key` collisions create a `PENDING_REVIEW` item in `patient_identity_links` and set `identity_status = 'REVIEW_REQUIRED'`; **no automatic merge ever occurs**.

### Part D — Patient Consent & Authorized Record Exchange
- Source edge manages local consents via `GET/POST /api/v1/edge/consents` and `PATCH /api/v1/edge/consents/:consentId/revoke`, publishing `consent.created`/`consent.revoked` via the transactional outbox.
- Cloud brokers cross-hospital requests via `POST /api/v1/sync/exchange/request`:
  1. Verifies active, non-expired `cloud_consents` matching source hospital, patient, grantee hospital, purpose, and scope.
  2. Proxies to source edge's machine-only `POST /api/v1/edge/internal/exchange-fetch`.
  3. Source edge independently re-verifies `patient_consents` before disclosing only permitted categories (`demographics`, `encounters`, `prescriptions`, `appointments`).
  4. Writes requesting hospital, user, role, purpose, requested/granted scope, outcome, and denial reason to `record_exchange_logs`.
  5. Fails closed (`403`/`503`) whenever consent or connectivity cannot be confirmed.

### Part E — Frontend (`apps/web/src/phase6/MedSyncWorkspace.tsx`)
Integrated into the existing unified shell under **MedSync exchange** (`UnifiedPages.tsx`, `App.tsx`, `App.css`):
- **Sync Dashboard**: Pending / Synced / Failed / Conflict metrics, node connectivity pill, filterable outbox list, safe manual retry for `FAILED` events.
- **Conflict Review**: Side-by-side current vs. incoming snapshot diff and audited Resolve/Reject controls.
- **Cross-Hospital Exchange**: MPI search, purpose & scope selector, record request, and formatted shared record viewer.
- **Consent Management**: Create and revoke purpose/scope-bound patient consents.

---

## 4. Verification Results

### Unit Tests & Lint
- `npm test --workspace=@edgecare/api-core` — **27 passed, 0 failed** (includes [phase6.unit.test.mjs](file:///c:/Users/sivas/Desktop/EDGE_360/packages/api-core/test/phase6.unit.test.mjs)).
- `npm run lint --workspace=@edgecare/web` — **0 errors** (21 warnings).
- `npm run build` (web + api-core + shared-types + validation + cloud-api + edge-server) — **PASS**.

### Live Integration Tests (`PHASE6_INTEGRATION=1`)
Executed via [phase6.integration.test.mjs](file:///c:/Users/sivas/Desktop/EDGE_360/packages/api-core/test/phase6.integration.test.mjs) against all 9 running Docker containers — **PASS (`8.36s`)**:

| Scenario | Description | Result |
|---|---|---|
| **Scenario 1** | Register patient + encounter at Hospital A → sync to cloud → verified in `global_patient_index` | **PASS** |
| **Scenario 2** | Stop `cloud-api` → register patient at Hospital A locally → restore cloud → synced & MPI indexed | **PASS** |
| **Scenario 3** | Retry identical event → `DUPLICATE` ack & 1 inbox row; altered payload with same ID → `REJECTED` (`PAYLOAD_HASH_MISMATCH`) | **PASS** |
| **Scenario 4** | Hospital B searches MPI → denied `403` without consent → Hospital A grants consent → exchange `200` returns permitted `demographics` & `encounters` → Hospital A revokes consent → denied `403` | **PASS** |
| **Scenario 5** | Submit competing stale-base update → `CONFLICT` ack, stored `OPEN` in `sync_conflicts`, `sync_aggregates` preserved `v1` without silent overwrite | **PASS** |
| **Scenario 6** | Restart `hospital-a-edge` while event is `PENDING` → outbox row survives restart → syncs to `SYNCED` when cloud resumes | **PASS** |

---

## 5. Key Files Created / Modified

### Created
- `apps/edge-server/migrations/1700000000004_phase6-medsync-edge.js`
- `apps/cloud-api/migrations/1700000000002_phase6-medsync-cloud.js`
- `apps/web/src/phase6/MedSyncWorkspace.tsx`
- `packages/api-core/test/phase6.unit.test.mjs`
- `packages/api-core/test/phase6.integration.test.mjs`
- `docs/phase 6 report.md`

### Modified
- `packages/api-core/src/config.ts` — Added `EDGE_ENDPOINTS_JSON`
- `packages/api-core/src/sync/outbox.ts` — Added `computePayloadHash()`, `computePatientMatchKey()`, `computeBackoffSeconds()`, version fields
- `packages/api-core/src/sync/worker.ts` — Added exponential backoff, lease recovery, per-event ack handling
- `packages/api-core/src/sync/routes.ts` — Added idempotent inbox, conflicts, MPI search/review, consent management, and dual-verified record exchange
- `packages/api-core/src/patients/routes.ts` — Added version metadata and non-PHI MPI match attributes to patient outbox events
- `docker-compose.yml` — Added `EDGE_ENDPOINTS_JSON`
- `apps/web/src/UnifiedPages.tsx`, `apps/web/src/App.tsx`, `apps/web/src/App.css` — Added `MedSync exchange` route and styles
- `docs/SYNC_DESIGN.md` — Updated baseline with actual Phase 5/6 implementation details

---

## 6. Operational Note

During container deployment, `docker compose up --build` hit a transient `npm ci` `ECONNRESET`. Because no dependencies changed, the API containers were recreated with `--no-build` (applying `EDGE_ENDPOINTS_JSON`) and the compiled `dist` bundles were deployed directly via `docker cp`, then restarted and verified live. Run `docker compose build` when network connectivity is stable to bake the updated `dist` layers into fresh images.

**Phase 6 Status: COMPLETE**
