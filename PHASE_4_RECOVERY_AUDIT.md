# EdgeCare 360 — Phase 4 Recovery Audit

**Date:** 2026-12-25  
**Branch:** `phase3-patient-ehr`  
**Latest commit:** `728063e` (`Initial commit - EdgeCare 360`)  
**Scope:** Pre-modification investigation of the partially implemented Phase 4 left by GitHub Copilot.

> [!IMPORTANT]
> **Recovery Outcome (2026-12-25):** All gaps, bugs, missing endpoints, missing UI workflows, and test gaps identified in this audit have been resolved and verified against live Hospital A, B, and C edge servers. See [PHASE_4_REPORT.md](file:///c:/Users/sivas/Desktop/EDGE_360/PHASE_4_REPORT.md) for final test results and completion status.

> [!NOTE]
> All findings below were verified directly against the repository source code, `git status`/`git diff`, and the live Docker PostgreSQL instances. No source code was modified before this audit was written.

---

## 1. Existing Phase 4 Implementation (Inherited from GitHub Copilot)

GitHub Copilot stopped after hitting its monthly credit limit at 4/6 todos. The following Phase 4 artifacts already exist in the working tree:

| Artifact | Git State | Purpose |
|---|---|---|
| `docs/migration.md` | Untracked | Phase 4 migration and integration plan |
| `apps/edge-server/migrations/1700000000002_phase4-appointments.js` | Untracked (applied to all 3 edge DBs) | Creates `doctor_availability`, `patient_account_links`, `appointments`, `appointment_history`, composite FKs, trigger `appointments_doctor_department_check`, and partial/covering indexes |
| `packages/api-core/src/appointments/routes.ts` | Untracked | Express router for doctors, appointments, availability, schedule, patient-links, status transitions, and cancellation |
| `packages/api-core/src/app.ts` | Modified | Mounts `createAppointmentRouter(pool, config)` on `/api/v1` for edge servers only |
| `apps/web/src/phase4/AppointmentManagement.tsx` | Untracked | Initial single-component UI for day/week schedule, inline booking, inline availability add/deactivate, status buttons, and cancel button |
| `apps/web/src/UnifiedPages.tsx` | Untracked | Routes `appointments` page to `<AppointmentManagement />` |
| `apps/web/src/App.tsx` | Modified | Adds `Appointments` navigation item for non-`super_admin` roles |
| `apps/web/src/App.css` | Modified | Adds base CSS styles for `.appointment-workspace`, `.appointment-toolbar`, `.appointment-item`, and `.status-tag-*` |
| `packages/api-core/test/phase4.integration.test.mjs` | Untracked | Opt-in live integration test (`PHASE4_INTEGRATION=1`) covering Hospital A/B/C |

Also preserved uncommitted Phase 3 files in the working tree:
- `apps/edge-server/migrations/1700000000001_phase3-patient-ehr.js`
- `apps/web/src/phase3/PatientManagement.tsx`
- `packages/api-core/src/patients/routes.ts`
- `packages/api-core/test/phase3.integration.test.mjs`
- `docs/PHASE_3_REPORT.md`

---

## 2. Feature-by-Feature Classification

| Feature | Classification | Notes |
|---|---|---|
| Edge DB migration (`1700000000002_phase4-appointments.js`) | **COMPLETED** | Applied on Hospital A, B, and C edge DBs (`pgmigrations` id 3). Cloud DB untouched (6 tables, Phase 2 only). Needs disposable down/up/down verification. |
| Composite same-hospital foreign keys & triggers | **COMPLETED** | Verified in migration SQL (`doctors_user_hospital_unique`, `appointments_doctor_department_check`, `patient_account_links`, `appointment_history`). |
| Transaction-scoped advisory lock (`pg_advisory_xact_lock`) | **COMPLETED** | Used on booking and availability creation, keyed by `${hospitalId}:${doctorId}`. |
| `GET /api/v1/doctors` | **COMPLETED** | Returns active doctors in current hospital for staff roles. |
| `GET /api/v1/appointments` | **PARTIALLY COMPLETED** | Supports date range (≤14 days), `doctorId`, `departmentId`, `status`, doctor self-scope, patient link-scope. Missing `search`, pagination (`limit`/`offset`), and summary stats endpoint. |
| `POST /api/v1/appointments` | **PARTIALLY COMPLETED** | Validates refs, availability, overlap, writes history + audit in transaction. Does not pre-validate doctor↔department match (DB trigger throws `23514` which `app.ts` maps to HTTP 500 instead of 400). |
| `GET /api/v1/appointments/:appointmentId` | **PARTIALLY COMPLETED** | Enforces hospital + doctor/patient scope. Does not validate UUID param (invalid UUID returns 500 `22P02`). History omits actor name/id. |
| `GET /api/v1/doctors/:doctorId/schedule` | **PARTIALLY COMPLETED** | Enforces doctor self-only rule. Does not validate UUID param. Boundary query uses `starts_at >= from AND starts_at < to` rather than interval overlap. |
| `GET /api/v1/doctors/:doctorId/availability` | **PARTIALLY COMPLETED** | Enforces doctor self-only rule. Does not validate UUID param. |
| `POST /api/v1/doctors/:doctorId/availability` | **PARTIALLY COMPLETED** | Advisory lock + overlap check + audit. Does not validate UUID param or verify doctor/department exist in hospital before insert (FK error → 500). |
| `PATCH /api/v1/doctors/:doctorId/availability/:availabilityId` | **NOT IMPLEMENTED** | Cannot edit/update or reactivate availability windows. |
| `DELETE /api/v1/doctors/:doctorId/availability/:availabilityId` | **COMPLETED** | Soft-deactivates (`status='inactive'`) with audit log. Missing UUID validation. |
| `POST /api/v1/appointments/patient-links` | **COMPLETED** | Verifies matching active patient record + user email in same hospital before inserting link. Missing `GET` endpoint to list links for admin review. |
| `PATCH /api/v1/appointments/:appointmentId/status` | **PARTIALLY COMPLETED** | Role-checked transitions + `FOR UPDATE` + history + audit. Missing UUID validation. |
| `PATCH /api/v1/appointments/:appointmentId/cancel` | **BROKEN** | `reason` is optional instead of required; `writeAudit` omits cancellation metadata (`reason`, `from`, `to`). Missing UUID validation. |
| API error handler (`packages/api-core/src/app.ts`) | **PARTIALLY COMPLETED** | Handles CORS (`403`), Zod (`400`), PG `23505` (`409`). Does not map PG `22P02` (invalid UUID), `23503` (FK violation), or `23514` (check violation). |
| Frontend: Timezone handling in booking form | **BROKEN** | Label says `Start time (UTC)` but code runs `new Date(`${date}T${time}:00`).toISOString()` which parses in browser local time instead of UTC (`Z`). |
| Frontend: Appointment Dashboard & stats | **NOT IMPLEMENTED** | No summary cards (today, upcoming, completed, cancelled, quick booking CTA). |
| Frontend: Appointment Calendar (day/week + filters + search) | **PARTIALLY COMPLETED** | Day/week toggle and doctor filter exist. Missing department filter, status filter, search bar, and weekly day-grouped view. |
| Frontend: Book Appointment flow | **PARTIALLY COMPLETED** | Uses raw `<input type="time">` instead of availability-based selectable slots; does not auto-select doctor's department; no review/confirmation step. |
| Frontend: Doctor Availability Management | **PARTIALLY COMPLETED** | Supports create and deactivate only. Missing edit/update, reactivate, and department editing. |
| Frontend: Appointment Details & History | **NOT IMPLEMENTED** | No detail panel/modal displaying patient/doctor/dept info and full `appointment_history` timeline. |
| Frontend: Cancellation confirmation & reason dialog | **NOT IMPLEMENTED** | Cancels immediately with hardcoded `'Cancelled by authorized user'` string instead of prompting for a required reason. |
| Frontend: Role-tailored views (Receptionist / Doctor / Patient) | **PARTIALLY COMPLETED** | Basic role conditionals exist, but lacks dedicated quick actions/summary layout for receptionist, doctor consultation workflow, and patient upcoming/past split. |
| Unit tests (Phase 4 validation, transitions, overlap) | **NOT IMPLEMENTED** | Only `phase4.integration.test.mjs` exists (opt-in, skipped by default). |
| Live integration test (`phase4.integration.test.mjs`) | **NEEDS VERIFICATION** | Exists but was not yet run by Copilot; also lacks coverage for invalid status transition, missing cancel reason, outside-availability rejection, invalid refs, and all 6 roles. |
| `PHASE_4_REPORT.md` | **NOT IMPLEMENTED** | Not yet created. |

---

## 3. Database Migration Status

| Container | Applied Migrations | Table Count | Phase 4 Tables Present |
|---|---|---|---|
| `edgecare-360-cloud-db-1` | `1700000000000_phase2-platform-auth` | 6 | **No** (correct — cloud has no appointments) |
| `edgecare-360-hospital-a-db-1` | Phase 2, Phase 3, `1700000000002_phase4-appointments` | 24 | **Yes** |
| `edgecare-360-hospital-b-db-1` | Phase 2, Phase 3, `1700000000002_phase4-appointments` | 24 | **Yes** |
| `edgecare-360-hospital-c-db-1` | Phase 2, Phase 3, `1700000000002_phase4-appointments` | 24 | **Yes** |

All 9 Docker containers are running and healthy. All 4 health endpoints (`/cloud`, `/hospital-a`, `/hospital-b`, `/hospital-c`) return HTTP 200 `{ status: "ok", database: "connected" }`.

---

## 4. Security & Authorization Gaps Identified

1. **Missing UUID param validation** on `:appointmentId`, `:doctorId`, `:availabilityId` causes PostgreSQL `22P02` internal errors instead of clean HTTP `400`.
2. **Optional cancellation reason** allows empty/missing reasons on `PATCH /api/v1/appointments/:id/cancel`.
3. **Missing cancellation audit metadata** (`reason`, `from`, `to`) in `audit_logs` on cancel.
4. **Database constraint errors unmapped** in `app.ts` (`23514` doctor-department mismatch, `23503` FK violation).
5. **No `SUPER_ADMIN` test assertion** in `phase4.integration.test.mjs` verifying cloud super_admin token is rejected on edge appointment routes.
6. **No unlinked-patient test assertion** verifying a patient account without `patient_account_links` sees zero appointments and gets `404` on another patient's appointment.

---

## 5. Testing Gaps

- No unit tests for Phase 4 status transition matrix, date range validation, or overlap/availability slot helpers.
- `phase4.integration.test.mjs` has never been executed against the live A/B/C edge servers.
- Missing tests for:
  - Invalid patient / doctor / department references
  - Booking outside doctor availability
  - Non-concurrent overlapping appointment rejection
  - Doctor–department mismatch rejection
  - Invalid status transition rejection
  - Cancellation without reason rejection
  - Unlinked patient & second-patient denial
  - Nurse role permissions (can read, check-in, start; cannot book or cancel)
  - Receptionist permissions (can book, confirm, check-in, no-show, cancel; cannot complete or manage availability)
  - Super Admin denial on edge appointment APIs
  - Update (`PATCH`) and reactivate availability

---

## 6. Files to Modify / Create

### Modify
- `packages/api-core/src/app.ts` — Map PG `22P02`, `23503`, `23514` cleanly in error handler.
- `packages/api-core/src/appointments/routes.ts` — Add UUID validation, `search` + pagination on `GET /appointments`, `GET /appointments/summary`, `PATCH /doctors/:doctorId/availability/:availabilityId`, `GET /appointments/patient-links`, doctor↔department pre-check, overlap-based schedule query, required cancel reason, cancellation audit metadata, actor info in history.
- `packages/api-core/test/phase4.integration.test.mjs` — Expand live integration suite across Hospital A/B/C for all required cases and roles.
- `apps/web/src/phase4/AppointmentManagement.tsx` — Upgrade into complete role-aware Phase 4 workspace (dashboard metrics, day/week grouped schedule, filters/search, availability-based slot booking with review step & UTC fix, full availability editor with update/toggle/delete, appointment details & history modal, cancellation reason modal, patient upcoming/past split).
- `apps/web/src/App.css` — Extend styling for Phase 4 dashboard cards, modals, slot picker, weekly columns, and timeline while reusing existing EdgeCare 360 visual tokens.

### Create
- `packages/api-core/src/appointments/logic.ts` — Pure, unit-testable Phase 4 helpers (transition matrix, slot generation, overlap checks).
- `packages/api-core/test/phase4.unit.test.mjs` — Unit tests for Phase 4 business logic and validation.
- `PHASE_4_REPORT.md` — Comprehensive final Phase 4 report.

---

## 7. Recommended Implementation Sequence

1. **Database verification**: Run disposable migration down/up/down check on a temporary database (never touching live data) to confirm reversibility.
2. **Backend hardening & completion**: Extract pure helpers into `logic.ts`, harden `routes.ts` and `app.ts`.
3. **Frontend completion**: Upgrade `AppointmentManagement.tsx` and `App.css` using existing EdgeCare 360 design tokens and real API calls.
4. **Build & Docker sync**: Run workspace builds, lint, rebuild running edge/web containers if needed so live endpoints run the updated code.
5. **Testing & Security verification**: Run unit tests, live `PHASE4_INTEGRATION=1` suite across Hospital A/B/C, verify health endpoints, and verify Phase 3 regression suite.
6. **Documentation**: Write `PHASE_4_REPORT.md` and update this audit status.
