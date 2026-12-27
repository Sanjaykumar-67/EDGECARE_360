# EdgeCare 360

A software-only, multi-hospital management platform foundation built around three independent hospital edge environments and a central cloud API. This repository contains the Phase 1 infrastructure foundation and a Phase 2 authentication and hospital-administration implementation. Phase 1 and Phase 2 checks pass through the same-origin web proxy; Docker Desktop's direct API host-port bindings remain unavailable. See [Phase 2 Report](docs/PHASE_2_REPORT.md) and [Pending Report](docs/PENDINGS_REPORT.md).

Use synthetic data only. Do not connect real patient information or treat this prototype as a production clinical system or compliance certification.

## Architecture

- `apps/web`: React + TypeScript + Vite + Tailwind CSS administration interface with login, role-aware dashboards, hospital directory/details, department and staff management, role/permission display, and edge-node registry.
- `apps/cloud-api`: cloud Express API process.
- `apps/edge-server`: reusable Express edge process configured separately for Hospitals A, B, and C.
- `packages/api-core`: shared API bootstrap, Argon2id authentication, signed short-lived access JWTs, rotating hashed refresh sessions, auth/RBAC middleware, cloud and edge administration routes, audit logging, health checks, security headers, errors, and shutdown.
- `packages/shared-types` and `packages/validation`: shared TypeScript health contracts and Zod schema.
- `node-pg-migrate`: independent cloud and hospital-edge migrations for platform identities, hospital registry, scoped users, departments, staff profiles, permissions, sessions, edge metadata, and audit records.
- PostgreSQL: one cloud DB and one independent DB per hospital.
- Docker Compose: nine application/data containers (web, four APIs, four PostgreSQL databases).

Host URLs:

| Component | URL |
|---|---|
| Web | http://localhost:5173 |
| Cloud API (same-origin proxy) | http://localhost:5173/cloud |
| Hospital A edge API (same-origin proxy) | http://localhost:5173/hospital-a |
| Hospital B edge API (same-origin proxy) | http://localhost:5173/hospital-b |
| Hospital C edge API (same-origin proxy) | http://localhost:5173/hospital-c |

Each API exposes `GET /health` for process liveness and `GET /api/v1/health` for API/database readiness. Nginx routes the browser through the published web origin and rewrites refresh-cookie paths. The API services also declare direct ports 9000 and 8001-8003; on Docker Desktop configurations where those bindings are unavailable, use the same-origin proxy URLs above.

## Prerequisites

- Node.js 22 or later and npm.
- Docker Desktop with the Linux container engine running, plus Docker Compose v2.
- Web port 5173 available. API host ports 9000 and 8001-8003 are optional when using the same-origin proxy.

## First-time setup

1. Create the local environment file:

   ```powershell
   Copy-Item .env.example .env
   ```

2. Edit `.env`. Replace every `REPLACE_WITH_...` database password with unique random local-only passwords. Each database has a bootstrap administrator credential and a different non-superuser API credential. Do not commit `.env`. Keep database names and users distinct. The `.env.example` values are intentionally invalid.

3. Install JavaScript dependencies if developing outside containers:

   ```powershell
   npm install
   ```

## Start with Docker Compose

From the repository root, with Docker Desktop running:

```powershell
docker compose up --build -d
docker compose ps
```

Open http://localhost:5173. Check the endpoints:

```powershell
$urls = @(
  'http://localhost:5173/cloud/health',
  'http://localhost:5173/cloud/api/v1/health',
  'http://localhost:5173/hospital-a/api/v1/health',
  'http://localhost:5173/hospital-b/api/v1/health',
  'http://localhost:5173/hospital-c/api/v1/health'
)
foreach ($url in $urls) { Invoke-RestMethod $url }
```

Check all nine containers and health state:

```powershell
docker compose ps
```

To verify database identities inside each isolated container:

```powershell
docker compose exec cloud-db sh -lc 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SET ROLE $APP_DB_USER; SELECT current_database(), current_user"'
docker compose exec hospital-a-db sh -lc 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SET ROLE $APP_DB_USER; SELECT current_database(), current_user"'
docker compose exec hospital-b-db sh -lc 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SET ROLE $APP_DB_USER; SELECT current_database(), current_user"'
docker compose exec hospital-c-db sh -lc 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SET ROLE $APP_DB_USER; SELECT current_database(), current_user"'
```

The APIs connect through Compose service names (`cloud-db`, `hospital-a-db`, and so on). Each DB is on a private internal network with only its corresponding API. Database ports are not published to the host by default.

## Stop and reset

Stop containers but preserve database data:

```powershell
docker compose down
```

Stop and remove local database volumes (destructive; erases all local database contents):

```powershell
docker compose down --volumes
```

To verify edge independence, stop one edge and check the others:

```powershell
docker compose stop hospital-a-edge
Invoke-RestMethod http://localhost:5173/hospital-b/api/v1/health
Invoke-RestMethod http://localhost:5173/hospital-c/api/v1/health
docker compose start hospital-a-edge
```

Run the complete Phase 1 service, database, network-isolation, and edge-independence checks after the stack is healthy:

```powershell
./infrastructure/scripts/verify-compose.ps1
```

The script verifies all four API liveness/readiness responses, connects to every database as its non-superuser application role and confirms four unique database/user pairs, checks that Hospital A cannot resolve Hospital B's database service, and confirms Hospitals B/C stay healthy while Hospital A's edge is stopped.

## Local development

Install dependencies once with `npm install`. Build/type-check all workspaces:

```powershell
npm run build
npm run lint
npm run typecheck
npm test
```

The web app can run directly with `npm run dev:web` (Vite listens on port 5173). For local API development, run `npm run dev:cloud` or `npm run dev:edge` with the appropriate `PGHOST`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, `PORT`, and for edge, `HOSPITAL_ID`, `HOSPITAL_NAME`, and `EDGE_NODE_ID` set in that process environment. For multiple edge nodes, use Compose so each process receives its own environment and DB network.

## Troubleshooting

- **Compose says a database variable is required:** copy `.env.example` to `.env` and replace every placeholder password.
- **Docker cannot connect to the engine:** start Docker Desktop and wait for the Linux engine, then rerun `docker compose up --build -d`.
- **A host port is already in use:** change the corresponding host port variable in `.env`, keeping the container-side port unchanged, then recreate that service. Vite API URLs must match the published API host ports.
- **API readiness is degraded:** inspect logs and DB health:

  ```powershell
  docker compose logs cloud-api hospital-a-edge hospital-b-edge hospital-c-edge
  docker compose ps
  ```

- **Frontend reports offline while APIs respond in containers:** browser requests use the configured `VITE_*_API_URL` values and host ports, not Docker service names. Ensure those values point to the host-published ports and that `CORS_ORIGINS` includes the web origin. Vite build-time values require rebuilding the web image.
- **A node must not access another hospital's DB:** the DBs are not published and each is on a separate internal Compose network. Avoid attaching a DB to a shared network or using a shared application DB user.
- **Container logs:** use `docker compose logs -f <service>`; for a shell-free status snapshot use `docker compose ps`.

## Phase 5 Edge Computing & Offline Architecture

Each hospital edge server (`hospital-a-edge`, `hospital-b-edge`, `hospital-c-edge`) runs as an independent instance of `@edgecare/edge-server` connected strictly to its own private PostgreSQL database (`hospital-a-db`, `hospital-b-db`, `hospital-c-db`) on separate internal Docker networks.

- **Transactional Outbox (`sync_outbox` & `sync_state`)**: Every local patient registration/update, EHR mutation, appointment booking/status change/cancellation, and doctor availability change atomically writes a non-PHI metadata event to the local `sync_outbox` table inside the same PostgreSQL transaction.
- **Background Sync Worker (`EdgeSyncWorker`)**: Probes `${CLOUD_API_URL}/api/v1/health` periodically, updates `sync_state` (`ONLINE` / `OFFLINE`), and when online forwards pending event envelopes to `POST /api/v1/sync/events` on `cloud-api`.
- **Cloud Metadata Ledger (`edge_sync_events`)**: Stores idempotent synchronization metadata only (`event_id`, `hospital_id`, `edge_node_id`, `entity_type`, `entity_id`, `event_type`, `metadata_summary`, timestamps). **No patient or appointment clinical records are stored in the cloud database.**
- **Offline Autonomy**: When `cloud-api` is stopped, Hospital A/B/C edge servers continue processing local patient registration, local EHR reads, and appointment workflows autonomously. Events remain safely `PENDING` in the local outbox until cloud connectivity resumes.
- **Edge Sync UI**: Authenticated hospital users see live node identity, `ONLINE`/`OFFLINE` indicator, pending event count, and the `Edge & sync` dashboard distinguishing **Local · Pending sync** from **Cloud-confirmed** events.

Edge sync endpoints (edge servers only):
- `GET /api/v1/edge/status` — Node identity, connectivity state, and outbox counts.
- `GET /api/v1/edge/outbox` — Local synchronization queue (staff only, paginated & filterable).
- `POST /api/v1/edge/sync-now` — Trigger immediate connectivity probe & outbox drain (`hospital_admin`).

See [Phase 5 Report](docs/phase%205%20report.md) for architecture details and live offline-mode demonstration results.

## Phase 5–9 Implemented Capabilities

- **Phase 5 (Edge Computing):** Three independent hospital edge servers/DBs, transactional `sync_outbox` & `sync_state`, `EdgeSyncWorker`, offline mode banner & connectivity pill ([Phase 5 Report](docs/phase%205%20report.md)).
- **Phase 6 (MedSync):** Idempotent cloud inbox with SHA-256 payload hash & tamper detection, exponential backoff with jitter & lease recovery, version conflict preservation & review, non-name Global Patient Index (MPI), and dual-verified consent-controlled record exchange ([Phase 6 Report](docs/phase%206%20report.md)).
- **Phase 7 (HospitalFlow Edge):** Emergency registration (known/unidentified), staff-assigned urgency queue, wards, beds, row-locked admissions, deadlock-free transfers, discharges, staff shifts, and rules-based bed recommendations ([Phase 7 Report](docs/phase%207%20report.md)).
- **Phase 8 (Analytics, Security & Notifications):** Cloud multi-hospital analytics with `asOf`/completeness indicators, CSV export, rate limiting, immutable `cloud_audit_logs`, and automatic system alerts ([Phase 8 Report](docs/phase%208%20report.md)).
- **Phase 9 (Integration, E2E, Benchmarks & Final Docs):** End-to-end 15-step workflow verification, offline/recovery suite, controlled edge-vs-cloud latency benchmark, and complete final report ([Phase 9 Report](docs/phase%209%20report.md)).

## Final QA & Documentation Set

- [Final Fix & QA Summary (`finial fix.md`)](finial%20fix.md)
- [Final Project Audit](docs/FINAL_PROJECT_AUDIT.md)
- [Final Acceptance Matrix](docs/FINAL_ACCEPTANCE_MATRIX.md)
- [Final Test Report](docs/FINAL_TEST_REPORT.md)
- [Final Architecture](docs/FINAL_ARCHITECTURE.md)
- [Final Deployment Guide](docs/FINAL_DEPLOYMENT_GUIDE.md)
- [Final Demo Guide](docs/FINAL_DEMO_GUIDE.md)
- [Final Known Limitations](docs/FINAL_KNOWN_LIMITATIONS.md)
- [Final Performance Report](docs/FINAL_PERFORMANCE_REPORT.md)

## Phase 1 and Phase 2 verification status

Phase 2 does not implement patient records, appointments, or clinical functionality. See the Phase 2 report for focused builds and API tests run, and the remaining DB-backed role, token-expiry, cross-hospital, and CRUD checks. Docker acceptance must be run with Docker Desktop active; the Phase 1 host-port acceptance issue remains separate and unresolved.
