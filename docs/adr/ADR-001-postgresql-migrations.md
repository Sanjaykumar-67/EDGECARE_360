# ADR-001: PostgreSQL Migration Tool

- **Status:** Accepted for Phase 1 foundation
- **Date:** 2026-12-23
- **Decision owners:** EdgeCare 360 project

## Context

Cloud and hospital-edge PostgreSQL schemas have different owners and must evolve independently. The project uses SQL/PostgreSQL directly through `pg`; migrations must not imply a shared schema or allow one edge to alter another hospital's database.

## Decision

Use `node-pg-migrate` for SQL migrations. Keep cloud migrations in `apps/cloud-api/migrations` and local hospital migrations in `apps/edge-server/migrations`. The same edge migration set is applied separately against each edge's own database using that deployment's `PGHOST`, `PGDATABASE`, `PGUSER`, and `PGPASSWORD` environment. The application DB user has only the privileges needed for its own database/schema.

Phase 1 installs the runner and provides workspace commands but adds no business schema migrations and does not run migrations during API startup. Future phases must add reviewed, forward-only SQL changes and test clean database creation and upgrades. Destructive migration rollback/recovery policy must be documented per change.

## Consequences

- No ORM-generated domain model is introduced; SQL ownership remains explicit.
- Cloud and edge schemas can differ while the edge code/migration set is reused across Hospitals A/B/C.
- Migration execution is an explicit deployment operation, reducing surprise schema changes during API startup.
- Migration credentials/configuration must point to exactly one intended database; Compose service isolation remains an additional boundary, not a replacement for safe operator behavior.
