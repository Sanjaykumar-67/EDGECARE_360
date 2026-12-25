import type { Pool } from "pg";
import type { ServiceConfig } from "../config.js";
import { computeBackoffSeconds, computePayloadHash, deriveSyncKey } from "./outbox.js";

export type ConnectivityStatus = "ONLINE" | "OFFLINE" | "UNKNOWN";

export interface SyncStatusSnapshot {
  edgeNodeId: string;
  hospitalId: string;
  hospitalName: string;
  connectivityStatus: ConnectivityStatus;
  lastCheckedAt: string | null;
  lastOnlineAt: string | null;
  lastOfflineAt: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  cloudConfigured: boolean;
  oldestPendingAgeSeconds: number | null;
  outbox: {
    pending: number;
    processing: number;
    synced: number;
    failed: number;
    conflict: number;
  };
}

interface AckItem {
  eventId: string;
  outcome: "ACCEPTED" | "DUPLICATE" | "REJECTED" | "CONFLICT";
  errorCode?: string;
  message?: string;
}

/**
 * Background worker that monitors cloud reachability, recovers stale leases on restart,
 * and drains pending local outbox events using bounded exponential backoff and per-event acks.
 */
export class EdgeSyncWorker {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private stopped = false;

  constructor(
    private readonly pool: Pool,
    private readonly config: ServiceConfig,
    private readonly logger?: { info: (obj: unknown, msg: string) => void; warn: (obj: unknown, msg: string) => void }
  ) {}

  async initState(): Promise<void> {
    if (!this.config.edgeNodeId || !this.config.hospitalId) return;
    await this.pool.query(
      `INSERT INTO sync_state (edge_node_id, hospital_id, connectivity_status)
       VALUES ($1::uuid, $2::uuid, 'UNKNOWN')
       ON CONFLICT (edge_node_id) DO NOTHING`,
      [this.config.edgeNodeId, this.config.hospitalId]
    );
    // Recover any in-flight PROCESSING rows whose lease expired before a process restart.
    await this.pool.query(
      `UPDATE sync_outbox
       SET status = 'PENDING', lease_until = NULL, next_retry_at = now()
       WHERE hospital_id = $1::uuid AND status = 'PROCESSING' AND (lease_until IS NULL OR lease_until <= now())`,
      [this.config.hospitalId]
    );
  }

  async checkConnectivity(): Promise<ConnectivityStatus> {
    if (!this.config.edgeNodeId || !this.config.hospitalId) return "UNKNOWN";
    if (!this.config.cloudApiUrl) {
      await this.updateState("OFFLINE", "CLOUD_API_URL is not configured");
      return "OFFLINE";
    }
    try {
      const response = await fetch(`${this.config.cloudApiUrl}/api/v1/health`, {
        signal: AbortSignal.timeout(2500)
      });
      if (response.ok) {
        await this.updateState("ONLINE", null);
        return "ONLINE";
      }
      await this.updateState("OFFLINE", `Cloud health returned HTTP ${response.status}`);
      return "OFFLINE";
    } catch (error) {
      const message = error instanceof Error ? error.message : "Cloud unreachable";
      await this.updateState("OFFLINE", message.slice(0, 500));
      return "OFFLINE";
    }
  }

  private async updateState(status: ConnectivityStatus, error: string | null, synced = false): Promise<void> {
    await this.pool.query(
      `INSERT INTO sync_state (
         edge_node_id, hospital_id, connectivity_status, last_checked_at,
         last_online_at, last_offline_at, last_sync_at, last_error, updated_at
       )
       VALUES (
         $1::uuid, $2::uuid, $3::varchar, now(),
         CASE WHEN $3::varchar = 'ONLINE' THEN now() ELSE NULL END,
         CASE WHEN $3::varchar = 'OFFLINE' THEN now() ELSE NULL END,
         CASE WHEN $5::boolean THEN now() ELSE NULL END,
         $4::text, now()
       )
       ON CONFLICT (edge_node_id) DO UPDATE SET
         connectivity_status = EXCLUDED.connectivity_status,
         last_checked_at = now(),
         last_online_at = CASE WHEN EXCLUDED.connectivity_status = 'ONLINE' THEN now() ELSE sync_state.last_online_at END,
         last_offline_at = CASE WHEN EXCLUDED.connectivity_status = 'OFFLINE' THEN now() ELSE sync_state.last_offline_at END,
         last_sync_at = CASE WHEN $5::boolean THEN now() ELSE sync_state.last_sync_at END,
         last_error = EXCLUDED.last_error,
         updated_at = now()`,
      [this.config.edgeNodeId, this.config.hospitalId, status, error, synced]
    );
  }

  async processPendingBatch(): Promise<{ synced: number; failed: number; conflicted: number }> {
    if (!this.config.cloudApiUrl || !this.config.edgeNodeId || !this.config.hospitalId) {
      return { synced: 0, failed: 0, conflicted: 0 };
    }

    const client = await this.pool.connect();
    let claimed: Array<{
      id: string;
      hospital_id: string;
      edge_node_id: string;
      entity_type: string;
      entity_id: string;
      event_type: string;
      schema_version: number;
      record_version: number;
      base_version: number | null;
      payload: Record<string, unknown>;
      payload_hash: string | null;
      created_at: Date;
      attempts: number;
    }> = [];

    try {
      await client.query("BEGIN");
      const result = await client.query(
        `SELECT id, hospital_id, edge_node_id, entity_type, entity_id, event_type,
                schema_version, record_version, base_version, payload, payload_hash, created_at, attempts
         FROM sync_outbox
         WHERE hospital_id = $1::uuid
           AND status = 'PENDING' AND next_retry_at <= now()
         ORDER BY created_at ASC
         LIMIT 25
         FOR UPDATE SKIP LOCKED`,
        [this.config.hospitalId]
      );
      if (!result.rowCount) {
        await client.query("COMMIT");
        return { synced: 0, failed: 0, conflicted: 0 };
      }
      claimed = result.rows;
      await client.query(
        `UPDATE sync_outbox
         SET status = 'PROCESSING', attempts = attempts + 1, lease_until = now() + interval '30 seconds'
         WHERE id = ANY($1::uuid[])`,
        [claimed.map((row) => row.id)]
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }

    try {
      const response = await fetch(`${this.config.cloudApiUrl}/api/v1/sync/events`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-edge-sync-key": deriveSyncKey(this.config)
        },
        body: JSON.stringify({
          events: claimed.map((row) => ({
            eventId: row.id,
            hospitalId: row.hospital_id,
            edgeNodeId: row.edge_node_id,
            entityType: row.entity_type,
            entityId: row.entity_id,
            eventType: row.event_type,
            schemaVersion: Number(row.schema_version ?? 1),
            recordVersion: Number(row.record_version ?? 1),
            baseVersion: row.base_version == null ? null : Number(row.base_version),
            payloadHash: row.payload_hash?.trim() || computePayloadHash(row.payload ?? {}),
            metadataSummary: row.payload ?? {},
            occurredAt: new Date(row.created_at).toISOString()
          }))
        }),
        signal: AbortSignal.timeout(5000)
      });

      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        const text = await response.text().catch(() => "");
        await this.pool.query(
          `UPDATE sync_outbox
           SET status = 'FAILED', lease_until = NULL, ack_status = 'REJECTED',
               last_error_code = $2, last_error = $3
           WHERE id = ANY($1::uuid[])`,
          [claimed.map((r) => r.id), `HTTP_${response.status}`, (text || `Permanent rejection HTTP ${response.status}`).slice(0, 500)]
        );
        return { synced: 0, failed: claimed.length, conflicted: 0 };
      }

      if (!response.ok) {
        throw new Error(`Transient cloud response HTTP ${response.status}`);
      }

      const body = (await response.json()) as { acks?: AckItem[] };
      const ackMap = new Map((body.acks ?? []).map((a) => [a.eventId, a]));

      let synced = 0;
      let failed = 0;
      let conflicted = 0;

      for (const row of claimed) {
        const ack = ackMap.get(row.id) ?? { eventId: row.id, outcome: "ACCEPTED" as const };
        if (ack.outcome === "ACCEPTED" || ack.outcome === "DUPLICATE") {
          synced += 1;
          await this.pool.query(
            `UPDATE sync_outbox
             SET status = 'SYNCED', lease_until = NULL, ack_status = $2,
                 synced_at = now(), acknowledged_at = now(), last_error = NULL, last_error_code = NULL
             WHERE id = $1::uuid`,
            [row.id, ack.outcome]
          );
        } else if (ack.outcome === "CONFLICT") {
          conflicted += 1;
          await this.pool.query(
            `UPDATE sync_outbox
             SET status = 'CONFLICT', lease_until = NULL, ack_status = 'CONFLICT',
                 acknowledged_at = now(), last_error_code = $2, last_error = $3
             WHERE id = $1::uuid`,
            [row.id, ack.errorCode ?? "VERSION_CONFLICT", (ack.message ?? "Version conflict detected on cloud").slice(0, 500)]
          );
        } else {
          failed += 1;
          await this.pool.query(
            `UPDATE sync_outbox
             SET status = 'FAILED', lease_until = NULL, ack_status = 'REJECTED',
                 acknowledged_at = now(), last_error_code = $2, last_error = $3
             WHERE id = $1::uuid`,
            [row.id, ack.errorCode ?? "REJECTED", (ack.message ?? "Event rejected by cloud").slice(0, 500)]
          );
        }
      }

      await this.updateState("ONLINE", null, synced > 0);
      this.logger?.info({ synced, failed, conflicted, hospitalId: this.config.hospitalId }, "Processed edge sync batch");
      return { synced, failed, conflicted };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Sync delivery failed";
      // Return events to PENDING with bounded exponential backoff + jitter.
      for (const row of claimed) {
        const delaySec = computeBackoffSeconds(Number(row.attempts) + 1);
        await this.pool.query(
          `UPDATE sync_outbox
           SET status = 'PENDING', lease_until = NULL,
               last_error_code = 'NETWORK_RETRY', last_error = $2,
               next_retry_at = now() + ($3 * interval '1 second')
           WHERE id = $1::uuid`,
          [row.id, message.slice(0, 500), delaySec]
        );
      }
      await this.updateState("OFFLINE", message.slice(0, 500));
      this.logger?.warn({ count: claimed.length, err: message }, "Cloud unavailable; outbox events backed off locally");
      return { synced: 0, failed: 0, conflicted: 0 };
    }
  }

  async runOnce(): Promise<SyncStatusSnapshot> {
    if (!this.running && !this.stopped) {
      this.running = true;
      try {
        await this.initState();
        const status = await this.checkConnectivity();
        if (status === "ONLINE") {
          await this.processPendingBatch();
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Sync worker tick failed";
        this.logger?.warn({ err: message }, "Edge sync worker iteration failed");
      } finally {
        this.running = false;
      }
    }
    return this.getStatus();
  }

  async getStatus(): Promise<SyncStatusSnapshot> {
    const [stateRes, countsRes] = await Promise.all([
      this.pool.query(
        `SELECT connectivity_status, last_checked_at, last_online_at, last_offline_at, last_sync_at, last_error
         FROM sync_state WHERE edge_node_id = $1::uuid`,
        [this.config.edgeNodeId]
      ),
      this.pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'PENDING')::int AS pending,
           COUNT(*) FILTER (WHERE status = 'PROCESSING')::int AS processing,
           COUNT(*) FILTER (WHERE status = 'SYNCED')::int AS synced,
           COUNT(*) FILTER (WHERE status = 'FAILED')::int AS failed,
           COUNT(*) FILTER (WHERE status = 'CONFLICT')::int AS conflict,
           EXTRACT(EPOCH FROM (now() - MIN(created_at) FILTER (WHERE status = 'PENDING')))::int AS oldest_pending_age
         FROM sync_outbox WHERE hospital_id = $1::uuid`,
        [this.config.hospitalId]
      )
    ]);
    const s = stateRes.rows[0];
    const c = countsRes.rows[0] ?? {};
    return {
      edgeNodeId: this.config.edgeNodeId ?? "",
      hospitalId: this.config.hospitalId ?? "",
      hospitalName: this.config.hospitalName ?? "",
      connectivityStatus: (s?.connectivity_status as ConnectivityStatus) ?? "UNKNOWN",
      lastCheckedAt: s?.last_checked_at ? new Date(s.last_checked_at).toISOString() : null,
      lastOnlineAt: s?.last_online_at ? new Date(s.last_online_at).toISOString() : null,
      lastOfflineAt: s?.last_offline_at ? new Date(s.last_offline_at).toISOString() : null,
      lastSyncAt: s?.last_sync_at ? new Date(s.last_sync_at).toISOString() : null,
      lastError: s?.last_error ?? null,
      cloudConfigured: Boolean(this.config.cloudApiUrl),
      oldestPendingAgeSeconds: c.oldest_pending_age ?? null,
      outbox: {
        pending: c.pending ?? 0,
        processing: c.processing ?? 0,
        synced: c.synced ?? 0,
        failed: c.failed ?? 0,
        conflict: c.conflict ?? 0
      }
    };
  }

  start(): void {
    if (this.timer || this.config.role !== "edge") return;
    const interval = this.config.edgeSyncIntervalMs ?? 10_000;
    void this.runOnce();
    this.timer = setInterval(() => {
      void this.runOnce();
    }, interval);
    this.timer.unref();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
