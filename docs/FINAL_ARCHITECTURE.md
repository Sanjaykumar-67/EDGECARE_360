# EdgeCare 360 — Final Architecture

## Overview
EdgeCare 360 is a software-based multi-hospital management platform integrating three domains inside one unified web application and nine Docker containers:

1. **EdgeCare Nexus** — Hospital administration, 6-role RBAC, patient records, EHR, multi-item prescriptions, durable lab reports, appointments, and IANA timezone-aware doctor availability.
2. **MedSync Edge** — Transactional outbox, background sync worker with exponential backoff & lease recovery, idempotent cloud inbox with SHA-256 tamper detection, version conflict review, non-name Global Patient Index (MPI), and dual-verified consent-controlled record exchange.
3. **HospitalFlow Edge** — Emergency registration (known/unidentified), staff-assigned urgency queue, wards, beds, row-locked admissions, deadlock-free transfers, discharges, staff shifts, and rules-based bed recommendations.

## Container & Network Topology
| Container | Port (internal) | Network(s) | Persistent Volume(s) |
|---|---|---|---|
| `web` (Nginx + React) | `5173->80` | `web-network`, `edge-sync-network` | — |
| `cloud-api` | `9000` | `cloud-db-network`, `edge-sync-network` | — |
| `cloud-db` (PG 17) | `5432` | `cloud-db-network` | `cloud-db-data` |
| `hospital-a-edge` | `8001` | `hospital-a-db-network`, `edge-sync-network` | `hospital-a-labs` (`/data/lab-reports`) |
| `hospital-a-db` (PG 17) | `5432` | `hospital-a-db-network` | `hospital-a-db-data` |
| `hospital-b-edge` | `8002` | `hospital-b-db-network`, `edge-sync-network` | `hospital-b-labs` (`/data/lab-reports`) |
| `hospital-b-db` (PG 17) | `5432` | `hospital-b-db-network` | `hospital-b-db-data` |
| `hospital-c-edge` | `8003` | `hospital-c-db-network`, `edge-sync-network` | `hospital-c-labs` (`/data/lab-reports`) |
| `hospital-c-db` (PG 17) | `5432` | `hospital-c-db-network` | `hospital-c-db-data` |

## Same-Origin Reverse Proxy Routes (`infrastructure/docker/nginx.conf`)
- `/` → React SPA (`apps/web/dist`)
- `/cloud/` → `http://cloud-api:9000/`
- `/hospital-a/` → `http://hospital-a-edge:8001/` (`client_max_body_size 8m`)
- `/hospital-b/` → `http://hospital-b-edge:8002/` (`client_max_body_size 8m`)
- `/hospital-c/` → `http://hospital-c-edge:8003/` (`client_max_body_size 8m`)

## Per-Hospital IANA Timezones
- Hospital A: `UTC` (`HOSPITAL_A_TIMEZONE`)
- Hospital B: `America/New_York` (`HOSPITAL_B_TIMEZONE`)
- Hospital C: `Asia/Kolkata` (`HOSPITAL_C_TIMEZONE`)
Timestamps are always stored in UTC; recurring availability and single-day boundary checks are evaluated in each hospital's configured IANA timezone via `Intl.DateTimeFormat`.

## Security Boundaries
- Immutable `HOSPITAL_ID` / `EDGE_NODE_ID` per edge container.
- Private Docker DB networks prevent cross-hospital DB access at the network layer.
- Zero clinical PHI tables in `cloud-db`; only registry, metadata ledger, MPI index, consents, conflicts, exchange logs, analytics, immutable audit logs, and notifications.
- Machine-to-machine sync uses HMAC-SHA256 derived `x-edge-sync-key` (`timingSafeEqual`).
- `REVOKE UPDATE, DELETE ON audit_logs / cloud_audit_logs FROM PUBLIC`.
