import { randomUUID, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import type { Pool } from "pg";
import type { ServiceConfig } from "../config.js";
import { getAuth, requireAuth, requireRoles } from "../auth/middleware.js";
import { writeAudit } from "../auth/audit.js";
import { computePayloadHash, deriveSyncKey, enqueueOutboxEvent } from "./outbox.js";
import type { EdgeSyncWorker } from "./worker.js";
import { createCloudNotification } from "../analytics/routes.js";

const syncEventSchema = z
  .object({
    eventId: z.string().uuid(),
    hospitalId: z.string().uuid(),
    edgeNodeId: z.string().uuid(),
    entityType: z.string().trim().min(1).max(60),
    entityId: z.string().uuid(),
    eventType: z.string().trim().min(1).max(80),
    schemaVersion: z.number().int().min(1).max(10).default(1),
    recordVersion: z.number().int().min(1).default(1),
    baseVersion: z.number().int().min(0).nullable().optional(),
    payloadHash: z.string().length(64).optional(),
    metadataSummary: z.record(z.string(), z.unknown()).default({}),
    occurredAt: z.string().datetime({ offset: true })
  })
  .strict();

const syncBatchSchema = z.object({ events: z.array(syncEventSchema).min(1).max(100) }).strict();

const outboxQuerySchema = z
  .object({
    status: z.enum(["PENDING", "PROCESSING", "SYNCED", "FAILED", "CONFLICT"]).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).default(0)
  })
  .strict();

const allowedScopes = ["demographics", "encounters", "prescriptions", "appointments"] as const;

const createConsentSchema = z
  .object({
    patientId: z.string().uuid(),
    granteeHospitalId: z.string().uuid(),
    scope: z.array(z.enum(allowedScopes)).min(1),
    purpose: z.string().trim().min(3).max(120),
    expiresAt: z.string().datetime({ offset: true }).optional()
  })
  .strict();

const exchangeRequestSchema = z
  .object({
    requestingHospitalId: z.string().uuid(),
    requestingUserId: z.string().uuid(),
    requestingUserRole: z.string().min(1).max(40),
    sourceHospitalId: z.string().uuid(),
    localPatientId: z.string().uuid(),
    purpose: z.string().trim().min(3).max(120),
    requestedScope: z.array(z.enum(allowedScopes)).min(1)
  })
  .strict();

const resolveConflictSchema = z
  .object({
    decision: z.enum(["RESOLVED", "REJECTED"]),
    resolutionNote: z.string().trim().min(3).max(1000)
  })
  .strict();

const reviewDuplicateSchema = z
  .object({
    decision: z.enum(["LINKED", "NOT_SAME"])
  })
  .strict();

function safeKeyEquals(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createEdgeSyncRouter(pool: Pool, config: ServiceConfig, worker: EdgeSyncWorker): Router {
  const router = Router();
  const auth = requireAuth(pool, config);
  const hospitalId = config.hospitalId!;
  const getSyncKey = () => deriveSyncKey(config);

  router.get("/status", auth, requireRoles("hospital_admin", "doctor", "nurse", "receptionist", "patient"), async (_req, res, next) => {
    try {
      res.json(await worker.getStatus());
    } catch (error) {
      next(error);
    }
  });

  router.get("/outbox", auth, requireRoles("hospital_admin", "doctor", "nurse", "receptionist"), async (req, res, next) => {
    try {
      const query = outboxQuerySchema.parse(req.query);
      const values: unknown[] = [hospitalId];
      let where = "hospital_id = $1";
      if (query.status) {
        values.push(query.status);
        where += ` AND status = $${values.length}`;
      }
      const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM sync_outbox WHERE ${where}`, values);
      const rows = await pool.query(
        `SELECT id, hospital_id, edge_node_id, entity_type, entity_id, event_type, schema_version,
                record_version, base_version, payload, payload_hash, status, ack_status, attempts,
                last_error_code, last_error, next_retry_at, created_at, synced_at, acknowledged_at
         FROM sync_outbox WHERE ${where} ORDER BY created_at DESC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, query.limit, query.offset]
      );
      res.json({ data: rows.rows, total: countRes.rows[0]?.total ?? 0, limit: query.limit, offset: query.offset });
    } catch (error) {
      next(error);
    }
  });

  router.post("/outbox/:eventId/retry", auth, requireRoles("hospital_admin"), async (req, res, next) => {
    try {
      const eventId = z.string().uuid().parse(req.params.eventId);
      const updated = await pool.query(
        `UPDATE sync_outbox
         SET status = 'PENDING', next_retry_at = now(), lease_until = NULL, last_error = NULL
         WHERE id = $1::uuid AND hospital_id = $2::uuid AND status = 'FAILED'
         RETURNING id, status`,
        [eventId, hospitalId]
      );
      if (!updated.rowCount) {
        res.status(404).json({ error: { code: "NOT_FOUND", message: "Failed event not found for retry" } });
        return;
      }
      res.json({ event: updated.rows[0] });
    } catch (error) {
      next(error);
    }
  });

  router.post("/sync-now", auth, requireRoles("hospital_admin"), async (_req, res, next) => {
    try {
      res.json(await worker.runOnce());
    } catch (error) {
      next(error);
    }
  });

  // Edge-local Consent Management (transactional with outbox)
  router.get("/consents", auth, requireRoles("hospital_admin", "doctor", "receptionist"), async (req, res, next) => {
    try {
      const patientId = typeof req.query.patientId === "string" && req.query.patientId ? z.string().uuid().parse(req.query.patientId) : null;
      const values: unknown[] = [hospitalId];
      const filter = patientId ? (values.push(patientId), ` AND c.patient_id = $${values.length}::uuid`) : "";
      const result = await pool.query(
        `SELECT c.*, p.patient_identifier, p.first_name, p.last_name
         FROM patient_consents c
         JOIN patients p ON p.id = c.patient_id AND p.hospital_id = c.hospital_id
         WHERE c.hospital_id = $1::uuid${filter}
         ORDER BY c.created_at DESC LIMIT 100`,
        values
      );
      res.json({ data: result.rows });
    } catch (error) {
      next(error);
    }
  });

  router.post("/consents", auth, requireRoles("hospital_admin", "receptionist", "doctor"), async (req, res, next) => {
    const client = await pool.connect();
    try {
      const input = createConsentSchema.parse(req.body);
      const context = getAuth(res);
      await client.query("BEGIN");
      const patient = await client.query("SELECT id FROM patients WHERE id = $1::uuid AND hospital_id = $2::uuid AND status = 'active'", [input.patientId, hospitalId]);
      if (!patient.rowCount) {
        await client.query("ROLLBACK");
        res.status(404).json({ error: { code: "NOT_FOUND", message: "Active patient not found in this hospital" } });
        return;
      }
      const id = randomUUID();
      const inserted = await client.query(
        `INSERT INTO patient_consents (id, hospital_id, patient_id, grantee_hospital_id, scope, purpose, status, expires_at, created_by, version)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'ACTIVE', $7::timestamptz, $8, 1)
         RETURNING *`,
        [id, hospitalId, input.patientId, input.granteeHospitalId, JSON.stringify(input.scope), input.purpose, input.expiresAt ?? null, context.user.id]
      );
      await writeAudit(client, context, "consent.created", "consent", id, "success", req.id, {
        patientId: input.patientId,
        granteeHospitalId: input.granteeHospitalId,
        scope: input.scope,
        purpose: input.purpose
      });
      await enqueueOutboxEvent(client, config, {
        entityType: "consent",
        entityId: id,
        eventType: "consent.created",
        recordVersion: 1,
        baseVersion: 0,
        payload: {
          consentId: id,
          sourceHospitalId: hospitalId,
          localPatientId: input.patientId,
          granteeHospitalId: input.granteeHospitalId,
          scope: input.scope,
          purpose: input.purpose,
          status: "ACTIVE",
          expiresAt: input.expiresAt ?? null
        }
      });
      await client.query("COMMIT");
      res.status(201).json({ consent: inserted.rows[0] });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      next(error);
    } finally {
      client.release();
    }
  });

  router.patch("/consents/:consentId/revoke", auth, requireRoles("hospital_admin", "receptionist", "doctor"), async (req, res, next) => {
    const client = await pool.connect();
    try {
      const consentId = z.string().uuid().parse(req.params.consentId);
      const context = getAuth(res);
      await client.query("BEGIN");
      const current = await client.query(
        "SELECT * FROM patient_consents WHERE id = $1::uuid AND hospital_id = $2::uuid FOR UPDATE",
        [consentId, hospitalId]
      );
      if (!current.rowCount) {
        await client.query("ROLLBACK");
        res.status(404).json({ error: { code: "NOT_FOUND", message: "Consent record not found" } });
        return;
      }
      const row = current.rows[0];
      const nextVersion = Number(row.version) + 1;
      const updated = await client.query(
        `UPDATE patient_consents
         SET status = 'REVOKED', revoked_by = $1::uuid, revoked_at = now(), version = $2, updated_at = now()
         WHERE id = $3::uuid AND hospital_id = $4::uuid
         RETURNING *`,
        [context.user.id, nextVersion, consentId, hospitalId]
      );
      await writeAudit(client, context, "consent.revoked", "consent", consentId, "success", req.id, { patientId: row.patient_id });
      await enqueueOutboxEvent(client, config, {
        entityType: "consent",
        entityId: consentId,
        eventType: "consent.revoked",
        recordVersion: nextVersion,
        baseVersion: Number(row.version),
        payload: {
          consentId,
          sourceHospitalId: hospitalId,
          localPatientId: row.patient_id,
          granteeHospitalId: row.grantee_hospital_id,
          scope: row.scope,
          purpose: row.purpose,
          status: "REVOKED",
          expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null
        }
      });
      await client.query("COMMIT");
      res.json({ consent: updated.rows[0] });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      next(error);
    } finally {
      client.release();
    }
  });

  // Machine-only source-edge disclosure endpoint (called by Cloud during authorized exchange)
  router.post("/internal/exchange-fetch", async (req, res, next) => {
    try {
      if (!safeKeyEquals(req.header("x-edge-sync-key"), getSyncKey())) {
        res.status(401).json({ error: { code: "INVALID_SYNC_KEY", message: "Unauthorized exchange request" } });
        return;
      }
      const body = z
        .object({
          localPatientId: z.string().uuid(),
          granteeHospitalId: z.string().uuid(),
          purpose: z.string().min(1),
          permittedScope: z.array(z.enum(allowedScopes)).min(1)
        })
        .strict()
        .parse(req.body);

      // Independently verify ACTIVE consent at the owning source edge before disclosing any PHI.
      const consentCheck = await pool.query(
        `SELECT id, scope FROM patient_consents
         WHERE hospital_id = $1::uuid AND patient_id = $2::uuid
           AND grantee_hospital_id = $3::uuid AND status = 'ACTIVE'
           AND (expires_at IS NULL OR expires_at > now())
           AND lower(purpose) = lower($4)
         ORDER BY updated_at DESC LIMIT 1`,
        [hospitalId, body.localPatientId, body.granteeHospitalId, body.purpose]
      );
      if (!consentCheck.rowCount) {
        res.status(403).json({ error: { code: "CONSENT_DENIED", message: "Source edge found no active matching consent" } });
        return;
      }

      const sourceScopes = (consentCheck.rows[0].scope as string[]) ?? [];
      const effectiveScope = body.permittedScope.filter((s) => sourceScopes.includes(s));
      if (effectiveScope.length === 0) {
        res.status(403).json({ error: { code: "SCOPE_DENIED", message: "Requested scope is not permitted by source consent" } });
        return;
      }

      const data: Record<string, unknown> = { sourceHospitalId: hospitalId, sourceHospitalName: config.hospitalName, localPatientId: body.localPatientId, disclosedScope: effectiveScope, disclosedAt: new Date().toISOString() };
      if (effectiveScope.includes("demographics")) {
        const p = await pool.query(
          "SELECT patient_identifier, first_name, last_name, date_of_birth, gender, blood_group, status, version FROM patients WHERE id = $1::uuid AND hospital_id = $2::uuid",
          [body.localPatientId, hospitalId]
        );
        if (!p.rowCount) { res.status(404).json({ error: { code: "NOT_FOUND", message: "Patient not found" } }); return; }
        data.demographics = p.rows[0];
      }
      if (effectiveScope.includes("encounters")) {
        const enc = await pool.query(
          "SELECT id, encounter_type, status, chief_complaint, diagnosis, started_at, completed_at FROM encounters WHERE hospital_id = $1::uuid AND patient_id = $2::uuid ORDER BY started_at DESC LIMIT 20",
          [hospitalId, body.localPatientId]
        );
        data.encounters = enc.rows;
      }
      if (effectiveScope.includes("prescriptions")) {
        const rx = await pool.query(
          "SELECT p.id, p.status, p.instructions, p.created_at FROM prescriptions p WHERE p.hospital_id = $1::uuid AND p.patient_id = $2::uuid ORDER BY p.created_at DESC LIMIT 20",
          [hospitalId, body.localPatientId]
        );
        data.prescriptions = rx.rows;
      }
      if (effectiveScope.includes("appointments")) {
        const appts = await pool.query(
          "SELECT id, starts_at, ends_at, duration_minutes, status, reason FROM appointments WHERE hospital_id = $1::uuid AND patient_id = $2::uuid ORDER BY starts_at DESC LIMIT 20",
          [hospitalId, body.localPatientId]
        );
        data.appointments = appts.rows;
      }
      res.json(data);
    } catch (error) {
      next(error);
    }
  });

  // Edge proxy endpoints so browser stays on its hospital origin for cross-hospital MedSync UI
  async function cloudFetch(path: string, init: RequestInit = {}) {
    if (!config.cloudApiUrl) throw new Error("Cloud API is not configured on this edge");
    const headers = new Headers(init.headers);
    headers.set("x-edge-sync-key", getSyncKey());
    if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
    const response = await fetch(`${config.cloudApiUrl}/api/v1/sync${path}`, { ...init, headers, signal: AbortSignal.timeout(5000) });
    const body = await response.json().catch(() => ({}));
    return { status: response.status, body };
  }

  router.get("/exchange/search", auth, requireRoles("hospital_admin", "doctor", "receptionist"), async (req, res, next) => {
    try {
      const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
      const out = await cloudFetch(`/mpi/search?q=${encodeURIComponent(q)}&excludeHospitalId=${encodeURIComponent(hospitalId)}`);
      res.status(out.status).json(out.body);
    } catch {
      res.status(503).json({ error: { code: "CLOUD_UNAVAILABLE", message: "Cross-hospital search requires cloud connectivity" } });
    }
  });

  router.post("/exchange/request", auth, requireRoles("hospital_admin", "doctor"), async (req, res, next) => {
    try {
      const context = getAuth(res);
      const input = z
        .object({
          sourceHospitalId: z.string().uuid(),
          localPatientId: z.string().uuid(),
          purpose: z.string().trim().min(3).max(120),
          requestedScope: z.array(z.enum(allowedScopes)).min(1)
        })
        .strict()
        .parse(req.body);
      const out = await cloudFetch("/exchange/request", {
        method: "POST",
        body: JSON.stringify({
          ...input,
          requestingHospitalId: hospitalId,
          requestingUserId: context.user.id,
          requestingUserRole: context.user.role
        })
      });
      res.status(out.status).json(out.body);
    } catch {
      res.status(503).json({ error: { code: "CLOUD_UNAVAILABLE", message: "Cross-hospital record exchange is unavailable while offline" } });
    }
  });

  router.get("/exchange/logs", auth, requireRoles("hospital_admin", "doctor"), async (_req, res) => {
    try {
      const out = await cloudFetch(`/exchange/logs?hospitalId=${encodeURIComponent(hospitalId)}`);
      res.status(out.status).json(out.body);
    } catch {
      res.status(503).json({ error: { code: "CLOUD_UNAVAILABLE", message: "Cloud exchange logs unavailable while offline" } });
    }
  });

  router.get("/conflicts", auth, requireRoles("hospital_admin", "doctor"), async (_req, res) => {
    try {
      const out = await cloudFetch(`/conflicts?hospitalId=${encodeURIComponent(hospitalId)}`);
      res.status(out.status).json(out.body);
    } catch {
      res.status(503).json({ error: { code: "CLOUD_UNAVAILABLE", message: "Conflict review requires cloud connectivity" } });
    }
  });

  router.post("/conflicts/:conflictId/resolve", auth, requireRoles("hospital_admin"), async (req, res) => {
    try {
      const conflictId = z.string().uuid().parse(req.params.conflictId);
      const body = resolveConflictSchema.parse(req.body);
      const context = getAuth(res);
      const out = await cloudFetch(`/conflicts/${conflictId}/resolve`, {
        method: "POST",
        body: JSON.stringify({ ...body, resolvedBy: `${context.user.fullName} (${hospitalId.slice(-4)})` })
      });
      res.status(out.status).json(out.body);
    } catch {
      res.status(503).json({ error: { code: "CLOUD_UNAVAILABLE", message: "Conflict resolution requires cloud connectivity" } });
    }
  });

  return router;
}

export function createCloudSyncRouter(pool: Pool, config: ServiceConfig): Router {
  const router = Router();
  const auth = requireAuth(pool, config);
  const getExpectedKey = () => deriveSyncKey(config);

  function authorizeMachineOrAdmin(req: import("express").Request, res: import("express").Response, next: import("express").NextFunction) {
    if (safeKeyEquals(req.header("x-edge-sync-key"), getExpectedKey())) {
      next();
      return;
    }
    auth(req, res, () => requireRoles("super_admin")(req, res, next));
  }

  // Idempotent Cloud Inbox implementing SYNC_DESIGN.md
  router.post("/events", async (req, res, next) => {
    try {
      if (!safeKeyEquals(req.header("x-edge-sync-key"), getExpectedKey())) {
        res.status(401).json({ error: { code: "INVALID_SYNC_KEY", message: "Edge synchronization authentication failed", requestId: req.id } });
        return;
      }

      const { events } = syncBatchSchema.parse(req.body);
      const client = await pool.connect();
      const acks: Array<{ eventId: string; outcome: "ACCEPTED" | "DUPLICATE" | "REJECTED" | "CONFLICT"; errorCode?: string; message?: string }> = [];
      let accepted = 0;

      try {
        await client.query("BEGIN");
        const touchedNodes = new Set<string>();

        for (const event of events) {
          touchedNodes.add(event.edgeNodeId);
          const computedHash = computePayloadHash(event.metadataSummary);
          const effectiveHash = event.payloadHash ?? computedHash;

          if (event.payloadHash && event.payloadHash !== computedHash) {
            acks.push({ eventId: event.eventId, outcome: "REJECTED", errorCode: "INVALID_PAYLOAD_HASH", message: "Payload hash mismatch" });
            continue;
          }

          // Check existing inbox entry for idempotency / tampering
          const existing = await client.query(
            "SELECT event_id, payload_hash, ack_status FROM edge_sync_events WHERE event_id = $1::uuid",
            [event.eventId]
          );
          if (existing.rowCount) {
            const storedHash = existing.rows[0].payload_hash?.trim();
            if (storedHash && storedHash !== effectiveHash) {
              await client.query(
                `INSERT INTO cloud_audit_logs (id, action, resource_type, resource_id, outcome, metadata, request_id)
                 VALUES ($1, 'sync.payload_tamper_detected', $2, $3, 'denied', $4::jsonb, $5)`,
                [randomUUID(), event.entityType, event.entityId, JSON.stringify({ eventId: event.eventId, hospitalId: event.hospitalId }), req.id]
              );
              await createCloudNotification(client, {
                hospitalId: event.hospitalId,
                edgeNodeId: event.edgeNodeId,
                category: "SYNC_FAILURE",
                severity: "CRITICAL",
                title: "Sync payload tamper detected",
                message: `Event ${event.eventId} reused with mismatched payload hash.`,
                resourceType: event.entityType,
                resourceId: event.entityId
              });
              acks.push({ eventId: event.eventId, outcome: "REJECTED", errorCode: "PAYLOAD_HASH_MISMATCH", message: "Event ID reused with different payload" });
            } else {
              acks.push({ eventId: event.eventId, outcome: "DUPLICATE" });
            }
            continue;
          }

          // Check aggregate versioning for conflicts (prevent silent overwrite)
          const agg = await client.query(
            "SELECT current_version, projection FROM sync_aggregates WHERE hospital_id = $1::uuid AND entity_type = $2 AND entity_id = $3::uuid FOR UPDATE",
            [event.hospitalId, event.entityType, event.entityId]
          );
          const currentVersion = agg.rowCount ? Number(agg.rows[0].current_version) : 0;
          const hasConflict =
            (agg.rowCount ?? 0) > 0 &&
            event.baseVersion != null &&
            (event.baseVersion !== currentVersion || event.recordVersion <= currentVersion);

          if (hasConflict) {
            await client.query(
              `INSERT INTO edge_sync_events (
                 event_id, hospital_id, edge_node_id, entity_type, entity_id, event_type,
                 schema_version, record_version, base_version, payload_hash, ack_status, correlation_id,
                 error_code, metadata_summary, occurred_at
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'CONFLICT',$11,'VERSION_CONFLICT',$12::jsonb,$13::timestamptz)`,
              [
                event.eventId, event.hospitalId, event.edgeNodeId, event.entityType, event.entityId, event.eventType,
                event.schemaVersion, event.recordVersion, event.baseVersion, effectiveHash, req.id ?? null,
                JSON.stringify(event.metadataSummary), event.occurredAt
              ]
            );
            await client.query(
              `INSERT INTO sync_conflicts (
                 id, event_id, hospital_id, edge_node_id, entity_type, entity_id,
                 current_version, incoming_version, base_version, current_snapshot, incoming_snapshot, reason
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12)`,
              [
                randomUUID(), event.eventId, event.hospitalId, event.edgeNodeId, event.entityType, event.entityId,
                currentVersion, event.recordVersion, event.baseVersion,
                JSON.stringify(agg.rows[0].projection ?? {}),
                JSON.stringify(event.metadataSummary),
                `Base version ${event.baseVersion} does not match cloud version ${currentVersion}`
              ]
            );
            await createCloudNotification(client, {
              hospitalId: event.hospitalId,
              edgeNodeId: event.edgeNodeId,
              category: "CONFLICT_ALERT",
              severity: "WARNING",
              title: `Version conflict: ${event.entityType}`,
              message: `Incoming v${event.recordVersion} (base v${event.baseVersion}) conflicts with cloud v${currentVersion}.`,
              resourceType: event.entityType,
              resourceId: event.entityId
            });
            acks.push({ eventId: event.eventId, outcome: "CONFLICT", errorCode: "VERSION_CONFLICT", message: `Expected base version ${currentVersion}, received ${event.baseVersion}` });
            continue;
          }

          // Accept event into inbox & update aggregate version projection
          await client.query(
            `INSERT INTO edge_sync_events (
               event_id, hospital_id, edge_node_id, entity_type, entity_id, event_type,
               schema_version, record_version, base_version, payload_hash, ack_status, correlation_id,
               metadata_summary, occurred_at
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'ACCEPTED',$11,$12::jsonb,$13::timestamptz)`,
            [
              event.eventId, event.hospitalId, event.edgeNodeId, event.entityType, event.entityId, event.eventType,
              event.schemaVersion, event.recordVersion, event.baseVersion ?? null, effectiveHash, req.id ?? null,
              JSON.stringify(event.metadataSummary), event.occurredAt
            ]
          );

          await client.query(
            `INSERT INTO sync_aggregates (hospital_id, entity_type, entity_id, current_version, last_event_id, projection, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6::jsonb,now())
             ON CONFLICT (hospital_id, entity_type, entity_id) DO UPDATE SET
               current_version = GREATEST(sync_aggregates.current_version, EXCLUDED.current_version),
               last_event_id = EXCLUDED.last_event_id,
               projection = EXCLUDED.projection,
               updated_at = now()`,
            [event.hospitalId, event.entityType, event.entityId, event.recordVersion, event.eventId, JSON.stringify(event.metadataSummary)]
          );

          // Route patient index projection (MPI) — NEVER auto-merge uncertain matches
          if (event.entityType === "patient" && (event.eventType === "patient.registered" || event.eventType === "patient.updated")) {
            const m = event.metadataSummary;
            const matchKey = typeof m.matchKey === "string" ? m.matchKey : null;
            const identifier = typeof m.patientIdentifier === "string" ? m.patientIdentifier : event.entityId.slice(0, 12);
            const initials = typeof m.displayInitials === "string" ? m.displayInitials : null;
            const birthYear = typeof m.birthYear === "number" ? m.birthYear : null;
            const gender = typeof m.gender === "string" ? m.gender : null;

            let globalPatientId: string = randomUUID();
            let identityStatus: "UNIQUE" | "VERIFIED" | "REVIEW_REQUIRED" = "UNIQUE";

            const existingSelf = await client.query(
              "SELECT global_patient_id, identity_status FROM global_patient_index WHERE hospital_id = $1::uuid AND local_patient_id = $2::uuid",
              [event.hospitalId, event.entityId]
            );
            if (existingSelf.rowCount) {
              globalPatientId = existingSelf.rows[0].global_patient_id;
              identityStatus = existingSelf.rows[0].identity_status;
            } else if (matchKey) {
              const candidate = await client.query(
                `SELECT global_patient_id, hospital_id, local_patient_id
                 FROM global_patient_index
                 WHERE match_key = $1 AND hospital_id <> $2::uuid
                 LIMIT 1`,
                [matchKey, event.hospitalId]
              );
              if (candidate.rowCount) {
                identityStatus = "REVIEW_REQUIRED";
                await client.query(
                  `INSERT INTO patient_identity_links (
                     id, global_patient_id, source_hospital_id, source_patient_id,
                     candidate_hospital_id, candidate_patient_id, match_reason, status
                   ) VALUES ($1,$2,$3,$4,$5,$6,'MATCH_KEY_DOB_CONTACT','PENDING_REVIEW')
                   ON CONFLICT DO NOTHING`,
                  [randomUUID(), candidate.rows[0].global_patient_id, candidate.rows[0].hospital_id, candidate.rows[0].local_patient_id, event.hospitalId, event.entityId]
                );
              }
            }

            await client.query(
              `INSERT INTO global_patient_index (
                 global_patient_id, hospital_id, local_patient_id, local_patient_identifier,
                 match_key, display_initials, birth_year, gender, identity_status, record_version, updated_at
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())
               ON CONFLICT (hospital_id, local_patient_id) DO UPDATE SET
                 match_key = COALESCE(EXCLUDED.match_key, global_patient_index.match_key),
                 display_initials = COALESCE(EXCLUDED.display_initials, global_patient_index.display_initials),
                 birth_year = COALESCE(EXCLUDED.birth_year, global_patient_index.birth_year),
                 gender = COALESCE(EXCLUDED.gender, global_patient_index.gender),
                 record_version = GREATEST(global_patient_index.record_version, EXCLUDED.record_version),
                 updated_at = now()`,
              [globalPatientId, event.hospitalId, event.entityId, identifier, matchKey, initials, birthYear, gender, identityStatus, event.recordVersion]
            );
          }

          // Route consent projection
          if (event.entityType === "consent") {
            const c = event.metadataSummary;
            await client.query(
              `INSERT INTO cloud_consents (
                 consent_id, source_hospital_id, local_patient_id, grantee_hospital_id,
                 scope, purpose, status, expires_at, version, updated_at
               ) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8::timestamptz,$9,now())
               ON CONFLICT (consent_id) DO UPDATE SET
                 status = EXCLUDED.status,
                 scope = EXCLUDED.scope,
                 expires_at = EXCLUDED.expires_at,
                 version = EXCLUDED.version,
                 updated_at = now()`,
              [
                c.consentId ?? event.entityId,
                c.sourceHospitalId ?? event.hospitalId,
                c.localPatientId,
                c.granteeHospitalId,
                JSON.stringify(c.scope ?? ["demographics"]),
                c.purpose ?? "treatment",
                c.status ?? "ACTIVE",
                c.expiresAt ?? null,
                event.recordVersion
              ]
            );
          }

          if (event.entityType === "appointment") {
            await createCloudNotification(client, {
              hospitalId: event.hospitalId,
              edgeNodeId: event.edgeNodeId,
              category: "APPOINTMENT_UPDATE",
              severity: "INFO",
              title: `Appointment event: ${event.eventType}`,
              message: `Appointment ${event.entityId.slice(0, 8)} status updated.`,
              resourceType: "appointment",
              resourceId: event.entityId
            });
          } else if (event.entityType === "emergency_case") {
            const urgency = typeof event.metadataSummary.urgencyCategory === "string" ? event.metadataSummary.urgencyCategory : "UNASSIGNED";
            await createCloudNotification(client, {
              hospitalId: event.hospitalId,
              edgeNodeId: event.edgeNodeId,
              category: "EMERGENCY_UPDATE",
              severity: urgency === "CRITICAL" ? "CRITICAL" : "INFO",
              title: `Emergency case: ${event.eventType}`,
              message: `Case ${event.entityId.slice(0, 8)} (urgency: ${urgency}).`,
              resourceType: "emergency_case",
              resourceId: event.entityId
            });
          }

          accepted += 1;
          acks.push({ eventId: event.eventId, outcome: "ACCEPTED" });
        }

        if (touchedNodes.size > 0) {
          await client.query("UPDATE edge_nodes SET last_heartbeat_at = now(), updated_at = now() WHERE id = ANY($1::uuid[])", [Array.from(touchedNodes)]);
        }

        await client.query("COMMIT");
        res.status(200).json({ received: events.length, accepted, acks });
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      next(error);
    }
  });

  router.get("/events", authorizeMachineOrAdmin, async (req, res, next) => {
    try {
      const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 50) || 50));
      const result = await pool.query(
        `SELECT event_id, hospital_id, edge_node_id, entity_type, entity_id, event_type,
                schema_version, record_version, base_version, ack_status, error_code,
                metadata_summary, occurred_at, received_at
         FROM edge_sync_events ORDER BY received_at DESC LIMIT $1`,
        [limit]
      );
      res.json({ data: result.rows });
    } catch (error) {
      next(error);
    }
  });

  router.get("/conflicts", authorizeMachineOrAdmin, async (req, res, next) => {
    try {
      const hospitalFilter = typeof req.query.hospitalId === "string" && req.query.hospitalId ? z.string().uuid().parse(req.query.hospitalId) : null;
      const values: unknown[] = [];
      const where = hospitalFilter ? (values.push(hospitalFilter), "WHERE hospital_id = $1::uuid") : "";
      const result = await pool.query(
        `SELECT * FROM sync_conflicts ${where} ORDER BY created_at DESC LIMIT 100`,
        values
      );
      res.json({ data: result.rows });
    } catch (error) {
      next(error);
    }
  });

  router.post("/conflicts/:conflictId/resolve", authorizeMachineOrAdmin, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const conflictId = z.string().uuid().parse(req.params.conflictId);
      const body = resolveConflictSchema.extend({ resolvedBy: z.string().max(160).optional() }).parse(req.body);
      await client.query("BEGIN");
      const updated = await client.query(
        `UPDATE sync_conflicts
         SET status = $1, resolution_note = $2, resolved_by = $3, resolved_at = now()
         WHERE id = $4::uuid AND status = 'OPEN'
         RETURNING *`,
        [body.decision, body.resolutionNote, body.resolvedBy ?? "super_admin", conflictId]
      );
      if (!updated.rowCount) {
        await client.query("ROLLBACK");
        res.status(404).json({ error: { code: "NOT_FOUND", message: "Open conflict not found" } });
        return;
      }
      await client.query(
        `INSERT INTO cloud_audit_logs (id, action, resource_type, resource_id, outcome, metadata, request_id)
         VALUES ($1, 'sync.conflict_resolved', 'sync_conflict', $2, 'success', $3::jsonb, $4)`,
        [randomUUID(), conflictId, JSON.stringify({ decision: body.decision, resolutionNote: body.resolutionNote, resolvedBy: body.resolvedBy ?? "super_admin" }), req.id]
      );
      await createCloudNotification(client, {
        hospitalId: updated.rows[0].hospital_id,
        category: "ADMIN_UPDATE",
        severity: "INFO",
        title: `Conflict ${body.decision.toLowerCase()}`,
        message: `Conflict ${conflictId.slice(0, 8)} marked ${body.decision} by ${body.resolvedBy ?? "super_admin"}.`,
        resourceType: "sync_conflict",
        resourceId: conflictId
      });
      await client.query("COMMIT");
      res.json({ conflict: updated.rows[0] });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      next(error);
    } finally {
      client.release();
    }
  });

  // Cross-hospital MPI search (minimal non-PHI index only)
  router.get("/mpi/search", authorizeMachineOrAdmin, async (req, res, next) => {
    try {
      const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
      const excludeHospitalId = typeof req.query.excludeHospitalId === "string" && req.query.excludeHospitalId
        ? z.string().uuid().parse(req.query.excludeHospitalId)
        : null;
      const values: unknown[] = [];
      const clauses: string[] = [];
      if (excludeHospitalId) {
        values.push(excludeHospitalId);
        clauses.push(`g.hospital_id <> $${values.length}::uuid`);
      }
      if (q) {
        values.push(`%${q}%`);
        clauses.push(`(g.local_patient_identifier ILIKE $${values.length} OR COALESCE(g.display_initials, '') ILIKE $${values.length} OR COALESCE(g.match_key, '') = $${values.length + 1})`);
        values.push(q);
      }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      const result = await pool.query(
        `SELECT g.global_patient_id, g.hospital_id, COALESCE(h.name, g.hospital_id::text) AS hospital_name,
                g.local_patient_id, g.local_patient_identifier, g.display_initials,
                g.birth_year, g.gender, g.identity_status, g.record_version, g.updated_at
         FROM global_patient_index g
         LEFT JOIN hospitals h ON h.id = g.hospital_id
         ${where}
         ORDER BY g.updated_at DESC LIMIT 50`,
        values
      );
      res.json({ data: result.rows });
    } catch (error) {
      next(error);
    }
  });

  router.get("/mpi/duplicates", authorizeMachineOrAdmin, async (_req, res, next) => {
    try {
      const result = await pool.query("SELECT * FROM patient_identity_links ORDER BY created_at DESC LIMIT 50");
      res.json({ data: result.rows });
    } catch (error) {
      next(error);
    }
  });

  router.post("/mpi/duplicates/:linkId/review", authorizeMachineOrAdmin, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const linkId = z.string().uuid().parse(req.params.linkId);
      const { decision } = reviewDuplicateSchema.parse(req.body);
      await client.query("BEGIN");
      const updated = await client.query(
        `UPDATE patient_identity_links SET status = $1, reviewed_by = 'reviewer', reviewed_at = now()
         WHERE id = $2::uuid RETURNING *`,
        [decision, linkId]
      );
      if (!updated.rowCount) {
        await client.query("ROLLBACK");
        res.status(404).json({ error: { code: "NOT_FOUND", message: "Identity link review item not found" } });
        return;
      }
      const row = updated.rows[0];
      if (decision === "LINKED") {
        await client.query(
          "UPDATE global_patient_index SET global_patient_id = $1::uuid, identity_status = 'VERIFIED' WHERE hospital_id = $2::uuid AND local_patient_id = $3::uuid",
          [row.global_patient_id, row.candidate_hospital_id, row.candidate_patient_id]
        );
      } else {
        await client.query(
          "UPDATE global_patient_index SET identity_status = 'UNIQUE' WHERE hospital_id = $1::uuid AND local_patient_id = $2::uuid",
          [row.candidate_hospital_id, row.candidate_patient_id]
        );
      }
      await client.query("COMMIT");
      res.json({ link: updated.rows[0] });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      next(error);
    } finally {
      client.release();
    }
  });

  // Consent-controlled cross-hospital record exchange broker
  router.post("/exchange/request", authorizeMachineOrAdmin, async (req, res, next) => {
    try {
      const input = exchangeRequestSchema.parse(req.body);
      const log = async (outcome: "GRANTED" | "DENIED", grantedScope: string[], denialReason: string | null) => {
        await pool.query(
          `INSERT INTO record_exchange_logs (
             id, requesting_hospital_id, requesting_user_id, requesting_user_role,
             source_hospital_id, local_patient_id, purpose, requested_scope, granted_scope, outcome, denial_reason
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11)`,
          [
            randomUUID(), input.requestingHospitalId, input.requestingUserId, input.requestingUserRole,
            input.sourceHospitalId, input.localPatientId, input.purpose,
            JSON.stringify(input.requestedScope), JSON.stringify(grantedScope), outcome, denialReason
          ]
        );
      };

      const consent = await pool.query(
        `SELECT consent_id, scope FROM cloud_consents
         WHERE source_hospital_id = $1::uuid AND local_patient_id = $2::uuid
           AND grantee_hospital_id = $3::uuid AND status = 'ACTIVE'
           AND (expires_at IS NULL OR expires_at > now())
           AND lower(purpose) = lower($4)
         ORDER BY updated_at DESC LIMIT 1`,
        [input.sourceHospitalId, input.localPatientId, input.requestingHospitalId, input.purpose]
      );
      if (!consent.rowCount) {
        await log("DENIED", [], "NO_ACTIVE_CONSENT");
        res.status(403).json({ error: { code: "CONSENT_REQUIRED", message: "No active consent covers this hospital, patient, and purpose" } });
        return;
      }

      const grantedScope = input.requestedScope.filter((s) => ((consent.rows[0].scope as string[]) ?? []).includes(s));
      if (!grantedScope.length) {
        await log("DENIED", [], "SCOPE_NOT_PERMITTED");
        res.status(403).json({ error: { code: "SCOPE_NOT_PERMITTED", message: "Requested record categories are outside active consent scope" } });
        return;
      }

      const sourceUrl = config.edgeEndpoints?.[input.sourceHospitalId];
      if (!sourceUrl) {
        await log("DENIED", [], "SOURCE_EDGE_NOT_CONFIGURED");
        res.status(502).json({ error: { code: "SOURCE_EDGE_UNREACHABLE", message: "Source hospital edge endpoint is not configured" } });
        return;
      }

      const edgeResponse = await fetch(`${sourceUrl.replace(/\/+$/, "")}/api/v1/edge/internal/exchange-fetch`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-edge-sync-key": getExpectedKey() },
        body: JSON.stringify({
          localPatientId: input.localPatientId,
          granteeHospitalId: input.requestingHospitalId,
          purpose: input.purpose,
          permittedScope: grantedScope
        }),
        signal: AbortSignal.timeout(5000)
      });

      const edgeBody = await edgeResponse.json().catch(() => ({}));
      if (!edgeResponse.ok) {
        await log("DENIED", [], `SOURCE_EDGE_HTTP_${edgeResponse.status}`);
        res.status(edgeResponse.status).json(edgeBody);
        return;
      }

      await log("GRANTED", grantedScope, null);
      res.json({ exchangeOutcome: "GRANTED", consentId: consent.rows[0].consent_id, grantedScope, record: edgeBody });
    } catch (error) {
      next(error);
    }
  });

  router.get("/exchange/logs", authorizeMachineOrAdmin, async (req, res, next) => {
    try {
      const hospitalId = typeof req.query.hospitalId === "string" && req.query.hospitalId ? z.string().uuid().parse(req.query.hospitalId) : null;
      const values: unknown[] = [];
      const where = hospitalId ? (values.push(hospitalId), "WHERE requesting_hospital_id = $1::uuid OR source_hospital_id = $1::uuid") : "";
      const result = await pool.query(`SELECT * FROM record_exchange_logs ${where} ORDER BY created_at DESC LIMIT 100`, values);
      res.json({ data: result.rows });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
