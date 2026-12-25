# EdgeCare 360 Low-Level Design

**Status:** Phase 0 design baseline; Phase 2 authentication and hospital-administration code is implemented and live database acceptance passed.  
**Related documents:** [HLD](HLD.md), [Database Design](DATABASE.md), [API Contracts](API.md), [Synchronization Design](SYNC_DESIGN.md), [Implementation Plan](IMPLEMENTATION_PLAN.md).

## 1. Design Conventions

- React + TypeScript + Tailwind CSS frontend; Node.js + Express + TypeScript for cloud and edge modular monoliths; PostgreSQL persistence.
- REST routes are versioned under `/api/v1` and validated at request boundaries.
- UUID primary identifiers; UTC `timestamptz`; `created_at`, `updated_at`; ownership and actor context established by authenticated middleware, not trusted from request bodies.
- Transactions cover related business and outbox changes. Clinical history is append/audit-aware; medical records are not unrestricted hard-deleted.
- Every hospital-owned access is constrained to the authenticated hospital and, where needed, patient relationship and assigned care context.
- Errors return stable codes and request correlation IDs; sensitive fields are excluded from logs.
- The edge and cloud are deployable separately. Shared contracts must not cause cloud and edges to share a database.

## 2. Role and Permission Model

Permissions below are baseline; endpoint policy and object-level checks must enforce them. A role does not itself grant cross-hospital access.

| Role | Scope | Allowed baseline capabilities | Explicit restrictions |
|---|---|---|---|
| Super Admin | Platform/cloud | Register/deactivate hospitals; manage registry and edge metadata; view node/sync health and approved aggregate analytics; manage platform configuration | No implicit access to clinical record contents; sensitive record access requires a separately approved, audited purpose |
| Hospital Admin | One hospital | Manage local hospital settings, departments, staff accounts/assignments, local roles within policy, wards/beds, operational reports, edge status | Cannot access another hospital; cannot grant self Super Admin; clinical access only if separately assigned clinical role and authorized |
| Doctor | Assigned hospital and care context | View permitted patient history; create/update encounters, diagnoses, prescriptions, discharge summaries; manage assigned appointments; participate in emergency/resource workflows | No cross-hospital record access without explicit exchange authorization; no access outside role/care policy |
| Nurse | Assigned hospital and care context | View permitted patient information; record observations and nursing notes; support admissions, bed status, emergency workflow and assigned care | Cannot prescribe or author doctor-only diagnoses; no cross-hospital access without approved exchange |
| Receptionist | One hospital | Register/update permitted demographics; search local patients; book/cancel appointments within policy; check in patients | No clinical-note, diagnosis, prescription, lab interpretation, or unrestricted record access |
| Patient | Own verified identity | View own permitted profile, appointments, records and consent; manage consent where policy permits | No access to another person's information; cannot change clinical records, staff roles, or hospital data |

### 2.1 Authorization rules

1. Authenticate the principal and validate token/session status.
2. Resolve effective role, hospital scope, account status, and permissions from trusted server-side identity data.
3. Derive hospital ownership from route context or authenticated edge configuration; reject mismatches.
4. Enforce object-level access: assigned relationship, patient self-access, department/assignment, purpose, consent and record category as applicable.
5. Enforce operation-level policy on every endpoint, including list, export, download, background job, and sync paths.
6. Record sensitive reads, exchange requests, clinical mutations, administrative changes, and denials according to audit policy.
7. Return least data necessary. Hiding UI controls is not security.

For offline authentication, edge-local accounts or a reviewed equivalent must support only approved local operations. Provisioning, credential revocation propagation, stale-credential limits, session expiration, and audit reconciliation are implementation prerequisites. Cloud-dependent and exchange operations fail closed when current authorization cannot be verified.

## 3. Module Design

### Module 1 — Hospital Administration

**Owns:** hospital registry (cloud), local hospital profile/projection, departments, staff accounts/profiles, role assignments, edge-node metadata.  
**Services:** `HospitalService`, `DepartmentService`, `StaffService`, `EdgeRegistryService`.  
**Rules:** hospital creation is Super Admin-only; hospital-bound changes are scoped; role changes require an authorized administrator and audit; inactive hospitals/nodes cannot receive new operational requests; edge identity is provisioned out-of-band and never accepted from an untrusted client claim.  
**Key flows:** create hospital → create departments → invite/create staff → assign scoped role/department → provision edge identity → monitor status.

### Module 2 — Patient Management and EHR

**Owns:** local patient demographics, patient identifier, encounters, clinical records, prescriptions, lab-report metadata/private file references, discharge summaries, clinical audit/version history.  
**Services:** `PatientService`, `EncounterService`, `ClinicalRecordService`, `PrescriptionService`, `LabReportService`, `AuditService`.  
**Rules:** patient registration is local and can be an approved offline workflow; identifier uniqueness is enforced in the owning hospital; receptionist demographic permission does not imply clinical access; doctor/nurse permissions are distinct; clinical changes capture actor, timestamp, prior/current version and reason where policy requires; files are private and downloaded through an authorized API.  
**FHIR preparation:** map fields to Patient, Encounter, Observation, and DiagnosticReport where appropriate; do not claim complete FHIR conformance.

### Module 3 — Edge Processing

**Owns:** edge identity/configuration, local API process, local authorization context, health/connection state, local transaction execution, durable outbox and delivery worker.  
**Services:** `EdgeIdentityService`, `ConnectivityService`, `OutboxService`, `SyncWorker`.  
**Rules:** one configured hospital/node per deployment; database credentials grant access only to that node's database; local approved workflows do not call cloud synchronously; cloud-dependent calls fail closed offline; outbox insert is in the same transaction as the business mutation.

### Module 4 — MedSync and Data Synchronization

**Owns:** event definitions, edge outbox, cloud inbox/receipts, delivery attempts, version metadata, conflicts, patient identity mapping, consent, exchange request and access audit.  
**Services:** `OutboxPublisher`, `CloudEventIngestor`, `InboxDeduplicator`, `AcknowledgementHandler`, `ConflictService`, `IdentityResolutionService`, `ConsentService`, `RecordExchangeService`.  
**Rules:** edge machine authentication is separate from user JWT; event ID is idempotency key; validate schema, hospital/node identity, aggregate ownership and version; retain failed/conflicted events; no timestamp-wins; expose only permitted fields; do not auto-merge uncertain identity matches.

### Module 5 — Emergency Management

**Owns:** emergency cases, staff-entered urgency category, queue position/status, department and doctor assignments, transitions and response-time events.  
**Services:** `EmergencyCaseService`, `EmergencyQueueService`, `AssignmentService`.  
**Rules:** urgency is assigned/confirmed by authorized staff; no autonomous triage or diagnosis; permitted local creation/update continues offline and creates outbox events; emergency-access exceptions require a defined break-glass policy, reason, time limit and audit before implementation.

### Module 6 — Bed and Resource Management

**Owns:** wards, beds, bed state, admissions, discharge, transfers, staff shifts and availability.  
**Services:** `WardService`, `BedService`, `AdmissionService`, `TransferService`, `ShiftService`, `ResourceRecommendationService`.  
**Rules:** bed allocation and admission changes are transactional and concurrency-safe; an active admission cannot occupy multiple beds; transfer releases and reserves beds atomically; recommendations are rules-based and require staff confirmation; local changes emit sync events.

### Module 7 — Cloud Analytics

**Owns:** authorized aggregate projections, reporting definitions, date filters, freshness/sync completeness metadata and export jobs.  
**Services:** `AnalyticsQueryService`, `MetricsFreshnessService`, `ReportExportService`.  
**Rules:** use cloud-approved synchronized data, not direct queries into edge databases; explicitly label delay/partial synchronization; aggregated hospital comparisons require approved data access; document formula and denominator for each metric; avoid presenting estimates as clinical guidance. Python/FastAPI remains optional and deferred.

### Module 8 — Security and Notifications

**Owns:** authentication/session lifecycle, RBAC policy, audit events, consent notifications, operational alerts, notification delivery status and security controls.  
**Services:** `AuthService`, `AuthorizationPolicy`, `AuditService`, `NotificationService`, `RateLimitPolicy`.  
**Rules:** passwords use Argon2id or bcrypt; access token is short-lived; refresh-token rotation/revocation and secure browser transport are defined; edge credentials rotate; audit records are protected from ordinary users; messages avoid sensitive clinical details; retries do not duplicate user-visible notifications.

## 4. Principal Workflows

### 4.1 Patient registration with outbox

`POST /api/v1/patients` reaches the selected edge. Middleware authenticates the receptionist and establishes hospital scope. Validation runs before a transaction. The transaction inserts patient, audit entry, and `PATIENT_REGISTERED` outbox event with unique event ID and initial aggregate version. The API returns the local patient resource and sync state. A worker later delivers the event; acknowledgement changes sync status without rewriting clinical ownership.

### 4.2 Clinical encounter

Doctor authenticates at the owning edge and opens a permitted patient. Encounter, clinical entry/prescription (as a separately authorized operation), audit history, version increment, and outbox event are committed consistently. If a cloud event is pending or unavailable, the local record remains usable according to policy and its sync status is visible.

### 4.3 Cross-hospital record request

Hospital B's staff member and purpose are authenticated; identity matching produces a verified candidate or requires human review. Cloud checks role, hospital, consent scope/status/time, requested record categories, and source availability. Source edge validates the signed request and makes its own disclosure check. Only permitted fields are returned. Both request and disclosure are audited. Any inability to verify required policy results in denial.

### 4.4 Offline and recovery

Connectivity health is independent of local DB health. Local-approved operations proceed against local DB and create outbox events. UI shows `OFFLINE` and pending count. Cloud-dependent APIs return a stable unavailable/authorization-unverified error. On reconnection, worker claims due events, submits idempotently, processes acknowledgement or conflict/rejection, and records retry state. Restart resumes from persisted outbox state.

## 5. Data and Transaction Boundaries

- Patient registration: patient + audit + outbox in one edge DB transaction.
- Encounter or prescription mutation: clinical record + version/audit + outbox in one transaction.
- Appointment booking: availability/overlap check and appointment write under a database-safe concurrency mechanism, plus audit/outbox.
- Emergency state change: transition validation, event history, audit/outbox in one transaction.
- Bed allocation/admission/transfer: lock/constraint protected atomic state transition, history/audit/outbox in one transaction.
- Cloud event ingestion: edge identity validation, event ID dedupe, receipt/business projection/version update and cloud audit in one transaction.
- Consent/external access: current consent check and access authorization tied to the request; audit of decisions and disclosed scope.

## 6. API, Validation, and Error Handling

All routes use `/api/v1`. Request schemas are centralized/shared where possible and validated server-side. Pagination, maximum query sizes, upload limits, allowed MIME types, and date/time zones are bounded. Stable error categories include `UNAUTHENTICATED`, `FORBIDDEN`, `HOSPITAL_SCOPE_MISMATCH`, `NOT_FOUND`, `VALIDATION_ERROR`, `CONFLICT`, `CONSENT_REQUIRED`, `CLOUD_UNAVAILABLE`, `SYNC_REJECTED`, and `RATE_LIMITED`. Never return stack traces, credentials, private storage paths, or unnecessary patient data.

## 7. Integration and Operational Dependencies

- Common event/API contracts between cloud and edge must be versioned.
- Edge configuration includes node ID, hospital ID, DB connection, cloud endpoint, and machine credential reference; secrets are injected, not checked into source.
- One user's browser session must not select arbitrary hospital scope without server authorization.
- DB migrations must apply independently to cloud and each edge deployment, with explicit schema ownership.
- Upload storage, email/SMS/push provider, refresh-cookie policy, audit retention, backup RPO/RTO, cloud routing to source edge, and edge credential revocation are open design decisions.
- Status UI must distinguish API availability, DB availability, cloud reachability, last acknowledged sync, and pending/failed/conflict counts.

## 8. Implementation Boundary

This document records intended behavior and module ownership. Phase 2 delivers the identity and administration foundation; patient records, appointments, and clinical workflows remain deferred. See [Phase 2 Report](PHASE_2_REPORT.md) for implementation and verification limits, and [Implementation Plan](IMPLEMENTATION_PLAN.md) for remaining phase gates.
