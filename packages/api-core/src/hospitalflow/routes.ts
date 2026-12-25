import { randomBytes, randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import type { Pool } from "pg";
import type { ServiceConfig } from "../config.js";
import { getAuth, requireAuth, requireRoles } from "../auth/middleware.js";
import { writeAudit } from "../auth/audit.js";
import { enqueueOutboxEvent } from "../sync/outbox.js";

const uuid = z.string().uuid();
const urgencyEnum = z.enum(["UNASSIGNED", "CRITICAL", "HIGH", "MEDIUM", "LOW"]);
const caseStatusEnum = z.enum(["WAITING", "ASSIGNED", "IN_TREATMENT", "ADMITTED", "DISCHARGED", "TRANSFERRED", "CLOSED"]);
const bedStatusEnum = z.enum(["AVAILABLE", "OCCUPIED", "RESERVED", "CLEANING", "OUT_OF_SERVICE"]);
const wardTypeEnum = z.enum(["GENERAL", "ICU", "EMERGENCY", "PEDIATRIC", "MATERNITY", "SURGICAL", "ISOLATION"]);
const bedTypeEnum = z.enum(["STANDARD", "ICU", "EMERGENCY", "VENTILATOR", "ISOLATION", "PEDIATRIC"]);
const shiftStatusEnum = z.enum(["SCHEDULED", "ON_DUTY", "COMPLETED", "CANCELLED"]);

const createCaseSchema = z.object({
  patientId: uuid.optional(),
  isUnidentified: z.boolean().default(false),
  tempPatientLabel: z.string().trim().max(160).optional(),
  departmentId: uuid.optional(),
  assignedDoctorId: uuid.optional(),
  urgencyCategory: urgencyEnum.default("UNASSIGNED"),
  chiefComplaint: z.string().trim().max(2000).optional()
}).strict();

const updateCaseSchema = z.object({
  urgencyCategory: urgencyEnum.optional(),
  departmentId: uuid.nullable().optional(),
  assignedDoctorId: uuid.nullable().optional(),
  status: caseStatusEnum.optional(),
  notes: z.string().trim().max(1000).optional()
}).strict();

const wardSchema = z.object({
  departmentId: uuid.optional(),
  code: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(160),
  wardType: wardTypeEnum.default("GENERAL"),
  capacity: z.number().int().min(1).max(500).default(10)
}).strict();

const bedSchema = z.object({
  wardId: uuid,
  bedNumber: z.string().trim().min(1).max(40),
  bedType: bedTypeEnum.default("STANDARD"),
  status: bedStatusEnum.default("AVAILABLE")
}).strict();

const admitSchema = z.object({
  patientId: uuid.optional(),
  emergencyCaseId: uuid.optional(),
  bedId: uuid,
  admittingDoctorId: uuid.optional(),
  admissionReason: z.string().trim().max(1000).optional(),
  staffConfirmed: z.literal(true).default(true)
}).strict();

const reserveSchema = z.object({
  bedId: uuid,
  patientId: uuid.optional(),
  notes: z.string().trim().max(500).optional(),
  expiresAt: z.string().datetime({ offset: true }).optional()
}).strict();

const transferSchema = z.object({
  toBedId: uuid,
  reason: z.string().trim().min(1).max(1000)
}).strict();

const shiftSchema = z.object({
  userId: uuid,
  departmentId: uuid.optional(),
  shiftDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startsAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  endsAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  shiftRole: z.string().trim().min(1).max(40).default("STAFF")
}).strict().refine((v) => v.endsAt > v.startsAt, { message: "Shift end time must be after start time" });

function genCaseCode(): string {
  return `ER-${randomBytes(3).toString("hex").toUpperCase()}`;
}

export function createHospitalFlowRouter(pool: Pool, config: ServiceConfig): Router {
  const router = Router();
  const auth = requireAuth(pool, config);
  const hospitalId = config.hospitalId!;
  const staffRead = [auth, requireRoles("hospital_admin", "doctor", "nurse", "receptionist")];
  const emergencyWrite = [auth, requireRoles("hospital_admin", "doctor", "nurse", "receptionist")];
  const clinicalUrgency = [auth, requireRoles("hospital_admin", "doctor", "nurse")];
  const resourceAdmin = [auth, requireRoles("hospital_admin", "doctor", "nurse")];

  // Dashboard metrics (emergency queue wait/response times, bed utilization, department workload)
  router.get("/dashboard", ...staffRead, async (_req, res, next) => {
    try {
      const [em, beds, depts, shifts] = await Promise.all([
        pool.query(`
          SELECT
            COUNT(*) FILTER (WHERE status IN ('WAITING','ASSIGNED','IN_TREATMENT'))::int AS active_cases,
            COUNT(*) FILTER (WHERE status = 'WAITING')::int AS waiting_cases,
            COUNT(*) FILTER (WHERE urgency_category = 'CRITICAL' AND status NOT IN ('DISCHARGED','CLOSED'))::int AS critical_cases,
            COALESCE(ROUND(AVG(EXTRACT(EPOCH FROM (COALESCE(first_response_at, now()) - arrived_at)) / 60)
              FILTER (WHERE status IN ('WAITING','ASSIGNED','IN_TREATMENT'))::numeric, 1), 0)::float AS avg_wait_minutes,
            COALESCE(ROUND(AVG(EXTRACT(EPOCH FROM (first_response_at - arrived_at)) / 60)
              FILTER (WHERE first_response_at IS NOT NULL)::numeric, 1), 0)::float AS avg_response_minutes
          FROM emergency_cases WHERE hospital_id = $1::uuid`, [hospitalId]),
        pool.query(`
          SELECT
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE status = 'AVAILABLE')::int AS available,
            COUNT(*) FILTER (WHERE status = 'OCCUPIED')::int AS occupied,
            COUNT(*) FILTER (WHERE status = 'RESERVED')::int AS reserved,
            COUNT(*) FILTER (WHERE status = 'CLEANING')::int AS cleaning,
            COUNT(*) FILTER (WHERE status = 'OUT_OF_SERVICE')::int AS out_of_service
          FROM beds WHERE hospital_id = $1::uuid`, [hospitalId]),
        pool.query(`
          SELECT d.id, d.name,
            COUNT(ec.id) FILTER (WHERE ec.status IN ('WAITING','ASSIGNED','IN_TREATMENT'))::int AS active_emergency
          FROM departments d
          LEFT JOIN emergency_cases ec ON ec.department_id = d.id AND ec.hospital_id = d.hospital_id
          WHERE d.hospital_id = $1::uuid AND d.status = 'active'
          GROUP BY d.id, d.name ORDER BY active_emergency DESC, d.name ASC`, [hospitalId]),
        pool.query(`
          SELECT COUNT(*)::int AS scheduled_today
          FROM staff_shifts WHERE hospital_id = $1::uuid AND shift_date = CURRENT_DATE AND status IN ('SCHEDULED','ON_DUTY')`, [hospitalId])
      ]);
      const b = beds.rows[0];
      res.json({
        emergency: em.rows[0],
        beds: { ...b, utilizationPercent: b.total > 0 ? Math.round((b.occupied / b.total) * 100) : 0 },
        departmentWorkload: depts.rows,
        shiftsToday: shifts.rows[0]?.scheduled_today ?? 0
      });
    } catch (e) { next(e); }
  });

  // Rules-based (non-diagnostic) bed & resource recommendation requiring staff confirmation
  router.get("/recommendations", ...staffRead, async (req, res, next) => {
    try {
      const urgency = urgencyEnum.catch("UNASSIGNED").parse(req.query.urgency ?? "UNASSIGNED");
      const preferredBedType = urgency === "CRITICAL" ? "ICU" : urgency === "HIGH" ? "EMERGENCY" : "STANDARD";
      const beds = await pool.query(`
        SELECT b.id, b.bed_number, b.bed_type, b.status, w.id AS ward_id, w.name AS ward_name, w.ward_type
        FROM beds b JOIN wards w ON w.id = b.ward_id AND w.hospital_id = b.hospital_id
        WHERE b.hospital_id = $1::uuid AND b.status = 'AVAILABLE' AND w.status = 'active'
        ORDER BY CASE WHEN b.bed_type = $2 THEN 0 WHEN b.bed_type = 'EMERGENCY' THEN 1 ELSE 2 END, b.bed_number ASC
        LIMIT 5`, [hospitalId, preferredBedType]);
      res.json({
        disclaimer: "Rules-based operational suggestion only. Not a clinical diagnosis or autonomous triage decision. Authorized staff confirmation is required before allocation.",
        requestedUrgency: urgency,
        preferredBedType,
        suggestedBeds: beds.rows
      });
    } catch (e) { next(e); }
  });

  // EMERGENCY CASES
  router.get("/emergency-cases", ...staffRead, async (req, res, next) => {
    try {
      const status = typeof req.query.status === "string" && req.query.status ? caseStatusEnum.parse(req.query.status) : null;
      const values: unknown[] = [hospitalId];
      const filter = status ? (values.push(status), ` AND ec.status = $${values.length}`) : "";
      const rows = await pool.query(`
        SELECT ec.*,
          p.patient_identifier, p.first_name AS patient_first_name, p.last_name AS patient_last_name,
          u.full_name AS assigned_doctor_name, d.name AS department_name,
          ROUND(EXTRACT(EPOCH FROM (COALESCE(ec.first_response_at, now()) - ec.arrived_at)) / 60, 1)::float AS wait_minutes
        FROM emergency_cases ec
        LEFT JOIN patients p ON p.id = ec.patient_id AND p.hospital_id = ec.hospital_id
        LEFT JOIN users u ON u.id = ec.assigned_doctor_id AND u.hospital_id = ec.hospital_id
        LEFT JOIN departments d ON d.id = ec.department_id AND d.hospital_id = ec.hospital_id
        WHERE ec.hospital_id = $1::uuid${filter}
        ORDER BY
          CASE ec.status WHEN 'WAITING' THEN 0 WHEN 'ASSIGNED' THEN 1 WHEN 'IN_TREATMENT' THEN 2 WHEN 'ADMITTED' THEN 3 ELSE 4 END,
          CASE ec.urgency_category WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 WHEN 'LOW' THEN 3 ELSE 4 END,
          ec.arrived_at ASC
        LIMIT 200`, values);
      res.json({ data: rows.rows });
    } catch (e) { next(e); }
  });

  router.get("/emergency-cases/:caseId", ...staffRead, async (req, res, next) => {
    try {
      const caseId = uuid.parse(req.params.caseId);
      const [c, h] = await Promise.all([
        pool.query(`
          SELECT ec.*, p.patient_identifier, p.first_name AS patient_first_name, p.last_name AS patient_last_name,
            u.full_name AS assigned_doctor_name, d.name AS department_name
          FROM emergency_cases ec
          LEFT JOIN patients p ON p.id = ec.patient_id AND p.hospital_id = ec.hospital_id
          LEFT JOIN users u ON u.id = ec.assigned_doctor_id AND u.hospital_id = ec.hospital_id
          LEFT JOIN departments d ON d.id = ec.department_id AND d.hospital_id = ec.hospital_id
          WHERE ec.id = $1::uuid AND ec.hospital_id = $2::uuid`, [caseId, hospitalId]),
        pool.query(`
          SELECT h.*, u.full_name AS actor_name FROM emergency_case_history h
          LEFT JOIN users u ON u.id = h.actor_user_id AND u.hospital_id = h.hospital_id
          WHERE h.case_id = $1::uuid AND h.hospital_id = $2::uuid ORDER BY h.created_at ASC`, [caseId, hospitalId])
      ]);
      if (!c.rowCount) { res.status(404).json({ error: { code: "NOT_FOUND", message: "Emergency case not found" } }); return; }
      res.json({ emergencyCase: c.rows[0], history: h.rows });
    } catch (e) { next(e); }
  });

  router.post("/emergency-cases", ...emergencyWrite, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const input = createCaseSchema.parse(req.body);
      const context = getAuth(res);
      if (input.urgencyCategory !== "UNASSIGNED" && !["hospital_admin", "doctor", "nurse"].includes(context.user.role)) {
        res.status(403).json({ error: { code: "FORBIDDEN", message: "Only clinical staff may assign urgency categories" } });
        return;
      }
      if (!input.patientId && !input.isUnidentified) {
        res.status(400).json({ error: { code: "PATIENT_REQUIRED", message: "Select a patient or mark case as unidentified" } });
        return;
      }
      await client.query("BEGIN");
      const id = randomUUID();
      const caseCode = genCaseCode();
      const status = input.assignedDoctorId ? "ASSIGNED" : "WAITING";
      const inserted = await client.query(`
        INSERT INTO emergency_cases (
          id, hospital_id, case_code, patient_id, is_unidentified, temp_patient_label,
          department_id, assigned_doctor_id, urgency_category, urgency_assigned_by, urgency_assigned_at,
          chief_complaint, status, first_response_at, created_by
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
        RETURNING *`, [
        id, hospitalId, caseCode, input.patientId ?? null, input.isUnidentified,
        input.tempPatientLabel ?? (input.isUnidentified ? `Unknown-${caseCode}` : null),
        input.departmentId ?? null, input.assignedDoctorId ?? null, input.urgencyCategory,
        input.urgencyCategory !== "UNASSIGNED" ? context.user.id : null,
        input.urgencyCategory !== "UNASSIGNED" ? new Date().toISOString() : null,
        input.chiefComplaint ?? null, status,
        input.assignedDoctorId ? new Date().toISOString() : null,
        context.user.id
      ]);
      await client.query(
        "INSERT INTO emergency_case_history (id, hospital_id, case_id, actor_user_id, action, new_status, notes) VALUES ($1,$2,$3,$4,'registered',$5,$6)",
        [randomUUID(), hospitalId, id, context.user.id, status, `Urgency: ${input.urgencyCategory}`]
      );
      await writeAudit(client, context, "emergency_case.created", "emergency_case", id, "success", req.id, { caseCode, urgencyCategory: input.urgencyCategory });
      await enqueueOutboxEvent(client, config, {
        entityType: "emergency_case", entityId: id, eventType: "emergency_case.created",
        recordVersion: 1, baseVersion: 0,
        payload: { caseCode, urgencyCategory: input.urgencyCategory, status, isUnidentified: input.isUnidentified }
      });
      await client.query("COMMIT");
      res.status(201).json({ emergencyCase: inserted.rows[0] });
    } catch (e) { await client.query("ROLLBACK").catch(() => undefined); next(e); } finally { client.release(); }
  });

  router.patch("/emergency-cases/:caseId", ...clinicalUrgency, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const caseId = uuid.parse(req.params.caseId);
      const input = updateCaseSchema.parse(req.body);
      const context = getAuth(res);
      await client.query("BEGIN");
      const curRes = await client.query("SELECT * FROM emergency_cases WHERE id = $1::uuid AND hospital_id = $2::uuid FOR UPDATE", [caseId, hospitalId]);
      if (!curRes.rowCount) { await client.query("ROLLBACK"); res.status(404).json({ error: { code: "NOT_FOUND", message: "Emergency case not found" } }); return; }
      const cur = curRes.rows[0];
      const nextStatus = input.status ?? cur.status;
      const nextUrgency = input.urgencyCategory ?? cur.urgency_category;
      const nextDoc = input.assignedDoctorId !== undefined ? input.assignedDoctorId : cur.assigned_doctor_id;
      const nextDept = input.departmentId !== undefined ? input.departmentId : cur.department_id;
      const nextVersion = Number(cur.version) + 1;
      const markResponse = Boolean(!cur.first_response_at && (nextDoc || nextStatus === "ASSIGNED" || nextStatus === "IN_TREATMENT"));
      const markClosed = Boolean(!cur.closed_at && ["DISCHARGED", "CLOSED"].includes(nextStatus));

      const updated = await client.query(`
        UPDATE emergency_cases SET
          urgency_category = $1,
          urgency_assigned_by = CASE WHEN $2 THEN $3::uuid ELSE urgency_assigned_by END,
          urgency_assigned_at = CASE WHEN $2 THEN now() ELSE urgency_assigned_at END,
          assigned_doctor_id = $4::uuid,
          department_id = $5::uuid,
          status = $6,
          first_response_at = CASE WHEN $7 THEN now() ELSE first_response_at END,
          closed_at = CASE WHEN $8 THEN now() ELSE closed_at END,
          version = $9,
          updated_at = now()
        WHERE id = $10::uuid AND hospital_id = $11::uuid
        RETURNING *`, [
        nextUrgency, input.urgencyCategory !== undefined, context.user.id,
        nextDoc, nextDept, nextStatus, markResponse, markClosed, nextVersion, caseId, hospitalId
      ]);
      await client.query(
        "INSERT INTO emergency_case_history (id, hospital_id, case_id, actor_user_id, action, previous_status, new_status, notes) VALUES ($1,$2,$3,$4,'updated',$5,$6,$7)",
        [randomUUID(), hospitalId, caseId, context.user.id, cur.status, nextStatus, input.notes ?? `Urgency: ${nextUrgency}`]
      );
      await writeAudit(client, context, "emergency_case.updated", "emergency_case", caseId, "success", req.id, { from: cur.status, to: nextStatus, urgency: nextUrgency });
      await enqueueOutboxEvent(client, config, {
        entityType: "emergency_case", entityId: caseId, eventType: "emergency_case.updated",
        recordVersion: nextVersion, baseVersion: Number(cur.version),
        payload: { caseCode: cur.case_code, status: nextStatus, urgencyCategory: nextUrgency }
      });
      await client.query("COMMIT");
      res.json({ emergencyCase: updated.rows[0] });
    } catch (e) { await client.query("ROLLBACK").catch(() => undefined); next(e); } finally { client.release(); }
  });

  // WARDS & BEDS
  router.get("/wards", ...staffRead, async (_req, res, next) => {
    try {
      const rows = await pool.query(`
        SELECT w.*, d.name AS department_name,
          COUNT(b.id)::int AS bed_count,
          COUNT(b.id) FILTER (WHERE b.status = 'AVAILABLE')::int AS available_beds,
          COUNT(b.id) FILTER (WHERE b.status = 'OCCUPIED')::int AS occupied_beds
        FROM wards w
        LEFT JOIN departments d ON d.id = w.department_id AND d.hospital_id = w.hospital_id
        LEFT JOIN beds b ON b.ward_id = w.id AND b.hospital_id = w.hospital_id
        WHERE w.hospital_id = $1::uuid
        GROUP BY w.id, d.name ORDER BY w.name ASC`, [hospitalId]);
      res.json({ data: rows.rows });
    } catch (e) { next(e); }
  });

  router.post("/wards", auth, requireRoles("hospital_admin"), async (req, res, next) => {
    const client = await pool.connect();
    try {
      const input = wardSchema.parse(req.body);
      const context = getAuth(res);
      await client.query("BEGIN");
      const id = randomUUID();
      const inserted = await client.query(
        "INSERT INTO wards (id, hospital_id, department_id, code, name, ward_type, capacity) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *",
        [id, hospitalId, input.departmentId ?? null, input.code, input.name, input.wardType, input.capacity]
      );
      await writeAudit(client, context, "ward.created", "ward", id, "success", req.id, { code: input.code, wardType: input.wardType });
      await enqueueOutboxEvent(client, config, { entityType: "ward", entityId: id, eventType: "ward.created", payload: { code: input.code, wardType: input.wardType, capacity: input.capacity } });
      await client.query("COMMIT");
      res.status(201).json({ ward: inserted.rows[0] });
    } catch (e) { await client.query("ROLLBACK").catch(() => undefined); next(e); } finally { client.release(); }
  });

  router.get("/beds", ...staffRead, async (req, res, next) => {
    try {
      const wardId = typeof req.query.wardId === "string" && req.query.wardId ? uuid.parse(req.query.wardId) : null;
      const values: unknown[] = [hospitalId];
      const filter = wardId ? (values.push(wardId), ` AND b.ward_id = $${values.length}::uuid`) : "";
      const rows = await pool.query(`
        SELECT b.*, w.name AS ward_name, w.ward_type,
          a.id AS active_admission_id, a.patient_id AS occupant_patient_id,
          p.first_name AS occupant_first_name, p.last_name AS occupant_last_name, p.patient_identifier AS occupant_identifier
        FROM beds b
        JOIN wards w ON w.id = b.ward_id AND w.hospital_id = b.hospital_id
        LEFT JOIN admissions a ON a.bed_id = b.id AND a.hospital_id = b.hospital_id AND a.status = 'ACTIVE'
        LEFT JOIN patients p ON p.id = a.patient_id AND p.hospital_id = a.hospital_id
        WHERE b.hospital_id = $1::uuid${filter}
        ORDER BY w.name ASC, b.bed_number ASC`, values);
      res.json({ data: rows.rows });
    } catch (e) { next(e); }
  });

  router.post("/beds", auth, requireRoles("hospital_admin"), async (req, res, next) => {
    const client = await pool.connect();
    try {
      const input = bedSchema.parse(req.body);
      const context = getAuth(res);
      await client.query("BEGIN");
      const id = randomUUID();
      const inserted = await client.query(
        "INSERT INTO beds (id, hospital_id, ward_id, bed_number, bed_type, status) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *",
        [id, hospitalId, input.wardId, input.bedNumber, input.bedType, input.status]
      );
      await writeAudit(client, context, "bed.created", "bed", id, "success", req.id, { wardId: input.wardId, bedNumber: input.bedNumber });
      await enqueueOutboxEvent(client, config, { entityType: "bed", entityId: id, eventType: "bed.created", payload: { wardId: input.wardId, bedType: input.bedType, status: input.status } });
      await client.query("COMMIT");
      res.status(201).json({ bed: inserted.rows[0] });
    } catch (e) { await client.query("ROLLBACK").catch(() => undefined); next(e); } finally { client.release(); }
  });

  router.patch("/beds/:bedId/status", ...resourceAdmin, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const bedId = uuid.parse(req.params.bedId);
      const { status } = z.object({ status: bedStatusEnum }).strict().parse(req.body);
      const context = getAuth(res);
      await client.query("BEGIN");
      const cur = await client.query("SELECT * FROM beds WHERE id = $1::uuid AND hospital_id = $2::uuid FOR UPDATE", [bedId, hospitalId]);
      if (!cur.rowCount) { await client.query("ROLLBACK"); res.status(404).json({ error: { code: "NOT_FOUND", message: "Bed not found" } }); return; }
      const activeAdm = await client.query("SELECT id FROM admissions WHERE bed_id = $1::uuid AND hospital_id = $2::uuid AND status = 'ACTIVE'", [bedId, hospitalId]);
      if (activeAdm.rowCount && status !== "OCCUPIED") {
        await client.query("ROLLBACK");
        res.status(409).json({ error: { code: "BED_HAS_ACTIVE_ADMISSION", message: "Discharge or transfer patient before changing bed status" } });
        return;
      }
      const nextVersion = Number(cur.rows[0].version) + 1;
      const updated = await client.query("UPDATE beds SET status = $1, version = $2, updated_at = now() WHERE id = $3::uuid AND hospital_id = $4::uuid RETURNING *", [status, nextVersion, bedId, hospitalId]);
      await enqueueOutboxEvent(client, config, { entityType: "bed", entityId: bedId, eventType: "bed.status_changed", recordVersion: nextVersion, baseVersion: Number(cur.rows[0].version), payload: { status } });
      await client.query("COMMIT");
      res.json({ bed: updated.rows[0] });
    } catch (e) { await client.query("ROLLBACK").catch(() => undefined); next(e); } finally { client.release(); }
  });

  router.post("/beds/reserve", ...emergencyWrite, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const input = reserveSchema.parse(req.body);
      const context = getAuth(res);
      await client.query("BEGIN");
      const bed = await client.query("SELECT * FROM beds WHERE id = $1::uuid AND hospital_id = $2::uuid FOR UPDATE", [input.bedId, hospitalId]);
      if (!bed.rowCount) { await client.query("ROLLBACK"); res.status(404).json({ error: { code: "NOT_FOUND", message: "Bed not found" } }); return; }
      if (bed.rows[0].status !== "AVAILABLE") { await client.query("ROLLBACK"); res.status(409).json({ error: { code: "BED_NOT_AVAILABLE", message: `Bed is currently ${bed.rows[0].status}` } }); return; }
      const id = randomUUID();
      await client.query("UPDATE beds SET status = 'RESERVED', version = version + 1, updated_at = now() WHERE id = $1::uuid AND hospital_id = $2::uuid", [input.bedId, hospitalId]);
      const inserted = await client.query(
        "INSERT INTO bed_reservations (id, hospital_id, bed_id, patient_id, reserved_by, notes, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7::timestamptz) RETURNING *",
        [id, hospitalId, input.bedId, input.patientId ?? null, context.user.id, input.notes ?? null, input.expiresAt ?? null]
      );
      await enqueueOutboxEvent(client, config, { entityType: "bed", entityId: input.bedId, eventType: "bed.reserved", payload: { reservationId: id, status: "RESERVED" } });
      await client.query("COMMIT");
      res.status(201).json({ reservation: inserted.rows[0] });
    } catch (e) { await client.query("ROLLBACK").catch(() => undefined); next(e); } finally { client.release(); }
  });

  // ADMISSIONS, DISCHARGES & TRANSFERS (strictly transactional with FOR UPDATE row locks)
  router.get("/admissions", ...staffRead, async (_req, res, next) => {
    try {
      const rows = await pool.query(`
        SELECT a.*, w.name AS ward_name, b.bed_number, b.bed_type,
          p.patient_identifier, p.first_name AS patient_first_name, p.last_name AS patient_last_name,
          ec.case_code, ec.temp_patient_label, u.full_name AS doctor_name
        FROM admissions a
        JOIN wards w ON w.id = a.ward_id AND w.hospital_id = a.hospital_id
        JOIN beds b ON b.id = a.bed_id AND b.hospital_id = a.hospital_id
        LEFT JOIN patients p ON p.id = a.patient_id AND p.hospital_id = a.hospital_id
        LEFT JOIN emergency_cases ec ON ec.id = a.emergency_case_id AND ec.hospital_id = a.hospital_id
        LEFT JOIN users u ON u.id = a.admitting_doctor_id AND u.hospital_id = a.hospital_id
        WHERE a.hospital_id = $1::uuid
        ORDER BY CASE a.status WHEN 'ACTIVE' THEN 0 ELSE 1 END, a.admitted_at DESC
        LIMIT 200`, [hospitalId]);
      res.json({ data: rows.rows });
    } catch (e) { next(e); }
  });

  router.post("/admissions", ...resourceAdmin, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const input = admitSchema.parse(req.body);
      const context = getAuth(res);
      if (!input.patientId && !input.emergencyCaseId) {
        res.status(400).json({ error: { code: "SUBJECT_REQUIRED", message: "Provide a patientId or emergencyCaseId" } });
        return;
      }
      await client.query("BEGIN");
      const bedRes = await client.query("SELECT * FROM beds WHERE id = $1::uuid AND hospital_id = $2::uuid FOR UPDATE", [input.bedId, hospitalId]);
      if (!bedRes.rowCount) { await client.query("ROLLBACK"); res.status(404).json({ error: { code: "NOT_FOUND", message: "Bed not found" } }); return; }
      const bed = bedRes.rows[0];
      if (!["AVAILABLE", "RESERVED"].includes(bed.status)) {
        await client.query("ROLLBACK");
        res.status(409).json({ error: { code: "BED_UNAVAILABLE", message: `Bed is already ${bed.status}` } });
        return;
      }
      const existingAdm = await client.query("SELECT id FROM admissions WHERE hospital_id = $1::uuid AND bed_id = $2::uuid AND status = 'ACTIVE'", [hospitalId, input.bedId]);
      if (existingAdm.rowCount) {
        await client.query("ROLLBACK");
        res.status(409).json({ error: { code: "BED_OCCUPIED", message: "Bed already has an active admission" } });
        return;
      }
      const id = randomUUID();
      const inserted = await client.query(`
        INSERT INTO admissions (id, hospital_id, patient_id, emergency_case_id, ward_id, bed_id, admitting_doctor_id, admission_reason, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`, [
        id, hospitalId, input.patientId ?? null, input.emergencyCaseId ?? null,
        bed.ward_id, input.bedId, input.admittingDoctorId ?? null, input.admissionReason ?? null, context.user.id
      ]);
      await client.query("UPDATE beds SET status = 'OCCUPIED', version = version + 1, updated_at = now() WHERE id = $1::uuid AND hospital_id = $2::uuid", [input.bedId, hospitalId]);
      if (input.emergencyCaseId) {
        await client.query("UPDATE emergency_cases SET status = 'ADMITTED', version = version + 1, updated_at = now() WHERE id = $1::uuid AND hospital_id = $2::uuid", [input.emergencyCaseId, hospitalId]);
      }
      await writeAudit(client, context, "admission.created", "admission", id, "success", req.id, { bedId: input.bedId, wardId: bed.ward_id });
      await enqueueOutboxEvent(client, config, { entityType: "admission", entityId: id, eventType: "admission.created", recordVersion: 1, baseVersion: 0, payload: { wardId: bed.ward_id, bedId: input.bedId, status: "ACTIVE" } });
      await client.query("COMMIT");
      res.status(201).json({ admission: inserted.rows[0] });
    } catch (e) { await client.query("ROLLBACK").catch(() => undefined); next(e); } finally { client.release(); }
  });

  router.post("/admissions/:admissionId/discharge", ...resourceAdmin, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const admissionId = uuid.parse(req.params.admissionId);
      const { dischargeNotes } = z.object({ dischargeNotes: z.string().trim().max(2000).optional() }).strict().parse(req.body ?? {});
      const context = getAuth(res);
      await client.query("BEGIN");
      const cur = await client.query("SELECT * FROM admissions WHERE id = $1::uuid AND hospital_id = $2::uuid FOR UPDATE", [admissionId, hospitalId]);
      if (!cur.rowCount) { await client.query("ROLLBACK"); res.status(404).json({ error: { code: "NOT_FOUND", message: "Admission not found" } }); return; }
      const adm = cur.rows[0];
      if (adm.status !== "ACTIVE") { await client.query("ROLLBACK"); res.status(409).json({ error: { code: "INVALID_STATUS", message: "Only active admissions can be discharged" } }); return; }
      const nextVersion = Number(adm.version) + 1;
      const updated = await client.query(
        "UPDATE admissions SET status = 'DISCHARGED', discharge_notes = $1, discharged_at = now(), discharged_by = $2::uuid, version = $3, updated_at = now() WHERE id = $4::uuid AND hospital_id = $5::uuid RETURNING *",
        [dischargeNotes ?? null, context.user.id, nextVersion, admissionId, hospitalId]
      );
      await client.query("UPDATE beds SET status = 'CLEANING', version = version + 1, updated_at = now() WHERE id = $1::uuid AND hospital_id = $2::uuid", [adm.bed_id, hospitalId]);
      if (adm.emergency_case_id) {
        await client.query("UPDATE emergency_cases SET status = 'DISCHARGED', closed_at = COALESCE(closed_at, now()), version = version + 1, updated_at = now() WHERE id = $1::uuid AND hospital_id = $2::uuid", [adm.emergency_case_id, hospitalId]);
      }
      await writeAudit(client, context, "admission.discharged", "admission", admissionId, "success", req.id, { bedId: adm.bed_id });
      await enqueueOutboxEvent(client, config, { entityType: "admission", entityId: admissionId, eventType: "admission.discharged", recordVersion: nextVersion, baseVersion: Number(adm.version), payload: { bedId: adm.bed_id, status: "DISCHARGED" } });
      await client.query("COMMIT");
      res.json({ admission: updated.rows[0] });
    } catch (e) { await client.query("ROLLBACK").catch(() => undefined); next(e); } finally { client.release(); }
  });

  router.post("/admissions/:admissionId/transfer", ...resourceAdmin, async (req, res, next) => {
    const client = await pool.connect();
    try {
      const admissionId = uuid.parse(req.params.admissionId);
      const input = transferSchema.parse(req.body);
      const context = getAuth(res);
      await client.query("BEGIN");
      const cur = await client.query("SELECT * FROM admissions WHERE id = $1::uuid AND hospital_id = $2::uuid FOR UPDATE", [admissionId, hospitalId]);
      if (!cur.rowCount) { await client.query("ROLLBACK"); res.status(404).json({ error: { code: "NOT_FOUND", message: "Admission not found" } }); return; }
      const adm = cur.rows[0];
      if (adm.status !== "ACTIVE") { await client.query("ROLLBACK"); res.status(409).json({ error: { code: "INVALID_STATUS", message: "Only active admissions can be transferred" } }); return; }
      if (adm.bed_id === input.toBedId) { await client.query("ROLLBACK"); res.status(400).json({ error: { code: "SAME_BED", message: "Destination bed must differ from current bed" } }); return; }
      // Lock beds in deterministic UUID order to prevent deadlocks
      const lockIds = [adm.bed_id, input.toBedId].sort();
      await client.query("SELECT id FROM beds WHERE id = ANY($1::uuid[]) AND hospital_id = $2::uuid FOR UPDATE", [lockIds, hospitalId]);
      const destRes = await client.query("SELECT * FROM beds WHERE id = $1::uuid AND hospital_id = $2::uuid", [input.toBedId, hospitalId]);
      if (!destRes.rowCount) { await client.query("ROLLBACK"); res.status(404).json({ error: { code: "NOT_FOUND", message: "Destination bed not found" } }); return; }
      const dest = destRes.rows[0];
      if (dest.status !== "AVAILABLE") { await client.query("ROLLBACK"); res.status(409).json({ error: { code: "BED_UNAVAILABLE", message: `Destination bed is ${dest.status}` } }); return; }

      const transferId = randomUUID();
      const nextVersion = Number(adm.version) + 1;
      await client.query("UPDATE beds SET status = 'CLEANING', version = version + 1, updated_at = now() WHERE id = $1::uuid AND hospital_id = $2::uuid", [adm.bed_id, hospitalId]);
      await client.query("UPDATE beds SET status = 'OCCUPIED', version = version + 1, updated_at = now() WHERE id = $1::uuid AND hospital_id = $2::uuid", [dest.id, hospitalId]);
      const updated = await client.query("UPDATE admissions SET ward_id = $1::uuid, bed_id = $2::uuid, version = $3, updated_at = now() WHERE id = $4::uuid AND hospital_id = $5::uuid RETURNING *", [dest.ward_id, dest.id, nextVersion, admissionId, hospitalId]);
      await client.query(
        "INSERT INTO bed_transfers (id, hospital_id, admission_id, from_ward_id, from_bed_id, to_ward_id, to_bed_id, reason, transferred_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [transferId, hospitalId, admissionId, adm.ward_id, adm.bed_id, dest.ward_id, dest.id, input.reason, context.user.id]
      );
      await writeAudit(client, context, "admission.transferred", "bed_transfer", transferId, "success", req.id, { fromBedId: adm.bed_id, toBedId: dest.id, reason: input.reason });
      await enqueueOutboxEvent(client, config, { entityType: "bed_transfer", entityId: transferId, eventType: "bed.transferred", payload: { admissionId, fromBedId: adm.bed_id, toBedId: dest.id } });
      await client.query("COMMIT");
      res.json({ admission: updated.rows[0], transferId });
    } catch (e) { await client.query("ROLLBACK").catch(() => undefined); next(e); } finally { client.release(); }
  });

  // STAFF SHIFTS
  router.get("/shifts", ...staffRead, async (_req, res, next) => {
    try {
      const rows = await pool.query(`
        SELECT s.*, u.full_name, u.role_key, d.name AS department_name
        FROM staff_shifts s
        JOIN users u ON u.id = s.user_id AND u.hospital_id = s.hospital_id
        LEFT JOIN departments d ON d.id = s.department_id AND d.hospital_id = s.hospital_id
        WHERE s.hospital_id = $1::uuid
        ORDER BY s.shift_date DESC, s.starts_at ASC LIMIT 200`, [hospitalId]);
      res.json({ data: rows.rows });
    } catch (e) { next(e); }
  });

  router.post("/shifts", auth, requireRoles("hospital_admin"), async (req, res, next) => {
    const client = await pool.connect();
    try {
      const input = shiftSchema.parse(req.body);
      const context = getAuth(res);
      await client.query("BEGIN");
      const id = randomUUID();
      const inserted = await client.query(
        "INSERT INTO staff_shifts (id, hospital_id, user_id, department_id, shift_date, starts_at, ends_at, shift_role, created_by) VALUES ($1,$2,$3,$4,$5::date,$6::time,$7::time,$8,$9) RETURNING *",
        [id, hospitalId, input.userId, input.departmentId ?? null, input.shiftDate, input.startsAt, input.endsAt, input.shiftRole, context.user.id]
      );
      await enqueueOutboxEvent(client, config, { entityType: "staff_shift", entityId: id, eventType: "staff_shift.created", payload: { shiftDate: input.shiftDate, shiftRole: input.shiftRole } });
      await client.query("COMMIT");
      res.status(201).json({ shift: inserted.rows[0] });
    } catch (e) { await client.query("ROLLBACK").catch(() => undefined); next(e); } finally { client.release(); }
  });

  router.patch("/shifts/:shiftId/status", auth, requireRoles("hospital_admin"), async (req, res, next) => {
    try {
      const shiftId = uuid.parse(req.params.shiftId);
      const { status } = z.object({ status: shiftStatusEnum }).strict().parse(req.body);
      const updated = await pool.query("UPDATE staff_shifts SET status = $1, updated_at = now() WHERE id = $2::uuid AND hospital_id = $3::uuid RETURNING *", [status, shiftId, hospitalId]);
      if (!updated.rowCount) { res.status(404).json({ error: { code: "NOT_FOUND", message: "Shift not found" } }); return; }
      res.json({ shift: updated.rows[0] });
    } catch (e) { next(e); }
  });

  return router;
}
