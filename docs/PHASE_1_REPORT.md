# EdgeCare 360 Phase 0 Report

**Project title:** Design and Development of an Integrated Intelligent Multi-Hospital Management System Using Edge and Cloud Computing  
**Report date:** 2026-12-23  
**Phase:** 0 — Project understanding and architecture documentation  
**Workspace:** `EDGE_360`  
**Scope:** Architecture and planning baseline for a software-only three-hospital prototype.

## 1. Executive Summary

Phase 0 translated the EdgeCare 360 requirements and supplied diagrams into an architecture baseline for a web-based multi-hospital management platform. The design separates each hospital's local operational and clinical records from the central cloud's registry, synchronization, consent-controlled exchange, monitoring, and authorized analytics responsibilities.

The proposed prototype uses React + TypeScript + Tailwind CSS, Node.js + Express + TypeScript, PostgreSQL, and Docker Compose. Three hospital edge deployments run independently, each with its own API and PostgreSQL database; the cloud has a fourth independent database. The system uses event-based synchronization rather than shared tables or database copying.

The Phase 0 design documents were completed before implementation. The user subsequently authorized Phase 1. Phase 1 foundation code has since been added, but its full Docker acceptance checks were not completed before the user ran out of credit. The EdgeCare Compose stack has been stopped, and persistent database volumes were preserved. Phase 2 authentication and hospital-administration implementation was later added under the user's request; its test status is tracked in [PHASE_2_REPORT.md](PHASE_2_REPORT.md). The Phase 1 Docker acceptance gate remains outstanding.

## 2. Project Objectives and Boundaries

EdgeCare 360 is intended to address fragmented hospital operations, limited authorized access to records across hospitals, cloud connectivity loss, coordination of appointments/emergency cases/beds, and lack of centralized administrative visibility.

**In scope:**
- Web-based multi-hospital platform for administrators, doctors, nurses, receptionists, and patients.
- Software-simulated Hospital A, Hospital B, and Hospital C edge nodes.
- Independent local API/database per hospital and a central cloud API/database.
- Authorized synchronization, consent-controlled record exchange, edge monitoring, and cloud analytics.
- Synthetic patient data for development and demonstration only.

**Out of scope:**
- IoT hardware, physical sensors, Arduino, ESP32, Raspberry Pi, or other physical edge devices.
- Autonomous diagnosis, autonomous clinical triage, or unvalidated medical prediction.
- Claiming production clinical readiness, regulatory compliance, or clinical validation based solely on this prototype.

## 3. Architecture Summary

### 3.1 Presentation layer

A React + TypeScript + Tailwind CSS web application provides role-aware screens and communicates with configured APIs through versioned REST endpoints. It reports edge/cloud reachability and whether information is local, pending synchronization, or cloud-acknowledged. Hiding controls in the interface is not a security control; the backend remains responsible for authorization.

### 3.2 Hospital edge processing layer

Each hospital runs an independently configured instance of the same Node.js + Express + TypeScript edge application:

- Hospital A edge API uses Hospital A's local PostgreSQL database and credentials only.
- Hospital B edge API uses Hospital B's local PostgreSQL database and credentials only.
- Hospital C edge API uses Hospital C's local PostgreSQL database and credentials only.

The owning edge is authoritative for that hospital's patient demographics, clinical records, appointments, emergency cases, beds/admissions, local audit history, and synchronization outbox. Approved local workflows should continue when cloud connectivity is unavailable.

### 3.3 Central cloud layer

The cloud API and separate PostgreSQL database coordinate the hospital registry, edge-node metadata/status, minimal global patient identity mapping, event receipt/status, consent and exchange metadata, cloud audit, notifications, and explicitly approved aggregate projections. The cloud is not an unrestricted shared electronic health record. Clinical source records remain at their originating hospital edge.

### 3.4 Logical topology

```mermaid
flowchart TB
  web[React + TypeScript web app]
  subgraph edgeA[Hospital A]
    apiA[Edge API A]
    dbA[(Local PostgreSQL A)]
    outA[Outbox A]
    apiA --> dbA
    apiA --> outA
  end
  subgraph edgeB[Hospital B]
    apiB[Edge API B]
    dbB[(Local PostgreSQL B)]
    outB[Outbox B]
    apiB --> dbB
    apiB --> outB
  end
  subgraph edgeC[Hospital C]
    apiC[Edge API C]
    dbC[(Local PostgreSQL C)]
    outC[Outbox C]
    apiC --> dbC
    apiC --> outC
  end
  subgraph cloud[Central cloud]
    apiCloud[Cloud API]
    dbCloud[(Cloud PostgreSQL)]
    sync[Sync and policy services]
    analytics[Authorized analytics]
    apiCloud --> dbCloud
    sync --> dbCloud
    analytics --> dbCloud
  end
  web --> apiA
  web --> apiB
  web --> apiC
  web --> apiCloud
  outA --> sync
  outB --> sync
  outC --> sync
```

Docker Compose provides a local software simulation; it does not make these services physically distributed. Production networking, hosting, operations, and key management require separate review.

## 4. Data Ownership and Database Separation

There are four independent PostgreSQL databases: one central cloud DB and one local database for each hospital. No hospital edge may directly connect to another hospital's database. There are no cross-database foreign keys; communication uses authenticated APIs and versioned events.

| Data domain | Authoritative owner | Cloud role |
|---|---|---|
| Hospital registry | Central cloud | Registry and status metadata |
| Patient demographics/local identifier | Originating hospital edge | Minimal approved identity-matching reference only |
| Encounters, diagnoses, prescriptions, reports, discharge summaries | Originating hospital edge | No unrestricted replica; return only through authorized exchange |
| Appointments, emergencies, beds, admissions, shifts | Owning hospital edge | Approved event metadata and authorized aggregates |
| Consent and exchange requests | Central policy/service, with relevant local audit references | Scope, purpose, status, effective/revoked timestamps and audit |
| Sync outbox/inbox state | Edge outbox and cloud event receipt | Idempotency, processing result, acknowledgement and projection metadata |
| Audit | Edge for local actions; cloud for cloud/exchange actions | Central record of cloud, synchronization, and exchange actions |

Schema principles: UUID primary keys, foreign keys, UTC timestamps, `created_at`/`updated_at`, hospital ownership, transactions for critical changes, soft deletion/status transitions where appropriate, clinical version history, and append-oriented audit. Passwords are hashed; credentials are not stored in plaintext. Private file bytes are not exposed through public filesystem paths or arbitrary public URLs.

Phase 1 selected `node-pg-migrate`. Cloud migrations and edge migrations have separate directories and are applied independently. No business schema migrations were added in Phase 1.

## 5. Roles and Permission Baseline

| Role | Scope and responsibility | Main restrictions |
|---|---|---|
| Super Admin | Platform registry, hospital and edge-node lifecycle, approved cross-hospital aggregates and system status | No implicit right to inspect clinical records |
| Hospital Admin | One hospital's departments, staff, local settings, resources and status | Cannot access another hospital or grant self platform-wide authority |
| Doctor | Assigned hospital/care context; encounters, permitted diagnoses, prescriptions, discharge summaries and appointments | No cross-hospital access without explicit authorization and exchange controls |
| Nurse | Assigned care context; permitted observations, nursing notes and local patient-care workflows | Cannot perform doctor-only prescribing/diagnosis actions |
| Receptionist | Local demographic registration/search and appointment workflows | No clinical authorship or unrestricted clinical record access |
| Patient | Own verified identity, permitted personal records/appointments, and consent workflows where policy allows | Cannot view another person's data or alter clinical/staff records |

All access rules are enforced by backend authentication, role policy, hospital scope, object/patient relationship, and consent/purpose checks when relevant. Cross-hospital access defaults to deny.

## 6. Eight Application Modules

1. **Hospital Administration:** registry, hospital profiles, departments, staff, roles, doctor/nurse profiles, and edge-node metadata.
2. **Patient Management and EHR:** local patient profile, encounters, clinical records, prescriptions, lab-report metadata/private file references, and discharge summaries.
3. **Edge Processing:** local API/database operations, health/connectivity, approved offline workflows, and durable event queue.
4. **MedSync and Data Synchronization:** event delivery, idempotency, retries, acknowledgements, record versions/conflicts, patient identity mapping, consent, and controlled exchange.
5. **Emergency Management:** staff-entered urgency, emergency queue, assignment, status history, and response-time events; no autonomous triage.
6. **Bed and Resource Management:** wards, beds, status, admissions, discharges, transfers, shifts, and doctor availability; allocations require safe transactions and staff confirmation.
7. **Cloud Analytics:** authorized aggregate reports with metric definitions, data freshness, and partial-synchronization labels.
8. **Security and Notifications:** authentication/authorization, consent policy, audit trails, notifications, rate limiting, and node/synchronization alerts.

## 7. Key Workflows

### 7.1 Local patient registration

1. Receptionist sends a registration request to the selected hospital edge.
2. Edge verifies the user and hospital scope, validates input, and starts a transaction.
3. Edge stores the local patient and a synchronization outbox event (and applicable audit/version entries) in the same transaction.
4. Edge returns the locally owned record and its local/pending state without waiting for cloud.
5. A worker sends the event when connectivity is available.
6. Cloud validates machine identity and ownership, processes the event idempotently, and returns a durable acknowledgement.
7. Edge records the acknowledgement and displays cloud-confirmed state; clinical ownership remains with the hospital.

### 7.2 Cross-hospital medical-record request

1. Hospital B staff verifies identity using an approved matching process; name alone is insufficient.
2. Requester supplies a purpose and requested record scope.
3. Cloud checks requester role/hospital, identity assurance, consent/policy, and requested scope; it records the request.
4. The originating edge is called through authenticated APIs, never by direct database access.
5. Source edge independently checks its disclosure policy and returns only authorized fields.
6. Cloud records the disclosure audit and returns a bounded response with source/version/time provenance.
7. Unverified identity, missing/revoked consent, wrong purpose, or unavailable authorization denies disclosure and is logged.

### 7.3 Cloud disconnection and recovery

- **Connected:** local operations continue; synchronization and cloud-dependent features are available subject to policy.
- **Disconnected:** approved local workflows use local DB and local authorization. Outbox events remain durable. Cross-hospital exchange and live cloud-authorized actions are unavailable. UI indicates offline and pending state.
- **Reconnected:** workers resume pending events with bounded retry/backoff, idempotency, acknowledgements, and version checks. Conflicts are retained for authorized review; no timestamp-based silent overwrite occurs.

## 8. Event-Based Synchronization Design

Each event includes a unique `event_id`, `hospital_id`, `edge_node_id`, aggregate type/id, event type and schema version, payload hash, minimal payload, record version/base version, UTC occurrence and creation times, status, retry count, next-attempt time, and redacted error category.

- Edge transaction writes business row, audit/version history, and outbox event atomically.
- Cloud authenticates edge nodes separately from human users and verifies node-to-hospital binding and event schema/ownership.
- Cloud inbox/event receipt is unique on event ID. Replaying an identical event returns its prior acknowledgement without repeating side effects. Reusing an ID with a different payload is rejected and audited.
- Retryable failures use bounded exponential backoff with jitter. Permanent malformed/policy failures remain visible for investigation instead of retrying indefinitely.
- Acknowledgements distinguish accepted, duplicate, rejected, and conflict.
- Aggregate versions and base versions detect stale or competing updates. Competing changes are preserved for authorized resolution; clinical data is never silently overwritten by “newest timestamp.”
- Event synchronization does not copy database tables or authorize record exchange.

## 9. Security and Architecture Risk Findings

- **Hospital isolation:** every API/query/export/background worker must enforce hospital scope; a UUID is not an authorization credential.
- **Cloud over-collection:** event payloads and cloud projections must be allowlisted/minimized so the cloud does not become a shared clinical-record store.
- **Wrong-patient disclosure:** identity matching requires verified attributes and human review for uncertain matches; uncertain identities must not auto-merge.
- **Consent and purpose:** re-check at disclosure; default deny when consent/policy cannot be verified; record requester, hospital, scope, purpose, decision, and time.
- **Edge authentication:** machine credentials are distinct from user JWTs, bound to a node/hospital, rotated, revocable, and protected in transit.
- **Offline credential revocation:** define the maximum stale authorization window and which local workflows are approved while disconnected.
- **Clinical conflict:** preserve both versions, require authorized review, and audit resolution.
- **Uploads/logs/notifications:** keep files private and access checked; redact sensitive data from logs, errors, metrics, and notification text.
- **Database isolation:** use separate networks, distinct bootstrap/admin credentials and per-database non-superuser app credentials; verify connectivity boundaries at runtime.
- **Production readiness:** jurisdiction, retention, consent law/policy, break-glass rules, audit immutability, backup RPO/RTO, encryption, and hosting/operator responsibilities need qualified review. The prototype uses synthetic data only and is not a compliance certification.

## 10. Monorepo Structure

```text
edgecare-360/
├── apps/
│   ├── web/src/{components,layouts,pages,modules,hooks,services,contexts,routes,utils,types}/
│   ├── cloud-api/{src/{modules,middleware,config,database,services,routes},migrations}/
│   └── edge-server/{src/{modules,middleware,database,sync,services,routes},migrations}/
├── packages/
│   ├── api-core/src/
│   ├── api-contracts/
│   ├── shared-types/src/
│   ├── shared-utils/
│   └── validation/src/
├── infrastructure/{docker,database,scripts}/
├── docs/{adr}/
├── docker-compose.yml
├── .env.example
├── package.json
└── README.md
```

Shared API bootstrapping is not shared business-data storage. Cloud and edge remain separate deployments with separate database configs. Empty extension-point packages do not imply unimplemented business features.

## 11. Phase Roadmap

| Phase | Objective | Main acceptance gate |
|---|---|---|
| 0 — Architecture and requirements | Document architecture, roles/modules, data ownership, security risks, API/database/sync designs, structure, and roadmap | Documentation reviewed and user-approved before code |
| 1 — Foundation and environment | Monorepo, React shell, cloud/edge APIs, PostgreSQL, Compose, env config, health checks and real infrastructure status | All containers healthy, APIs reachable, DBs isolated/independent, edge-stop independence demonstrated |
| 2 — Identity and administration | Secure auth, RBAC, hospitals, departments, staff and edge registry | Role matrix, token lifecycle, tenant isolation, audit and admin tests |
| 3 — Patient and EHR | Edge-owned patient and clinical workflows | Authorization, history/version, audit, file access and isolation tests |
| 4 — Appointments | Local scheduling and conflict prevention | Concurrent booking and role/status tests |
| 5 — Edge and offline operation | Prove three independent nodes, local workflows, durable outbox and offline UI | Local changes persist with cloud down; correct ownership and queue persistence |
| 6 — MedSync and exchange | Idempotent sync, identity, consent, exchange, retries and conflict review | Duplicate, retry, conflict, consent, denial, and authorized disclosure tests |
| 7 — Emergency/resources | Emergency queue, beds, admissions, transfers, shifts | Concurrent allocation and offline tests |
| 8 — Analytics/security/notifications | Authorized cloud aggregates, freshness, audit, alerts | Fixture-correct metrics and access/audit tests |
| 9 — Integration/deployment | End-to-end, security, performance, recovery and final report | Builds/tests, outage recovery, restore/rollback, measured performance, no critical failures |

Phases normally advance through review gates. Phase 2 implementation was subsequently requested and delivered while the Phase 1 host-port acceptance gate remained outstanding; see [PHASE_2_REPORT.md](PHASE_2_REPORT.md) for its own remaining acceptance work.

## 12. Phase 0 Deliverables

- [HLD.md](HLD.md): architecture layers, topology, responsibilities, ownership and major workflows.
- [LLD.md](LLD.md): six roles, eight modules, authorization, transaction boundaries and integration responsibilities.
- [DATABASE.md](DATABASE.md): conceptual cloud/local schemas, relationships, constraints and ownership rules.
- [API.md](API.md): proposed REST API contracts, authorization expectations, error model and sync envelope.
- [SYNC_DESIGN.md](SYNC_DESIGN.md): outbox/inbox, retries, idempotency, acknowledgements, versioning, conflicts, consent and test cases.
- [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md): phase activities, dependencies, gates and verification.
- [REQUIREMENTS_TRACEABILITY.md](REQUIREMENTS_TRACEABILITY.md): project requirement-to-phase acceptance mapping.
- [SECURITY_AND_RISKS.md](SECURITY_AND_RISKS.md): threat boundaries, risk register, mitigations and unresolved decisions.
- [DEVELOPMENT_LOG.md](DEVELOPMENT_LOG.md): phase progress, validation results and approval status.

## 13. Follow-Up Status at Report Time

Phase 0 documentation is complete. Phase 1 foundation code has been created under user authorization: React status dashboard, cloud and edge APIs, shared types/validation, PostgreSQL Compose services, private database networks, per-database bootstrap/app credentials, migration tooling, Dockerfiles, setup documentation, and API tests.

Local validation passed: root lint, production build, TypeScript checks, API health/CORS tests (3 passing), dependency audit (0 vulnerabilities), Compose model validation, browser rendering at desktop/mobile, and local API liveness/configuration checks.

Docker images built and containers were reported healthy by Compose. However, the automated host-side acceptance script stopped at its first `Invoke-RestMethod`: the APIs were healthy internally, but Windows refused the published API host-port connection. `docker compose port` returned `invalid IP:0`, and `docker inspect` showed empty host bindings despite the rendered Compose file containing published ports. The web container did respond on port 3000. Therefore live DB identity checks, cross-edge DNS isolation, and stop-one-edge independence were not completed. The EdgeCare Compose stack was then stopped with `docker compose down`; its four named DB volumes were preserved. Unrelated containers were not touched.

**At the time of this original report, Phase 1 runtime acceptance was incomplete.** The 2026-12-24 follow-up below records the subsequently passing Compose checks. Phase 2 is documented in [PHASE_2_REPORT.md](PHASE_2_REPORT.md), with combined results in [PENDINGS_REPORT.md](PENDINGS_REPORT.md).

**Phase 1 follow-up (2026-12-24):** The full `infrastructure/scripts/verify-compose.ps1` suite now passes using the same-origin Nginx API paths. All APIs report healthy, all four application DB identities are distinct, Hospital A cannot resolve Hospital B's database, and Hospitals B/C remain healthy while A is stopped. Direct API host bindings remain unavailable in this Docker Desktop session, so browser/API clients should use the proxy paths in the README. See [PENDINGS_REPORT.md](PENDINGS_REPORT.md) for combined Phase 1/2 results.
