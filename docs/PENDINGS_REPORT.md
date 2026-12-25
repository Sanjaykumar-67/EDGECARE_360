# EdgeCare 360 Phase 1 and Phase 2 Pending Report

**Date:** 2026-12-24  
**Result:** Phase 1 and Phase 2 acceptance checks were run against the live Compose/PostgreSQL stack. The functional checks pass through the same-origin web proxy. One Docker Desktop limitation remains: direct host bindings for API ports 9000 and 8001-8003 are configured but not active.

## Phase 1 Results

| Check | Result |
|---|---|
| Compose configuration | Passed (`docker compose config --quiet`). |
| Nine-service stack | All four APIs and four PostgreSQL databases healthy; web service responds HTTP 200. |
| API liveness/readiness | All four APIs return healthy through `http://localhost:5173/{cloud,hospital-a,hospital-b,hospital-c}`. |
| Distinct DB credentials/identities | Passed: four unique database/application-user pairs. |
| Edge network isolation | Passed: Hospital A cannot resolve Hospital B's database service. |
| Edge independence | Passed: Hospitals B and C remained healthy while Hospital A was stopped; Hospital A restarted afterward. |
| Direct API host ports | Still unavailable in this Docker Desktop session. Compose and container HostConfig contain bindings, but Docker reports empty active `NetworkSettings.Ports`; direct `localhost:9000` refuses connections and `docker compose port` reports `invalid IP:0`. |
| Browser API access workaround | Implemented and verified: Nginx proxies cloud/edge paths through the published web origin and rewrites refresh-cookie paths. The UI can use the APIs at `localhost:5173`. |

The full `infrastructure/scripts/verify-compose.ps1` acceptance script passes using the same-origin proxy paths. The direct host-port binding itself remains pending an environment-level Docker Desktop fix; do not use direct API ports in this environment.

## Phase 2 Results

- Cloud and edge migrations applied successfully to all four PostgreSQL databases.
- One synthetic Super Admin and one synthetic Hospital Admin per hospital were bootstrapped. Unique passwords and the JWT signing secret were generated and stored only in ignored local `.env`; secret values are intentionally not included here.
- Live database integration suite passed on cloud, Hospital A, Hospital B, and Hospital C: **5/5 tests per service**. Coverage includes invalid and valid login, `/auth/me`, unauthenticated denial, hospital/edge-node lifecycle CRUD on cloud, department/staff/doctor-profile CRUD on each edge, doctor/nurse/receptionist/patient login and route allow/deny checks, self-role/admin-role elevation denial, tenant foreign-key rejection, refresh rotation, and logout invalidation.
- Browser-origin auth flow passed for Super Admin and Hospital Admin: login, current-user, refresh cookie, and logout through Nginx. Health proxy passed for all four APIs.
- Workspace production build passed. `npm test` passed **18/18** unit/HTTP checks with the opt-in PostgreSQL integration test skipped by default; live integration was run separately in the Compose containers. `npm run lint` exits 0 with React hook dependency and set-state-in-effect warnings.
- A live hospital status CRUD test found and fixed a PostgreSQL parameter type error in hospital activation/deactivation; cloud CRUD now passes.

## Current Access

Open the web UI at [http://localhost:5173](http://localhost:5173). API proxy roots:

- Cloud: `http://localhost:5173/cloud`
- Hospital A: `http://localhost:5173/hospital-a`
- Hospital B: `http://localhost:5173/hospital-b`
- Hospital C: `http://localhost:5173/hospital-c`

Synthetic bootstrap emails are `super-admin@edgecare.test`, `admin@hospital-a.test`, `admin@hospital-b.test`, and `admin@hospital-c.test`. Their generated passwords are in the matching `*_BOOTSTRAP_ADMIN_PASSWORD` entries in local `.env`; do not commit or share `.env`.

## Remaining Item

Resolve Docker Desktop's missing host port forwarding if direct access to ports 9000 and 8001-8003 is required. Until then, use the verified same-origin proxy endpoints above. The running stack is left up with database volumes preserved.
