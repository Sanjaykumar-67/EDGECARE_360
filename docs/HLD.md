# EdgeCare 360 High-Level Design

**Project:** Design and Development of an Integrated Intelligent Multi-Hospital Management System Using Edge and Cloud Computing  
**Status:** Phase 0 baseline approved for Phase 1 implementation; topology validation in progress  
**Scope:** Software-only prototype with three simulated hospitals, local edge services, and a central cloud service.

## 1. Purpose and Scope

EdgeCare 360 provides a shared web application for hospital operations while preserving each hospital's ownership of its operational and clinical data. Each hospital can continue approved local workflows when the cloud is unavailable. The cloud coordinates hospital registration, authenticated synchronization, consent-controlled exchange, node monitoring, and analytics over data it is permitted to hold.

This is a prototype using synthetic patient data. It does not include physical IoT equipment, automated diagnosis, autonomous triage, or claims of production clinical readiness or regulatory compliance.

## 2. Architecture Principles

- **Local ownership:** a hospital edge database is the source of truth for that hospital's clinical and operational records.
- **Isolation:** Hospital A, B, and C have separately deployed APIs and separate PostgreSQL databases. No hospital edge connects directly to another hospital database.
- **Least privilege:** every API operation is authorized on the server by role, hospital scope, patient relationship, and purpose where applicable.
- **Explicit exchange:** the cloud is a broker and policy enforcement point, not an unrestricted shared EHR. External records require verified identity, valid consent or applicable policy, purpose limitation, minimization, and audit.
- **Offline continuity:** only explicitly approved local workflows continue without cloud access. Cross-hospital exchange and cloud-authorized operations fail closed.
- **Event-based synchronization:** changes are recorded transactionally in an outbox and delivered idempotently; databases are not copied or freely shared.
- **Human accountability:** staff assign emergency urgency and confirm resource allocations. The system does not diagnose or autonomously triage.
- **Traceability:** sensitive reads, writes, administrative actions, exchanges, and conflict decisions are auditable.

## 3. Logical Architecture

```mermaid
flowchart TB
  subgraph presentation[Presentation Layer]
    web[React + TypeScript web application\nRole-aware screens and edge selection]
  end

  subgraph edgeLayer[Hospital Edge Processing Layer]
    subgraph hospitalA[Hospital A edge deployment]
      apiA[Edge API + local authorization]
      dbA[(Hospital A PostgreSQL)]
      outA[Transactional outbox + sync worker]
      apiA --> dbA
      apiA --> outA
    end
    subgraph hospitalB[Hospital B edge deployment]
      apiB[Edge API + local authorization]
      dbB[(Hospital B PostgreSQL)]
      outB[Transactional outbox + sync worker]
      apiB --> dbB
      apiB --> outB
    end
    subgraph hospitalC[Hospital C edge deployment]
      apiC[Edge API + local authorization]
      dbC[(Hospital C PostgreSQL)]
      outC[Transactional outbox + sync worker]
      apiC --> dbC
      apiC --> outC
    end
  end

  subgraph cloudLayer[Central Cloud Layer]
    cloudAPI[Cloud API and edge-authenticated ingestion]
    cloudDB[(Cloud PostgreSQL: registry, exchange metadata, consent, audit, aggregates)]
    sync[Sync ingestion, deduplication, acknowledgement and reconciliation]
    analytics[Authorized aggregate analytics]
    cloudAPI --> cloudDB
    sync --> cloudDB
    analytics --> cloudDB
  end

  web -->|HTTPS / versioned REST| apiA
  web -->|HTTPS / versioned REST| apiB
  web -->|HTTPS / versioned REST| apiC
  web -->|HTTPS / versioned REST| cloudAPI
  outA -->|authenticated events and acknowledgements| sync
  outB -->|authenticated events and acknowledgements| sync
  outC -->|authenticated events and acknowledgements| sync
```

The diagram is logical. Docker Compose will simulate the services on one development host; it does not make them physically distributed. Production deployment, network boundaries, key management, and operational ownership require separate design review.

## 4. Runtime Components and Responsibilities

### 4.1 Web application

React + TypeScript + Tailwind CSS provides role-aware workflows for super administrators, hospital staff, and patients. It communicates with configured cloud or hospital edge APIs over versioned REST. It displays the selected hospital/edge, connectivity, data freshness, and whether a change is local, pending, or cloud-acknowledged. Frontend visibility is never an authorization boundary.

### 4.2 Hospital edge deployment

Each of the three edge instances runs the same Node.js + Express + TypeScript code with a distinct hospital and edge-node configuration, separate credentials, API port, and PostgreSQL database. The edge owns local users/authorization data needed for approved workflows, hospital administration data, patient/EHR data, appointments, emergency cases, beds/admissions, audit activity, notifications, and the durable sync outbox/inbox metadata. It validates and commits local operations without depending on cloud availability where the workflow is approved for offline operation.

### 4.3 Central cloud deployment

The cloud API and its independent PostgreSQL database maintain the hospital registry, edge-node identity/status, global patient identity mapping with minimized attributes, synchronization receipt/status, consent/exchange metadata, cloud audit, notifications, and authorized aggregate metrics. Clinical source records remain at their originating edge. For an approved external-record request, the cloud mediates authorization and obtains only the permitted information through an authenticated edge exchange; it does not expose a general database or unrestricted record cache.

### 4.4 Synchronization service

An edge outbox worker sends immutable, uniquely identified events to the cloud. The cloud authenticates the edge independently from human users, deduplicates event IDs, validates schema and hospital ownership, records processing and acknowledgement atomically, and returns a result. Retries are safe. Conflicts are preserved for review rather than silently resolved by timestamp.

### 4.5 Optional analytics service

Core reporting initially belongs in the cloud API/database. Python + FastAPI is deferred unless a measurable analytics requirement justifies a separate service. No AI diagnosis or unvalidated clinical prediction is in scope.

## 5. Deployment Topology

Phase 1 local Compose target:

| Service | Example host address | Database |
|---|---:|---|
| React web | `localhost:5173` | None |
| Cloud API | `localhost:9000` | `cloud_db` |
| Hospital A edge API | `localhost:8001` | `hospital_a_db` |
| Hospital B edge API | `localhost:8002` | `hospital_b_db` |
| Hospital C edge API | `localhost:8003` | `hospital_c_db` |

The cloud DB and each of the three edge DBs are independent (four databases total). Container-to-container calls use Compose service names and internal ports, never the host-mapped ports. Credentials and database names are unique per service. Edge database network policy allows its own edge API and necessary DB administration only; it does not allow access from other edge APIs. Ports are development defaults, not production commitments.

## 6. Data Ownership and Trust Boundaries

| Data | Authoritative owner | Cloud handling |
|---|---|---|
| Hospital profile and registry state | Cloud registry; local operational projection at edge | Holds registry and syncable configuration metadata |
| Local patient demographics and patient identifier | Originating hospital edge | Minimal identity-match mapping only, as approved |
| Encounters, diagnoses, prescriptions, reports, discharge summaries | Originating hospital edge | No unrestricted copy; disclose only via approved request |
| Appointments, emergency cases, beds, admissions, shifts | Owning hospital edge | Approved event metadata and aggregated metrics |
| Consent and exchange authorization | Cloud policy record plus local evidence/reference as needed | Stores scope, purpose, status, timestamps and audit |
| Sync events/status | Edge outbox and cloud receipt/inbox | Stores event receipt/status, minimized payload as designed |
| Audit records | Edge for local actions; cloud for cloud/exchange actions | Central audit of cloud operations and exchanges |

Every record has an owning `hospital_id`; the caller cannot supply or override ownership through ordinary create/update fields. Internal UUIDs identify rows but are not authorization tokens. Cloud identity matching must not rely on a name alone and must not automatically merge uncertain matches.

## 7. Key Workflows

### 7.1 Local patient registration

1. Receptionist selects the active hospital edge and submits demographics.
2. Edge authenticates the user, checks role and hospital scope, validates fields, and starts a database transaction.
3. Edge creates the local patient record and a corresponding outbox event in the same transaction.
4. Edge returns the local patient identifier and `PENDING_SYNC`/local status without waiting for cloud.
5. Worker sends the event when cloud connectivity is available; cloud validates the edge and event, processes once, and acknowledges it.
6. Edge records acknowledgement and displays cloud-confirmed status. Failed attempts remain durable and visible.

### 7.2 Cross-hospital record exchange

1. Staff at Hospital B verifies the patient's identity using the approved matching workflow; name-only matching is insufficient.
2. User selects a purpose and requests specific external record categories.
3. Cloud authenticates Hospital B and the requesting user, checks hospital/user permission and current consent/policy, and records the request.
4. Originating Hospital A is queried through its authenticated edge API for only the approved scope; the cloud does not offer direct database access.
5. Hospital A applies its own disclosure policy and returns a minimized response; the cloud records its access trail and delivers the response to Hospital B.
6. Hospital B displays the response with source, time, scope and status. Access is audited at cloud and relevant edges.
7. If identity or authorization cannot be verified, access is denied and logged.

### 7.3 Cloud disconnection and recovery

- **Connected:** edge serves local workflows and sends pending events; cloud-dependent features are available subject to authorization.
- **Disconnected:** approved local workflows continue using local data and edge authorization. Outbox events remain durable. UI shows offline state and pending data. Cross-hospital search/exchange and actions requiring live central authorization are unavailable.
- **Reconnected:** worker resumes pending events with backoff, idempotency, acknowledgements, and version checks. Conflicts are quarantined for authorized review. UI updates only after durable acknowledgement. Restarting an edge does not lose pending events.

## 8. Security, Privacy, and Availability Baseline

- TLS/HTTPS outside local development; secrets from environment/secret-management mechanisms, never committed.
- Passwords hashed with Argon2id or bcrypt; access and refresh lifecycle designed with revocation and secure browser storage. Short-lived access credentials; avoid long-lived browser local storage tokens.
- Human authentication is distinct from edge-node authentication. Edge ingestion uses a scoped machine identity, rotation, replay/idempotency controls, and preferably mutual TLS in production.
- Backend enforces role permissions, hospital isolation, patient relationship, and purpose restrictions. Cross-hospital exchange defaults to deny.
- Validate and limit request bodies/uploads; store uploaded files privately; serve only through authorization-checked endpoints; audit clinical reads and writes.
- Use UTC timestamps, migrations, foreign keys, constraints, transactions, soft deletion where appropriate, and record-version/audit history.
- Establish retention, backup/restore, key rotation, incident handling, and audit protection before production-oriented deployment.
- Development and demonstration data must be synthetic. This architecture is not a compliance certification.

## 9. Availability and Consistency

Local approved workflows are available subject to the local edge process/database being healthy. Cross-hospital exchange and central analytics depend on cloud connectivity and synchronization freshness. Synchronization is eventually consistent. The UI must expose local-versus-cloud-confirmed state and last successful sync. Clinical conflicts are not resolved automatically. Cloud analytics must indicate partial or delayed input.

## 10. Phase 0 Decisions and Open Items

**Baseline decisions:** modular monolith per cloud and edge deployment; common Express/TypeScript business contracts; separate PostgreSQL per node; Docker Compose for prototype; edge-owned clinical and operational data; transactional outbox/inbox; synthetic-only patient data; no AI diagnosis or autonomous triage.

**Must be confirmed before corresponding implementation:** applicable privacy/regulatory jurisdiction; identity matching attributes and verification process; maximum offline credential staleness and revocation behavior; retention and deletion policy; production file storage; refresh token/cookie and CSRF strategy; exact cloud identity fields and event payload minimization; audit immutability and retention; production network/TLS and edge credential rotation; consent and emergency-access policy; backup RPO/RTO; deployment/operations owner. Phase 0 records recommendations, not legal or clinical approval.

## 11. Integration Dependencies

- Web requires stable API contracts, auth refresh behavior, edge selection, and connectivity/error states.
- Edge and cloud require shared event schemas, version semantics, clock handling, idempotency, and explicit ownership validation.
- Exchange requires identity resolution, consent, purpose, disclosure policy, edge-to-edge routing through cloud, and audit before record viewing is enabled.
- Analytics requires event projections and freshness metadata; it cannot represent missing or unsynchronized data as complete.
- Compose networking and per-service credentials must be reviewed before claiming database isolation.
- File upload, notifications, and optional analytics integrations need dedicated decisions before implementation.

## 12. Phase 0 Review Artifacts

The [requirements traceability matrix](REQUIREMENTS_TRACEABILITY.md) maps the project requirements to phases and acceptance evidence. The [security and architecture risk register](SECURITY_AND_RISKS.md) records threat boundaries, mitigations, and open decisions. These documents are part of the Phase 0 review gate; no application implementation should begin until the architecture is approved.

## 13. Monorepo Structure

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
├── infrastructure/{docker,database}/
├── docs/{adr}/
├── docker-compose.yml
├── .env.example
├── package.json
└── README.md
```

`api-core` contains shared HTTP bootstrapping, not shared business-data storage. `shared-types` and `validation` define contracts used by applications. `api-contracts` and `shared-utils` are reserved extension points; Phase 1 adds no fake functionality to them. Cloud and edge SQL migrations are separate and run independently against each owning database. API applications remain separately deployable/configured and each points only to its assigned database.
