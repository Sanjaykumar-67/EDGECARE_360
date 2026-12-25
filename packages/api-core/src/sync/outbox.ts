import { createHash, createHmac, randomUUID } from "node:crypto";
import type { ServiceConfig } from "../config.js";

export interface OutboxEventInput {
  entityType:
    | "patient"
    | "appointment"
    | "doctor_availability"
    | "encounter"
    | "prescription"
    | "lab_report"
    | "discharge_summary"
    | "consent"
    | "emergency_case"
    | "ward"
    | "bed"
    | "admission"
    | "bed_transfer"
    | "staff_shift";
  entityId: string;
  eventType: string;
  schemaVersion?: number;
  recordVersion?: number;
  baseVersion?: number | null;
  /** Non-PHI metadata summary only; clinical records remain strictly edge-local. */
  payload?: Record<string, unknown>;
}

/** Canonical deterministic JSON SHA-256 payload hash for integrity & idempotency verification. */
export function computePayloadHash(payload: Record<string, unknown>): string {
  const canonical = JSON.stringify(payload, Object.keys(payload).sort());
  return createHash("sha256").update(canonical).digest("hex");
}

/** Computes a privacy-preserving patient identity match hash from verified non-name attributes. */
export function computePatientMatchKey(input: {
  dateOfBirth?: string | null;
  gender?: string | null;
  phone?: string | null;
  email?: string | null;
}): string | null {
  const dob = input.dateOfBirth?.trim();
  const gender = input.gender?.trim().toLowerCase();
  const contact = (input.email?.trim().toLowerCase() || input.phone?.replace(/\D/g, "")) ?? "";
  if (!dob || !contact) return null;
  return createHash("sha256").update(`v1|${dob}|${gender ?? "unknown"}|${contact}`).digest("hex");
}

/** Derives a stable edge-to-cloud sync key without exposing the JWT signing secret directly. */
export function deriveSyncKey(config: ServiceConfig): string {
  if (config.edgeSyncKey) return config.edgeSyncKey;
  return createHmac("sha256", config.authJwtSecret).update("edgecare-360-edge-sync-v1").digest("hex");
}

/** Bounded exponential backoff with jitter (in seconds) for transient sync delivery failures. */
export function computeBackoffSeconds(attempts: number, baseSeconds = 5, maxSeconds = 300): number {
  const exp = Math.min(maxSeconds, baseSeconds * Math.pow(2, Math.max(0, attempts - 1)));
  const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(exp * 0.2)));
  return Math.min(maxSeconds, exp + jitter);
}

/**
 * Inserts an immutable synchronization event into the local hospital edge outbox.
 * Always pass the active transaction client so the business write and outbox event commit atomically.
 */
export async function enqueueOutboxEvent(
  client: { query: (sql: string, values?: unknown[]) => Promise<unknown> },
  config: ServiceConfig,
  input: OutboxEventInput
): Promise<string> {
  if (!config.hospitalId || !config.edgeNodeId) {
    throw new Error("enqueueOutboxEvent requires edge hospitalId and edgeNodeId configuration");
  }
  const eventId = randomUUID();
  const payload = input.payload ?? {};
  const payloadHash = computePayloadHash(payload);
  const schemaVersion = input.schemaVersion ?? 1;
  const recordVersion = input.recordVersion ?? 1;
  const baseVersion = input.baseVersion ?? null;

  await client.query(
    `INSERT INTO sync_outbox (
       id, hospital_id, edge_node_id, entity_type, entity_id, event_type,
       schema_version, record_version, base_version, payload, payload_hash, status
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, 'PENDING')`,
    [
      eventId,
      config.hospitalId,
      config.edgeNodeId,
      input.entityType,
      input.entityId,
      input.eventType,
      schemaVersion,
      recordVersion,
      baseVersion,
      JSON.stringify(payload),
      payloadHash
    ]
  );
  return eventId;
}
