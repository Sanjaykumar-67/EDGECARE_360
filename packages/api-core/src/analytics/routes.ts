import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import type { Pool, PoolClient } from "pg";
import type { ServiceConfig } from "../config.js";
import { requireAuth, requireRoles } from "../auth/middleware.js";

export type NotificationCategory =
  | "APPOINTMENT_UPDATE"
  | "EMERGENCY_UPDATE"
  | "SYNC_FAILURE"
  | "EDGE_DISCONNECTED"
  | "CONFLICT_ALERT"
  | "ADMIN_UPDATE";

export async function createCloudNotification(
  db: Pool | PoolClient,
  input: {
    hospitalId?: string | null;
    edgeNodeId?: string | null;
    category: NotificationCategory;
    severity: "INFO" | "WARNING" | "CRITICAL";
    title: string;
    message: string;
    resourceType?: string | null;
    resourceId?: string | null;
  }
): Promise<void> {
  await db.query(
    `INSERT INTO notifications (
       id, hospital_id, edge_node_id, category, severity, title, message, resource_type, resource_id
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      randomUUID(),
      input.hospitalId ?? null,
      input.edgeNodeId ?? null,
      input.category,
      input.severity,
      input.title.slice(0, 200),
      input.message.slice(0, 1000),
      input.resourceType ?? null,
      input.resourceId ?? null
    ]
  );
}

const rangeSchema = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional()
});

function resolveRange(query: Record<string, unknown>): { from: string; to: string } {
  const parsed = rangeSchema.parse({
    from: typeof query.from === "string" && query.from ? query.from : undefined,
    to: typeof query.to === "string" && query.to ? query.to : undefined
  });
  const to = parsed.to ? new Date(parsed.to) : new Date();
  const from = parsed.from ? new Date(parsed.from) : new Date(to.getTime() - 30 * 86_400_000);
  if (from.getTime() >= to.getTime()) {
    throw new Error("Start date must be before end date");
  }
  return { from: from.toISOString(), to: to.toISOString() };
}

function csvEscape(value: unknown): string {
  const s = String(value ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

const EDGE_OFFLINE_THRESHOLD_SECONDS = 60;

export function createCloudAnalyticsRouter(pool: Pool, config: ServiceConfig): Router {
  const router = Router();
  const auth = requireAuth(pool, config);
  const adminOnly = [auth, requireRoles("super_admin")];

  async function detectDisconnectedEdges(): Promise<Array<{ id: string; hospital_id: string; display_name: string; status: string; last_heartbeat_at: string | null; connectivity: "ONLINE" | "OFFLINE" }>> {
    const nodes = await pool.query(
      `SELECT id, hospital_id, node_code, display_name, status, last_heartbeat_at
       FROM edge_nodes ORDER BY display_name ASC`
    );
    const out: Array<{ id: string; hospital_id: string; display_name: string; status: string; last_heartbeat_at: string | null; connectivity: "ONLINE" | "OFFLINE" }> = [];
    const now = Date.now();
    for (const row of nodes.rows) {
      const lastMs = row.last_heartbeat_at ? Date.parse(row.last_heartbeat_at) : 0;
      const isOnline = lastMs > 0 && now - lastMs <= EDGE_OFFLINE_THRESHOLD_SECONDS * 1000;
      const connectivity: "ONLINE" | "OFFLINE" = isOnline ? "ONLINE" : "OFFLINE";
      out.push({
        id: row.id,
        hospital_id: row.hospital_id,
        display_name: row.display_name,
        status: row.status,
        last_heartbeat_at: row.last_heartbeat_at ? new Date(row.last_heartbeat_at).toISOString() : null,
        connectivity
      });
      if (!isOnline && row.status === "active") {
        // Deduplicate: do not spam repeated alerts for the same node within 10 minutes
        const existing = await pool.query(
          `SELECT 1 FROM notifications
           WHERE category = 'EDGE_DISCONNECTED' AND edge_node_id = $1::uuid
             AND created_at > now() - interval '10 minutes' LIMIT 1`,
          [row.id]
        );
        if (!existing.rowCount) {
          await createCloudNotification(pool, {
            hospitalId: row.hospital_id,
            edgeNodeId: row.id,
            category: "EDGE_DISCONNECTED",
            severity: "WARNING",
            title: `Edge node offline: ${row.display_name}`,
            message: `No heartbeat received from ${row.display_name} within ${EDGE_OFFLINE_THRESHOLD_SECONDS}s.`,
            resourceType: "edge_node",
            resourceId: row.id
          });
        }
      }
    }
    return out;
  }

  async function computeOverview(from: string, to: string) {
    const [
      hospitalsRes,
      patientsRes,
      syncRes,
      deptRes,
      conflictsRes,
      exchangeRes,
      consentsRes,
      bedAggRes,
      edgeNodes
    ] = await Promise.all([
      pool.query(`
        SELECT id, code, name, status FROM hospitals
        UNION
        SELECT DISTINCT e.hospital_id AS id, LEFT(e.hospital_id::text, 8) AS code, CONCAT('Edge ', RIGHT(e.hospital_id::text, 4)) AS name, 'active' AS status
        FROM edge_sync_events e
        WHERE NOT EXISTS (SELECT 1 FROM hospitals h WHERE h.id = e.hospital_id)
        ORDER BY name ASC`),
      pool.query(`SELECT hospital_id, COUNT(*)::int AS total_patients FROM global_patient_index GROUP BY hospital_id`),
      pool.query(
        `SELECT
           hospital_id,
           COUNT(*) FILTER (WHERE ack_status = 'ACCEPTED')::int AS synced_events,
           COUNT(*) FILTER (WHERE ack_status = 'REJECTED')::int AS failed_events,
           COUNT(*) FILTER (WHERE ack_status = 'CONFLICT')::int AS conflict_events,
           COUNT(*) FILTER (WHERE entity_type = 'appointment' AND event_type = 'appointment.created')::int AS appointments_total,
           COUNT(*) FILTER (WHERE entity_type = 'admission' AND event_type = 'admission.created')::int AS admissions_total,
           COUNT(*) FILTER (WHERE entity_type = 'emergency_case' AND event_type = 'emergency_case.created')::int AS emergency_cases_total,
           COALESCE(ROUND(AVG(GREATEST(0, EXTRACT(EPOCH FROM (received_at - occurred_at))))::numeric, 2), 0)::float AS avg_sync_delay_seconds
         FROM edge_sync_events
         WHERE received_at >= $1::timestamptz AND received_at <= $2::timestamptz
         GROUP BY hospital_id`,
        [from, to]
      ),
      pool.query(
        `SELECT
           hospital_id,
           COALESCE(metadata_summary->>'departmentId', 'unassigned') AS department_id,
           COUNT(*)::int AS event_count
         FROM edge_sync_events
         WHERE received_at >= $1::timestamptz AND received_at <= $2::timestamptz
           AND entity_type IN ('appointment','emergency_case')
         GROUP BY hospital_id, COALESCE(metadata_summary->>'departmentId', 'unassigned')
         ORDER BY event_count DESC LIMIT 30`,
        [from, to]
      ),
      pool.query(`SELECT COUNT(*) FILTER (WHERE status = 'OPEN')::int AS open_conflicts, COUNT(*)::int AS total_conflicts FROM sync_conflicts`),
      pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE outcome = 'GRANTED')::int AS granted,
           COUNT(*) FILTER (WHERE outcome = 'DENIED')::int AS denied
         FROM record_exchange_logs
         WHERE created_at >= $1::timestamptz AND created_at <= $2::timestamptz`,
        [from, to]
      ),
      pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'ACTIVE')::int AS active_consents,
           COUNT(*) FILTER (WHERE status = 'REVOKED')::int AS revoked_consents
         FROM cloud_consents`
      ),
      pool.query(
        `SELECT
           hospital_id,
           COUNT(*)::int AS total_beds,
           COUNT(*) FILTER (WHERE projection->>'status' = 'OCCUPIED')::int AS occupied_beds
         FROM sync_aggregates
         WHERE entity_type = 'bed'
         GROUP BY hospital_id`
      ),
      detectDisconnectedEdges()
    ]);

    const patientMap = new Map(patientsRes.rows.map((r) => [r.hospital_id, Number(r.total_patients)]));
    const syncMap = new Map(syncRes.rows.map((r) => [r.hospital_id, r]));
    const bedMap = new Map(bedAggRes.rows.map((r) => [r.hospital_id, r]));
    const nodeMap = new Map(edgeNodes.map((n) => [n.hospital_id, n]));

    const hospitalMetrics = hospitalsRes.rows.map((h) => {
      const s = syncMap.get(h.id);
      const b = bedMap.get(h.id);
      const n = nodeMap.get(h.id);
      const totalBeds = b ? Number(b.total_beds) : 0;
      const occupiedBeds = b ? Number(b.occupied_beds) : 0;
      return {
        hospitalId: h.id,
        hospitalCode: h.code,
        hospitalName: h.name,
        status: h.status,
        edgeConnectivity: n?.connectivity ?? "OFFLINE",
        lastHeartbeatAt: n?.last_heartbeat_at ?? null,
        totalPatients: patientMap.get(h.id) ?? 0,
        appointments: s ? Number(s.appointments_total) : 0,
        admissions: s ? Number(s.admissions_total) : 0,
        emergencyCases: s ? Number(s.emergency_cases_total) : 0,
        totalBeds,
        occupiedBeds,
        bedOccupancyPercent: totalBeds > 0 ? Math.round((occupiedBeds / totalBeds) * 100) : 0,
        syncedEvents: s ? Number(s.synced_events) : 0,
        failedEvents: s ? Number(s.failed_events) : 0,
        conflictEvents: s ? Number(s.conflict_events) : 0,
        avgSyncDelaySeconds: s ? Number(s.avg_sync_delay_seconds) : 0
      };
    });

    const totals = hospitalMetrics.reduce(
      (acc, m) => ({
        totalPatients: acc.totalPatients + m.totalPatients,
        appointments: acc.appointments + m.appointments,
        admissions: acc.admissions + m.admissions,
        emergencyCases: acc.emergencyCases + m.emergencyCases,
        totalBeds: acc.totalBeds + m.totalBeds,
        occupiedBeds: acc.occupiedBeds + m.occupiedBeds,
        syncedEvents: acc.syncedEvents + m.syncedEvents,
        failedEvents: acc.failedEvents + m.failedEvents,
        conflictEvents: acc.conflictEvents + m.conflictEvents
      }),
      { totalPatients: 0, appointments: 0, admissions: 0, emergencyCases: 0, totalBeds: 0, occupiedBeds: 0, syncedEvents: 0, failedEvents: 0, conflictEvents: 0 }
    );

    const anyOffline = edgeNodes.some((n) => n.connectivity === "OFFLINE");
    const openConflicts = Number(conflictsRes.rows[0]?.open_conflicts ?? 0);

    return {
      asOf: new Date().toISOString(),
      range: { from, to },
      dataCompleteness: anyOffline || openConflicts > 0 ? "PARTIAL_OR_DELAYED" : "UP_TO_DATE",
      disclaimer: "Metrics are computed strictly from synchronized non-PHI cloud metadata projections. If any hospital edge is offline or has open conflicts, figures reflect delayed/partial data.",
      totals: {
        ...totals,
        bedOccupancyPercent: totals.totalBeds > 0 ? Math.round((totals.occupiedBeds / totals.totalBeds) * 100) : 0,
        openConflicts,
        exchangeGranted: Number(exchangeRes.rows[0]?.granted ?? 0),
        exchangeDenied: Number(exchangeRes.rows[0]?.denied ?? 0),
        activeConsents: Number(consentsRes.rows[0]?.active_consents ?? 0),
        revokedConsents: Number(consentsRes.rows[0]?.revoked_consents ?? 0)
      },
      hospitals: hospitalMetrics,
      departmentWorkload: deptRes.rows,
      edgeNodes
    };
  }

  router.get("/overview", ...adminOnly, async (req, res, next) => {
    try {
      const { from, to } = resolveRange(req.query);
      res.json(await computeOverview(from, to));
    } catch (error) {
      next(error);
    }
  });

  router.get("/export", ...adminOnly, async (req, res, next) => {
    try {
      const { from, to } = resolveRange(req.query);
      const data = await computeOverview(from, to);
      const header = [
        "hospital_code", "hospital_name", "edge_connectivity", "total_patients",
        "appointments", "admissions", "emergency_cases", "total_beds",
        "occupied_beds", "bed_occupancy_percent", "synced_events", "failed_events",
        "conflict_events", "avg_sync_delay_seconds"
      ];
      const lines = [header.join(",")];
      for (const h of data.hospitals) {
        lines.push([
          h.hospitalCode, h.hospitalName, h.edgeConnectivity, h.totalPatients,
          h.appointments, h.admissions, h.emergencyCases, h.totalBeds,
          h.occupiedBeds, h.bedOccupancyPercent, h.syncedEvents, h.failedEvents,
          h.conflictEvents, h.avgSyncDelaySeconds
        ].map(csvEscape).join(","));
      }
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="edgecare-analytics-${from.slice(0, 10)}-to-${to.slice(0, 10)}.csv"`);
      res.send(lines.join("\n"));
    } catch (error) {
      next(error);
    }
  });

  router.get("/audit", ...adminOnly, async (req, res, next) => {
    try {
      const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 50) || 50));
      const [auditRes, exchangeRes] = await Promise.all([
        pool.query(
          `SELECT id, actor_user_id, action, resource_type, resource_id, outcome, metadata, request_id, created_at
           FROM cloud_audit_logs ORDER BY created_at DESC LIMIT $1`,
          [limit]
        ),
        pool.query(
          `SELECT id, requesting_hospital_id, requesting_user_id, requesting_user_role,
                  source_hospital_id, local_patient_id, purpose, requested_scope, granted_scope,
                  outcome, denial_reason, created_at
           FROM record_exchange_logs ORDER BY created_at DESC LIMIT $1`,
          [limit]
        )
      ]);
      res.json({ auditLogs: auditRes.rows, exchangeLogs: exchangeRes.rows });
    } catch (error) {
      next(error);
    }
  });

  return router;
}

export function createCloudNotificationsRouter(pool: Pool, config: ServiceConfig): Router {
  const router = Router();
  const auth = requireAuth(pool, config);
  const adminOnly = [auth, requireRoles("super_admin")];

  router.get("/", ...adminOnly, async (req, res, next) => {
    try {
      const category = typeof req.query.category === "string" && req.query.category ? req.query.category : null;
      const values: unknown[] = [];
      const where = category ? (values.push(category), "WHERE category = $1") : "";
      const [rows, unread] = await Promise.all([
        pool.query(`SELECT * FROM notifications ${where} ORDER BY created_at DESC LIMIT 100`, values),
        pool.query(`SELECT COUNT(*)::int AS count FROM notifications WHERE is_read = false`)
      ]);
      res.json({ data: rows.rows, unreadCount: Number(unread.rows[0]?.count ?? 0) });
    } catch (error) {
      next(error);
    }
  });

  router.patch("/:id/read", ...adminOnly, async (req, res, next) => {
    try {
      const id = z.string().uuid().parse(req.params.id);
      const updated = await pool.query(
        `UPDATE notifications SET is_read = true, read_at = now() WHERE id = $1::uuid RETURNING *`,
        [id]
      );
      if (!updated.rowCount) {
        res.status(404).json({ error: { code: "NOT_FOUND", message: "Notification not found" } });
        return;
      }
      res.json({ notification: updated.rows[0] });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
