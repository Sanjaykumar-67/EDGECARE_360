import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import type { Pool } from "pg";
import { getAuth, requireAuth, requireRoles } from "../auth/middleware.js";
import { writeAudit } from "../auth/audit.js";
import type { ServiceConfig } from "../config.js";

const hospitalCreate = z.object({ code: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9_-]+$/), name: z.string().trim().min(2).max(180), address: z.string().trim().max(2000).optional(), phone: z.string().trim().max(40).optional(), timezone: z.string().trim().min(1).max(80).default("UTC") }).strict();
const hospitalUpdate = z.object({ code: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9_-]+$/), name: z.string().trim().min(2).max(180), address: z.string().trim().max(2000).nullable(), phone: z.string().trim().max(40).nullable(), timezone: z.string().trim().min(1).max(80) }).strict();
const nodeCreate = z.object({ hospitalId: z.string().uuid(), nodeCode: z.string().trim().min(2).max(80), displayName: z.string().trim().min(2).max(160), softwareVersion: z.string().trim().max(60).optional() }).strict();

export function createCloudAdminRouter(pool: Pool, config: ServiceConfig): Router {
  const router = Router();
  const auth = requireAuth(pool, config);
  const superAdmin = [auth, requireRoles("super_admin")];

  router.get("/dashboard", ...superAdmin, async (_request, response, next) => {
    try {
      const [hospitals, nodes, active, inactive] = await Promise.all([
        pool.query("SELECT count(*)::int AS total FROM hospitals"),
        pool.query("SELECT count(*)::int AS total FROM edge_nodes"),
        pool.query("SELECT count(*)::int AS total FROM edge_nodes WHERE status='active'"),
        pool.query("SELECT count(*)::int AS total FROM edge_nodes WHERE status='suspended'"),
      ]);
      response.json({ hospitals: hospitals.rows[0].total, edgeNodes: nodes.rows[0].total, activeEdges: active.rows[0].total, suspendedEdges: inactive.rows[0].total });
    } catch (error) { next(error); }
  });

  router.get("/hospitals", ...superAdmin, async (request, response, next) => {
    try {
      const result = await pool.query("SELECT id,code,name,address,phone,timezone,status,created_at,updated_at,deactivated_at FROM hospitals WHERE ($1::text IS NULL OR status=$1) ORDER BY name LIMIT $2 OFFSET $3", [request.query.status ?? null, Math.min(Number(request.query.limit) || 50, 100), Math.max(Number(request.query.offset) || 0, 0)]);
      response.json({ data: result.rows });
    } catch (error) { next(error); }
  });

  router.post("/hospitals", ...superAdmin, async (request, response, next) => {
    const client = await pool.connect();
    try {
      const body = hospitalCreate.parse(request.body);
      const context = getAuth(response);
      const id = randomUUID();
      await client.query("BEGIN");
      const result = await client.query("INSERT INTO hospitals (id,code,name,address,phone,timezone) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,code,name,address,phone,timezone,status,created_at,updated_at", [id, body.code, body.name, body.address ?? null, body.phone ?? null, body.timezone]);
      await writeAudit(client, context, "hospital.created", "hospital", id, "success", request.id);
      await client.query("COMMIT");
      response.status(201).json({ hospital: result.rows[0] });
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); next(error); } finally { client.release(); }
  });

  router.get("/hospitals/:hospitalId", ...superAdmin, async (request, response, next) => {
    try {
      const result = await pool.query("SELECT id,code,name,address,phone,timezone,status,created_at,updated_at,deactivated_at FROM hospitals WHERE id=$1", [request.params.hospitalId]);
      if (!result.rowCount) { response.status(404).json({ error: { code: "NOT_FOUND", message: "Hospital not found", requestId: request.id } }); return; }
      response.json({ hospital: result.rows[0] });
    } catch (error) { next(error); }
  });

  router.put("/hospitals/:hospitalId", ...superAdmin, async (request, response, next) => {
    const client = await pool.connect();
    try {
      const body = hospitalUpdate.parse(request.body);
      const context = getAuth(response);
      await client.query("BEGIN");
      const result = await client.query("UPDATE hospitals SET code=$1,name=$2,address=$3,phone=$4,timezone=$5,updated_at=now() WHERE id=$6 RETURNING id,code,name,address,phone,timezone,status,created_at,updated_at,deactivated_at", [body.code, body.name, body.address, body.phone, body.timezone, request.params.hospitalId]);
      if (!result.rowCount) { await client.query("ROLLBACK"); response.status(404).json({ error: { code: "NOT_FOUND", message: "Hospital not found", requestId: request.id } }); return; }
      await writeAudit(client, context, "hospital.updated", "hospital", request.params.hospitalId, "success", request.id);
      await client.query("COMMIT");
      response.json({ hospital: result.rows[0] });
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); next(error); } finally { client.release(); }
  });

  router.patch("/hospitals/:hospitalId/status", ...superAdmin, async (request, response, next) => {
    const input = z.object({ status: z.enum(["active", "inactive"]) }).strict().safeParse(request.body);
    if (!input.success) { next(input.error); return; }
    const client = await pool.connect();
    try {
      const context = getAuth(response);
      await client.query("BEGIN");
      const result = await client.query("UPDATE hospitals SET status=$1::varchar,deactivated_at=CASE WHEN $1::varchar='inactive'::varchar THEN now() ELSE NULL END,updated_at=now() WHERE id=$2::uuid RETURNING id,code,name,status,deactivated_at", [input.data.status, request.params.hospitalId]);
      if (!result.rowCount) { await client.query("ROLLBACK"); response.status(404).json({ error: { code: "NOT_FOUND", message: "Hospital not found", requestId: request.id } }); return; }
      if (input.data.status === "inactive") await client.query("UPDATE edge_nodes SET status='suspended',updated_at=now() WHERE hospital_id=$1", [request.params.hospitalId]);
      await writeAudit(client, context, "hospital.status_changed", "hospital", request.params.hospitalId, "success", request.id, { status: input.data.status });
      await client.query("COMMIT");
      response.json({ hospital: result.rows[0] });
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); next(error); } finally { client.release(); }
  });

  router.get("/edge-nodes", ...superAdmin, async (request, response, next) => {
    try {
      const result = await pool.query("SELECT e.id,e.hospital_id,e.node_code,e.display_name,e.status,e.software_version,e.last_heartbeat_at,e.created_at,e.updated_at,h.name AS hospital_name FROM edge_nodes e JOIN hospitals h ON h.id=e.hospital_id ORDER BY h.name,e.node_code");
      response.json({ data: result.rows });
    } catch (error) { next(error); }
  });

  router.post("/edge-nodes", ...superAdmin, async (request, response, next) => {
    const input = nodeCreate.safeParse(request.body);
    if (!input.success) { next(input.error); return; }
    const client = await pool.connect();
    try {
      const context = getAuth(response);
      const id = randomUUID();
      await client.query("BEGIN");
      const hospital = await client.query("SELECT status FROM hospitals WHERE id=$1 FOR SHARE", [input.data.hospitalId]);
      if (!hospital.rowCount) { await client.query("ROLLBACK"); response.status(404).json({ error: { code: "HOSPITAL_NOT_FOUND", message: "Hospital not found", requestId: request.id } }); return; }
      const result = await client.query("INSERT INTO edge_nodes (id,hospital_id,node_code,display_name,software_version) VALUES ($1,$2,$3,$4,$5) RETURNING id,hospital_id,node_code,display_name,status,software_version,created_at", [id,input.data.hospitalId,input.data.nodeCode,input.data.displayName,input.data.softwareVersion ?? null]);
      await writeAudit(client, context, "edge_node.registered", "edge_node", id, "success", request.id, { hospitalId: input.data.hospitalId });
      await client.query("COMMIT");
      response.status(201).json({ edgeNode: result.rows[0] });
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); next(error); } finally { client.release(); }
  });

  router.patch("/edge-nodes/:nodeId/status", ...superAdmin, async (request, response, next) => {
    const input = z.object({ status: z.enum(["active", "suspended"]) }).strict().safeParse(request.body);
    if (!input.success) { next(input.error); return; }
    const client = await pool.connect();
    try {
      const context = getAuth(response);
      await client.query("BEGIN");
      const result = await client.query("UPDATE edge_nodes SET status=$1,updated_at=now() WHERE id=$2 RETURNING id,hospital_id,node_code,display_name,status,software_version,last_heartbeat_at", [input.data.status,request.params.nodeId]);
      if (!result.rowCount) { await client.query("ROLLBACK"); response.status(404).json({ error: { code: "NOT_FOUND", message: "Edge node not found", requestId: request.id } }); return; }
      await writeAudit(client, context, "edge_node.status_changed", "edge_node", request.params.nodeId, "success", request.id, { status: input.data.status });
      await client.query("COMMIT");
      response.json({ edgeNode: result.rows[0] });
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); next(error); } finally { client.release(); }
  });

  return router;
}
