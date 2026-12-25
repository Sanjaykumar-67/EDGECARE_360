# EdgeCare 360 Database Design

**Status:** Phase 0 logical design plus Phase 2 cloud/edge auth-administration migrations, applied and checked against all four live PostgreSQL databases.  
**Database:** PostgreSQL, with one cloud database and three independent hospital databases.  
**Related:** [HLD](HLD.md), [LLD](LLD.md), [API](API.md), [Sync Design](SYNC_DESIGN.md).

## 1. Ownership and Design Rules

1. Hospital A, B, and C each have an independent PostgreSQL database and credentials. The cloud has a fourth independent database. There is no shared hospital database and no edge-to-edge DB access.
2. A hospital edge is the authoritative store for that hospital's patient demographics, EHR, appointments, emergency/resource operations, local users, and local audit history.
3. Cloud stores registry, edge identity/status, minimal global patient matching metadata, synchronization receipts/status, consent/exchange metadata, cloud audits, notifications, and explicitly approved aggregate projections. It does not become an unrestricted shared EHR.
4. Use UUID primary keys; foreign keys; UTC `timestamptz`; `created_at` and `updated_at` on important mutable records; indexes on foreign keys and common filters; check constraints and unique constraints for invariants.
5. Hospital-owned rows carry `hospital_id`; edge server derives it from immutable node configuration. Do not trust a client-supplied hospital ID. Row identifiers are not authorization credentials.
6. Use transactions for cross-row invariants, audit and outbox writes. Use soft deletion/status transitions where appropriate; preserve clinical history and audit.
7. Store password hashes only (Argon2id or bcrypt). Keep secrets outside database seed data/source control.
8. File bytes use private storage, not public paths or arbitrary public URLs. PostgreSQL stores metadata and an opaque storage key; downloads go through an authorization-checked API.
9. Schema migrations are versioned and applied independently to cloud and each edge database. Separate migration ownership/schema profiles where tables differ.

## 2. Logical Relationship Overview

```mermaid
erDiagram
  HOSPITAL ||--o{ DEPARTMENT : contains
  HOSPITAL ||--o{ USER_ACCOUNT : employs
  HOSPITAL ||--o{ PATIENT : registers
  HOSPITAL ||--o{ EDGE_NODE : operates
  HOSPITAL ||--o{ WARD : manages
  DEPARTMENT ||--o{ DOCTOR_PROFILE : includes
  DEPARTMENT ||--o{ NURSE_PROFILE : includes
  PATIENT ||--o{ APPOINTMENT : books
  DOCTOR_PROFILE ||--o{ APPOINTMENT : handles
  PATIENT ||--o{ ENCOUNTER : has
  DOCTOR_PROFILE ||--o{ ENCOUNTER : conducts
  ENCOUNTER ||--o{ CLINICAL_RECORD : creates
  ENCOUNTER ||--o{ PRESCRIPTION : generates
  PATIENT ||--o{ EMERGENCY_CASE : may_have
  WARD ||--o{ BED : contains
  PATIENT ||--o{ ADMISSION : receives
  BED ||--o{ ADMISSION : assigned_to
  HOSPITAL ||--o{ SYNC_OUTBOX : produces
  HOSPITAL ||--o{ AUDIT_LOG : records
  PATIENT ||--o{ CONSENT_REFERENCE : grants
```

This is a conceptual ER model. Detailed cardinalities, nullable relationships for unidentified emergency patients, historical retention, and schema constraints must be reviewed before migrations.

## 3. Hospital-Local Database

All tables below are in each hospital's own DB. Most include `hospital_id` (often redundant with separate DB boundary, but retained for integrity and defense-in-depth). Use composite uniqueness/foreign keys where they help prevent cross-hospital associations.

### 3.1 Identity and hospital administration

Phase 2 edge migration details: `hospital_config` anchors the configured hospital; `users.role_key` references the local `roles` catalog; users and departments reference the configured hospital; `(department_id, hospital_id)` prevents cross-hospital assignments; doctor/nurse profiles reference `(user_id, hospital_id)` and `(department_id, hospital_id)`. Refresh tokens are stored as unique SHA-256 hashes with expiry/revocation metadata. Role permissions are a seeded, system-managed catalog; the Phase 2 UI displays the matrix and admins assign only supported user roles.

| Table | Key fields and constraints | Purpose |
|---|---|---|
| `hospital_config` | `id UUID PK`, unique `hospital_id`, `hospital_name`, timestamps | Local hospital identity/configuration |
| `departments` | `id UUID PK`, `hospital_id FK`, `code`, `name`, `status`, `UNIQUE(hospital_id, code)` | Hospital departments |
| `users` | `id UUID PK`, `hospital_id FK`, normalized `email`/username, `password_hash`, status, token/session version, timestamps, soft-deactivation | Local user accounts; unique login per hospital |
| `roles` | `key PK`, label, hospital scope | Five hospital role definitions; Super Admin is cloud-only |
| `permissions` | `key PK`, description | Hospital permission catalog |
| `role_permissions` | `(role_key, permission_key)` composite PK | Seeded role policy mapping |
| `doctors` | `user_id PK`, `hospital_id`, `department_id`, specialty/license fields; composite user and department FKs | Doctor profile tied to same-hospital account |
| `nurses` | `user_id PK`, `hospital_id`, `department_id`, license field; composite user and department FKs | Nurse profile tied to same-hospital account |
| `edge_nodes` | `id UUID PK`, `hospital_id FK`, `node_code`, status, last heartbeat/version, `UNIQUE(hospital_id,node_code)` | Local node metadata and status |

Cloud Phase 2 migration defines `platform_users` (Super Admin only), cloud `refresh_sessions`, `hospitals`, cloud `edge_nodes`, and indexed `cloud_audit_logs`. Cloud registry and edge-local metadata are separate stores; no cloud credentials or patient records are seeded.

Role policy may instead be implemented using enum/claims plus policy tables, but must be explicit, auditable, and migration-managed. A user's role assignment cannot be changed through ordinary self-profile updates.

### 3.2 Patient and clinical data

| Table | Key fields and constraints | Purpose |
|---|---|---|
| `patients` | `id UUID PK`, `hospital_id`, local `patient_number`, demographics/contact, status, `version`, timestamps, `UNIQUE(hospital_id,patient_number)` | Hospital-owned patient profile; identifiers are not global |
| `patient_identifiers` | `id UUID PK`, `patient_id FK`, type, value/token, issuer, verification status, `UNIQUE(hospital_id,type,value)` as policy permits | Additional identifiers with verification and privacy controls |
| `encounters` | `id UUID PK`, `hospital_id`, `patient_id FK`, `doctor_id FK`, department, type/status, start/end UTC, `version` | Consultation/visit |
| `medical_records` | `id UUID PK`, `hospital_id`, `patient_id FK`, optional encounter FK, category, content/reference, author, version, status | Clinical notes/diagnoses/observations; retain revisions |
| `medical_record_versions` | `id UUID PK`, record FK, version, prior/current content reference, actor, reason, timestamp, unique record/version | Clinical change history; access controlled |
| `prescriptions` | `id UUID PK`, `hospital_id`, `patient_id FK`, encounter FK, prescriber FK, status/version/timestamps | Prescription header |
| `prescription_items` | `id UUID PK`, `prescription_id FK`, medicine, dose, route, frequency, duration, instructions | Prescription lines |
| `lab_reports` | `id UUID PK`, `hospital_id`, patient/encounter FK, report type, storage key, media type, byte size, checksum, author, timestamps | Private report metadata; file bytes in private store |
| `discharge_summaries` | `id UUID PK`, `hospital_id`, patient/encounter FK, author, content, status/version, timestamps | Discharge summary and history |

Do not put public download URLs in `lab_reports`. Validate content type, size, scanning/storage policy, and access on every download. Data field selection and retention require privacy review.

### 3.3 Operations

| Table | Key fields and constraints | Purpose |
|---|---|---|
| `doctor_availability` | `id UUID PK`, hospital/doctor FK, time range, recurrence/pattern, status | Doctor schedule availability |
| `appointments` | `id UUID PK`, `hospital_id`, `patient_id FK`, doctor/department FK, start/end, status, version, created_by | Booking and workflow; enforce valid interval and no overlapping active bookings per doctor |
| `appointment_history` | `id UUID PK`, appointment FK, prior/new status, actor, timestamp, reason | Status/audit history |
| `wards` | `id UUID PK`, `hospital_id`, department/name/code, status, unique hospital/code | Ward inventory |
| `beds` | `id UUID PK`, `hospital_id`, `ward_id FK`, code/status, version, unique ward/code | Bed status: AVAILABLE, OCCUPIED, RESERVED, CLEANING, OUT_OF_SERVICE |
| `admissions` | `id UUID PK`, hospital/patient/bed FKs, admitted/discharged timestamps, status, version | Admission history; partial unique index prevents >1 active occupant per bed |
| `transfers` | `id UUID PK`, admission FK, from/to bed FK, requested/confirmed actor, status, timestamps | Atomic patient transfer history |
| `emergency_cases` | `id UUID PK`, hospital, optional patient FK, temporary identity ref, urgency, department/doctor, status, opened/response/closed times, version | Staff-managed emergency queue; urgency is staff-entered |
| `emergency_case_history` | `id UUID PK`, case FK, transition/assignment, actor, timestamp, reason | Emergency transitions and response measures |
| `staff_shifts` | `id UUID PK`, hospital, user/department FK, start/end UTC, status | Staffing schedule |

Appointment overlap constraints should use a database-safe approach such as PostgreSQL range/exclusion constraints where compatible with status semantics, or a transaction/locking strategy with suitable indexes. Bed assignment must use transaction and row locks or equivalent constraints; application-only prechecks are insufficient.

### 3.4 Sync, audit, and notifications

| Table | Key fields and constraints | Purpose |
|---|---|---|
| `sync_outbox` | `event_id UUID PK`, hospital/node, aggregate type/id, event type, schema version, payload JSONB, record/base version, occurred/created UTC, status, retry count, next attempt, last error, unique aggregate/version/event policy | Durable edge event queue in same transaction as business write |
| `sync_inbox` | `event_id UUID PK`, source hospital/node, payload hash, received/processed UTC, result, cloud version | Local received-event deduplication if cloud-to-edge events are enabled |
| `sync_attempts` | `id UUID PK`, event FK, attempt number, started/completed, result/error category, correlation ID | Delivery investigation without storing secrets/PHI in logs |
| `audit_logs` | `id UUID PK`, hospital, actor, action, resource type/id, purpose, outcome, timestamp, correlation ID, minimal before/after reference | Local security/clinical/admin audit; append-only to normal application roles |
| `notifications` | `id UUID PK`, recipient, type, minimal payload, status, created/read/delivered timestamps | Local user notifications; avoid sensitive detail in message text |

Outbox payloads are versioned, minimized, schema-validated, and contain no unnecessary clinical content. Database permissions should restrict direct update/delete of audit history; application controls alone do not provide tamper-proof storage.

## 4. Central Cloud Database

| Table | Key fields and constraints | Purpose |
|---|---|---|
| `hospital_registry` | `id UUID PK`, external code unique, name/region/status, created/updated, lifecycle state | Authoritative hospital registry |
| `edge_nodes` | `id UUID PK`, hospital FK, node code, credential reference/fingerprint, status, last heartbeat, software/config version, unique hospital/node | Machine identity and health; never persist raw secret |
| `global_patient_index` | `id UUID PK`, opaque global ID, verified matching references/tokens, source hospital/patient reference, match status/version, unique source mapping | Minimal identity mapping; no name-only auto-merge; protect matching data |
| `identity_match_reviews` | `id UUID PK`, candidate references, evidence metadata, reviewer, decision, status, timestamps | Human resolution of uncertain duplicates |
| `sync_events` | `event_id UUID PK`, hospital/node FK, aggregate metadata, event type/schema version, payload hash, received/processed UTC, status, acknowledgement | Cloud event receipt and idempotent processing record |
| `sync_attempts` | `id UUID PK`, event FK, outcome, error class, timestamp, correlation | Cloud-side processing history |
| `sync_status` | `id UUID PK`, hospital/node FK, pending/failed counts, last success, observed connectivity, freshness timestamp | Monitoring projection; not authoritative for edge records |
| `record_versions` | `id UUID PK`, source hospital, aggregate reference, version/base version, event ID, status | Version tracking and stale update detection |
| `sync_conflicts` | `id UUID PK`, aggregate ref, competing event/version references, status, assigned reviewer, resolution metadata | Conflict review; preserve both source versions/references |
| `consent_records` | `id UUID PK`, global patient reference, granting authority, scope, purpose constraints, status, effective/revoked timestamps, version | Consent and exchange policy; secure sensitive fields |
| `record_exchange_requests` | `id UUID PK`, patient mapping, requester user/hospital, source hospital, purpose, requested scope, decision, timestamps | Purpose-bound access request and decision history |
| `shared_medical_records` | `id UUID PK`, request/event/source references, permitted category and minimal returned snapshot or secure reference, expiry/retention, access policy | Optional explicitly authorized exchange result only; not a general clinical repository |
| `cloud_audit_logs` | `id UUID PK`, actor/machine, hospital context, action, resource, purpose, decision, disclosed scope, time, correlation | Central audit for sync, consent, exchange and admin actions |
| `cloud_notifications` | `id UUID PK`, recipient/hospital, type, minimal payload, status/timestamps | Central alerts and sync notifications |
| `analytics_projections` | `id UUID PK`, hospital, metric type/value or aggregate, period, source watermark/freshness, generated time | Approved aggregate reporting with freshness tracking |

Identity matching field retention, encryption/tokenization, access, and retention policy require review before implementation. `shared_medical_records` is not permission to copy all clinical rows; default is no persistent clinical snapshot unless explicitly approved and minimized.

## 5. Cross-Database and Integrity Boundaries

- Never create foreign keys across edge databases or from a hospital database into cloud. Use opaque IDs and authenticated APIs/events.
- Cloud references an edge-owned record as `(source_hospital_id, source_record_id, record_version)`; that reference grants no access by itself.
- Hospital-local rows must not point to another hospital's local patient row. Exchange response is a bounded DTO with source/provenance, scope, and access trail.
- Cloud ingestion verifies the claimed hospital/node against machine identity and verifies every event's ownership; it does not trust event payload `hospital_id` alone.
- Add indexes for status/next-attempt queues, hospital/time filters, patient/encounter history, appointment schedule ranges, bed availability, consent lookup, event dedupe, and audit queries. Avoid unnecessary indexes on sensitive free-text fields.

## 6. Migrations, Retention, and Operational Questions

Use **node-pg-migrate** for SQL migrations. Cloud migrations live in `apps/cloud-api/migrations`; hospital-local migrations live in `apps/edge-server/migrations` and are applied independently by each configured edge instance. Phase 2 migrations were applied to the cloud and each edge database; integration tests exercised the hospital ownership and staff/profile constraints. Define rollback behavior for destructive future changes. See [ADR-001](adr/ADR-001-postgresql-migrations.md) and [Phase 2 Report](PHASE_2_REPORT.md).

Before production-oriented use, decide data retention and deletion, archival, legal hold, backup encryption/retention, RPO/RTO, key rotation, database privilege separation, audit tamper-evidence/immutability, private file storage and malware scanning, and whether consent/identity data needs encryption at rest beyond platform defaults. No real patient records belong in local demos or tests.
