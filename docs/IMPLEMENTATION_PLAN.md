# EdgeCare 360 Implementation Plan

**Project:** Design and Development of an Integrated Intelligent Multi-Hospital Management System Using Edge and Cloud Computing  
**Purpose:** Approved phase-by-phase delivery roadmap.  
**Current stage:** Phase 0 documentation only. Phase 1 must not begin until the user reviews and approves Phase 0.

## 1. Scope and Guiding Decisions

This plan delivers a software-only prototype simulating three hospitals through Docker containers. It uses React + TypeScript + Tailwind, Node.js + Express + TypeScript, PostgreSQL, and Docker Compose. Python + FastAPI is optional for analytics only if a concrete need is established. No IoT hardware, sensors, Arduino, ESP32, Raspberry Pi, autonomous diagnosis, or autonomous triage is in scope. Use synthetic patient data exclusively.

Architecture baseline:

- One web frontend, one cloud API/database, and three independently configured edge API/database pairs (four independent databases total).
- Each hospital edge owns its clinical and operational records from the first module that creates them.
- Cloud coordinates registry, authenticated synchronization, consent-controlled exchange, node monitoring and authorized aggregate analytics; it is not an unrestricted shared EHR.
- Synchronization is event-based using transactional outbox/inbox, idempotency, retry, acknowledgement, versioning and human conflict review.
- Backend authorization and hospital isolation are mandatory; frontend hiding is not security.
- Every phase includes documentation, test, security and user approval gates. Do not proceed to a later phase without approval.

## 2. Phase Roadmap

### Phase 0 — Project understanding and architecture documentation

**Objective:** Establish requirements, boundaries and implementation contracts before code.

**Activities:**
1. Trace the supplied project requirements, six roles, eight modules, workflows and non-functional requirements into an acceptance matrix.
2. Document HLD, LLD, database ownership/schema, API contracts, sync/event/conflict behavior, roles/permissions, data flows, project structure, security risks, integration dependencies and decisions requiring review.
3. Define cloud/edge responsibilities and the three-node Compose topology.
4. Specify patient registration, cross-hospital record exchange, cloud outage and recovery workflows.
5. Propose phase dependencies, verification steps and completion criteria.
6. Record synthetic-data-only scope and limitations; identify privacy/regulatory items needing qualified review.

**Deliverables:** `docs/HLD.md`, `docs/LLD.md`, `docs/DATABASE.md`, `docs/API.md`, `docs/SYNC_DESIGN.md`, `docs/IMPLEMENTATION_PLAN.md`, `docs/DEVELOPMENT_LOG.md`, `docs/REQUIREMENTS_TRACEABILITY.md`, and `docs/SECURITY_AND_RISKS.md`.

**Acceptance gate:** All layers, nodes, data ownership, roles, modules, workflows, synchronization, risks, project structure and test gates are documented consistently. No application code is written. User reviews and approves the documents.

### Phase 1 — Project foundation and environment

**Objective:** Establish buildable local development topology without business-module fakes.

**Activities:**
1. Create monorepo and root scripts/configuration.
2. Initialize React + TypeScript + Vite frontend and Tailwind CSS.
3. Create modular Express + TypeScript cloud API and reusable edge API applications.
4. Create shared types, API contracts and validation packages.
5. Choose and document one PostgreSQL migration tool; establish separate cloud/edge migrations.
6. Create Compose services for frontend, cloud API/database, Hospital A/B/C edge APIs/databases; configure distinct DBs, credentials and service names.
7. Add Dockerfiles, `.env.example`, `.gitignore`, startup dependencies, health checks, persistent volumes and named networks.
8. Add `/health` and `/api/v1/health`, CORS allowlist, request IDs, redacted request logging, centralized errors and graceful shutdown.
9. Build a basic responsive app shell and infrastructure-status page showing real health/connectivity signals only.
10. Document exact setup/start/stop/troubleshooting commands.

**Acceptance gate:** Production builds/typechecks pass; all containers report healthy; all four databases are independent; API health routes work; stopping one edge leaves others available; no secrets are committed; frontend can query configured status endpoints.

### Phase 2 — Authentication and hospital administration

**Current status (2026-12-24):** Phase 2 is implemented and live PostgreSQL acceptance passed: migrations applied to cloud and all three edges; auth, token lifecycle, hospital/edge CRUD, department/staff CRUD, and six-role route behavior passed live integration/unit tests. Same-origin browser auth and full Compose isolation checks pass. Docker Desktop direct API host-port bindings remain unavailable; see [Phase 2 Report](PHASE_2_REPORT.md) and [Pending Report](PENDINGS_REPORT.md).

**Objective:** Establish trusted identity, authorization and hospital administration.

**Activities:**
1. Implement password hashing (Argon2id or bcrypt), login/logout, short-lived access, refresh rotation/revocation and current-user endpoint.
2. Decide secure browser token transport, cookies/CSRF, offline local authentication and revocation staleness policy before coding those paths.
3. Implement auth middleware, RBAC and hospital-scope/object authorization middleware.
4. Implement six roles and policy matrix; prevent self-role escalation and client-supplied hospital scope.
5. Implement hospital registry, hospital details/status, departments, staff accounts, doctor/nurse profiles and role/department assignments.
6. Implement edge-node registry/provisioning metadata and status; keep machine authentication separate from human auth.
7. Add administrative/auth audit events and synthetic seed data.
8. Build login, super-admin/hospital-admin dashboards, hospital directory/details, department/staff/role and edge registry views.

**Acceptance gate:** Positive and negative authorization tests for all roles; invalid/expired/revoked credential tests; cross-hospital access denied; hospital/department/staff workflows audited and validated; frontend protected routes are convenience only, backend enforcement proven.

### Phase 3 — Patient management and EHR

**Objective:** Deliver local patient and clinical record workflows without cross-hospital exchange.

**Activities:**
1. Implement edge-local patient registration, unique hospital patient identifiers, demographics/contact, permitted updates, search and profile.
2. Implement encounters, clinical notes/diagnoses, prescriptions and items, lab report metadata/private file storage, discharge summaries and chronology.
3. Implement version/change history and audit of clinical reads/writes; use transactions for related changes.
4. Apply role restrictions: reception may manage permitted demographics, not clinical authorship; clinical actions require appropriate role and care context.
5. Add private upload validation, storage abstraction, authorization-checked downloads, size limits and no public storage path exposure.
6. Prepare field mappings to FHIR Patient, Encounter, Observation and DiagnosticReport where appropriate without claiming full conformance.
7. Build patient directory, registration/profile/history, consultation, prescription, lab report and discharge views.

**Acceptance gate:** Patient CRUD/search/duplicate constraints; clinical record chronology and version history; unauthorized clinical actions denied; hospital isolation and audit tested; upload/download authorization and rejection tested; no cross-hospital exchange yet.

### Phase 4 — Appointments and hospital operations

**Objective:** Support daily scheduling on the owning hospital edge.

**Activities:**
1. Implement doctor availability, departments and appointment duration/configuration.
2. Implement appointment create/list/update/cancel, lifecycle statuses and history.
3. Prevent conflicting appointments using database transaction/constraint/locking suitable for concurrent requests.
4. Add daily/weekly schedules, doctor view, reception workflow and patient appointment view.
5. Add local audit/outbox integration contract for future sync.

**Acceptance gate:** Scheduling rules, time validation, status transitions, cancellation, patient scope, role permissions, cross-hospital isolation, and simultaneous conflicting booking prevention pass tests.

### Phase 5 — Edge computing and offline local workflows

**Objective:** Prove three independent software edge environments and local operation without cloud.

**Activities:**
1. Configure each edge instance with immutable hospital ID, unique edge-node ID, unique DB credentials and internal network boundary.
2. Ensure edge API connects only to its own DB; prohibit direct edge-to-edge database access.
3. Implement local edge identity/authorization behavior for approved workflows and document stale credential/revocation policy.
4. Implement persistent transactional outbox creation alongside patient/appointment local operations.
5. Add connectivity status, last sync, pending state, and clear `LOCAL_ONLY`/`PENDING_SYNC` UI indicators.
6. Restrict cross-hospital search/exchange and central authorization-dependent operations while cloud is down.
7. Add worker skeleton/state tracking; Phase 6 completes delivery/retry/idempotency and conflicts.

**Acceptance gate:** All three nodes run independently; local registration and appointment workflows continue with cloud API stopped; records exist in the correct local DB only; pending outbox survives edge restart; cloud-dependent actions fail closed; loss of one edge does not interrupt the others.

### Phase 6 — MedSync and cross-hospital exchange

**Objective:** Deliver reliable event synchronization and controlled record exchange.

**Activities:**
1. Implement edge-only machine authentication and cloud event ingestion.
2. Implement cloud inbox/dedupe keyed by event ID, payload integrity/schema checks, transactional projection/receipt and acknowledgements.
3. Implement retry with bounded exponential backoff/jitter, attempts, durable leases/restart recovery, rejection handling and operator retry.
4. Implement version/base-version checks, conflict preservation, authorized resolution and audit; never timestamp-wins.
5. Implement global identity mapping using minimized verified matching; add uncertain-match review and no automatic uncertain merge.
6. Implement consent creation/revocation/scope/purpose/status and patient/delegate policy.
7. Implement external search/request and source-edge disclosure checks; return only approved fields with provenance; record requester, purpose and audit.
8. Build synchronization dashboard, pending/failed events, conflict review, consent, external search and shared-record viewer.

**Acceptance gate:** Duplicate event/replayed delivery produces one cloud effect; lost acknowledgement is recoverable; cloud outage/reconnect and edge restart preserve events; wrong node/tenant/schema rejected; stale updates conflict without overwriting; ambiguous identity, absent/revoked consent and unauthorized purpose deny exchange; authorized responses are minimized and audited.

### Phase 7 — Emergency and resource management

**Objective:** Provide local emergency queue and bed/resource workflows.

**Activities:**
1. Implement emergency case registration, temporary unidentified patient workflow, staff-assigned urgency, queue, doctor/department assignment and status history.
2. Implement wards, bed inventory/status, admissions, discharges, transfers, staff shifts and doctor availability.
3. Use transactions/locking and database constraints to prevent double bed allocation and invalid lifecycle transitions.
4. Add rules-based resource recommendations only if useful; require staff confirmation and do not provide diagnosis/automated triage.
5. Ensure local operations work at edge and create sync events.
6. Build emergency, ward/bed, admission/discharge/transfer and shift screens.

**Acceptance gate:** Emergency transitions and assignment audited; concurrent bed allocation cannot double-book; admission/discharge/transfer history correct; permissions and local offline operations work; sync state displayed.

### Phase 8 — Analytics, security and notifications

**Objective:** Deliver central reporting and complete security/audit/notification coverage.

**Activities:**
1. Define each metric formula, source, denominator, date window, aggregation and freshness semantics.
2. Build cloud analytics for patients, appointments, admissions, occupancy, emergency workload, departments, hospital comparisons, edge availability and sync results/delay.
3. Display `asOf`, partial synchronization and data freshness; support authorized date filters and exports.
4. Add appointment, emergency, node-disconnection, sync-failure and conflict notifications with minimal sensitive content.
5. Review auth, tenant isolation, edge credentials, consent checks, audit access, upload security, rate limits, secrets and dependencies.
6. Keep Python analytics optional; introduce only for a measured requirement.

**Acceptance gate:** Metric calculations match controlled fixtures; partially synchronized status is truthful; unauthorized hospital/record data does not leak; audit coverage for sensitive reads, writes, admin, exchange and conflict decisions; notifications are delivered/deduplicated and export scopes are enforced.

### Phase 9 — Integration, testing and deployment readiness

**Objective:** Verify complete workflows, outage recovery, deployment and measured performance.

**Activities:**
1. Run integrated role, hospital, patient/EHR, appointment, emergency/resource, MedSync, consent/exchange and analytics workflows.
2. Run offline demonstration: stop cloud, perform approved local actions, verify pending outbox, restart cloud, confirm acknowledgement and no duplicates.
3. Test cross-hospital exchange with identity and consent; test denial cases and conflict review.
4. Run unit/integration/E2E suites, lint, type checks, frontend/backend production builds, migration clean install/upgrade, security regression and dependency checks.
5. Verify Compose startup, database/network isolation, edge independence, health checks, secrets and persistent data.
6. Rehearse backup restore and release rollback; document RPO/RTO and limitations.
7. Conduct controlled edge-versus-cloud performance comparison with identical synthetic dataset, repeated requests and stated network conditions; report mean/average, P95, success rate, throughput, sync delay and reconnect recovery. Do not invent results or claim edge is always faster.
8. Update README, HLD, LLD, DATABASE, API, SYNC_DESIGN, development log, runbook, final report and known issues.

**Acceptance gate:** No critical tests failing and no unresolved high-severity security finding; end-to-end workflows demonstrated; offline/reconnect and restore/rollback evidence recorded; performance results reproducible; remaining limitations disclosed. User review required before declaring the project complete.

## 3. Phase Dependencies

```mermaid
flowchart LR
  P0[Phase 0: Architecture] --> P1[Phase 1: Foundation]
  P1 --> P2[Phase 2: Identity and administration]
  P2 --> P3[Phase 3: Patient and EHR]
  P2 --> P4[Phase 4: Appointments]
  P3 --> P5[Phase 5: Edge and offline proof]
  P4 --> P5
  P5 --> P6[Phase 6: Sync and exchange]
  P5 --> P7[Phase 7: Emergency and resources]
  P6 --> P8[Phase 8: Analytics and security]
  P7 --> P8
  P6 --> P9[Phase 9: Integration and deployment]
  P7 --> P9
  P8 --> P9
```

Phase 3 and Phase 4 can proceed sequentially; parallel work is only reasonable after shared authorization, ownership and API contracts stabilize. Phase 7 may overlap Phase 6 only after event contracts are stable. Each phase ends with review and approval before progressing.

## 4. Planned Monorepo Structure

```text
edgecare-360/
├── apps/
│   ├── web/
│   │   └── src/{components,layouts,pages,modules,hooks,services,contexts,routes,utils,types}/
│   ├── cloud-api/
│   │   └── src/{modules,middleware,config,database,services,routes}/
│   └── edge-server/
│       └── src/{modules,middleware,database,sync,services,routes}/
├── packages/
│   ├── shared-types/
│   ├── validation/
│   ├── api-contracts/
│   └── shared-utils/
├── infrastructure/
│   ├── docker/
│   ├── compose/
│   ├── database/
│   └── scripts/
├── docs/
│   ├── HLD.md
│   ├── LLD.md
│   ├── DATABASE.md
│   ├── API.md
│   ├── SYNC_DESIGN.md
│   ├── IMPLEMENTATION_PLAN.md
│   ├── DEVELOPMENT_LOG.md
│   └── adr/
├── docker-compose.yml
├── .env.example
├── .gitignore
├── package.json
└── README.md
```

Tests and migrations should live near owning applications or under a clearly named infrastructure/testing package. This structure is a baseline; Phase 1 may refine it without mixing cloud, edge and web business logic.

## 5. Cross-Phase Quality Gates

- Requirements have traceable acceptance criteria and every phase updates the traceability matrix.
- Backend authorization covers every route and background job; test denied access as deliberately as successful access.
- Hospital ownership is derived from trusted context and enforced in data access, not only UI.
- Every DB change has a versioned migration; test clean provisioning and supported upgrades.
- Mutations with events/audit use transactions; idempotency covers retries and duplicate delivery.
- Use UTC; validate inputs; bound queries/uploads; redact secrets and sensitive content from logs.
- Do not use real patient data in tests, screenshots, seeds or demos.
- Update docs and development log; document test commands/results and unresolved risks.
- No automatic advancement to the next phase; obtain explicit user approval.

## 6. Phase 0 Audit Findings and Required Decisions

The initial prompt places the three edge deployments in Phase 1 and calls edge implementation a Phase 5 activity, while patient and appointment features appear earlier. This plan resolves the apparent conflict: local ownership and hospital-scoped logic are designed into Phases 3-4; Phase 1 scaffolds the deployment topology; Phase 5 proves independent node/database operation and offline workflows. This avoids starting with a cloud-owned shared patient database and later attempting to split it.

Before production-oriented work, a qualified stakeholder must determine applicable health privacy/regulatory requirements and hosting jurisdiction. Before their corresponding phases, decide identity matching assurance, consent and emergency access, offline credential staleness, refresh-cookie/CSRF design, machine credential rotation, event payload allowlists, file storage/retention, audit protection, backup RPO/RTO and operational ownership. These items are not silently assumed to be legally or clinically approved.
