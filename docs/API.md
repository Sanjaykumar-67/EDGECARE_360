# EdgeCare 360 REST API Design

**Status:** Authentication and Phase 2 administration endpoints implemented in `packages/api-core`; patient, appointment, sync, exchange, analytics and clinical contracts below remain proposed.  
**Version prefix:** `/api/v1`  
**Transport:** HTTPS outside local development; JSON except secure upload/download endpoints.  
**Related:** [HLD](HLD.md), [LLD](LLD.md), [Database](DATABASE.md), [Sync Design](SYNC_DESIGN.md).

## 1. API Conventions

- Human-user requests authenticate using the approved session/access-token design. Edge-machine event ingestion uses separate machine credentials and cannot be invoked by an ordinary browser user.
- Browser/API selects a configured hospital edge; the edge derives its hospital from immutable deployment configuration. Clients cannot set or override ownership by sending `hospital_id`.
- Cloud requests use a separate cloud base URL. A cross-hospital operation always goes through cloud policy and source-edge APIs, never direct database access.
- Use UUIDs as resource identifiers, but never treat an ID as authorization. Enforce role, hospital, object, patient relationship, consent, and purpose at every request.
- JSON timestamps are ISO 8601 UTC. Paginated collections return `{ "data": [], "page": { "limit": 50, "nextCursor": null } }`.
- Mutating requests accept an idempotency key where retry is possible. `ETag`/`If-Match` or explicit `recordVersion` is required for version-sensitive clinical updates.
- Errors use `{ "error": { "code": "...", "message": "...", "requestId": "...", "details": [] } }`; no stack traces, secrets, storage paths, or unnecessary PHI.

### 1.1 Common error codes

`UNAUTHENTICATED`, `FORBIDDEN`, `HOSPITAL_SCOPE_MISMATCH`, `NOT_FOUND`, `VALIDATION_ERROR`, `DUPLICATE_RESOURCE`, `CONFLICT`, `PRECONDITION_FAILED`, `CONSENT_REQUIRED`, `IDENTITY_REVIEW_REQUIRED`, `CLOUD_UNAVAILABLE`, `EDGE_UNAVAILABLE`, `SYNC_REJECTED`, `RATE_LIMITED`, `FILE_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE`.

### 1.2 Health routes

| Method | Route | Access | Purpose |
|---|---|---|---|
| GET | `/health` | Internal/public minimal | Process liveness |
| GET | `/api/v1/health` | Internal/public minimal | API readiness and dependency health without secrets |
| GET | `/api/v1/edge/status` | Authorized local user | Hospital/node identity, local DB status, cloud reachability, last acknowledged sync, queue counts |
| GET | `/api/v1/cloud/edge-status` | Super Admin / authorized cloud service | Cloud registry view of edge heartbeat and sync freshness |

Health checks must not reveal credentials, DB connection strings, or detailed infrastructure topology to anonymous users.

## 2. Authentication

Cloud authentication uses `/api/v1/auth/*`; hospital-edge authentication uses the same suffix on each edge API. Access JWTs expire after 10 minutes and are accepted only while their backing refresh session is unrevoked and unexpired. Refresh credentials are rotating, server-side SHA-256 hashes in HttpOnly cookies scoped to the auth path; cloud and each hospital edge use distinct cookie names. Passwords are Argon2id hashes. `GET /me` returns only the authenticated user's public profile. Edge role lookup uses the hospital-local `role_key` column.

| Method | Route | Role | Purpose |
|---|---|---|---|
| POST | `/api/v1/auth/login` | Public, rate-limited | Authenticate against the selected identity authority and establish approved session |
| POST | `/api/v1/auth/logout` | Authenticated | Revoke/rotate refresh session and clear secure cookie as designed |
| POST | `/api/v1/auth/refresh` | Refresh credential | Rotate refresh token and issue short-lived access credential |
| GET | `/api/v1/auth/me` | Authenticated | Current user, effective roles, permitted hospital scope |
| POST | `/api/v1/auth/change-password` | Authenticated | Change password with current credential verification |

Exact cookie, CSRF, refresh rotation, offline credential staleness and revocation semantics are implementation ADRs. Never return password hashes or reusable secrets.

## 3. Hospital Administration

Implemented cloud routes are `/api/v1/dashboard`, `/api/v1/hospitals`, `/api/v1/hospitals/{hospitalId}`, `/api/v1/hospitals/{hospitalId}/status`, and `/api/v1/edge-nodes` with their documented GET/POST/PUT/PATCH methods. They require Super Admin. Implemented edge routes are under `/api/v1/admin`: `/dashboard`, `/hospital`, `/departments`, `/users`, `/users/{userId}/role`, `/roles`, `/permissions`, `/edge-nodes`, and `/audit-logs`. Edge routes derive hospital scope from service configuration; staff creation, department assignment, and role changes are limited to that hospital. Hospital admins cannot change their own role or assign Hospital Admin through staff APIs. Doctor/nurse profiles are created and maintained with their staff accounts.

| Method | Route | Role | Purpose |
|---|---|---|---|
| POST | `/api/v1/hospitals` | Super Admin | Register hospital in cloud registry |
| GET | `/api/v1/hospitals` | Super Admin | List registry with pagination/filter |
| GET | `/api/v1/hospitals/{hospitalId}` | Super Admin / scoped admin | Hospital metadata |
| PUT | `/api/v1/hospitals/{hospitalId}` | Super Admin | Update registry metadata |
| PATCH | `/api/v1/hospitals/{hospitalId}/status` | Super Admin | Activate/deactivate with audit |
| POST | `/api/v1/departments` | Hospital Admin | Create department locally |
| GET | `/api/v1/departments` | Scoped staff | List departments for active hospital |
| PUT | `/api/v1/departments/{departmentId}` | Hospital Admin | Update department |
| POST | `/api/v1/users` | Hospital Admin | Create/invite scoped staff account |
| GET | `/api/v1/users` | Hospital Admin | List local staff with permitted fields |
| PATCH | `/api/v1/users/{userId}/status` | Hospital Admin | Activate/deactivate account |
| PUT | `/api/v1/users/{userId}/roles` | Hospital Admin, policy-limited | Assign scoped role; cannot elevate self or cross hospital |
| POST | `/api/v1/edge-nodes` | Super Admin / authorized provisioning | Register edge metadata and credential reference |
| GET | `/api/v1/edge-nodes` | Authorized administrator | List node status |
| PATCH | `/api/v1/edge-nodes/{nodeId}/status` | Super Admin | Suspend/revoke node |

## 4. Patient and EHR (Hospital Edge)

| Method | Route | Role | Purpose |
|---|---|---|---|
| POST | `/api/v1/patients` | Receptionist, Hospital Admin, authorized clinician | Register local patient; creates outbox event transactionally |
| GET | `/api/v1/patients` | Scoped authorized staff | Search/list local patients with minimized fields and pagination |
| GET | `/api/v1/patients/{patientId}` | Scoped authorized staff / patient self | View permitted patient profile |
| PUT | `/api/v1/patients/{patientId}` | Receptionist/admin under policy | Update permitted demographic fields; version precondition |
| GET | `/api/v1/patients/{patientId}/history` | Authorized clinical staff / patient self scope | Chronological authorized history |
| POST | `/api/v1/encounters` | Doctor, authorized clinician | Create encounter and audit/version/outbox |
| GET | `/api/v1/encounters/{encounterId}` | Authorized care context | Encounter details |
| POST | `/api/v1/medical-records` | Authorized clinician | Create diagnosis/note/observation according to role |
| PUT | `/api/v1/medical-records/{recordId}` | Authorized author/clinician | Version-checked update; preserves previous version |
| POST | `/api/v1/prescriptions` | Prescriber role | Create prescription and items |
| POST | `/api/v1/lab-reports` | Authorized clinical staff | Upload report via private storage with type/size checks |
| GET | `/api/v1/lab-reports/{reportId}/content` | Authorized care context / patient self policy | Authorized, audited file stream; never expose storage path |
| POST | `/api/v1/discharge-summaries` | Authorized clinician | Create discharge summary |

Patient search must not become an external hospital search. Cross-hospital search is a cloud endpoint in Section 9.

## 5. Appointments

| Method | Route | Role | Purpose |
|---|---|---|---|
| POST | `/api/v1/appointments` | Receptionist, authorized staff, patient self-service policy | Book local appointment |
| GET | `/api/v1/appointments` | Scoped staff / patient self | Filter schedule by date, doctor, department, status |
| GET | `/api/v1/appointments/{appointmentId}` | Authorized participant | Appointment details |
| PUT | `/api/v1/appointments/{appointmentId}` | Authorized scheduler | Update with version and availability check |
| PATCH | `/api/v1/appointments/{appointmentId}/cancel` | Authorized user under policy | Cancel with reason/history |
| PATCH | `/api/v1/appointments/{appointmentId}/status` | Authorized staff | Status transition with audit/history |
| POST | `/api/v1/doctors/{doctorId}/availability` | Doctor / Hospital Admin | Create availability block |
| GET | `/api/v1/doctors/{doctorId}/availability` | Scoped user | Read availability |

Allowed statuses: `SCHEDULED`, `CONFIRMED`, `CHECKED_IN`, `IN_PROGRESS`, `COMPLETED`, `CANCELLED`, `NO_SHOW`. Server validates allowed transitions and prevents overlapping active bookings under concurrent requests.

## 6. Emergency and Resource Management (Hospital Edge)

| Method | Route | Role | Purpose |
|---|---|---|---|
| POST | `/api/v1/emergency-cases` | Authorized emergency/clinical staff | Register case; optional patient or temporary identity |
| GET | `/api/v1/emergency-cases` | Scoped authorized staff | Read queue and filters |
| GET | `/api/v1/emergency-cases/{caseId}` | Scoped authorized staff | Case details and history |
| PATCH | `/api/v1/emergency-cases/{caseId}/status` | Authorized staff | Record valid transition |
| PATCH | `/api/v1/emergency-cases/{caseId}/assignment` | Authorized staff | Assign doctor/department |
| POST | `/api/v1/wards` | Hospital Admin | Create ward |
| POST | `/api/v1/beds` | Hospital Admin | Create bed |
| GET | `/api/v1/beds/availability` | Scoped authorized staff | Filter availability by ward/status |
| PATCH | `/api/v1/beds/{bedId}/status` | Authorized staff | Update bed status under transition policy |
| POST | `/api/v1/admissions` | Authorized staff | Admit patient and atomically allocate bed |
| PATCH | `/api/v1/admissions/{admissionId}/discharge` | Authorized staff | Discharge and release bed atomically |
| POST | `/api/v1/transfers` | Authorized staff | Transfer patient transactionally |
| POST | `/api/v1/staff-shifts` | Hospital Admin | Create/update staff shift |

Urgency is staff-assigned. Recommendations are informational and require authorized staff confirmation. No diagnosis or autonomous triage endpoint exists.

## 7. Synchronization (Machine API)

| Method | Route | Caller | Purpose |
|---|---|---|---|
| POST | `/api/v1/sync/events` | Authenticated edge machine only | Submit one or batched events with idempotent event IDs |
| GET | `/api/v1/sync/status` | Edge machine / authorized admin | Read accepted/rejected event state and cloud cursor |
| GET | `/api/v1/sync/pending` | Local authorized admin | Inspect pending local outbox events (redacted payload) |
| POST | `/api/v1/sync/acknowledgements` | Cloud machine response / internal edge handler | Persist acknowledgement and result |
| GET | `/api/v1/sync/conflicts` | Authorized conflict reviewer | List conflicts and minimal metadata |
| POST | `/api/v1/sync/conflicts/{conflictId}/resolve` | Authorized reviewer | Choose/merge with explicit review and audit |
| POST | `/api/v1/sync/retry/{eventId}` | Authorized admin | Schedule safe retry of retained failed event |

Cloud ingestion validates machine identity, event schema/version, hospital/node assignment, ownership, size, event ID, and payload hash. Human JWT alone never authenticates an edge. Acknowledgements distinguish accepted, duplicate, rejected, and conflict outcomes.

## 8. Consent and Cross-Hospital Exchange (Cloud)

| Method | Route | Role | Purpose |
|---|---|---|---|
| POST | `/api/v1/consents` | Patient / authorized delegate per policy | Grant scoped consent with purpose and expiry where applicable |
| GET | `/api/v1/consents` | Patient / authorized staff | View own or scoped consent status |
| PATCH | `/api/v1/consents/{consentId}/revoke` | Patient / authorized delegate | Revoke prospectively and audit |
| POST | `/api/v1/external-patient-search` | Authorized staff | Search minimized global identity index; may require review |
| POST | `/api/v1/record-exchange-requests` | Authorized staff | Request purpose- and scope-limited external records |
| GET | `/api/v1/record-exchange-requests/{requestId}` | Requesting hospital authorized staff | View status and permitted response |
| POST | `/api/v1/record-exchange-requests/{requestId}/approve` | Policy authority/source edge as defined | Record source authorization decision |
| GET | `/api/v1/shared-records/{exchangeId}` | Authorized requesting user | Retrieve minimum approved response with provenance |

Search results are not permission to view clinical records. Consent/policy and identity are checked again at disclosure time to address revocation/race conditions. Fail closed if cloud authorization cannot be verified. Every request records requester, hospital, purpose, scope, decision and timestamps.

## 9. Analytics, Audit, and Notifications

| Method | Route | Role | Purpose |
|---|---|---|---|
| GET | `/api/v1/analytics/overview` | Super Admin / Hospital Admin scoped | Approved aggregate metrics with freshness metadata |
| GET | `/api/v1/analytics/hospitals/{hospitalId}` | Authorized admin | Hospital comparison/detail with scope checks |
| GET | `/api/v1/analytics/sync` | Super Admin / authorized admin | Sync performance, failures, delay and node status |
| POST | `/api/v1/analytics/exports` | Authorized admin | Request constrained report export |
| GET | `/api/v1/audit-logs` | Authorized auditor/admin | Read-only scoped audit query; sensitive payloads excluded |
| GET | `/api/v1/notifications` | Authenticated recipient | List own notifications |
| PATCH | `/api/v1/notifications/{notificationId}/read` | Recipient | Mark own notification read |

Every metric response includes period, calculation/source metadata, `asOf`, and freshness/partial-sync state. Export authorization is equivalent to on-screen access and is audited.

## 10. Proposed Event Envelope

```json
{
  "eventId": "uuid",
  "hospitalId": "uuid",
  "edgeNodeId": "uuid",
  "aggregateType": "PATIENT",
  "aggregateId": "uuid",
  "eventType": "PATIENT_REGISTERED",
  "schemaVersion": 1,
  "recordVersion": 1,
  "baseVersion": null,
  "occurredAt": "2026-01-01T10:00:00Z",
  "payload": {},
  "payloadHash": "sha256:..."
}
```

Payload schemas are event-specific, minimized and validated. The envelope is illustrative; exact event fields and signatures/key transport are finalized during Phase 6 design review.

## 11. API Security and Operational Requirements

- Apply body size, pagination, search, upload, and rate limits; avoid information leakage in not-found/forbidden behavior where necessary.
- Use parameterized DB queries and schema validation; set request IDs and structured redacted logs.
- Avoid sensitive query strings. Do not put patient identifiers or access tokens in URLs.
- Enforce CSRF protections if refresh credentials use cookies; configure CORS to explicit origins.
- Machine routes have separate auth, network policy, request signing/TLS, replay detection, and rate controls.
- Define API compatibility/versioning and deprecation policy before independent edge upgrades.
- API contracts are proposed only; no endpoint is implemented in Phase 0.
