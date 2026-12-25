# EdgeCare 360 — Phase 8 Report (Cloud Analytics, Security & Notifications)

**Phase:** 8 — Centralized Cloud Analytics, Security Hardening, Immutable Audit & Notifications  
**Status:** **COMPLETE** (live integration verified against Docker Compose stack)  
**Branch:** `phase3-patient-ehr`  
**Date:** 2026-12-25  
**Data Policy:** All analytics are computed exclusively from synchronized non-PHI cloud metadata projections. No clinical diagnosis or AI prediction claims are made.

---

## 1. Cloud Migration (`apps/cloud-api/migrations/1700000000003_phase8-analytics-notifications.js`)

Applied to `cloud-db`:
- **`notifications`**: `id`, `hospital_id`, `edge_node_id`, `category` (`APPOINTMENT_UPDATE`, `EMERGENCY_UPDATE`, `SYNC_FAILURE`, `EDGE_DISCONNECTED`, `CONFLICT_ALERT`, `ADMIN_UPDATE`), `severity` (`INFO`, `WARNING`, `CRITICAL`), `title`, `message`, `resource_type`, `resource_id`, `is_read`, `read_at`, `created_at`.
- **Immutable audit protection**: `REVOKE UPDATE, DELETE ON cloud_audit_logs FROM PUBLIC;`.

---

## 2. Analytics Metric Data Sources & Calculations

Endpoint: `GET /api/v1/analytics/overview?from=<ISO>&to=<ISO>` (Super Admin only)  
Export: `GET /api/v1/analytics/export?from=<ISO>&to=<ISO>` (CSV download, RFC 4180 escaped)

| Metric | Cloud Data Source | Calculation |
|---|---|---|
| **Total Patients** | `global_patient_index` | `COUNT(*)` grouped by `hospital_id` |
| **Appointments** | `edge_sync_events` | `COUNT(*) FILTER (WHERE entity_type='appointment' AND event_type='appointment.created')` within `[from, to]` |
| **Admissions** | `edge_sync_events` | `COUNT(*) FILTER (WHERE entity_type='admission' AND event_type='admission.created')` within `[from, to]` |
| **Emergency Cases** | `edge_sync_events` | `COUNT(*) FILTER (WHERE entity_type='emergency_case' AND event_type='emergency_case.created')` within `[from, to]` |
| **Bed Occupancy %** | `sync_aggregates` (`entity_type='bed'`) | `ROUND(COUNT(*) FILTER (WHERE projection->>'status'='OCCUPIED') / total_beds * 100)` |
| **Department Workload** | `edge_sync_events` | `COUNT(*)` for `appointment` + `emergency_case` grouped by `hospital_id`, `metadata_summary->>'departmentId'` |
| **Sync Success / Failed / Conflict** | `edge_sync_events` | `COUNT(*)` filtered by `ack_status` (`ACCEPTED` / `REJECTED` / `CONFLICT`) within `[from, to]` |
| **Avg Sync Delay (s)** | `edge_sync_events` | `AVG(GREATEST(0, EXTRACT(EPOCH FROM (received_at - occurred_at))))` rounded to 2 decimals |
| **Edge Connectivity** | `edge_nodes` | `ONLINE` if `last_heartbeat_at` is within 60 seconds; otherwise `OFFLINE` (triggers deduplicated `EDGE_DISCONNECTED` alert) |
| **Data Completeness** | `edge_nodes` + `sync_conflicts` | `PARTIAL_OR_DELAYED` if any edge is `OFFLINE` or `open_conflicts > 0`; otherwise `UP_TO_DATE` |

---

## 3. Security Hardening & Notifications

- **Rate limiting** (`packages/api-core/src/app.ts`, named `rateLimit` import):
  - `/api/v1/sync`: 300 req/min
  - `/api/v1/analytics` and `/api/v1/notifications`: 120 req/min
- **Authorization boundary**: Hospital edge tokens are rejected (`401`/`403`) on cloud analytics, audit, and notification endpoints. Only `super_admin` can query centralized analytics and CSV exports.
- **Audit completeness**: `GET /api/v1/analytics/audit` exposes immutable `cloud_audit_logs` and `record_exchange_logs`.
- **Automatic notifications** (`packages/api-core/src/analytics/routes.ts` & `sync/routes.ts`):
  - `SYNC_FAILURE` (CRITICAL): payload tamper / mismatched hash detected.
  - `CONFLICT_ALERT` (WARNING): version conflict detected during ingestion.
  - `EDGE_DISCONNECTED` (WARNING): active edge node missing heartbeat > 60s (deduplicated per 10 min).
  - `APPOINTMENT_UPDATE` (INFO): appointment lifecycle events synced.
  - `EMERGENCY_UPDATE` (INFO/CRITICAL): emergency case events synced (`CRITICAL` for critical urgency).
  - `ADMIN_UPDATE` (INFO): conflict resolution recorded.

---

## 4. Frontend (`apps/web/src/phase8/CloudAnalyticsDashboard.tsx`)

Mounted under **Analytics & alerts** for `super_admin` in `UnifiedPages.tsx` and `App.tsx`:
- **Analytics & comparison tab**: Date-range filters (`from`, `to`), `UP_TO_DATE` / `PARTIAL_OR_DELAYED` completeness badge with `asOf` timestamp, summary metric cards, hospital comparison table, and CSV export.
- **Alerts tab**: Category filter, unread count, severity tags, and mark-read action.
- **Audit & exchange logs tab**: Immutable cloud audit log and cross-hospital exchange outcome table.

---

## 5. Verification Results

- `npm run build` (all 6 workspaces) — **PASS**
- `npm run lint --workspace=@edgecare/web` — **0 errors** (24 warnings)
- `npm test --workspace=@edgecare/api-core` — **27/27 unit tests PASS**
- `PHASE8_INTEGRATION=1 node --test packages/api-core/test/phase8.integration.test.mjs` — **PASS (`262ms`)**:
  - Verified hospital edge token denied (`401`/`403`) on `/api/v1/analytics/overview`.
  - Verified `asOf`, `dataCompleteness`, `totals`, and `hospitals` metrics returned correctly (including fallback union for synced edge IDs not yet registered in `hospitals`).
  - Verified CSV export header and HTTP `200`.
  - Verified notifications list and `PATCH /notifications/:id/read`.
  - Verified immutable `cloud_audit_logs` and `record_exchange_logs` retrieval.

---

## 6. Files Created / Modified

- Created: `apps/cloud-api/migrations/1700000000003_phase8-analytics-notifications.js`, `packages/api-core/src/analytics/routes.ts`, `apps/web/src/phase8/CloudAnalyticsDashboard.tsx`, `packages/api-core/test/phase8.integration.test.mjs`, `docs/phase 8 report.md`
- Modified: `packages/api-core/src/sync/routes.ts`, `packages/api-core/src/app.ts`, `apps/web/src/UnifiedPages.tsx`, `apps/web/src/App.tsx`

**Phase 8 Status: COMPLETE**
