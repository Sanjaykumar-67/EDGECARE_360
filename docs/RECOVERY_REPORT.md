# EdgeCare 360 Project Recovery Inventory

**Report date:** 2026-12-25  
**Scope:** Investigation only; no Phase 0/1/2 reconstruction or integration changes were performed.  
**Checkpoint preserved:** `d14b941` — `Checkpoint: pre-Phase-1-recovery source audit`

## 1. Executive Result

Original Phase 0, Phase 1 and separately developed Phase 2 source recovery could not be completed because exact source snapshots or prior Git history are missing. The current workspace is a consolidated implementation and documentation snapshot; it does not contain a verified pre-Phase-2 Phase 1 frontend/backend copy.

The current VS Code workspace is:

`C:\Users\sivas\Desktop\EDGE_360`

A sibling partial copy exists at:

`C:\Users\sivas\Desktop\nemotron-edge_360\edgecare-360`

It is not a source-equivalent copy: it contains only documentation and infrastructure configuration, with no `apps/` frontend/backend source tree.

## 2. Directories Inventoried

| Location | Finding |
|---|---|
| `C:\Users\sivas\Desktop\EDGE_360` | Active consolidated EdgeCare workspace and checkpoint commit |
| `C:\Users\sivas\Desktop\nemotron-edge_360\edgecare-360` | Partial sibling copy: docs, infrastructure, Docker/package config only |
| `C:\Users\sivas\Desktop` | Other projects and folders searched for EdgeCare/named healthcare projects |
| `C:\Users\sivas\Downloads` | EdgeCare PPT/PDF review artifacts found; no exact source archive found |
| `C:\Users\sivas\Documents` | No exact EdgeCare source folder found |
| `C:\Users\sivas\Desktop\PROJECTS` | No exact EdgeCare project found; unrelated projects were excluded |
| VS Code workspace storage | Active EdgeCare workspace and chat/session metadata found |
| Docker Desktop | EdgeCare images/containers and PostgreSQL volumes found; no alternate source mount |

## 3. Port 5173 Investigation

Port `5173` is active but is owned by Docker/WSL proxy processes:

- PID `13248`: `wslrelay.exe`
- PID `31272`: `com.docker.backend.exe`

No standalone Vite process or Vite command line was found as owner of 5173. Docker reports the web container as:

- Container: `edgecare-360-web-1`
- Published port: `0.0.0.0:5173 -> 80/tcp`
- Compose project working directory: `C:\Users\sivas\Desktop\EDGE_360`

VS Code browser/editor state also records prior URLs:

- `http://localhost:5173/`
- `http://localhost:3000/`
- `http://localhost:5000/api/v1/health`

This establishes port usage history but not an original source directory beyond the active workspace. No original Vite process working directory can be recovered independently.

## 4. Phase 0 Evidence

Verified documentation in `C:\Users\sivas\Desktop\EDGE_360\docs`:

- `HLD.md`
- `LLD.md`
- `DATABASE.md`
- `API.md`
- `SYNC_DESIGN.md`
- `DEVELOPMENT_LOG.md`

The same Phase 0 documents also exist in the partial sibling copy:

`C:\Users\sivas\Desktop\nemotron-edge_360\edgecare-360\docs`

The sibling copy confirms the architecture concepts but does not preserve a frontend, backend or migrated database implementation.

Recorded architecture concepts include:

- Six roles: Super Admin, Hospital Admin, Doctor, Nurse, Receptionist and Patient
- Eight modules: administration, patient/EHR, edge processing, sync, emergency, resources, analytics and security
- Three independent hospital edge databases/APIs
- One central cloud API/database
- Patient registration and local ownership workflows
- Cross-hospital exchange design
- Outbox/inbox synchronization and conflict handling
- Offline/reconnection behavior
- Hospital-level data isolation and audit controls

## 5. Phase 1 Source Classification

### Verified current implementation

Frontend:

- `C:\Users\sivas\Desktop\EDGE_360\apps\web`
- `C:\Users\sivas\Desktop\EDGE_360\apps\web\src\App.tsx`
- `C:\Users\sivas\Desktop\EDGE_360\apps\web\src\App.css`
- `C:\Users\sivas\Desktop\EDGE_360\apps\web\src\index.css`
- `C:\Users\sivas\Desktop\EDGE_360\apps\web\vite.config.ts`

Backend:

- `C:\Users\sivas\Desktop\EDGE_360\apps\cloud-api`
- `C:\Users\sivas\Desktop\EDGE_360\apps\edge-server`
- `C:\Users\sivas\Desktop\EDGE_360\packages\api-core`

Database/infra:

- `C:\Users\sivas\Desktop\EDGE_360\docker-compose.yml`
- `C:\Users\sivas\Desktop\EDGE_360\infrastructure`
- Four PostgreSQL volumes: cloud and Hospital A/B/C

### Classification status

This source tree is suspected to include portions of both Phase 1 and Phase 2, but the origin of individual files cannot be proven against a prior commit or snapshot.

Specific evidence of current Phase 2 code includes:

- Cloud platform auth migrations
- Hospital admin/auth migrations
- Authentication routes/middleware
- Hospital and staff administration routes
- Phase 2 React login/admin interface

The original Phase 1 infrastructure/status UI cannot be confirmed as a separate source snapshot. Its evidence appears to have been integrated or replaced by the current Phase 2 UI and is not stored separately in the workspace.

## 6. Phase 2 Source Classification

Verified in the active workspace:

- `apps/cloud-api/migrations/1700000000000_phase2-platform-auth.js`
- `apps/edge-server/migrations/1700000000000_phase2-hospital-admin.js`
- `packages/api-core/src/auth/*`
- `packages/api-core/src/admin/*`
- Phase 2 login/admin sections in `apps/web/src/App.tsx`
- `docs/PHASE_2_REPORT.md`
- `docs/PHASE_2_COMPLETION_REPORT.md`
- `docs/PENDINGS_REPORT.md`

These files are clearly classified as current Phase 2 implementation. No separate Phase 2 source copy was found elsewhere.

## 7. Git and Checkpoint Findings

Before this investigation, the active repository had:

- No commits
- No branches
- No remotes
- No reflog
- No stashes
- No unreachable Git objects

A recovery checkpoint was then created:

`d14b941` — `Checkpoint: pre-Phase-1-recovery source audit`

This checkpoint preserves the current files but does not preserve original history or a pre-Phase-2 source state.

## 8. VS Code and Chat Evidence

The active VS Code workspace storage contains:

- 79 workspace SQLite state databases
- A cached EdgeCare interactive-session transcript
- A local chat-session index
- Browser/editor state containing `localhost:5173` and `localhost:3000`
- Terminal state and chat history
- No exact complete source snapshot in the searchable transcript content

Searches found requirements, architecture instructions and implementation prompts, but no recoverable original `App.tsx`, complete frontend bundle source, backend file snapshots or database migration snapshot that can be re-applied as Phase 1 source.

## 9. Docker and Archive Findings

Docker:

- EdgeCare cloud/edge/web images exist.
- The web image contains only the current built asset bundle.
- The web container label records the build working directory `C:\Users\sivas\Desktop\EDGE_360`.
- No alternate source mount or earlier web source image was found.
- Four EdgeCare PostgreSQL volumes exist.

Archives:

- EdgeCare PDFs/PPTXs exist in Downloads.
- No EdgeCare ZIP or exact source backup was found.
- Numerous unrelated project archives were excluded.

## 10. Missing Recoverable Files

The exact source recovery artifacts are missing:

- Original Phase 0 source repository/commit
- Original pre-Phase-2 Phase 1 Git commit
- Original Phase 1 `App.tsx` snapshot
- Original Phase 1 backend source snapshot
- Original Phase 1 Docker/Compose snapshot
- Original Phase 1 database migration/schema snapshot
- ZIP/backup/archive of the original projects
- Separate Phase 2 Git commit or branch
- Original Vite process working directory independent of Docker

## 11. Duplicate or Conflicting Implementations

- The active workspace and sibling partial copy use overlapping documentation and architecture names.
- The sibling copy is documentation/infrastructure partial and cannot replace the active source tree.
- The active frontend is currently one consolidated Phase 2-style application, not a verified Phase 1 shell extended with separate Phase 2 modules.
- The running browser title and UI now represent the Phase 2 administration interface, not a separately verified original Phase 1 infrastructure UI.

## 12. Recovery Confidence

| Item | Confidence |
|---|---|
| Active project location | High |
| Phase 0 documentation location | High |
| Current Phase 2 source location | High |
| Partial sibling copy identity | High |
| Original Phase 1 source location | Not found |
| Original Phase 1 UI snapshot | Not found |
| Phase 1 Git history | Not found |
| Separate Phase 2 Git history | Not found |
| Pre-Phase-2 database state | Not found |
| Original port-5173 Vite process source | Not identified |

## 13. Proposed Recovery Plan — Awaiting Approval

No recovery changes are recommended until original source or a backup is supplied or the missing source is located elsewhere.

Once approved, the next safe plan is:

1. Obtain or locate the original Phase 1 source/commit/archive.
2. Create a separate backup of the current `d14b941` checkpoint.
3. Compare original Phase 1 and current consolidated source by file hash and structure.
4. Restore original Phase 1 frontend/backend/docs/configuration to a separate recovery branch/worktree.
5. Compare Phase 2 files against the original Phase 1 source and identify the exact additions.
6. Integrate only verified Phase 2 modules into Phase 1, preserving original UI/layout/routing.
7. Recreate/migrate databases after conflict review.
8. Run full Phase 1 and Phase 2 acceptance testing at `localhost:5173`.

## 14. STOP Status

No original Phase 1 recovery or Phase 2 integration was performed. No source files were overwritten, deleted or moved for recovery purposes.
