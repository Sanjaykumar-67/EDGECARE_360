# EdgeCare 360 Security and Architecture Risk Register

**Status:** Phase 0 preliminary risk analysis. This is not a formal penetration test, legal assessment, clinical safety case, or compliance certification.  
**Data policy:** Synthetic patient data only for this prototype.  
**Related:** [HLD](HLD.md), [LLD](LLD.md), [DATABASE](DATABASE.md), [API](API.md), [SYNC_DESIGN](SYNC_DESIGN.md), [Requirements Traceability](REQUIREMENTS_TRACEABILITY.md).

## 1. Threat Boundaries

Protected assets include patient identity and clinical information, credentials, consent decisions, edge/cloud machine identities, synchronization integrity, availability of hospital-local workflows, audit records, and private report files.

Trust boundaries include: browser-to-API; user-to-hospital scope; edge API-to-local DB; edge-to-cloud machine communication; cloud policy-to-source-edge disclosure; staff-to-patient/care relationship; file upload/download; and analytics/export access. A Docker Compose simulation is a logical separation for testing and does not provide production-grade physical/network isolation by itself.

## 2. Risk Register

| ID | Risk | Initial severity | Required mitigation / verification | Owner phase |
|---|---|---|---|---|
| SEC-01 | Broken role/object/hospital authorization exposes another hospital's data | Critical | Enforce authorization in every API/query/background job; derive tenant from trusted context; test cross-tenant read/write denial and list/export/download paths | 2 onward |
| SEC-02 | Cloud becomes a broad shared clinical database through overly rich sync payloads | Critical | Keep clinical source at edge; allowlist/minimize each event; cloud projections only; review payload schema and verify cloud DB has no unrestricted EHR copy | 0, 5-6 |
| SEC-03 | Cross-hospital record disclosed to wrong person or without valid consent/purpose | Critical | Verified identity process; policy check at request and disclosure; source edge independently validates; default deny; scope minimization; full access audit; test revocation and race conditions | 6 |
| SEC-04 | User account or refresh token compromised | High | Strong password hashing, rate limiting, short-lived access, refresh rotation/revocation, secure transport/storage, CSRF design, session invalidation and audit | 2 |
| SEC-05 | Offline edge accepts stale/revoked user credentials beyond acceptable period | High | Define maximum staleness, local session expiry, provisioning/revocation sync, restricted offline operations, audit reconciliation; test disconnected revocation behavior | 2, 5 |
| SEC-06 | Attacker or ordinary user forges edge sync events | Critical | Separate edge machine identity, TLS/mTLS, scoped binding to node/hospital, rotation/revocation, schema validation, replay/idempotency and rate limits; negative credential tests | 1, 6 |
| SEC-07 | Duplicate/replayed events create duplicate or inconsistent cloud records | High | Unique event IDs, transactional inbox/dedupe and hash consistency, idempotent side effects and durable acknowledgements | 6 |
| SEC-08 | Concurrent/stale clinical changes silently overwrite one another | Critical | Record/base versions; conflict persistence; prohibit timestamp-wins; authorized review and audited resolution; concurrency tests | 3, 6 |
| SEC-09 | Incorrect patient matching causes wrong-patient data exchange | Critical | No name-only match; verified identifiers and assurance rules; human review for uncertain matches; audit; tests for near-duplicate identities | 6 |
| SEC-10 | Malicious or unauthorized lab-report upload/download | High | Strict file size/type validation, private storage, scanning policy, opaque storage keys, authorization-checked streaming, content disposition, audit; test traversal/oversize/type denial | 3 |
| SEC-11 | Edge DB credentials allow lateral access to other hospitals | Critical | Unique least-privilege DB users/passwords, network segmentation, service-specific secrets, no shared DB superuser at runtime; inspect Compose networks and test denied connection | 1, 5 |
| SEC-12 | Sensitive content leaks through logs, errors, analytics or notifications | High | Redact tokens/PHI; generic errors; minimal notification payloads; access-controlled exports; logging/metric review and test scans | 1, 2, 8 |
| SEC-13 | Audit history is modified/deleted by normal application users | High | Append-only interface, DB role separation, restricted retention/admin path, monitored backups/tamper evidence; test ordinary role cannot alter audit | 2, 8 |
| SEC-14 | Cloud outage, edge crash, or retry storm disrupts operations/data | High | Durable outbox, bounded retry with jitter, queue limits, health monitoring, restart recovery, backup/restore and load/fault tests | 5, 6, 9 |
| SEC-15 | Bed or appointment race creates double allocation/conflicting schedule | High | Database constraints/locking and transactions; test concurrent bookings/allocations under realistic isolation | 4, 7 |
| SEC-16 | Compose or environment setup exposes secrets or gives false isolation confidence | High | `.env.example` contains placeholders only; keep secrets out of Git; separate DB credentials/networks; document Compose limitations; production requires stronger deployment controls | 1, 9 |
| SEC-17 | Unauthorized/incorrect metric or export reveals data or gives misleading hospital comparison | High | Aggregate allowlists, role scope, freshness/partial-sync labels, documented formulas, export authorization and audit; fixture and access tests | 8 |
| SEC-18 | Prototype mistaken for a production clinical/compliant system | High | Clearly label synthetic/demo scope and limitations; no compliance/clinical validation claims; obtain qualified review before real data | All |
| SEC-19 | Consent revocation races with pending/in-progress disclosure | High | Recheck authorization immediately before source disclosure/response; define in-flight behavior and audit; test revocation during request | 6 |
| SEC-20 | Edge clock skew misorders updates or corrupts response-time metrics | Medium | Use UTC, monitor drift, use versions/causal metadata rather than timestamps for conflict order; test skew tolerance | 5-9 |

Severity is preliminary and must be reassessed when deployment, data classification and threat model are approved.

## 3. Missing Inputs / Decisions

The supplied specification leaves these implementation-critical points open:

1. Applicable privacy/health-data regulation and jurisdictions, and who provides qualified review.
2. Identity verification and matching fields, confidence, patient duplicate workflow, and access to matching attributes.
3. Consent model: legal/policy basis, delegate authority, scope taxonomy, expiration, revocation semantics, and whether emergency access can ever bypass normal consent.
4. Local login/account provisioning, password/session lifecycle offline, revocation propagation, stale-credential maximum, and cloud outage behavior for staff who have not logged in locally.
5. Browser token transport, refresh-cookie attributes, CSRF protection, CORS origins, MFA requirements, account recovery and session revocation.
6. Edge machine identity method, key/certificate storage, rotation, revocation, source-edge routing, request signing, API rate limits and schema compatibility.
7. Event payload allowlist by event type, encryption/key management, retention, dead-letter/failed-event access, and policy for deleting or correcting events.
8. File storage provider, malware scanning, retention, backup, access logging and legal hold.
9. Audit immutability/tamper-evidence, retention, read access and incident response process.
10. Backup encryption, RPO/RTO, restore owner, production deployment environment, network controls, monitoring and incident responsibility.
11. Notification channels and safeguards against exposing patient information to email/SMS/push.
12. Accessibility and supported browser/device requirements; availability/performance targets and load profile.

Recommended treatment: document decisions as ADRs before their owning phase; do not infer a production policy from prototype requirements.

## 4. Security Acceptance Baseline

- Every endpoint, background job, export, upload/download, and sync handler has an explicit principal and permission policy.
- Hospital ownership is trusted server context; changing an ID in a URL/body cannot cross scope.
- Cloud cannot return clinical data solely because a patient match exists; consent/purpose and source edge checks are required.
- Human identity and edge machine identity are separate, scoped, rotated and revocable.
- Clinical edits are versioned, audited and conflict-protected; no silent last-write-wins.
- Logs, notifications, errors and dashboards do not expose unnecessary patient information or secrets.
- Local, pending, synced, failed and conflicted data status is visible but does not expand access permissions.
- Development/test/demo use synthetic data only. Production use requires separate qualified security/privacy review and operational readiness sign-off.
