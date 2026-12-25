import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import type { Pool } from "pg";
import { getAuth, requireAuth, requireRoles } from "../auth/middleware.js";
import { hashPassword } from "../auth/service.js";
import { writeAudit } from "../auth/audit.js";
import type { ServiceConfig } from "../config.js";
import { hospitalRoles, type HospitalRole } from "../auth/types.js";

const departmentInput = z.object({ code: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9_-]+$/), name: z.string().trim().min(2).max(160), description: z.string().trim().max(1200).optional() }).strict();
const departmentUpdate = departmentInput.extend({ description: z.string().trim().max(1200).nullable().optional(), status: z.enum(["active", "inactive"]) }).strict();
const staffCreate = z.object({ email: z.string().email().max(320), fullName: z.string().trim().min(2).max(160), temporaryPassword: z.string().min(12).max(256), role: z.enum(hospitalRoles), departmentId: z.string().uuid().nullable().optional(), specialty: z.string().trim().max(120).optional(), licenseNumber: z.string().trim().max(120).optional() }).strict();
const staffUpdate = z.object({ fullName: z.string().trim().min(2).max(160), departmentId: z.string().uuid().nullable().optional(), status: z.enum(["active", "inactive"]) }).strict();

function assertHospital(contextHospital: string | undefined, configured: string, response: import("express").Response): boolean {
  if (contextHospital !== configured) {
    response.status(403).json({ error: { code: "HOSPITAL_SCOPE_MISMATCH", message: "Account is not authorized for this hospital", requestId: response.locals.requestId } });
    return false;
  }
  return true;
}

export function createEdgeAdminRouter(pool: Pool, config: ServiceConfig): Router {
  const router = Router();
  const auth = requireAuth(pool, config);
  const hospitalAdmin = [auth, requireRoles("hospital_admin")];
  const staffReader = [auth, requireRoles("hospital_admin", "doctor", "nurse", "receptionist", "patient")];
  const hospitalId = config.hospitalId!;

  router.get("/dashboard", ...hospitalAdmin, async (_request, response, next) => {
    try {
      const [departments, staff, doctors, nurses, edge] = await Promise.all([
        pool.query("SELECT count(*)::int AS total FROM departments WHERE hospital_id=$1 AND status='active'", [hospitalId]),
        pool.query("SELECT count(*)::int AS total FROM users WHERE hospital_id=$1 AND status='active'", [hospitalId]),
        pool.query("SELECT count(*)::int AS total FROM doctors WHERE hospital_id=$1", [hospitalId]),
        pool.query("SELECT count(*)::int AS total FROM nurses WHERE hospital_id=$1", [hospitalId]),
        pool.query("SELECT id,node_code,display_name,status,last_heartbeat_at FROM edge_nodes WHERE hospital_id=$1 ORDER BY node_code", [hospitalId])
      ]);
      response.json({ hospital: { id: hospitalId, name: config.hospitalName }, departments: departments.rows[0].total, activeStaff: staff.rows[0].total, doctors: doctors.rows[0].total, nurses: nurses.rows[0].total, edgeNodes: edge.rows });
    } catch (error) { next(error); }
  });

  router.get("/hospital", ...staffReader, async (_request, response, next) => {
    try {
      const result = await pool.query("SELECT hospital_id,hospital_name,created_at,updated_at FROM hospital_config WHERE hospital_id=$1", [hospitalId]);
      if (!result.rowCount) { response.status(404).json({ error: { code: "HOSPITAL_CONFIG_NOT_FOUND", message: "Hospital configuration is not initialized" } }); return; }
      response.json({ hospital: result.rows[0] });
    } catch (error) { next(error); }
  });

  router.put("/hospital", ...hospitalAdmin, async (request, response, next) => {
    const input = z.object({ name: z.string().trim().min(2).max(180) }).strict().safeParse(request.body);
    if (!input.success) { next(input.error); return; }
    const context = getAuth(response);
    if (!assertHospital(context.user.hospitalId, hospitalId, response)) return;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query("UPDATE hospital_config SET hospital_name=$1,updated_at=now() WHERE hospital_id=$2 RETURNING hospital_id,hospital_name,updated_at", [input.data.name,hospitalId]);
      await writeAudit(client, context, "hospital.local_profile_updated", "hospital", hospitalId, "success", request.id);
      await client.query("COMMIT");
      response.json({ hospital: result.rows[0] });
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); next(error); } finally { client.release(); }
  });

  router.get("/departments", ...staffReader, async (_request, response, next) => {
    try {
      const result = await pool.query("SELECT id,code,name,description,status,created_at,updated_at FROM departments WHERE hospital_id=$1 ORDER BY name", [hospitalId]);
      response.json({ data: result.rows });
    } catch (error) { next(error); }
  });

  router.post("/departments", ...hospitalAdmin, async (request, response, next) => {
    const input = departmentInput.safeParse(request.body);
    if (!input.success) { next(input.error); return; }
    const context = getAuth(response);
    if (!assertHospital(context.user.hospitalId, hospitalId, response)) return;
    const client = await pool.connect();
    const id = randomUUID();
    try {
      await client.query("BEGIN");
      const result = await client.query("INSERT INTO departments (id,hospital_id,code,name,description) VALUES ($1,$2,$3,$4,$5) RETURNING id,code,name,description,status,created_at", [id,hospitalId,input.data.code,input.data.name,input.data.description ?? null]);
      await writeAudit(client, context, "department.created", "department", id, "success", request.id);
      await client.query("COMMIT");
      response.status(201).json({ department: result.rows[0] });
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); next(error); } finally { client.release(); }
  });

  router.put("/departments/:departmentId", ...hospitalAdmin, async (request, response, next) => {
    const input = departmentUpdate.safeParse(request.body);
    if (!input.success) { next(input.error); return; }
    const context = getAuth(response);
    if (!assertHospital(context.user.hospitalId, hospitalId, response)) return;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query("UPDATE departments SET code=$1,name=$2,description=$3,status=$4,updated_at=now() WHERE id=$5 AND hospital_id=$6 RETURNING id,code,name,description,status,updated_at", [input.data.code,input.data.name,input.data.description ?? null,input.data.status,request.params.departmentId,hospitalId]);
      if (!result.rowCount) { await client.query("ROLLBACK"); response.status(404).json({ error: { code: "NOT_FOUND", message: "Department not found in this hospital", requestId: request.id } }); return; }
      await writeAudit(client, context, "department.updated", "department", request.params.departmentId, "success", request.id);
      await client.query("COMMIT");
      response.json({ department: result.rows[0] });
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); next(error); } finally { client.release(); }
  });

  router.get("/users", ...hospitalAdmin, async (request, response, next) => {
    try {
      const result = await pool.query("SELECT id,email,full_name,role_key,department_id,status,created_at,updated_at FROM users WHERE hospital_id=$1 AND ($2::text IS NULL OR role_key=$2) ORDER BY full_name LIMIT 100", [hospitalId,request.query.role ?? null]);
      response.json({ data: result.rows });
    } catch (error) { next(error); }
  });

  router.post("/users", ...hospitalAdmin, async (request, response, next) => {
    const input = staffCreate.safeParse(request.body);
    if (!input.success) { next(input.error); return; }
    const context = getAuth(response);
    if (!assertHospital(context.user.hospitalId, hospitalId, response)) return;
    const client = await pool.connect();
    const id = randomUUID();
    try {
      await client.query("BEGIN");
      if (input.data.departmentId) {
        const department = await client.query("SELECT id FROM departments WHERE id=$1 AND hospital_id=$2 AND status='active'", [input.data.departmentId,hospitalId]);
        if (!department.rowCount) { await client.query("ROLLBACK"); response.status(400).json({ error: { code: "INVALID_DEPARTMENT", message: "Department is not active in this hospital", requestId: request.id } }); return; }
      }
      const result = await client.query("INSERT INTO users (id,hospital_id,email,full_name,password_hash,role_key,department_id,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,email,full_name,role_key,department_id,status,created_at", [id,hospitalId,input.data.email.toLowerCase(),input.data.fullName,await hashPassword(input.data.temporaryPassword),input.data.role,input.data.departmentId ?? null,context.user.id]);
      if (input.data.role === "doctor") await client.query("INSERT INTO doctors (user_id,hospital_id,department_id,specialty,license_number) VALUES ($1,$2,$3,$4,$5)", [id,hospitalId,input.data.departmentId ?? null,input.data.specialty ?? null,input.data.licenseNumber ?? null]);
      if (input.data.role === "nurse") await client.query("INSERT INTO nurses (user_id,hospital_id,department_id,license_number) VALUES ($1,$2,$3,$4)", [id,hospitalId,input.data.departmentId ?? null,input.data.licenseNumber ?? null]);
      await writeAudit(client, context, "staff.created", "user", id, "success", request.id, { role: input.data.role });
      await client.query("COMMIT");
      response.status(201).json({ user: result.rows[0] });
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); next(error); } finally { client.release(); }
  });

  router.put("/users/:userId", ...hospitalAdmin, async (request, response, next) => {
    const input = staffUpdate.safeParse(request.body);
    if (!input.success) { next(input.error); return; }
    const context = getAuth(response);
    if (!assertHospital(context.user.hospitalId, hospitalId, response)) return;
    if (context.user.id === request.params.userId && input.data.status === "inactive") {
      response.status(403).json({ error: { code: "SELF_DEACTIVATION_DENIED", message: "Administrators cannot deactivate their own account", requestId: request.id } }); return;
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      if (input.data.departmentId) {
        const department = await client.query("SELECT id FROM departments WHERE id=$1 AND hospital_id=$2", [input.data.departmentId,hospitalId]);
        if (!department.rowCount) { await client.query("ROLLBACK"); response.status(400).json({ error: { code: "INVALID_DEPARTMENT", message: "Department is not in this hospital", requestId: request.id } }); return; }
      }
      const result = await client.query("UPDATE users SET full_name=$1,department_id=$2,status=$3,token_version=token_version+CASE WHEN $3='inactive' THEN 1 ELSE 0 END,updated_at=now() WHERE id=$4 AND hospital_id=$5 RETURNING id,email,full_name,role_key,department_id,status,updated_at", [input.data.fullName,input.data.departmentId ?? null,input.data.status,request.params.userId,hospitalId]);
      if (!result.rowCount) { await client.query("ROLLBACK"); response.status(404).json({ error: { code: "NOT_FOUND", message: "Staff account not found in this hospital", requestId: request.id } }); return; }
      await client.query("UPDATE doctors SET department_id=$1 WHERE user_id=$2 AND hospital_id=$3", [input.data.departmentId ?? null,request.params.userId,hospitalId]);
      await client.query("UPDATE nurses SET department_id=$1 WHERE user_id=$2 AND hospital_id=$3", [input.data.departmentId ?? null,request.params.userId,hospitalId]);
      if (input.data.status === "inactive") await client.query("UPDATE refresh_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL", [request.params.userId]);
      await writeAudit(client, context, "staff.updated", "user", request.params.userId, "success", request.id);
      await client.query("COMMIT");
      response.json({ user: result.rows[0] });
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); next(error); } finally { client.release(); }
  });

  router.patch("/users/:userId/role", ...hospitalAdmin, async (request, response, next) => {
    const input = z.object({ role: z.enum(hospitalRoles) }).strict().safeParse(request.body);
    if (!input.success) { next(input.error); return; }
    const context = getAuth(response);
    if (!assertHospital(context.user.hospitalId, hospitalId, response)) return;
    if (context.user.id === request.params.userId) { response.status(403).json({ error: { code: "SELF_ROLE_CHANGE_DENIED", message: "You cannot change your own role", requestId: request.id } }); return; }
    if (input.data.role === "hospital_admin") { response.status(403).json({ error: { code: "ROLE_ASSIGNMENT_DENIED", message: "Only platform provisioning may assign Hospital Admin", requestId: request.id } }); return; }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const exists = await client.query("SELECT id FROM users WHERE id=$1 AND hospital_id=$2 FOR UPDATE", [request.params.userId,hospitalId]);
      if (!exists.rowCount) { await client.query("ROLLBACK"); response.status(404).json({ error: { code: "NOT_FOUND", message: "Staff account not found in this hospital", requestId: request.id } }); return; }
      await client.query("DELETE FROM doctors WHERE user_id=$1", [request.params.userId]);
      await client.query("DELETE FROM nurses WHERE user_id=$1", [request.params.userId]);
      const result = await client.query("UPDATE users SET role_key=$1,token_version=token_version+1,updated_at=now() WHERE id=$2 AND hospital_id=$3 RETURNING id,email,full_name,role_key,department_id,status", [input.data.role,request.params.userId,hospitalId]);
      const profile = await client.query("SELECT department_id FROM users WHERE id=$1", [request.params.userId]);
      if (input.data.role === "doctor") await client.query("INSERT INTO doctors (user_id,hospital_id,department_id) VALUES ($1,$2,$3)", [request.params.userId,hospitalId,profile.rows[0].department_id]);
      if (input.data.role === "nurse") await client.query("INSERT INTO nurses (user_id,hospital_id,department_id) VALUES ($1,$2,$3)", [request.params.userId,hospitalId,profile.rows[0].department_id]);
      await client.query("UPDATE refresh_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL", [request.params.userId]);
      await writeAudit(client, context, "staff.role_changed", "user", request.params.userId, "success", request.id, { role: input.data.role });
      await client.query("COMMIT");
      response.json({ user: result.rows[0] });
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); next(error); } finally { client.release(); }
  });

  router.get("/roles", ...hospitalAdmin, async (_request, response, next) => {
    try {
      const result = await pool.query("SELECT r.key,r.label,array_remove(array_agg(rp.permission_key),NULL) AS permissions FROM roles r LEFT JOIN role_permissions rp ON rp.role_key=r.key GROUP BY r.key,r.label ORDER BY r.key");
      response.json({ data: result.rows });
    } catch (error) { next(error); }
  });

  router.get("/permissions", ...hospitalAdmin, async (_request, response, next) => {
    try { const result = await pool.query("SELECT key,description FROM permissions ORDER BY key"); response.json({ data: result.rows }); }
    catch (error) { next(error); }
  });

  router.get("/edge-nodes", ...hospitalAdmin, async (_request, response, next) => {
    try { const result = await pool.query("SELECT id,node_code,display_name,status,last_heartbeat_at,software_version,created_at,updated_at FROM edge_nodes WHERE hospital_id=$1 ORDER BY node_code", [hospitalId]); response.json({ data: result.rows }); }
    catch (error) { next(error); }
  });

  router.post("/edge-nodes", ...hospitalAdmin, async (request, response, next) => {
    const input = z.object({ nodeCode: z.string().trim().min(2).max(80), displayName: z.string().trim().min(2).max(160), softwareVersion: z.string().trim().max(60).optional() }).strict().safeParse(request.body);
    if (!input.success) { next(input.error); return; }
    const context = getAuth(response);
    if (!assertHospital(context.user.hospitalId, hospitalId, response)) return;
    const id = randomUUID();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query("INSERT INTO edge_nodes (id,hospital_id,node_code,display_name,software_version) VALUES ($1,$2,$3,$4,$5) RETURNING id,node_code,display_name,status,software_version,created_at", [id,hospitalId,input.data.nodeCode,input.data.displayName,input.data.softwareVersion ?? null]);
      await writeAudit(client, context, "edge_node.registered", "edge_node", id, "success", request.id);
      await client.query("COMMIT"); response.status(201).json({ edgeNode: result.rows[0] });
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); next(error); } finally { client.release(); }
  });

  router.patch("/edge-nodes/:nodeId/status", ...hospitalAdmin, async (request, response, next) => {
    const input = z.object({ status: z.enum(["active", "suspended"]) }).strict().safeParse(request.body);
    if (!input.success) { next(input.error); return; }
    const context = getAuth(response);
    if (!assertHospital(context.user.hospitalId, hospitalId, response)) return;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query("UPDATE edge_nodes SET status=$1,updated_at=now() WHERE id=$2 AND hospital_id=$3 RETURNING id,node_code,display_name,status,updated_at", [input.data.status,request.params.nodeId,hospitalId]);
      if (!result.rowCount) { await client.query("ROLLBACK"); response.status(404).json({ error: { code: "NOT_FOUND", message: "Edge node not found in this hospital", requestId: request.id } }); return; }
      await writeAudit(client, context, "edge_node.status_changed", "edge_node", request.params.nodeId, "success", request.id, { status: input.data.status });
      await client.query("COMMIT"); response.json({ edgeNode: result.rows[0] });
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); next(error); } finally { client.release(); }
  });

  router.get("/audit-logs", ...hospitalAdmin, async (request, response, next) => {
    try {
      const result = await pool.query("SELECT id,actor_user_id,action,resource_type,resource_id,outcome,metadata,request_id,created_at FROM audit_logs WHERE created_at >= COALESCE($1::timestamptz,now()-interval '30 days') ORDER BY created_at DESC LIMIT 100", [request.query.since ?? null]);
      response.json({ data: result.rows });
    } catch (error) { next(error); }
  });

  return router;
}

export const assignableHospitalRoles: HospitalRole[] = hospitalRoles;
