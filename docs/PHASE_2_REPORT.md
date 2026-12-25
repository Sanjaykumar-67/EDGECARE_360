# EdgeCare 360 Phase 2 Report

**Phase:** 2 — Authentication and hospital administration foundation  
**Report date:** 2026-12-24  
**Status:** Implemented and verified against live PostgreSQL; direct API host-port publishing remains an environment limitation documented in [PENDINGS_REPORT.md](PENDINGS_REPORT.md).  
**Data policy:** Synthetic data only. This prototype is not a production clinical system or compliance certification.

## Summary

Phase 2 adds authentication and administration across the cloud control plane and three independently configured hospital edge APIs. The web app includes login, role-aware administrator dashboards, hospital directory/details, department and staff management, role/permission display, and edge-node registry screens. Patient records, appointments, and clinical workflows were not implemented.

## Implemented

- Argon2id password hashing and verification; login is rate-limited and rejects inactive users with a generic credential error.
- Ten-minute signed access JWTs with issuer/audience checks, account status and token-version checks, and active backing-session validation. Revoked or expired refresh sessions invalidate their access tokens immediately.
- Seven-day, rotating refresh tokens stored as SHA-256 hashes; HttpOnly, SameSite=Lax cookies use separate names for cloud and each hospital edge. Logout and password changes revoke sessions.
- Authentication and role middleware, `/auth/me`, password change, token refresh, and audit events for login, logout, refresh, token rejection, and password change.
- Super Admin cloud endpoints for dashboard counts, hospital create/read/update/activate/deactivate, and edge-node register/status management.
- Hospital-local endpoints for hospital profile, dashboard, departments, staff creation/update/status, role assignment, doctor/nurse profiles, role and permission catalog, edge metadata/status, and audit-log reads.
- Hospital scope is derived from edge service configuration and included in data predicates and relational constraints. Ordinary staff updates cannot set a role; self-role changes and Hospital Admin assignment are denied.
- Cloud and edge migrations define the identity/session, hospital/department/staff/profile, edge metadata, permission catalog, and audit schemas. Edge foreign keys enforce configured-hospital ownership and same-hospital user/profile/department relationships. Bootstrap admin seeding is explicit and uses Argon2id; it does not overwrite existing accounts.
- Frontend session restoration checks the cloud and configured edge authorities, tracks which authority owns the session, and sends logout to that authority. Hospital admins are not offered cross-hospital edge switching.

## Fixes made during this continuation

- Fixed edge login, refresh, and auth middleware queries to read the migrated `users.role_key` column.
- Fixed hospital detail requests to send their bearer token to protected cloud admin routes.
- Restricted staff directory reads to Hospital Admin rather than all clinical roles.
- Made cloud and per-hospital refresh cookies distinct; frontend restore and logout now target the session-owning API.
- Invalidated access JWTs immediately when their backing session is revoked.
- Fixed frontend TypeScript build errors (missing icon, unused imports, optional hospital map key).

## Verification

### Requirement coverage

| Requirement area | Implementation | Verification state |
|---|---|---|
| Login/logout/refresh/current-user/password hashing, token expiry and invalidation | Implemented | Unit tests and live DB HTTP integration passed for invalid/valid login, refresh rotation, logout invalidation, and current-user. Expired JWT is covered by unit test. |
| Six roles and backend authorization | Implemented | All six identities and gates tested; live hospital users Doctor, Nurse, Receptionist, and Patient logged in and passed read/denied-write checks; Super Admin and Hospital Admin live flows passed. |
| Hospital-level isolation and protected profile updates | Implemented | Live DB test rejects invalid tenant FK; middleware fixture rejects another-hospital identity; self-role and unauthorized Hospital Admin assignment are denied. |
| Hospital directory/details/status and edge registry | Implemented | Live cloud CRUD/status integration passed for hospital and edge-node lifecycle. |
| Departments, staff, role assignment, doctor/nurse profiles | Implemented | Live CRUD/role/profile tests passed against all three hospital databases. |
| Audit of auth and sensitive administration | Implemented | Invalid-login cloud audit routing unit test passes; successful admin operations execute transactional audit writes in live integration. |
| Patient records and appointments | Not implemented | Correctly deferred from Phase 2. |

| Check | Result |
|---|---|
| `npm run build` | Passed for all workspaces: shared-types, validation, API core, cloud API, edge server, and web. |
| `npm run build --workspace=@edgecare/web` | Passed; TypeScript and Vite production build succeeded. |
| `npm run build --workspace=@edgecare/api-core` | Passed after auth/session changes. |
| `npm test --workspace=@edgecare/api-core` | Passed: 18 tests passed; the opt-in PostgreSQL integration test is skipped by default. Coverage includes six role identities, role-gate matrix, missing/invalid/expired tokens, revoked sessions, cross-hospital identity rejection, Argon2id verification, invalid-login audit routing, health, readiness, and CORS. |
| Test persistence | Unit auth/RBAC cases use controlled fixtures. The separate opt-in integration test was run inside the live cloud and edge containers and passed against all four databases. |
| Live DB integration suite | Passed 5/5 test nodes against each of cloud, Hospital A, Hospital B, and Hospital C; includes actual PostgreSQL-backed login, token lifecycle, hospital/edge CRUD, department/staff CRUD, role checks and tenant constraint checks. |
| Browser-origin auth | Passed cloud and Hospital A login, current-user, refresh cookie and logout through `http://localhost:5173` Nginx proxy. |
| Migrations | Cloud and edge migrations applied successfully to all four PostgreSQL databases. |
| Bootstrap admins | Seeded synthetic Super Admin and one Hospital Admin per hospital. Unique generated passwords and JWT secret remain in ignored `.env`; secret values are not in the report. |
| Phase 1 Compose acceptance | Passed health/readiness through proxy, four unique DB/app identities, edge DNS isolation, and A-stop/B+C-survival. |
| `npm run lint` | Exit code 0; reports React hook dependency and set-state-in-effect warnings in the web UI. |
| Direct API host ports | Still not active in Docker Desktop despite declared bindings; use same-origin proxy paths documented in `PENDINGS_REPORT.md`. |

## Setup

Start the Compose services using the root README prerequisites and local `.env`, apply the cloud migration once and the edge migration separately to each hospital database using `docker compose exec <api-service> npm run db:migrate --workspace=<workspace>`. Seed one cloud Super Admin and one Hospital Admin per edge with `packages/api-core/scripts/seed-admin.mjs cloud|edge`, using unique bootstrap credentials and that service's database environment. Do not reuse development credentials or use real patient data.

## Remaining acceptance work

1. If direct API host ports are required, resolve Docker Desktop port forwarding; all services and browser API access currently work through the same-origin proxy.
2. The UI's detailed CRUD interactions have API/database integration coverage; run additional browser-driven end-to-end checks if a browser automation suite is introduced.

Phase 2 authentication and hospital-administration acceptance is complete for the implemented scope, with live database-backed tests passing. The remaining platform limitation and test boundaries are captured in [PENDINGS_REPORT.md](PENDINGS_REPORT.md).
