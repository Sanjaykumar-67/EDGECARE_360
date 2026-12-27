# EdgeCare 360 — Final Project Baseline Audit

**Date:** 2026-12-26  
**Branch:** `main` (`33bce81`)  
**Scope:** Pre-fix audit of Phases 0–9 against actual repository source code, Docker Compose config, Nginx config, migrations, and test files (not report claims alone).

---

## 1. Summary of Findings

| Domain / Requirement | Baseline Status | Evidence (Actual File / Config) | Gap Identified |
|---|---|---|---|
| 9-container Docker architecture | **IMPLEMENTED BUT NOT FULLY VERIFIED** | `docker-compose.yml` | Phases 6–8 dist bundles were previously deployed via `docker cp` after a transient `npm ci ECONNRESET`. Fresh `docker compose build` required. |
| Health & readiness endpoints | **COMPLETE AND VERIFIED** | `packages/api-core/src/app.ts` | `/health` and `/api/v1/health` return API + DB status. |
| 6-role RBAC & JWT auth | **COMPLETE AND VERIFIED** | `packages/api-core/src/auth/*` | Argon2id, short-lived JWT, rotating refresh sessions, `token_version`, hospital scope check. |
| Hospital admin (cloud & edge) | **COMPLETE AND VERIFIED** | `packages/api-core/src/admin/*` | Hospital/edge registry, departments, staff accounts, roles. |
| Patient management & EHR | **COMPLETE AND VERIFIED** | `packages/api-core/src/patients/routes.ts` | Registration, hospital-local IDs, search, demographics, history, encounters, discharge summaries. |
| Multi-item prescription UI | **PARTIALLY IMPLEMENTED** | `apps/web/src/phase3/PatientManagement.tsx` | Backend accepts 1–50 items, but frontend submits only 1 hardcoded medication item per form. |
| Lab report durable storage | **PARTIALLY IMPLEMENTED** | `docker-compose.yml`, `packages/api-core/src/patients/routes.ts` | Defaults to ephemeral `/tmp/edgecare-lab-reports` inside container with no Docker volume mounted. |
| Lab report upload proxy limit (5 MB) | **BROKEN / PARTIALLY IMPLEMENTED** | `infrastructure/docker/nginx.conf` | Missing `client_max_body_size`; Nginx defaults to 1 MB and returns HTTP `413` on 1.2 MB+ lab uploads. |
| Appointments & Doctor availability | **COMPLETE AND VERIFIED** | `packages/api-core/src/appointments/*` | Advisory-locked concurrency, 7 statuses, required cancel reason, history, audit, explicit `patient_account_links`. |
| Per-hospital IANA timezone scheduling | **NOT IMPLEMENTED** | `packages/api-core/src/appointments/routes.ts`, `apps/web/src/phase4/AppointmentManagement.tsx` | Recurring availability and day boundaries are evaluated strictly in UTC. |
| Edge computing & transactional outbox | **COMPLETE AND VERIFIED** | `packages/api-core/src/sync/*` | `sync_outbox`, `sync_state`, `EdgeSyncWorker`, offline continuity proven. |
| MedSync (MPI, conflicts, consent exchange) | **COMPLETE AND VERIFIED** | `packages/api-core/src/sync/routes.ts`, `apps/web/src/phase6/MedSyncWorkspace.tsx` | Idempotent inbox, SHA-256 hash, tamper rejection, conflict preservation, MPI (no auto-merge), dual-checked consent exchange. |
| HospitalFlow Edge (ER, beds, admissions, shifts) | **COMPLETE AND VERIFIED** | `packages/api-core/src/hospitalflow/routes.ts`, `apps/web/src/phase7/HospitalFlowWorkspace.tsx` | Row-locked admissions, partial unique index, deadlock-free transfers, discharges, staff-confirmed urgency & recommendations. |
| Cloud analytics, audit & notifications | **COMPLETE AND VERIFIED** | `packages/api-core/src/analytics/routes.ts`, `apps/web/src/phase8/CloudAnalyticsDashboard.tsx` | Non-PHI aggregations, `asOf`/completeness badge, CSV export, rate limiting, `REVOKE UPDATE, DELETE` on `cloud_audit_logs`, deduplicated alerts. |
| Browser E2E automation (Playwright) | **NOT IMPLEMENTED** | `package.json` | No Playwright dependency or browser E2E specs configured. |
| Edge vs. Cloud WAN performance model | **PARTIALLY IMPLEMENTED** | `packages/api-core/scripts/bench-phase9.mjs` | Loopback benchmark only; no warm-up phase, median/min/max, or multi-trial statistics. |
| Edge-to-cloud mutual TLS | **DOCUMENTED LIMITATION** | `packages/api-core/src/sync/outbox.ts` | Prototype uses HMAC-SHA256 derived `x-edge-sync-key` with `timingSafeEqual`. mTLS is documented as a production hardening requirement. |
| FHIR interoperability | **NOT IMPLEMENTED** | — | Not required for core acceptance; documented honestly as out-of-scope / future enhancement (no false compliance claim). |

---

## 2. Prioritized Fix Plan

1. **Nginx upload limit**: Add `client_max_body_size 8m;` to hospital edge proxy locations in `infrastructure/docker/nginx.conf`.
2. **Durable lab storage**: Mount persistent Docker volumes (`hospital-a-labs`, `hospital-b-labs`, `hospital-c-labs`) at `/data/lab-reports`, set `LAB_REPORT_DIR`, and enforce safe filename/extension/path-traversal checks in `patients/routes.ts`.
3. **Multi-item prescription UI**: Upgrade `apps/web/src/phase3/PatientManagement.tsx` to add/edit/remove multiple medication items with validation and display all saved items.
4. **IANA hospital timezone**: Add `HOSPITAL_TIMEZONE` to `config.ts` and `docker-compose.yml`, add DST-safe timezone helpers in `packages/api-core/src/appointments/timezone.ts`, apply them in `appointments/routes.ts`, return `hospitalTimezone` from edge health/status, and display/use it in `AppointmentManagement.tsx`. Add unit tests for conversion, midnight boundaries, and DST transitions.
5. **Reproducible Docker builds**: Rebuild all 5 custom images (`cloud-api`, `hospital-a-edge`, `hospital-b-edge`, `hospital-c-edge`, `web`) cleanly via `docker compose up -d --build` (no `docker cp`!).
6. **Upgraded benchmark**: Add warm-up, median, P95, min, max, and multi-trial reporting to `packages/api-core/scripts/bench-final.mjs`.
7. **Full regression + browser verification**: Run build, lint, unit tests, Phase 3–9 live integration tests sequentially, and Playwright browser checks (if Playwright/Chromium is available).
8. **Final documentation set**: Create all 8 `docs/FINAL_*.md` reports, update `README.md`, and create `finial fix.md` at the repo root.
