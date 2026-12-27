import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import type { Pool } from "pg";
import type { ServiceConfig } from "../config.js";
import { getAuth, requireAuth, requireRoles } from "../auth/middleware.js";
import { writeAudit } from "../auth/audit.js";
import { enqueueOutboxEvent } from "../sync/outbox.js";
import type { AuthRole } from "../auth/types.js";
import { APPOINTMENT_STATUSES, isValidDateRange, transitionsAllowed } from "./logic.js";
import { fitsSingleLocalDay, getLocalParts, isValidTimeZone } from "./timezone.js";

const staffRoles: AuthRole[] = ["hospital_admin", "doctor", "nurse", "receptionist"];
const allRoles: AuthRole[] = [...staffRoles, "patient"];

const uuidSchema = z.string().uuid();
const timestamp = z.string().datetime({ offset: true });
const timeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

const rangeQuery = z
  .object({
    from: timestamp,
    to: timestamp,
    doctorId: uuidSchema.optional(),
    departmentId: uuidSchema.optional(),
    status: z.enum(APPOINTMENT_STATUSES).optional(),
    search: z.string().trim().max(120).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(100),
    offset: z.coerce.number().int().min(0).default(0)
  })
  .strict()
  .refine((value) => isValidDateRange(value.from, value.to, 31), {
    message: "Schedule range must be positive and no longer than 31 days"
  });

const scheduleQuery = z
  .object({
    from: timestamp,
    to: timestamp
  })
  .strict()
  .refine((value) => isValidDateRange(value.from, value.to, 31), {
    message: "Schedule range must be positive and no longer than 31 days"
  });

const booking = z
  .object({
    patientId: uuidSchema,
    doctorId: uuidSchema,
    departmentId: uuidSchema,
    startsAt: timestamp,
    durationMinutes: z.number().int().min(5).max(480).default(30),
    reason: z.string().trim().max(1000).optional()
  })
  .strict();

const availabilityInput = z
  .object({
    departmentId: uuidSchema,
    weekday: z.number().int().min(0).max(6),
    startsAt: timeOfDay,
    endsAt: timeOfDay,
    status: z.enum(["active", "inactive"]).default("active")
  })
  .strict()
  .refine((value) => value.endsAt > value.startsAt, {
    message: "Availability end must be after start"
  });

const availabilityUpdate = z
  .object({
    departmentId: uuidSchema.optional(),
    weekday: z.number().int().min(0).max(6).optional(),
    startsAt: timeOfDay.optional(),
    endsAt: timeOfDay.optional(),
    status: z.enum(["active", "inactive"]).optional()
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field must be provided for update"
  });

const statusInput = z
  .object({
    status: z.enum(["CONFIRMED", "CHECKED_IN", "IN_PROGRESS", "COMPLETED", "NO_SHOW"]),
    reason: z.string().trim().max(1000).optional()
  })
  .strict();

const cancelInput = z
  .object({
    reason: z.string().trim().min(1, "Cancellation reason is required").max(1000)
  })
  .strict();

const patientLinkInput = z
  .object({
    patientId: uuidSchema,
    userId: uuidSchema
  })
  .strict();

function parseUuidParam(value: string): string {
  return uuidSchema.parse(value);
}

/** Acquires a transaction-scoped advisory lock per (hospital, doctor) to serialize conflicting bookings. */
async function lockDoctor(
  client: { query: (sql: string, values?: unknown[]) => Promise<unknown> },
  hospitalId: string,
  doctorId: string
): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`${hospitalId}:${doctorId}`]);
}

function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, "\\$&");
}

export function createAppointmentRouter(pool: Pool, config: ServiceConfig): Router {
  const router = Router();
  const auth = requireAuth(pool, config);
  const hospitalId = config.hospitalId!;
  const hospitalTimezone = config.hospitalTimezone && isValidTimeZone(config.hospitalTimezone) ? config.hospitalTimezone : "UTC";
  const staffRead = [auth, requireRoles(...staffRoles)];
  const anyRead = [auth, requireRoles(...allRoles)];

  router.get("/doctors", ...staffRead, async (_request, response, next) => {
    try {
      const result = await pool.query(
        `SELECT u.id, u.full_name, d.department_id, d.specialty, dep.name AS department_name
         FROM doctors d
         JOIN users u ON u.id = d.user_id AND u.hospital_id = d.hospital_id
         LEFT JOIN departments dep ON dep.id = d.department_id AND dep.hospital_id = d.hospital_id
         WHERE d.hospital_id = $1 AND u.status = 'active'
         ORDER BY u.full_name`,
        [hospitalId]
      );
      response.json({ data: result.rows });
    } catch (error) {
      next(error);
    }
  });

  // Static /appointments/* paths must be registered before /appointments/:appointmentId
  router.get("/appointments/summary", ...anyRead, async (_request, response, next) => {
    try {
      const context = getAuth(response);
      const values: unknown[] = [hospitalId];
      let scopePredicate = "";
      if (context.user.role === "doctor") {
        values.push(context.user.id);
        scopePredicate = ` AND a.doctor_id = $${values.length}`;
      } else if (context.user.role === "patient") {
        values.push(context.user.id);
        scopePredicate = ` AND EXISTS (SELECT 1 FROM patient_account_links l WHERE l.hospital_id = a.hospital_id AND l.patient_id = a.patient_id AND l.user_id = $${values.length})`;
      }
      const result = await pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE a.starts_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
                              AND a.starts_at < (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC'
                              AND a.status NOT IN ('CANCELLED','NO_SHOW'))::int AS today,
           COUNT(*) FILTER (WHERE a.starts_at >= now() AND a.status IN ('SCHEDULED','CONFIRMED','CHECKED_IN'))::int AS upcoming,
           COUNT(*) FILTER (WHERE a.status = 'COMPLETED')::int AS completed,
           COUNT(*) FILTER (WHERE a.status = 'CANCELLED')::int AS cancelled,
           COUNT(*) FILTER (WHERE a.status = 'IN_PROGRESS')::int AS in_progress,
           COUNT(*) FILTER (WHERE a.status = 'SCHEDULED')::int AS scheduled,
           COUNT(*) FILTER (WHERE a.status = 'CONFIRMED')::int AS confirmed,
           COUNT(*) FILTER (WHERE a.status = 'CHECKED_IN')::int AS checked_in,
           COUNT(*) FILTER (WHERE a.status = 'NO_SHOW')::int AS no_show
         FROM appointments a
         WHERE a.hospital_id = $1${scopePredicate}`,
        values
      );
      const row = result.rows[0] ?? {};
      response.json({
        timezone: hospitalTimezone,
        today: row.today ?? 0,
        upcoming: row.upcoming ?? 0,
        completed: row.completed ?? 0,
        cancelled: row.cancelled ?? 0,
        inProgress: row.in_progress ?? 0,
        scheduled: row.scheduled ?? 0,
        confirmed: row.confirmed ?? 0,
        checkedIn: row.checked_in ?? 0,
        noShow: row.no_show ?? 0
      });
    } catch (error) {
      next(error);
    }
  });

  router.get("/appointments/patient-links", auth, requireRoles("hospital_admin"), async (_request, response, next) => {
    try {
      const result = await pool.query(
        `SELECT l.id, l.patient_id, l.user_id, l.linked_by, l.created_at,
                p.patient_identifier, p.first_name AS patient_first_name, p.last_name AS patient_last_name, p.email AS patient_email,
                u.full_name AS user_full_name, u.email AS user_email
         FROM patient_account_links l
         JOIN patients p ON p.id = l.patient_id AND p.hospital_id = l.hospital_id
         JOIN users u ON u.id = l.user_id AND u.hospital_id = l.hospital_id
         WHERE l.hospital_id = $1
         ORDER BY l.created_at DESC`,
        [hospitalId]
      );
      response.json({ data: result.rows });
    } catch (error) {
      next(error);
    }
  });

  router.post("/appointments/patient-links", auth, requireRoles("hospital_admin"), async (request, response, next) => {
    const client = await pool.connect();
    try {
      const input = patientLinkInput.parse(request.body);
      const context = getAuth(response);
      await client.query("BEGIN");
      const match = await client.query(
        `SELECT p.id
         FROM patients p
         JOIN users u ON u.id = $2 AND u.hospital_id = p.hospital_id AND u.role_key = 'patient' AND u.status = 'active' AND lower(u.email) = lower(p.email)
         WHERE p.id = $1 AND p.hospital_id = $3 AND p.status = 'active'`,
        [input.patientId, input.userId, hospitalId]
      );
      if (!match.rowCount) {
        await client.query("ROLLBACK");
        response.status(400).json({
          error: {
            code: "PATIENT_ACCOUNT_MISMATCH",
            message: "Active patient account and patient record must belong to this hospital and have matching email addresses",
            requestId: request.id
          }
        });
        return;
      }
      const id = randomUUID();
      await client.query(
        "INSERT INTO patient_account_links (id, hospital_id, patient_id, user_id, linked_by) VALUES ($1, $2, $3, $4, $5)",
        [id, hospitalId, input.patientId, input.userId, context.user.id]
      );
      await writeAudit(client, context, "patient_account.linked", "patient", input.patientId, "success", request.id, { userId: input.userId });
      await client.query("COMMIT");
      response.status(201).json({ linked: true, id });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      next(error);
    } finally {
      client.release();
    }
  });

  router.get("/appointments", ...anyRead, async (request, response, next) => {
    try {
      const query = rangeQuery.parse(request.query);
      const context = getAuth(response);
      const values: unknown[] = [hospitalId, query.from, query.to];
      let filters = "";

      if (query.doctorId) {
        values.push(query.doctorId);
        filters += ` AND a.doctor_id = $${values.length}`;
      }
      if (query.departmentId) {
        values.push(query.departmentId);
        filters += ` AND a.department_id = $${values.length}`;
      }
      if (query.status) {
        values.push(query.status);
        filters += ` AND a.status = $${values.length}`;
      }
      if (query.search) {
        values.push(`%${escapeLike(query.search)}%`);
        const idx = values.length;
        filters += ` AND (p.first_name ILIKE $${idx} ESCAPE '\\' OR p.last_name ILIKE $${idx} ESCAPE '\\' OR p.patient_identifier ILIKE $${idx} ESCAPE '\\' OR u.full_name ILIKE $${idx} ESCAPE '\\' OR COALESCE(a.reason, '') ILIKE $${idx} ESCAPE '\\')`;
      }

      if (context.user.role === "doctor") {
        values.push(context.user.id);
        filters += ` AND a.doctor_id = $${values.length}`;
      } else if (context.user.role === "patient") {
        values.push(context.user.id);
        filters += ` AND EXISTS (SELECT 1 FROM patient_account_links l WHERE l.hospital_id = a.hospital_id AND l.patient_id = a.patient_id AND l.user_id = $${values.length})`;
      }

      const whereClause = `a.hospital_id = $1 AND a.starts_at < $3::timestamptz AND a.ends_at > $2::timestamptz${filters}`;
      const fromJoin = `FROM appointments a
        JOIN patients p ON p.id = a.patient_id AND p.hospital_id = a.hospital_id
        JOIN users u ON u.id = a.doctor_id AND u.hospital_id = a.hospital_id
        JOIN departments d ON d.id = a.department_id AND d.hospital_id = a.hospital_id`;

      const countResult = await pool.query(`SELECT COUNT(*)::int AS total ${fromJoin} WHERE ${whereClause}`, values);
      const dataValues = [...values, query.limit, query.offset];
      const result = await pool.query(
        `SELECT a.id, a.patient_id, a.doctor_id, a.department_id, a.starts_at, a.ends_at, a.duration_minutes, a.status, a.reason, a.version, a.created_at, a.updated_at,
                p.patient_identifier, p.first_name AS patient_first_name, p.last_name AS patient_last_name,
                u.full_name AS doctor_name, d.name AS department_name
         ${fromJoin}
         WHERE ${whereClause}
         ORDER BY a.starts_at ASC
         LIMIT $${dataValues.length - 1} OFFSET $${dataValues.length}`,
        dataValues
      );

      response.json({
        data: result.rows,
        total: countResult.rows[0]?.total ?? result.rowCount ?? 0,
        limit: query.limit,
        offset: query.offset,
        range: { from: query.from, to: query.to }
      });
    } catch (error) {
      next(error);
    }
  });

  router.post("/appointments", auth, requireRoles("hospital_admin", "receptionist"), async (request, response, next) => {
    const client = await pool.connect();
    try {
      const input = booking.parse(request.body);
      const context = getAuth(response);
      const startMs = Date.parse(input.startsAt);
      if (startMs <= Date.now() - 60_000) {
        response.status(400).json({ error: { code: "APPOINTMENT_IN_PAST", message: "Appointment must be in the future", requestId: request.id } });
        return;
      }
      const startsAt = new Date(startMs);
      const endsAt = new Date(startMs + input.durationMinutes * 60_000);
      if (!fitsSingleLocalDay(startsAt, endsAt, hospitalTimezone)) {
        response.status(400).json({ error: { code: "CROSSES_DAY_BOUNDARY", message: `Appointment must fit within one day in ${hospitalTimezone}`, requestId: request.id } });
        return;
      }

      await client.query("BEGIN");
      await lockDoctor(client, hospitalId, input.doctorId);

      const [patient, doctor, department] = await Promise.all([
        client.query("SELECT id FROM patients WHERE id = $1 AND hospital_id = $2 AND status = 'active'", [input.patientId, hospitalId]),
        client.query(
          `SELECT u.id, d.department_id
           FROM users u
           JOIN doctors d ON d.user_id = u.id AND d.hospital_id = u.hospital_id
           WHERE u.id = $1 AND u.hospital_id = $2 AND u.role_key = 'doctor' AND u.status = 'active'`,
          [input.doctorId, hospitalId]
        ),
        client.query("SELECT id FROM departments WHERE id = $1 AND hospital_id = $2 AND status = 'active'", [input.departmentId, hospitalId])
      ]);

      if (!patient.rowCount || !doctor.rowCount || !department.rowCount) {
        await client.query("ROLLBACK");
        response.status(400).json({
          error: {
            code: "INVALID_APPOINTMENT_REFERENCE",
            message: "Patient, active doctor, or department is invalid for this hospital",
            requestId: request.id
          }
        });
        return;
      }
      if (doctor.rows[0].department_id !== input.departmentId) {
        await client.query("ROLLBACK");
        response.status(400).json({
          error: {
            code: "DOCTOR_DEPARTMENT_MISMATCH",
            message: "Selected doctor is not assigned to this department in this hospital",
            requestId: request.id
          }
        });
        return;
      }

      const localStart = startsAt.toISOString();
      const localEnd = endsAt.toISOString();
      const startParts = getLocalParts(startsAt, hospitalTimezone);
      const endLastParts = getLocalParts(new Date(endsAt.getTime() - 1), hospitalTimezone);
      const availability = await client.query(
        `SELECT id FROM doctor_availability
         WHERE hospital_id = $1 AND doctor_id = $2 AND department_id = $3
           AND weekday = $4::smallint
           AND status = 'active'
           AND starts_at <= $5::time
           AND ends_at >= $6::time
         LIMIT 1`,
        [hospitalId, input.doctorId, input.departmentId, startParts.weekday, startParts.time, endLastParts.time]
      );
      if (!availability.rowCount) {
        await client.query("ROLLBACK");
        response.status(409).json({
          error: {
            code: "OUTSIDE_DOCTOR_AVAILABILITY",
            message: "Appointment is outside the doctor's configured availability",
            requestId: request.id
          }
        });
        return;
      }

      const overlap = await client.query(
        `SELECT id FROM appointments
         WHERE hospital_id = $1 AND doctor_id = $2
           AND status NOT IN ('CANCELLED','NO_SHOW','COMPLETED')
           AND starts_at < $4 AND ends_at > $3
         LIMIT 1`,
        [hospitalId, input.doctorId, localStart, localEnd]
      );
      if (overlap.rowCount) {
        await client.query("ROLLBACK");
        response.status(409).json({
          error: {
            code: "DOCTOR_TIME_CONFLICT",
            message: "Doctor already has an overlapping appointment",
            requestId: request.id
          }
        });
        return;
      }

      const id = randomUUID();
      const result = await client.query(
        `INSERT INTO appointments (id, hospital_id, patient_id, doctor_id, department_id, starts_at, ends_at, duration_minutes, reason, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING *`,
        [id, hospitalId, input.patientId, input.doctorId, input.departmentId, localStart, localEnd, input.durationMinutes, input.reason ?? null, context.user.id]
      );
      await client.query(
        `INSERT INTO appointment_history (id, hospital_id, appointment_id, actor_user_id, action, new_status, reason)
         VALUES ($1, $2, $3, $4, 'created', 'SCHEDULED', $5)`,
        [randomUUID(), hospitalId, id, context.user.id, input.reason ?? null]
      );
      await writeAudit(client, context, "appointment.created", "appointment", id, "success", request.id, {
        doctorId: input.doctorId,
        patientId: input.patientId,
        departmentId: input.departmentId,
        startsAt: localStart,
        durationMinutes: input.durationMinutes
      });
      await enqueueOutboxEvent(client, config, {
        entityType: "appointment",
        entityId: id,
        eventType: "appointment.created",
        payload: { departmentId: input.departmentId, startsAt: localStart, durationMinutes: input.durationMinutes, status: "SCHEDULED" }
      });
      await client.query("COMMIT");
      response.status(201).json({ appointment: result.rows[0] });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      next(error);
    } finally {
      client.release();
    }
  });

  router.get("/appointments/:appointmentId", ...anyRead, async (request, response, next) => {
    try {
      const appointmentId = parseUuidParam(request.params.appointmentId);
      const context = getAuth(response);
      const values: unknown[] = [appointmentId, hospitalId];
      let scopeFilter = "";
      if (context.user.role === "patient") {
        values.push(context.user.id);
        scopeFilter = ` AND EXISTS (SELECT 1 FROM patient_account_links l WHERE l.patient_id = a.patient_id AND l.hospital_id = a.hospital_id AND l.user_id = $3)`;
      } else if (context.user.role === "doctor") {
        values.push(context.user.id);
        scopeFilter = ` AND a.doctor_id = $3`;
      }
      const result = await pool.query(
        `SELECT a.*, p.patient_identifier, p.first_name AS patient_first_name, p.last_name AS patient_last_name,
                p.phone AS patient_phone, p.email AS patient_email,
                u.full_name AS doctor_name, d.name AS department_name
         FROM appointments a
         JOIN patients p ON p.id = a.patient_id AND p.hospital_id = a.hospital_id
         JOIN users u ON u.id = a.doctor_id AND u.hospital_id = a.hospital_id
         JOIN departments d ON d.id = a.department_id AND d.hospital_id = a.hospital_id
         WHERE a.id = $1 AND a.hospital_id = $2${scopeFilter}`,
        values
      );
      if (!result.rowCount) {
        response.status(404).json({ error: { code: "NOT_FOUND", message: "Appointment not found", requestId: request.id } });
        return;
      }
      const history = await pool.query(
        `SELECT h.id, h.action, h.previous_status, h.new_status, h.reason, h.actor_user_id, u.full_name AS actor_name, h.created_at
         FROM appointment_history h
         LEFT JOIN users u ON u.id = h.actor_user_id AND u.hospital_id = h.hospital_id
         WHERE h.hospital_id = $1 AND h.appointment_id = $2
         ORDER BY h.created_at ASC`,
        [hospitalId, appointmentId]
      );
      response.json({ appointment: result.rows[0], history: history.rows });
    } catch (error) {
      next(error);
    }
  });

  router.get("/doctors/:doctorId/schedule", auth, requireRoles(...staffRoles), async (request, response, next) => {
    try {
      const doctorId = parseUuidParam(request.params.doctorId);
      const range = scheduleQuery.parse(request.query);
      const context = getAuth(response);
      if (context.user.role === "doctor" && context.user.id !== doctorId) {
        response.status(403).json({ error: { code: "FORBIDDEN", message: "Doctors may only view their own schedule", requestId: request.id } });
        return;
      }
      const doctor = await pool.query("SELECT user_id FROM doctors WHERE user_id = $1 AND hospital_id = $2", [doctorId, hospitalId]);
      if (!doctor.rowCount) {
        response.status(404).json({ error: { code: "DOCTOR_NOT_FOUND", message: "Doctor not found", requestId: request.id } });
        return;
      }
      const [availability, appointments] = await Promise.all([
        pool.query(
          `SELECT a.id, a.department_id, a.weekday, a.starts_at, a.ends_at, a.status, d.name AS department_name
           FROM doctor_availability a
           JOIN departments d ON d.id = a.department_id AND d.hospital_id = a.hospital_id
           WHERE a.hospital_id = $1 AND a.doctor_id = $2 AND a.status = 'active'
           ORDER BY a.weekday, a.starts_at`,
          [hospitalId, doctorId]
        ),
        pool.query(
          `SELECT a.id, a.patient_id, a.department_id, a.starts_at, a.ends_at, a.duration_minutes, a.status, a.reason,
                  p.patient_identifier, p.first_name AS patient_first_name, p.last_name AS patient_last_name, d.name AS department_name
           FROM appointments a
           JOIN patients p ON p.id = a.patient_id AND p.hospital_id = a.hospital_id
           JOIN departments d ON d.id = a.department_id AND d.hospital_id = a.hospital_id
           WHERE a.hospital_id = $1 AND a.doctor_id = $2
             AND a.starts_at < $4::timestamptz AND a.ends_at > $3::timestamptz
             AND a.status NOT IN ('CANCELLED','NO_SHOW')
           ORDER BY a.starts_at ASC`,
          [hospitalId, doctorId, range.from, range.to]
        )
      ]);
      response.json({ timezone: hospitalTimezone, availability: availability.rows, appointments: appointments.rows, range });
    } catch (error) {
      next(error);
    }
  });

  router.get("/doctors/:doctorId/availability", auth, requireRoles(...staffRoles), async (request, response, next) => {
    try {
      const doctorId = parseUuidParam(request.params.doctorId);
      const context = getAuth(response);
      if (context.user.role === "doctor" && context.user.id !== doctorId) {
        response.status(403).json({ error: { code: "FORBIDDEN", message: "Doctors may only view their own availability", requestId: request.id } });
        return;
      }
      const result = await pool.query(
        `SELECT a.id, a.doctor_id, a.department_id, a.weekday, a.starts_at, a.ends_at, a.status, a.created_at, a.updated_at, d.name AS department_name
         FROM doctor_availability a
         JOIN departments d ON d.id = a.department_id AND d.hospital_id = a.hospital_id
         WHERE a.hospital_id = $1 AND a.doctor_id = $2
         ORDER BY a.weekday, a.starts_at`,
        [hospitalId, doctorId]
      );
      response.json({ data: result.rows });
    } catch (error) {
      next(error);
    }
  });

  router.post("/doctors/:doctorId/availability", auth, requireRoles("hospital_admin", "doctor"), async (request, response, next) => {
    const client = await pool.connect();
    try {
      const doctorId = parseUuidParam(request.params.doctorId);
      const input = availabilityInput.parse(request.body);
      const context = getAuth(response);
      if (context.user.role === "doctor" && context.user.id !== doctorId) {
        response.status(403).json({ error: { code: "FORBIDDEN", message: "Doctors may only manage their own availability", requestId: request.id } });
        return;
      }
      await client.query("BEGIN");
      await lockDoctor(client, hospitalId, doctorId);

      const [doctor, department] = await Promise.all([
        client.query("SELECT user_id FROM doctors WHERE user_id = $1 AND hospital_id = $2", [doctorId, hospitalId]),
        client.query("SELECT id FROM departments WHERE id = $1 AND hospital_id = $2 AND status = 'active'", [input.departmentId, hospitalId])
      ]);
      if (!doctor.rowCount || !department.rowCount) {
        await client.query("ROLLBACK");
        response.status(400).json({ error: { code: "INVALID_AVAILABILITY_REFERENCE", message: "Doctor or active department not found in this hospital", requestId: request.id } });
        return;
      }

      if (input.status === "active") {
        const overlap = await client.query(
          `SELECT id FROM doctor_availability
           WHERE hospital_id = $1 AND doctor_id = $2 AND department_id = $3 AND weekday = $4 AND status = 'active'
             AND starts_at < $6::time AND ends_at > $5::time
           LIMIT 1`,
          [hospitalId, doctorId, input.departmentId, input.weekday, input.startsAt, input.endsAt]
        );
        if (overlap.rowCount) {
          await client.query("ROLLBACK");
          response.status(409).json({ error: { code: "AVAILABILITY_CONFLICT", message: "Availability windows overlap", requestId: request.id } });
          return;
        }
      }

      const id = randomUUID();
      const inserted = await client.query(
        `INSERT INTO doctor_availability (id, hospital_id, doctor_id, department_id, weekday, starts_at, ends_at, status, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [id, hospitalId, doctorId, input.departmentId, input.weekday, input.startsAt, input.endsAt, input.status, context.user.id]
      );
      await writeAudit(client, context, "doctor_availability.created", "doctor_availability", id, "success", request.id, {
        doctorId,
        departmentId: input.departmentId,
        weekday: input.weekday,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        status: input.status
      });
      await enqueueOutboxEvent(client, config, {
        entityType: "doctor_availability",
        entityId: id,
        eventType: "doctor_availability.created",
        payload: { departmentId: input.departmentId, weekday: input.weekday, status: input.status }
      });
      await client.query("COMMIT");
      response.status(201).json({ availability: inserted.rows[0] });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      next(error);
    } finally {
      client.release();
    }
  });

  router.patch("/doctors/:doctorId/availability/:availabilityId", auth, requireRoles("hospital_admin", "doctor"), async (request, response, next) => {
    const client = await pool.connect();
    try {
      const doctorId = parseUuidParam(request.params.doctorId);
      const availabilityId = parseUuidParam(request.params.availabilityId);
      const input = availabilityUpdate.parse(request.body);
      const context = getAuth(response);
      if (context.user.role === "doctor" && context.user.id !== doctorId) {
        response.status(403).json({ error: { code: "FORBIDDEN", message: "Doctors may only manage their own availability", requestId: request.id } });
        return;
      }

      await client.query("BEGIN");
      await lockDoctor(client, hospitalId, doctorId);

      const existing = await client.query(
        "SELECT * FROM doctor_availability WHERE id = $1 AND hospital_id = $2 AND doctor_id = $3 FOR UPDATE",
        [availabilityId, hospitalId, doctorId]
      );
      if (!existing.rowCount) {
        await client.query("ROLLBACK");
        response.status(404).json({ error: { code: "NOT_FOUND", message: "Availability window not found", requestId: request.id } });
        return;
      }

      const current = existing.rows[0];
      const nextDept = input.departmentId ?? current.department_id;
      const nextWeekday = input.weekday ?? Number(current.weekday);
      const nextStart = input.startsAt ?? String(current.starts_at).slice(0, 5);
      const nextEnd = input.endsAt ?? String(current.ends_at).slice(0, 5);
      const nextStatus = input.status ?? current.status;

      if (nextEnd <= nextStart) {
        await client.query("ROLLBACK");
        response.status(400).json({ error: { code: "INVALID_TIME_WINDOW", message: "Availability end must be after start", requestId: request.id } });
        return;
      }

      if (input.departmentId) {
        const department = await client.query("SELECT id FROM departments WHERE id = $1 AND hospital_id = $2 AND status = 'active'", [nextDept, hospitalId]);
        if (!department.rowCount) {
          await client.query("ROLLBACK");
          response.status(400).json({ error: { code: "INVALID_DEPARTMENT", message: "Active department not found in this hospital", requestId: request.id } });
          return;
        }
      }

      if (nextStatus === "active") {
        const overlap = await client.query(
          `SELECT id FROM doctor_availability
           WHERE hospital_id = $1 AND doctor_id = $2 AND department_id = $3 AND weekday = $4 AND status = 'active'
             AND id <> $7 AND starts_at < $6::time AND ends_at > $5::time
           LIMIT 1`,
          [hospitalId, doctorId, nextDept, nextWeekday, nextStart, nextEnd, availabilityId]
        );
        if (overlap.rowCount) {
          await client.query("ROLLBACK");
          response.status(409).json({ error: { code: "AVAILABILITY_CONFLICT", message: "Updated availability overlaps an existing active window", requestId: request.id } });
          return;
        }
      }

      const updated = await client.query(
        `UPDATE doctor_availability
         SET department_id = $1, weekday = $2, starts_at = $3, ends_at = $4, status = $5, updated_at = now()
         WHERE id = $6 AND hospital_id = $7 AND doctor_id = $8
         RETURNING *`,
        [nextDept, nextWeekday, nextStart, nextEnd, nextStatus, availabilityId, hospitalId, doctorId]
      );
      await writeAudit(client, context, "doctor_availability.updated", "doctor_availability", availabilityId, "success", request.id, {
        doctorId,
        departmentId: nextDept,
        weekday: nextWeekday,
        startsAt: nextStart,
        endsAt: nextEnd,
        status: nextStatus
      });
      await enqueueOutboxEvent(client, config, {
        entityType: "doctor_availability",
        entityId: availabilityId,
        eventType: "doctor_availability.updated",
        payload: { departmentId: nextDept, weekday: nextWeekday, status: nextStatus }
      });
      await client.query("COMMIT");
      response.json({ availability: updated.rows[0] });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      next(error);
    } finally {
      client.release();
    }
  });

  router.delete("/doctors/:doctorId/availability/:availabilityId", auth, requireRoles("hospital_admin", "doctor"), async (request, response, next) => {
    const client = await pool.connect();
    try {
      const doctorId = parseUuidParam(request.params.doctorId);
      const availabilityId = parseUuidParam(request.params.availabilityId);
      const context = getAuth(response);
      if (context.user.role === "doctor" && context.user.id !== doctorId) {
        response.status(403).json({ error: { code: "FORBIDDEN", message: "Doctors may only manage their own availability", requestId: request.id } });
        return;
      }
      await client.query("BEGIN");
      const result = await client.query(
        `UPDATE doctor_availability SET status = 'inactive', updated_at = now()
         WHERE id = $1 AND hospital_id = $2 AND doctor_id = $3
         RETURNING id`,
        [availabilityId, hospitalId, doctorId]
      );
      if (!result.rowCount) {
        await client.query("ROLLBACK");
        response.status(404).json({ error: { code: "NOT_FOUND", message: "Availability window not found", requestId: request.id } });
        return;
      }
      await writeAudit(client, context, "doctor_availability.deactivated", "doctor_availability", availabilityId, "success", request.id, { doctorId });
      await enqueueOutboxEvent(client, config, {
        entityType: "doctor_availability",
        entityId: availabilityId,
        eventType: "doctor_availability.deactivated",
        payload: { status: "inactive" }
      });
      await client.query("COMMIT");
      response.status(204).end();
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      next(error);
    } finally {
      client.release();
    }
  });

  router.patch("/appointments/:appointmentId/status", auth, requireRoles("hospital_admin", "doctor", "nurse", "receptionist"), async (request, response, next) => {
    const client = await pool.connect();
    try {
      const appointmentId = parseUuidParam(request.params.appointmentId);
      const input = statusInput.parse(request.body);
      const context = getAuth(response);
      await client.query("BEGIN");
      const current = await client.query(
        "SELECT id, doctor_id, status FROM appointments WHERE id = $1 AND hospital_id = $2 FOR UPDATE",
        [appointmentId, hospitalId]
      );
      if (!current.rowCount) {
        await client.query("ROLLBACK");
        response.status(404).json({ error: { code: "NOT_FOUND", message: "Appointment not found", requestId: request.id } });
        return;
      }
      if (context.user.role === "doctor" && context.user.id !== current.rows[0].doctor_id) {
        await client.query("ROLLBACK");
        response.status(403).json({ error: { code: "FORBIDDEN", message: "Doctor may only update own appointment", requestId: request.id } });
        return;
      }
      if (!transitionsAllowed(context.user.role, current.rows[0].status, input.status)) {
        await client.query("ROLLBACK");
        response.status(409).json({
          error: {
            code: "INVALID_STATUS_TRANSITION",
            message: `Cannot change ${current.rows[0].status} to ${input.status} as ${context.user.role}`,
            requestId: request.id
          }
        });
        return;
      }
      const result = await client.query(
        "UPDATE appointments SET status = $1, version = version + 1, updated_at = now() WHERE id = $2 AND hospital_id = $3 RETURNING *",
        [input.status, appointmentId, hospitalId]
      );
      await client.query(
        `INSERT INTO appointment_history (id, hospital_id, appointment_id, actor_user_id, action, previous_status, new_status, reason)
         VALUES ($1, $2, $3, $4, 'status_changed', $5, $6, $7)`,
        [randomUUID(), hospitalId, appointmentId, context.user.id, current.rows[0].status, input.status, input.reason ?? null]
      );
      await writeAudit(client, context, "appointment.status_changed", "appointment", appointmentId, "success", request.id, {
        from: current.rows[0].status,
        to: input.status,
        ...(input.reason && { reason: input.reason })
      });
      await enqueueOutboxEvent(client, config, {
        entityType: "appointment",
        entityId: appointmentId,
        eventType: "appointment.status_changed",
        payload: { from: current.rows[0].status, to: input.status }
      });
      await client.query("COMMIT");
      response.json({ appointment: result.rows[0] });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      next(error);
    } finally {
      client.release();
    }
  });

  router.patch("/appointments/:appointmentId/cancel", auth, requireRoles(...allRoles), async (request, response, next) => {
    const client = await pool.connect();
    try {
      const appointmentId = parseUuidParam(request.params.appointmentId);
      const input = cancelInput.parse(request.body);
      const context = getAuth(response);
      await client.query("BEGIN");
      const result = await client.query(
        "SELECT id, doctor_id, patient_id, status FROM appointments WHERE id = $1 AND hospital_id = $2 FOR UPDATE",
        [appointmentId, hospitalId]
      );
      if (!result.rowCount) {
        await client.query("ROLLBACK");
        response.status(404).json({ error: { code: "NOT_FOUND", message: "Appointment not found", requestId: request.id } });
        return;
      }
      const appointment = result.rows[0];
      if (context.user.role === "patient") {
        const link = await client.query(
          "SELECT 1 FROM patient_account_links WHERE hospital_id = $1 AND patient_id = $2 AND user_id = $3",
          [hospitalId, appointment.patient_id, context.user.id]
        );
        if (!link.rowCount || !["SCHEDULED", "CONFIRMED"].includes(appointment.status)) {
          await client.query("ROLLBACK");
          response.status(403).json({
            error: {
              code: "FORBIDDEN",
              message: "Patient may only cancel their own upcoming appointment",
              requestId: request.id
            }
          });
          return;
        }
      }
      if (context.user.role === "doctor" && context.user.id !== appointment.doctor_id) {
        await client.query("ROLLBACK");
        response.status(403).json({ error: { code: "FORBIDDEN", message: "Doctor may only cancel own appointment", requestId: request.id } });
        return;
      }
      if (!transitionsAllowed(context.user.role, appointment.status, "CANCELLED")) {
        await client.query("ROLLBACK");
        response.status(409).json({
          error: {
            code: "INVALID_STATUS_TRANSITION",
            message: `Appointment cannot be cancelled from ${appointment.status} by ${context.user.role}`,
            requestId: request.id
          }
        });
        return;
      }
      const updated = await client.query(
        "UPDATE appointments SET status = 'CANCELLED', version = version + 1, updated_at = now() WHERE id = $1 AND hospital_id = $2 RETURNING *",
        [appointmentId, hospitalId]
      );
      await client.query(
        `INSERT INTO appointment_history (id, hospital_id, appointment_id, actor_user_id, action, previous_status, new_status, reason)
         VALUES ($1, $2, $3, $4, 'cancelled', $5, 'CANCELLED', $6)`,
        [randomUUID(), hospitalId, appointmentId, context.user.id, appointment.status, input.reason]
      );
      await writeAudit(client, context, "appointment.cancelled", "appointment", appointmentId, "success", request.id, {
        from: appointment.status,
        to: "CANCELLED",
        reason: input.reason
      });
      await enqueueOutboxEvent(client, config, {
        entityType: "appointment",
        entityId: appointmentId,
        eventType: "appointment.cancelled",
        payload: { from: appointment.status, to: "CANCELLED" }
      });
      await client.query("COMMIT");
      response.json({ appointment: updated.rows[0] });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      next(error);
    } finally {
      client.release();
    }
  });

  return router;
}
