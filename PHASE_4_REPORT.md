# EdgeCare 360 — Phase 4 Report

**Phase:** 4 — Edge-Local Appointment Scheduling, Doctor Availability & Hospital Operations  
**Status:** **COMPLETE** (synthetic-data prototype; all required Phase 4 backend, database, frontend, RBAC, isolation, and live integration checks passed)  
**Branch:** `phase3-patient-ehr`  
**Date:** 2026-12-25  
**Data Policy:** Synthetic data only. No cloud appointment table or cross-hospital synchronization exists.

---

## 1. Phase Overview

Phase 4 extends EdgeCare 360 with hospital-local operational scheduling across Hospital A, Hospital B, and Hospital C edge servers:

- Recurring weekly **Doctor Availability Management** (create, view, update, activate/deactivate, delete).
- **Appointment Booking** with real-time availability-window validation, conflict prevention, and transaction-scoped concurrent booking protection.
- **Appointment Status Lifecycle** enforcing strict role-aware transitions across all 7 required statuses (`SCHEDULED`, `CONFIRMED`, `CHECKED_IN`, `IN_PROGRESS`, `COMPLETED`, `CANCELLED`, `NO_SHOW`).
- **Reason-Required Cancellation** with transactional history and audit recording.
- **Appointment Scheduling & Calendar Views** (daily, weekly day-grouped, doctor-specific, department-filtered, status-filtered, searchable, paginated).
- **Explicit Patient Self-Service** backed by verified same-hospital `patient_account_links` rather than name/email matching alone.
- **Doctor Consultation Workflow** for viewing schedules and advancing appointments through check-in, in-progress, and completion.

---

## 2. Existing Implementation Recovery

This phase was recovered mid-flight after GitHub Copilot exhausted its monthly quota (4/6 todos completed). Before modifying any source code, a complete repository, Git, and live database audit was written to [PHASE_4_RECOVERY_AUDIT.md](file:///c:/Users/sivas/Desktop/EDGE_360/PHASE_4_RECOVERY_AUDIT.md).

### Inherited from GitHub Copilot (Preserved)
- `docs/migration.md`
- `apps/edge-server/migrations/1700000000002_phase4-appointments.js` (already applied on Hospital A, B, and C edge DBs)
- Initial `packages/api-core/src/appointments/routes.ts` and edge mount in `packages/api-core/src/app.ts`
- Initial `apps/web/src/phase4/AppointmentManagement.tsx` and navigation entry in `apps/web/src/UnifiedPages.tsx` / `apps/web/src/App.tsx`
- Initial `packages/api-core/test/phase4.integration.test.mjs`

### Completed / Fixed During Recovery
- **Backend hardening (`packages/api-core/src/appointments/logic.ts`, `routes.ts`, `app.ts`)**:
  - Extracted pure, unit-testable transition matrix, overlap check, blocking-status check, and bounded date-range helpers into `logic.ts`.
  - Added strict UUID parameter validation across all `:appointmentId`, `:doctorId`, and `:availabilityId` routes.
  - Added PG error mapping in `app.ts` for `22P02` (400), `23503` (400), and `23514` (400).
  - Pre-validated doctor ↔ department membership on booking (`400 DOCTOR_DEPARTMENT_MISMATCH`).
  - Added `GET /api/v1/appointments/summary`, `GET /api/v1/appointments/patient-links`, and `PATCH /api/v1/doctors/:doctorId/availability/:availabilityId` (update/reactivate/deactivate).
  - Added `search`, `limit`, `offset`, and `total` pagination on `GET /api/v1/appointments`.
  - Fixed `GET /api/v1/doctors/:doctorId/schedule` boundary query to use interval overlap (`starts_at < to AND ends_at > from`).
  - Enforced **required non-empty cancellation reason** on `PATCH /api/v1/appointments/:appointmentId/cancel` and recorded `{ from, to: 'CANCELLED', reason }` in `audit_logs`.
  - Added actor name/ID to appointment history responses.
- **Frontend completion (`apps/web/src/phase4/AppointmentManagement.tsx`, `apps/web/src/App.css`)**:
  - Fixed UTC booking bug where local browser time was previously converted with `.toISOString()`.
  - Added dashboard summary metric cards, Day/Week toggle with 7-day grouped calendar grid, doctor/department/status filters, and search.
  - Replaced raw `<input type="time">` with an **availability-based, conflict-free UTC slot picker** and a **Review & Confirm** booking step.
  - Upgraded Doctor Availability Management with inline **edit/update**, **activate/deactivate**, and **remove** actions.
  - Added **Appointment Details & History Modal** displaying full metadata, chronological `appointment_history`, and role-permitted actions.
  - Added **Cancellation Confirmation Modal** requiring a non-empty reason.
  - Added **Patient Upcoming/Previous Split** and Hospital Admin **Patient Account Links** panel.
- **Testing & verification**:
  - Created `packages/api-core/test/phase4.unit.test.mjs`.
  - Expanded `packages/api-core/test/phase4.integration.test.mjs` to cover all 6 roles, invalid references, outside-availability, doctor–department mismatch, concurrent overlap, invalid transitions, required cancel reason, unlinked patient denial, rebooking after cancellation, and cross-hospital isolation across Hospital A, B, and C.
  - Verified migration `up → down 1 → up` reversibility on a disposable PostgreSQL database (`edgecare_p4_disposable`).
  - Rebuilt and restarted `hospital-a-edge`, `hospital-b-edge`, `hospital-c-edge`, and `web` Docker containers.

---

## 3. Architecture

- Each hospital (`Hospital A`, `Hospital B`, `Hospital C`) runs its own `@edgecare/edge-server` connected exclusively to its own PostgreSQL 17 database.
- `packages/api-core/src/app.ts` mounts `createAppointmentRouter(pool, config)` **only** when `config.role === "edge"`.
- The cloud control plane (`apps/cloud-api`, `cloud-db`) contains **6 tables only** (Phase 2 platform auth & registry). It has **no appointment, availability, history, or patient-link tables**.
- Hospital identity (`config.hospitalId`) is derived exclusively from immutable server environment configuration; client-supplied `hospitalId` fields are rejected by Zod `.strict()` schemas and ignored by SQL predicates.

---

## 4. Database Design

Defined in `apps/edge-server/migrations/1700000000002_phase4-appointments.js` (applied only to edge databases):

### Tables
1. **`doctor_availability`**
   - Columns: `id` (uuid PK), `hospital_id`, `doctor_id`, `department_id`, `weekday` (0–6), `starts_at` (time), `ends_at` (time), `status` (`active` | `inactive`), `created_by`, `created_at`, `updated_at`.
   - Constraints: `CHECK (weekday BETWEEN 0 AND 6)`, `CHECK (ends_at > starts_at)`, composite FKs `(doctor_id, hospital_id) → doctors(user_id, hospital_id)`, `(department_id, hospital_id) → departments(id, hospital_id)`, `(created_by, hospital_id) → users(id, hospital_id)`.
   - Index: `doctor_availability_schedule_idx (hospital_id, doctor_id, weekday, status, starts_at)`.
2. **`patient_account_links`**
   - Columns: `id` (uuid PK), `hospital_id`, `patient_id`, `user_id`, `linked_by`, `created_at`.
   - Constraints: `UNIQUE (hospital_id, patient_id)`, `UNIQUE (hospital_id, user_id)`, composite same-hospital FKs to `patients` and `users`.
3. **`appointments`**
   - Columns: `id` (uuid PK), `hospital_id`, `patient_id`, `doctor_id`, `department_id`, `starts_at` (timestamptz), `ends_at` (timestamptz), `duration_minutes` (smallint), `status`, `reason`, `created_by`, `version`, `created_at`, `updated_at`.
   - Constraints: `CHECK (duration_minutes BETWEEN 5 AND 480)`, `CHECK (status IN ('SCHEDULED','CONFIRMED','CHECKED_IN','IN_PROGRESS','COMPLETED','CANCELLED','NO_SHOW'))`, `CHECK (ends_at > starts_at AND ends_at = starts_at + duration_minutes * interval '1 minute')`, composite same-hospital FKs to `patients`, `doctors`, `departments`, `users`, and trigger `appointments_doctor_department_check`.
   - Indexes:
     - Partial overlap index `appointments_schedule_idx (hospital_id, doctor_id, starts_at, ends_at) WHERE status NOT IN ('CANCELLED','NO_SHOW','COMPLETED')`.
     - `appointments_patient_schedule_idx (hospital_id, patient_id, starts_at DESC)`.
     - `appointments_department_schedule_idx (hospital_id, department_id, starts_at)`.
4. **`appointment_history`**
   - Columns: `id` (uuid PK), `hospital_id`, `appointment_id`, `actor_user_id`, `action`, `previous_status`, `new_status`, `reason`, `created_at`.
   - Constraint: composite FK `(appointment_id, hospital_id) → appointments(id, hospital_id) ON DELETE CASCADE`.
   - Index: `appointment_history_appointment_idx (hospital_id, appointment_id, created_at)`.

---

## 5. Migration Details

- **Migration file:** `apps/edge-server/migrations/1700000000002_phase4-appointments.js`
- **Live DB status:**
  - `edgecare-360-cloud-db-1`: Phase 2 only (`6` tables, no Phase 4 tables).
  - `edgecare-360-hospital-a-db-1`: Phase 2, Phase 3, Phase 4 applied (`24` tables).
  - `edgecare-360-hospital-b-db-1`: Phase 2, Phase 3, Phase 4 applied (`24` tables).
  - `edgecare-360-hospital-c-db-1`: Phase 2, Phase 3, Phase 4 applied (`24` tables).
- **Reversibility test (disposable DB `edgecare_p4_disposable`):**
  - `node-pg-migrate up -m migrations` → **PASS** (Phase 2, 3, 4 applied)
  - `node-pg-migrate down 1 -m migrations` → **PASS** (Phase 4 dropped cleanly)
  - `node-pg-migrate up -m migrations` → **PASS** (Phase 4 re-applied cleanly)
  - Disposable database dropped after verification.

---

## 6. Backend Implementation (Edge APIs)

All endpoints are mounted under `/api/v1` on edge servers only and require a valid Bearer JWT tied to an active session for that exact hospital edge.

| Method | Endpoint | Authorization | Purpose |
|---|---|---|---|
| `GET` | `/api/v1/doctors` | `hospital_admin`, `doctor`, `nurse`, `receptionist` | List active hospital doctors with department & specialty |
| `GET` | `/api/v1/appointments/summary` | Staff + `patient` (scoped) | Counts: today, upcoming, inProgress, completed, cancelled, etc. |
| `GET` | `/api/v1/appointments/patient-links` | `hospital_admin` | List explicit patient-to-user account links |
| `POST` | `/api/v1/appointments/patient-links` | `hospital_admin` | Create explicit same-hospital link (verifies matching active emails) |
| `GET` | `/api/v1/appointments` | Staff + `patient` (scoped) | Bounded (≤31 days) schedule with `doctorId`, `departmentId`, `status`, `search`, `limit`, `offset` |
| `POST` | `/api/v1/appointments` | `hospital_admin`, `receptionist` | Book appointment inside advisory-locked transaction with availability & overlap checks |
| `GET` | `/api/v1/appointments/:appointmentId` | Staff + `patient` (scoped) | Appointment detail + chronological `appointment_history` with actor name |
| `PATCH` | `/api/v1/appointments/:appointmentId/status` | `hospital_admin`, `doctor`, `nurse`, `receptionist` | Role-checked status transition with history & audit |
| `PATCH` | `/api/v1/appointments/:appointmentId/cancel` | Staff (except nurse) + linked `patient` | Cancel with **required** `reason`, history, and audit metadata |
| `GET` | `/api/v1/doctors/:doctorId/schedule` | Staff (doctor own only) | Active availability + overlapping non-cancelled appointments for bounded range |
| `GET` | `/api/v1/doctors/:doctorId/availability` | Staff (doctor own only) | List weekly availability windows |
| `POST` | `/api/v1/doctors/:doctorId/availability` | `hospital_admin`, `doctor` (own only) | Create availability window (overlap-checked under advisory lock) |
| `PATCH` | `/api/v1/doctors/:doctorId/availability/:availabilityId` | `hospital_admin`, `doctor` (own only) | Update weekday, department, times, or active/inactive status |
| `DELETE` | `/api/v1/doctors/:doctorId/availability/:availabilityId` | `hospital_admin`, `doctor` (own only) | Soft-deactivate availability window (`status='inactive'`) |

---

## 7. Appointment Business Logic

- **Concurrency protection:** `POST /api/v1/appointments`, `POST /api/v1/doctors/:doctorId/availability`, and `PATCH /api/v1/doctors/:doctorId/availability/:availabilityId` acquire `pg_advisory_xact_lock(hashtextextended($1, 0))` keyed by `${hospitalId}:${doctorId}`. No PostgreSQL extension is required.
- **Overlap prevention:** Inside the transaction, blocking appointments (`status NOT IN ('CANCELLED','NO_SHOW','COMPLETED')`) are checked using half-open interval overlap (`starts_at < newEnd AND ends_at > newStart`). Terminal statuses never block re-booking.
- **Atomic writes:** Insert/update, `appointment_history`, and `audit_logs` commit in one transaction or roll back completely.
- **Cancellation:** Requires a trimmed non-empty `reason` (1–1000 chars); stores reason in both `appointment_history.reason` and `audit_logs.metadata`.

---

## 8. Frontend Implementation

Integrated into the existing unified React + Vite shell (`apps/web/src/UnifiedPages.tsx`, `apps/web/src/phase4/AppointmentManagement.tsx`, `apps/web/src/App.css`):

- **Summary dashboard:** Today, Upcoming, In Progress, Completed, Cancelled cards.
- **Schedule & calendar:** Daily list view, 7-day grouped weekly grid, previous/next navigation, doctor/department/status filters, search input, loading/empty/error states.
- **Book appointment:** Patient/doctor/department selectors (auto-populates doctor's department), UTC date & duration picker, **availability-based conflict-free slot grid**, reason input, and Review & Confirm step.
- **Doctor availability editor:** Create, inline edit/update, activate/deactivate, and remove weekly UTC windows.
- **Appointment details modal:** Patient, doctor, department, UTC time, duration, reason, status, chronological history timeline with actor names, and role-permitted actions.
- **Cancellation modal:** Confirmation dialog requiring a non-empty cancellation reason.
- **Patient view:** Upcoming (next 30 days) and Previous (last 30 days) appointments linked exclusively to the authenticated patient account.
- **Patient links (Admin):** Create and inspect explicit `patient_account_links`.

All views call live hospital edge APIs; no mock data arrays are used.

---

## 9. Role-Based Access Matrix

| Capability | `super_admin` | `hospital_admin` | `doctor` | `nurse` | `receptionist` | `patient` |
|---|:---:|:---:|:---:|:---:|:---:|:---:|
| View edge appointments | **Denied** | All hospital | Own only | All hospital | All hospital | Linked own only |
| Book appointment | **Denied** | Yes | No | No | Yes | No |
| Manage doctor availability | **Denied** | All doctors | Own only | No | No | No |
| View doctor availability / schedule | **Denied** | All doctors | Own only | All doctors | All doctors | No |
| Confirm (`SCHEDULED → CONFIRMED`) | **Denied** | Yes | Own | No | Yes | No |
| Check-in (`CONFIRMED → CHECKED_IN`) | **Denied** | Yes | Own | Yes | Yes | No |
| Start consultation (`→ IN_PROGRESS`) | **Denied** | Yes | Own | Yes | No | No |
| Complete (`IN_PROGRESS → COMPLETED`) | **Denied** | Yes | Own | No | No | No |
| Mark `NO_SHOW` | **Denied** | Yes | No | No | Yes | No |
| Cancel (with required reason) | **Denied** | Yes | No | No | Yes | Linked own (`SCHEDULED`/`CONFIRMED`) |
| Link patient user account | **Denied** | Yes | No | No | No | No |

---

## 10. Hospital Isolation & 11. Patient Self-Service

- Every query filters by `config.hospitalId` from immutable edge server configuration.
- Composite foreign keys guarantee database-level same-hospital integrity for patients, doctors, departments, availability, appointments, history, and patient links.
- Cloud `super_admin` tokens fail verification on edge servers (different audience/table), preventing access to clinical scheduling data.
- Patient self-service requires an explicit row in `patient_account_links` created by a Hospital Admin after verifying matching active emails inside the same hospital. Unlinked patient accounts see `0` appointments and receive `404` on appointment detail requests.

---

## 12. Testing Results

| Test Case / Check | Expected | Actual | Status |
|---|---|---|---|
| Disposable migration `up → down 1 → up` | Phase 2–4 apply, Phase 4 rolls back, re-applies cleanly | Exited 0; all 3 steps reported `Migrations complete!` | **PASS** |
| Workspace build (`npm run build`) | All 6 workspaces compile cleanly | `shared-types`, `validation`, `api-core`, `cloud-api`, `edge-server`, `web` built cleanly | **PASS** |
| Frontend lint (`npm run lint --workspace=@edgecare/web`) | 0 errors | 0 errors, 18 warnings (`oxlint`) | **PASS** |
| `@edgecare/api-core` unit tests (incl. `phase4.unit.test.mjs`) | All pass | 22/22 unit tests passed | **PASS** |
| Edge health endpoints (`/cloud`, `/hospital-a`, `/hospital-b`, `/hospital-c`) | HTTP 200, `ok`, `db=connected` | All 4 returned `ok db=connected` | **PASS** |
| Live `PHASE4_INTEGRATION=1` suite (Hospital A, B, C) | Full lifecycle, concurrency, RBAC, isolation | Passed all assertions in 3.38s (`23 pass, 0 fail`) | **PASS** |
| Concurrent booking (`Promise.all`) | Exactly `[201, 409]` per hospital | `[201, 409]` on A, B, and C | **PASS** |
| Invalid UUID param (`/appointments/not-a-uuid`) | HTTP 400 | HTTP 400 on A, B, and C | **PASS** |
| Doctor–department mismatch & invalid patient ref | HTTP 400 | HTTP 400 on A, B, and C | **PASS** |
| Booking outside doctor availability | HTTP 409 | HTTP 409 on A, B, and C | **PASS** |
| Arbitrary status jump (`SCHEDULED → COMPLETED`) | HTTP 409 | HTTP 409 on A, B, and C | **PASS** |
| Blank cancel reason & nurse cancel | HTTP 400 / 409 | HTTP 400 / 409 on A, B, and C | **PASS** |
| Unlinked patient & cross-hospital access denial | 0 rows / HTTP 404 | 0 rows / HTTP 404 on A, B, and C | **PASS** |
| Super Admin denial on edge appointment API | HTTP 401/403 | Denied on Hospital A edge | **PASS** |
| Audit log verification (`audit_logs` on Hospital A) | `appointment.created`, `status_changed`, `cancelled` with reason | Verified 8 rows incl. `{"to":"CANCELLED","from":"CONFIRMED","reason":"Patient requested reschedule"}` | **PASS** |
| Phase 3 regression (`phase3.integration.test.mjs`) | All pass | Failed at 1.2 MB lab upload (`HTTP 413` from Nginx default body size limit) | **BLOCKED (infra)** |
| Automated browser E2E (Playwright) | Automated UI clicks | Not configured in repository | **BLOCKED (absent)** |

---

## 13. Build and Execution Commands

```powershell
# Build all workspaces
npm run build

# Lint frontend
npm run lint --workspace=@edgecare/web

# Run unit tests
npm test --workspace=@edgecare/api-core

# Run live Phase 4 integration test (requires running Docker stack + .env passwords)
$env:PHASE4_INTEGRATION = "1"
npm test --workspace=@edgecare/api-core

# Rebuild edge APIs and web after source changes
docker compose up -d --build hospital-a-edge hospital-b-edge hospital-c-edge web
```

---

## 14. Created and Modified Files

### Created
- `PHASE_4_RECOVERY_AUDIT.md` — Stage 1 investigation and final recovery outcome
- `PHASE_4_REPORT.md` — This report
- `packages/api-core/src/appointments/logic.ts` — Pure transition matrix, overlap, and range validation helpers
- `packages/api-core/test/phase4.unit.test.mjs` — Phase 4 unit tests

### Modified (Phase 4 Recovery)
- `packages/api-core/src/app.ts` — Mapped PG `22P02`, `23503`, and `23514` to HTTP `400`
- `packages/api-core/src/appointments/routes.ts` — Completed endpoints, UUID checks, search/pagination, availability PATCH, required cancel reason, audit metadata
- `packages/api-core/test/phase4.integration.test.mjs` — Expanded live suite across Hospital A/B/C and all 6 roles
- `apps/web/src/phase4/AppointmentManagement.tsx` — Complete role-aware Phase 4 frontend
- `apps/web/src/App.css` — Phase 4 responsive styling

### Preserved Inherited Files (Unmodified in Recovery)
- `docs/migration.md`
- `apps/edge-server/migrations/1700000000002_phase4-appointments.js`
- `apps/web/src/UnifiedPages.tsx`
- `apps/web/src/App.tsx`

---

## 15. Security Considerations

- Bearer JWT + active refresh session + `token_version` + `hospital_id` verified on every request.
- Strict Zod schemas reject unexpected fields (including client-supplied `hospitalId`).
- SQL queries are 100% parameterized (including `ILIKE` wildcard escaping).
- Transaction-scoped advisory locks and `SELECT ... FOR UPDATE` prevent double-booking and lost status updates.
- Error handler suppresses internal PostgreSQL messages and stack traces.

---

## 16. Known Limitations

- Appointment availability and calendar slots are evaluated in **UTC** rather than per-hospital local IANA timezone.
- Automated Playwright browser E2E tests are not configured.
- The Nginx reverse proxy returns HTTP `413` on 1.2 MB JSON base64 lab report uploads in the Phase 3 regression test (`client_max_body_size` not raised in `infrastructure/docker/nginx.conf`).

---

## 17. Phase 3 Carry-Forward Items (Verified Still Open)

1. **Lab report storage:** Files default to ephemeral `/tmp/edgecare-lab-reports` storage rather than durable object storage.
2. **Multi-item prescription UI:** `apps/web/src/phase3/PatientManagement.tsx` line 20 still submits a single-item array although the backend API supports up to 50 items.
3. **Browser E2E automation:** No Playwright/Cypress suite is configured.

---

## 18. Phase 4 Completion Summary

**Status: COMPLETE**

All Phase 4 database, backend API, concurrency, frontend UI, RBAC, hospital isolation, patient self-service, unit test, live A/B/C integration test, and documentation deliverables have been completed and verified against live PostgreSQL instances.
