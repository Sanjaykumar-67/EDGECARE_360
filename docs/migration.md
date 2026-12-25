# Phase 4 Migration and Integration Plan

**Created:** 2026-12-25, before Phase 4 implementation edits  
**Scope:** Edge-local doctor availability, appointment scheduling, status/history and schedule views.  
**Data policy:** Synthetic data only. Appointment storage remains in each hospital edge database; there is no cloud appointment table.

## Existing Contracts

- Phase 2 edge auth identifies the hospital from immutable API configuration and provides `hospitalId`, `userId`, role and department.
- Phase 3 provides hospital-scoped `patients`, `users`, `departments`, audit, patient history and patient routes.
- Phase 3 report follow-ups: lab files currently default to ephemeral `/tmp` storage; prescription UI creates one item although API supports 50; browser E2E automation is absent. These are recorded as carry-forward items, not silently treated as completed by Phase 4.

## Planned Edge Migration

Add a numbered migration in `apps/edge-server/migrations` creating:

- `doctor_availability`: hospital, doctor user, optional department, weekday, local start/end times, active flag and timestamps. Composite foreign keys enforce same-hospital doctor and department; checks reject invalid weekdays and empty/reversed windows.
- `appointments`: hospital, patient, doctor, department, start/end UTC, status, reason, duration/version, creator and timestamps. Composite foreign keys enforce same-hospital patient, doctor and department; checks enforce positive duration and enumerated statuses.
- A schedule index on `(hospital_id, doctor_id, starts_at, ends_at)` and a patient index on `(hospital_id, patient_id, starts_at)`.
- `appointment_history`: prior/new status, actor, reason and timestamp, constrained to the same-hospital appointment.
- A patient-account link column/constraint so Patient-role reads are based on an explicit same-hospital verified link, not guessed from names or emails.

Concurrent overlaps will be prevented in a transaction by taking a transaction-scoped PostgreSQL advisory lock for the hospital/doctor, then checking availability and overlap before insert/update. Terminal appointments (`CANCELLED`, `NO_SHOW`, `COMPLETED`) do not block a new slot. The transaction commits the appointment, history and audit together. This does not require installing a PostgreSQL extension unavailable to a restricted application role.

## API Surface (edge only)

- `GET/POST /api/v1/appointments` for scoped schedule reads and Receptionist/Hospital Admin booking.
- `GET /api/v1/appointments/:id` for authorized schedule participants and linked patient self-view.
- `PATCH /api/v1/appointments/:id/status` for policy-checked state transitions.
- `PATCH /api/v1/appointments/:id/cancel` for authorized cancellation with a reason.
- `GET/POST /api/v1/doctors/:doctorId/availability`, plus update/delete by availability ID, restricted to the doctor themself or Hospital Admin.
- `GET /api/v1/doctors/:doctorId/schedule` for bounded daily/weekly intervals.
- Patient appointment queries require an explicit patient-account link. Other hospital IDs in request bodies/query strings are ignored or rejected; all SQL includes configured `hospital_id`.

Request schemas bound timestamps, interval lengths, pagination, text and status transitions. All sensitive changes write append-oriented history and audit records.

## UI Integration

Extend the existing unified Phase 2/3 router and visual system; do not add another application shell. Add an appointments/calendar view, booking form, appointment details/status actions, doctor availability editor, doctor day/week schedule, Receptionist workflow, and linked Patient self-view. Use existing hospital API URL, access token, modal/panel/table/form patterns and error handling.

## Verification Plan

1. Apply migration independently to cloud? No: only to Hospital A/B/C edge databases; cloud schema must remain unchanged.
2. Run unit tests for input bounds, status transitions and interval overlap rules.
3. Run live PostgreSQL integration on each edge for booking, availability, schedules, cancellation, status history, audit, concurrent/overlapping booking rejection, patient self-view and tenant denial.
4. Verify all six roles against permitted/denied operations; Super Admin has no clinical schedule data access.
5. Build web/API, run lint/tests, check `/5173` browser workflows and all edge health endpoints.
6. Update `PHASE_4_REPORT.md` with exact commands/results and open Phase 3 carry-forwards.

## Rollback and Safety

Use a new reversible node-pg-migrate file; do not edit applied Phase 2/3 migrations or drop existing patient data. The down migration drops only Phase 4 tables/constraints/columns in dependency order. Test on synthetic local databases before any other environment. Do not run destructive resets or expose `.env` secrets.
