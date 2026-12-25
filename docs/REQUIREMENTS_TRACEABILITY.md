# EdgeCare 360 Requirements Traceability

**Status:** Phase 0 baseline with Phase 2 implementation and live acceptance results recorded below; direct API host-port forwarding remains an environment limitation.  
**Purpose:** Connect required outcomes to owning design documents, implementation phases, and verifiable acceptance checks.  
**Data:** Synthetic patients only.

Phase 2 implementation and test results are summarized in [PHASE_2_REPORT.md](PHASE_2_REPORT.md). Unit/middleware and live DB-backed tests cover all six roles, allowed/denied route gates, invalid/expired/revoked tokens, hospital/department/staff/edge CRUD, and tenant constraints. The combined environment limitation is tracked in [PENDINGS_REPORT.md](PENDINGS_REPORT.md).

## 1. Architecture and Platform

| ID | Requirement | Design location | Planned phase | Acceptance evidence |
|---|---|---|---|---|
| ARC-01 | Web-based multi-hospital management platform | HLD, LLD | 1 onward | Web app can operate against configured cloud and hospital APIs |
| ARC-02 | Software-only; no sensors or physical IoT hardware | HLD, Implementation Plan | All | Compose services demonstrate all edge behavior without physical device dependencies |
| ARC-03 | Three independent hospital edge API deployments | HLD, Implementation Plan | 1 scaffold; 5 prove | A/B/C services run independently; stopping one does not stop the others |
| ARC-04 | Three separate hospital PostgreSQL DBs plus separate cloud DB | DATABASE, HLD | 1 scaffold; 5 prove | Verify distinct DBs/credentials and network access; no edge-to-edge DB access |
| ARC-05 | Central cloud registry, synchronization, exchange coordination and analytics | HLD, LLD | 1 foundation; 2, 6, 8 | Cloud endpoints and authorized flows operate without becoming an unrestricted EHR |
| ARC-06 | Modular monolith cloud/edge, React + TS + Tailwind, Express + TS, PostgreSQL, Docker Compose | HLD, Implementation Plan | 1 | Reproducible Compose startup and builds; optional analytics stack has a justified ADR |
| ARC-07 | Versioned REST APIs and shared contracts | API, LLD | 1 onward | Contract validation and compatibility tests across cloud/edge |

## 2. Roles and Modules

| ID | Requirement | Design location | Planned phase | Acceptance evidence |
|---|---|---|---|---|
| IAM-01 | Six roles: Super Admin, Hospital Admin, Doctor, Nurse, Receptionist, Patient | LLD | 2 | Positive and negative permission matrix tests for each role |
| IAM-02 | Backend-enforced RBAC, object policy and hospital isolation | LLD, API, SECURITY_AND_RISKS | 2 onward | Unauthorized route/object/cross-hospital reads and writes fail in API tests |
| MOD-01 | Hospital administration, staff, departments and edge registry | LLD, API | 2 | Authorized create/update/status operations and audit verified |
| MOD-02 | Patient management and EHR | LLD, DATABASE, API | 3 | Registration, clinical history, prescriptions, reports and authorization verified |
| MOD-03 | Edge processing and offline workflows | HLD, LLD, SYNC_DESIGN | 5 | Local approved operations succeed with cloud unavailable |
| MOD-04 | MedSync, identity, consent, exchange and conflicts | SYNC_DESIGN, API | 6 | Idempotency, retries, conflict and consent tests pass |
| MOD-05 | Emergency management | LLD, API | 7 | Staff-assigned urgency, queue, assignment and status history work locally |
| MOD-06 | Beds, wards, admissions, transfers and shifts | LLD, DATABASE, API | 7 | Concurrent allocation cannot double-book; lifecycle is audited |
| MOD-07 | Cloud analytics | LLD, API | 8 | Metrics match controlled fixtures and disclose freshness |
| MOD-08 | Security, audit and notifications | LLD, API, SECURITY_AND_RISKS | 2, 6, 8 | Sensitive actions, exchange, conflicts and alerts are covered by tests |

## 3. Data Ownership and Privacy

| ID | Requirement | Design location | Planned phase | Acceptance evidence |
|---|---|---|---|---|
| DATA-01 | Hospital edge is source of truth for local clinical and operational records | HLD, DATABASE | 3 onward | Record exists only in owning edge DB; cloud contains only approved projection/reference |
| DATA-02 | No single shared DB grants hospitals unrestricted access to each other's records | HLD, DATABASE | 1, 5 | Database credentials/network tests prove isolation |
| DATA-03 | UUIDs, FKs, UTC timestamps, audit/version history, transactions and appropriate soft deletion | DATABASE, LLD | 1 onward | Migration/schema tests inspect constraints; operation tests verify transactional behavior |
| DATA-04 | Passwords never stored in plaintext; secrets never committed | HLD, LLD, SECURITY_AND_RISKS | 1, 2 | Secret scan/config review; password hash verification; no plaintext credential fixtures |
| DATA-05 | Synthetic data only; no production/compliance or clinical validation claim | HLD, Development Log | All | Seeds/demo and reports contain synthetic data and explicit limitations |
| DATA-06 | Private file storage and authorized downloads | DATABASE, API, Implementation Plan | 3 | Unauthorized download denied; invalid/oversized files rejected; no public storage URL |
| DATA-07 | Audit clinical changes and sensitive access | DATABASE, LLD, SECURITY_AND_RISKS | 2 onward | Audit event assertions for denied/allowed reads and writes per policy |

## 4. Local Operation, Sync and Exchange

| ID | Requirement | Design location | Planned phase | Acceptance evidence |
|---|---|---|---|---|
| SYNC-01 | Local patient/appointment operations continue when cloud is down | HLD, SYNC_DESIGN | 5 | Stop cloud; local write succeeds and data is in local DB |
| SYNC-02 | Outbox event is committed atomically with business mutation | DATABASE, SYNC_DESIGN | 5 | Force rollback and verify neither business write nor event exists |
| SYNC-03 | Durable retry, acknowledgement and restart recovery | SYNC_DESIGN, API | 6 | Restart with pending events; retry delivers and records durable acknowledgement |
| SYNC-04 | Duplicate event prevention and separate edge authentication | SYNC_DESIGN, API | 6 | Replayed event has one cloud effect; invalid edge identity is rejected |
| SYNC-05 | Version tracking and conflict detection; no silent clinical overwrite | SYNC_DESIGN, DATABASE | 6 | Stale/concurrent update preserves competing versions and enters review |
| SYNC-06 | Cross-hospital patient lookup is identity-verified, not name-only auto-merge | HLD, SYNC_DESIGN | 6 | Ambiguous match requires review; no automatic merge |
| EX-01 | Cross-hospital record access requires authorization, purpose and consent/policy | HLD, API, SYNC_DESIGN | 6 | Missing/revoked/wrong-scope consent denies disclosure and logs decision |
| EX-02 | Return only permitted data and audit requester, source, purpose and time | HLD, API, SYNC_DESIGN | 6 | Response schema allowlist and audit assertions pass |
| OFF-01 | Offline operations show local/pending/cloud-confirmed state distinctly | HLD, LLD, SYNC_DESIGN | 5 | UI states correlate with API/outbox status and reconnect acknowledgement |
| OFF-02 | Cloud-dependent actions fail closed while authorization cannot be verified | HLD, LLD | 5, 6 | Offline external exchange and central authorization calls are denied |

## 5. Emergency, Analytics, Operations and QA

| ID | Requirement | Design location | Planned phase | Acceptance evidence |
|---|---|---|---|---|
| EM-01 | Emergency urgency entered/confirmed by authorized staff; no autonomous triage | LLD, API, Implementation Plan | 7 | API rejects unauthorized changes; no autonomous clinical decision endpoint |
| BED-01 | Bed allocation/admission/transfer are transactional and concurrency-safe | DATABASE, LLD | 7 | Parallel allocation test results in one valid occupant only |
| AN-01 | Central reports use authorized synchronized/aggregate data and indicate lag | LLD, API | 8 | Fixture calculation and stale/partial-data tests pass |
| OPS-01 | Health, edge availability, sync status, failure and conflict monitoring | HLD, API | 1, 5, 6, 8 | Service/DB/cloud status and queue counters reflect induced failures |
| OPS-02 | Build, lint, typecheck, unit, integration, E2E and deployment verification | Implementation Plan | 1-9 | CI report records commands, versions, pass/fail and known limitations |
| OPS-03 | Edge-vs-cloud performance comparison uses controlled repeated measurements | Implementation Plan | 9 | Reproducible report describes dataset, environment, request count, network and measured metrics |
| DOC-01 | Update architecture, API, database, sync and development documentation by phase | Development Log, Implementation Plan | 0-9 | Phase log links artifacts, tests and approvals |

## 6. Items Requiring Decision Before Implementation

These are not omitted requirements; they are unresolved design inputs that must be decided before the associated feature is implemented:

| Decision | Needed by | Recommended default | Risk if left undefined |
|---|---|---|---|
| Health-data jurisdiction, regulatory obligations and review owner | Before production-oriented deployment | Synthetic demo only; obtain qualified review before any real data | Invalid compliance claims, inadequate controls or unlawful processing |
| Identity-matching fields, evidence and assurance | Phase 6 | Minimize identifiers; no name-only auto-match; ambiguous cases go to human review | Wrong-patient disclosure or identity merge |
| Consent grant/revocation, delegate and permitted purpose rules | Phase 6 | Deny by default; recheck at disclosure; define emergency exception separately | Unauthorized disclosure or stale consent use |
| Offline user provisioning and revocation staleness | Phase 2/5 | Edge-local scoped authorization, short sessions and explicit maximum stale window | Former staff may retain access while disconnected |
| Browser token/cookie, refresh rotation and CSRF strategy | Phase 2 | Short-lived access token, protected rotating refresh mechanism, no long-lived localStorage token | Session theft or CSRF exposure |
| Edge machine credential format, rotation and transport | Phase 1/6 | Separate node identity, protected secret/certificate injection, TLS/mTLS in production | Forged sync events or replay |
| Event payload allowlists and retention | Phase 5/6 | Per-event minimal schema; no general EHR payload | Excess data replication and breach impact |
| File storage, scanning, retention and backup | Phase 3 | Private development storage behind an authorization service | Public report exposure or data loss |
| Audit immutability and retention | Phase 2 onward | Append-only DB role separation plus monitored retention policy | Unreliable investigation trail |
| Backup RPO/RTO, key management and production operator | Phase 9/production | Document before deployment; test restore/rotation | Unrecoverable data or unmanaged incidents |
| Emergency/break-glass access policy | Before emergency exchange feature | No break-glass path until roles, reason, duration, notification and review are approved | Unbounded emergency access or delayed critical workflow |

## 7. Phase 0 Completion Check

- [x] Architecture, responsibilities, three edge nodes, cloud, ownership and data flows documented.
- [x] Six roles and eight modules described.
- [x] Local registration, cross-hospital exchange, outage and reconnection workflows designed.
- [x] Outbox/inbox, retries, duplicate prevention, acknowledgements, versions and conflicts specified.
- [x] Database/API contracts, project structure, implementation roadmap, security risks and open decisions documented.
- [x] Phase 0 is documentation-only; application code has not been started.
- [ ] User review and explicit approval received; required before Phase 1.
