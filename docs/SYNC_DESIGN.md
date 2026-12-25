# EdgeCare 360 Edge-Cloud Synchronization Design

**Status:** Implemented in Phase 5 (Edge Outbox & Worker) and Phase 6 (MedSync, Idempotent Inbox, Conflict Management, Global Patient Index & Consent-Controlled Record Exchange).  
**Pattern:** Transactional Outbox at each hospital edge; idempotent cloud inbox/receipt with exponential backoff, payload hash integrity, version conflict preservation, and dual-verified consent exchange.  
**Related:** [HLD](HLD.md), [LLD](LLD.md), [Database](DATABASE.md), [API](API.md), [Phase 5 Report](phase%205%20report.md), [Phase 6 Report](phase%206%20report.md).

> [!NOTE]
> **Implemented Components (Phases 5 & 6):**
> - Edge migrations: `1700000000003_phase5-edge-sync-outbox.js` (`sync_outbox`, `sync_state`) and `1700000000004_phase6-medsync-edge.js` (versioning/hash/lease/ack columns, `CONFLICT` state, `patient_consents`).
> - Cloud migrations: `1700000000001_phase5-cloud-sync-ledger.js` (`edge_sync_events` inbox) and `1700000000002_phase6-medsync-cloud.js` (`sync_aggregates`, `sync_conflicts`, `global_patient_index`, `patient_identity_links`, `cloud_consents`, `record_exchange_logs`).
> - Runtime code: `packages/api-core/src/sync/{outbox.ts, worker.ts, routes.ts}` and UI `apps/web/src/phase6/MedSyncWorkspace.tsx`.
> - Machine auth: `x-edge-sync-key` using HMAC-SHA256 key derivation (`deriveSyncKey()`), verified with `timingSafeEqual`.
> - Backoff & Recovery: Bounded exponential backoff with jitter (`computeBackoffSeconds()`), `FOR UPDATE SKIP LOCKED` claiming, 30s leases recovered on restart, manual safe retry for `FAILED` events preserving immutable `event_id`.
> - Consent Exchange: Cloud checks `cloud_consents` and proxies to the owning edge's `POST /api/v1/edge/internal/exchange-fetch`, which independently re-verifies `patient_consents` before disclosing only permitted categories (`demographics`, `encounters`, `prescriptions`, `appointments`).

## 1. Goals and Non-Goals

### Goals

- Allow approved local operations while the cloud is unreachable.
- Durably record every synchronization-eligible local change with its business transaction.
- Retry safely after transient errors and process duplicate deliveries once.
- Authenticate edge nodes independently from people.
- Track event state, attempts, acknowledgement, versions, and conflicts.
- Prevent silent overwrites of clinical data.
- Limit cloud data to registry, identity mapping, exchange metadata, consent, audit, and approved projections; never replicate unrestricted hospital databases.

### Non-goals

- Synchronous database replication or table copying.
- Direct edge-to-edge database connectivity.
- Last-write-wins conflict resolution for clinical records.
- Cloud availability as a requirement for every local operation.
- Automatic merge of uncertain patient identities.

## 2. Ownership and Event Boundaries

The originating hospital edge is authoritative for its patient, appointment, encounter, prescription, emergency, bed/admission, and local audit records. A successful cloud acknowledgement means the cloud accepted and recorded the event/projection; it does not transfer clinical ownership. Cloud-to-edge commands, if added, must be separately authenticated, authorized, versioned, idempotent, and narrowly scoped.

Only necessary fields are put into events. Patient registration may publish a minimal, policy-approved identity index projection; clinical notes, prescriptions, or reports are not sent as general sync payloads. Cross-hospital record exchange is a distinct, purpose-bound request/response flow with consent and source-edge disclosure checks.

## 3. Event Envelope

| Field | Meaning |
|---|---|
| `event_id` | UUID generated once at the edge; global idempotency key |
| `hospital_id` | Configured hospital owner; checked against machine identity |
| `edge_node_id` | Registered originating node |
| `aggregate_type` | Versioned domain type, e.g. `PATIENT`, `APPOINTMENT` |
| `aggregate_id` | Owning edge's aggregate identifier |
| `event_type` | Immutable action name, e.g. `PATIENT_REGISTERED` |
| `schema_version` | Version of event payload schema |
| `payload` | Minimal validated event data; avoid unnecessary PHI |
| `record_version` | Version produced by this event |
| `base_version` | Version on which a change was based, when applicable |
| `occurred_at` | Edge event time in UTC, not trusted as sole ordering authority |
| `created_at` | Durable outbox insertion time in UTC |
| `payload_hash` | Integrity/deduplication aid over canonical payload |
| `status` | Local delivery lifecycle state |
| `retry_count` | Number of delivery attempts |
| `next_attempt_at` | Backoff schedule |
| `last_error_code` | Redacted, classified failure; no secret/PHI |

An event is immutable after creation. Corrections are new versioned events, not in-place edits to a pending event. Event schema changes are additive/versioned and validated at the receiver.

## 4. Transactional Outbox

For every sync-eligible business operation:

1. Authenticate and authorize locally; derive hospital/node from edge configuration.
2. Validate input and expected record version.
3. Begin a local PostgreSQL transaction.
4. Apply the business row mutation and version increment.
5. Insert the audit/version history as required.
6. Insert a unique outbox event with payload and version metadata.
7. Commit once; return success only after commit.

If any transaction step fails, none of the business record, audit/version entries, or outbox event commits. A periodic worker claims due rows using a safe concurrent claim strategy (e.g. `FOR UPDATE SKIP LOCKED` plus a lease) and submits to cloud. The worker must not hold a DB transaction open during network I/O; it persists lease/attempt state, sends, then records response.

## 5. Delivery State Machine

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> PROCESSING: worker claims due event
  PROCESSING --> SYNCED: cloud accepted or duplicate acknowledged
  PROCESSING --> PENDING: retryable network/server failure
  PROCESSING --> FAILED: permanent schema/auth/business rejection
  PROCESSING --> CONFLICT: stale base version or competing update
  FAILED --> PENDING: authorized corrected/safe retry
  CONFLICT --> SYNCED: reviewed resolution and new event
  CONFLICT --> FAILED: rejected/closed with audit
```

`SYNCED` is terminal for that immutable event. `FAILED` remains retained and inspectable; automatic retry is not appropriate for permanent policy/schema rejection. A correction produces a new event. `CONFLICT` retains both sides and requires review. Status transitions, attempt counters, and timestamps are durable and auditable.

## 6. Cloud Ingestion and Idempotency

1. Receive request on the machine-only sync route over protected transport.
2. Authenticate edge identity (registered node, hospital binding, active credential/certificate); reject normal user tokens.
3. Validate request size, event schema version, event type, required fields, hospital/node ownership, payload hash, aggregate ownership and version semantics.
4. Start cloud transaction and insert `sync_events` keyed by `event_id` with a unique constraint.
5. If the event ID already exists with the same payload hash, return the previously stored result as `DUPLICATE_ACK`; do not repeat side effects.
6. If the event ID exists with a different payload hash, reject and raise a security/integrity audit event.
7. Check aggregate version/base version. If valid, update only approved cloud projections/indexes, store receipt/version metadata and cloud audit in the same transaction.
8. If version mismatch or competing change exists, persist conflict metadata and both event references, do not overwrite the current projection, and return `CONFLICT`.
9. Commit and return a durable acknowledgement with event ID, outcome, cloud receipt time, accepted version, and correlation ID.

Cloud side effects must be transactionally tied to the dedupe record. Any external side effect (notification) uses its own outbox or idempotency key.

## 7. Retry, Backoff, and Recovery

- Retry connection failures, timeouts, HTTP 429, and transient server errors using bounded exponential backoff with jitter and a configurable maximum delay.
- Honor `Retry-After` where appropriate. Set request timeout and batch size limits.
- Do not retry permanent validation, inactive credential, ownership mismatch, policy rejection, or malformed payload endlessly; mark `FAILED`, record a redacted category, and alert an authorized operator.
- Persist each attempt and next-attempt time before/after delivery as appropriate. Do not rely on in-memory queues for durability.
- On process restart, expired worker leases return to retryable state; event ID remains unchanged.
- A manual retry reuses the same immutable event ID only when the payload is identical and the original failure is safely retryable. Corrected business data gets a new event ID/version.
- Bound concurrent publishing and protect cloud/edge from retry storms.

## 8. Acknowledgements

Acknowledgement outcomes are `ACCEPTED`, `DUPLICATE`, `REJECTED`, or `CONFLICT`. Edge validates the response's event ID, node/tenant context, and correlation. It records cloud receipt/status, attempt, acknowledged version, and time. Only `ACCEPTED` or matching `DUPLICATE` transitions an event to `SYNCED`. Lost acknowledgements are safe: edge retries the same event, cloud returns the stored result. Acknowledgements do not authorize cross-hospital clinical access.

## 9. Versioning and Conflict Handling

- Every aggregate has a monotonically increasing version at its owner edge.
- Updates include expected/base version and resulting version. Cloud tracks observed versions per source aggregate.
- A stale base version or concurrent edit is not silently overwritten, regardless of timestamp.
- Preserve immutable event payload references/hashes and competing versions; restrict access because they may contain sensitive data.
- Mark affected aggregate/event as conflicted and block automatic projection updates where required.
- An authorized reviewer compares source versions, records decision/reason, actor, timestamp, and resulting version. If resolution changes source data, issue a new event from the owner edge; never rewrite history.
- If independent hospitals create possible matches for the same person, route for identity review; do not merge on name/DOB alone.
- Clock skew is monitored; event ordering uses version/causal metadata, not client time alone.

## 10. Consent-Controlled Record Exchange

Exchange is separate from ordinary event delivery:

1. Requesting user/hospital authenticates and supplies patient match reference, purpose, requested categories, and scope.
2. Cloud verifies requester permission, hospital status, identity-match assurance, current consent/policy, purpose and requested scope.
3. Source edge receives an authenticated, expiring request and independently validates source ownership, permitted categories and policy.
4. Source edge returns only authorized fields, with source/version/time provenance.
5. Cloud rechecks decision state as needed, records request and disclosure audit, and returns a bounded response to the requester.
6. Consent revocation blocks future disclosures. Previously delivered records cannot be recalled; retention and deletion policy must address cached/displayed copies.
7. If cloud/consent service or source edge is unavailable, deny exchange; do not use stale consent unless a reviewed explicit emergency policy permits it.

Emergency/break-glass access is not assumed. It requires a separately approved policy defining eligible roles, justification, limited duration/scope, notification, and retrospective review.

## 11. Security and Privacy Controls

- Separate edge machine credentials from human JWTs; bind credentials to node and hospital; rotate and revoke; do not store raw secrets in DB/logs.
- Use TLS, preferably mutual TLS for edge-to-cloud in production; authenticate every event; apply request size/rate limits and replay protections.
- Use unique event IDs, payload integrity checks, strict schema validation and tenant ownership checks.
- Redact logs, errors, dashboards and event inspection views; restrict access to failed/conflicted payloads.
- Encrypt sensitive data in transit and at rest per deployment requirements; define key management and audit retention.
- Keep outbox data until acknowledged and retention policy permits cleanup; preserve forensic metadata for failed events without indefinite PHI retention.
- Monitor queue age, attempts, rejection/conflict rates, acknowledgement latency, node heartbeat, and partial synchronization.

## 12. Observability and UI Semantics

Expose status by hospital/node: last cloud heartbeat, last successful event acknowledgement, pending count, failed count, conflict count, oldest pending age, recent error category, local DB health. Avoid exposing patient names or full payloads in operational dashboards.

Patient/appointment UI labels should distinguish `LOCAL_ONLY`, `PENDING_SYNC`, `SYNCED`, `SYNC_FAILED`, and `CONFLICT`. Offline state does not imply data loss; synchronized state does not imply cross-hospital disclosure permission. Cloud analytics show watermark/`asOf` and completeness.

## 13. Phase Acceptance Tests

- Business mutation and outbox event commit together; forced transaction failure leaves neither.
- Stop cloud: approved local registration/appointment succeeds; event remains pending.
- Restart edge with pending events: outbox is retained and worker resumes.
- Retry same event repeatedly and simulate lost acknowledgement: cloud produces one effect and returns duplicate acknowledgement.
- Submit same event ID with altered payload: rejected and audited.
- Invalid edge credential, inactive node, wrong hospital binding, malformed schema: rejected without applying projection.
- Retryable outage uses bounded backoff; permanent rejection remains visible and is not retried indefinitely.
- Concurrent/outdated versions create conflict and preserve competing versions; no timestamp overwrite.
- Consent absent/revoked/wrong-purpose or ambiguous identity denies exchange; approved scope returns only permitted fields and emits complete audit events.
- Cloud and edge restart do not lose event/acknowledgement state.

## 14. Decisions Required Before Implementation

Confirm event payload allowlists per event type, source-edge routing/discovery, machine credential format and rotation, schema compatibility policy, retry/backoff bounds, conflict reviewer roles, identity-match assurance, consent and emergency policy, event/audit retention, encryption/key management, cloud-to-edge reachability model, and expected offline credential revocation window. These are Phase 0 design risks; do not silently infer them in production-oriented code.
