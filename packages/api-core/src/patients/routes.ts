import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, join, resolve, sep } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import type { Pool } from "pg";
import type { ServiceConfig } from "../config.js";
import { getAuth, requireAuth, requireRoles } from "../auth/middleware.js";
import { writeAudit } from "../auth/audit.js";
import { computePatientMatchKey, enqueueOutboxEvent } from "../sync/outbox.js";

const patientCreate = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  gender: z.enum(["female", "male", "other", "unknown"]).optional(),
  phone: z.string().trim().max(40).optional(),
  email: z.string().email().max(320).optional(),
  address: z.string().trim().max(2000).optional(),
  bloodGroup: z.string().trim().max(10).optional()
}).strict();

const patientUpdate = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  gender: z.enum(["female", "male", "other", "unknown"]).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  email: z.string().email().max(320).nullable().optional(),
  address: z.string().trim().max(2000).nullable().optional(),
  bloodGroup: z.string().trim().max(10).nullable().optional()
}).strict();

const encounterInput = z.object({
  encounterType: z.enum(["consultation", "follow_up", "telehealth"]).default("consultation"),
  doctorId: z.string().uuid().nullable().optional(),
  departmentId: z.string().uuid().nullable().optional(),
  chiefComplaint: z.string().trim().max(4000).optional(),
  doctorNotes: z.string().trim().max(8000).optional(),
  diagnosis: z.string().trim().max(4000).optional()
}).strict();

const prescriptionInput = z.object({
  encounterId: z.string().uuid().nullable().optional(),
  instructions: z.string().trim().max(4000).optional(),
  items: z.array(z.object({ medicineName: z.string().trim().min(1).max(160), dosage: z.string().trim().min(1).max(120), frequency: z.string().trim().min(1).max(120), duration: z.string().trim().min(1).max(120), instructions: z.string().trim().max(4000).optional() }).strict()).min(1).max(50)
}).strict();

const labReportInput = z.object({
  encounterId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(160),
  reportType: z.string().trim().min(1).max(80),
  mimeType: z.enum(["application/pdf", "image/jpeg", "image/png", "text/plain"]),
  fileName: z.string().trim().min(1).max(255),
  contentBase64: z.string().max(7_000_000).optional()
}).strict();

const dischargeInput = z.object({ encounterId: z.string().uuid().nullable().optional(), summary: z.string().trim().min(1).max(10000), dischargeInstructions: z.string().trim().max(10000).optional(), followUp: z.string().trim().max(10000).optional() }).strict();

function identifier(hospitalId: string): string {
  const suffix = hospitalId.replace(/-/g, "").slice(0, 6).toUpperCase();
  return `PT-${suffix}-${randomBytes(4).toString("hex").toUpperCase()}`;
}

const allowedLabExtensions: Record<string, string[]> = {
  "application/pdf": [".pdf"],
  "image/jpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "text/plain": [".txt"]
};

function getLabBaseDir(): string {
  return resolve(process.env.LAB_REPORT_DIR || "/data/lab-reports");
}

function safeLabPath(baseDir: string, hospitalId: string, patientId: string, fileName: string): string {
  const safeName = basename(fileName).replace(/[^a-zA-Z0-9_.-]/g, "_");
  const target = resolve(join(baseDir, hospitalId, patientId, safeName));
  if (!target.startsWith(`${baseDir}${sep}`)) {
    throw new Error("Invalid lab storage path");
  }
  return target;
}

export function createPatientRouter(pool: Pool, config: ServiceConfig): Router {
  const router = Router();
  const auth = requireAuth(pool, config);
  const hospitalId = config.hospitalId!;
  const clinicalReader = [auth, requireRoles("hospital_admin", "doctor", "nurse", "receptionist")];
  const patientWriter = [auth, requireRoles("hospital_admin", "receptionist")];
  const clinicalWriter = [auth, requireRoles("hospital_admin", "doctor")];
  const labUploader = [auth, requireRoles("hospital_admin", "doctor", "nurse", "receptionist")];

  router.get("/", ...clinicalReader, async (request, response, next) => {
    try {
      const q = typeof request.query.q === "string" ? request.query.q.trim() : "";
      const status = request.query.status === "inactive" ? "inactive" : "active";
      const result = await pool.query(`SELECT id,hospital_id,patient_identifier,first_name,last_name,date_of_birth,gender,phone,email,address,blood_group,status,version,created_at,updated_at
        FROM patients WHERE hospital_id=$1 AND status=$2
        AND ($3='' OR patient_identifier ILIKE '%'||$3||'%' OR first_name ILIKE '%'||$3||'%' OR last_name ILIKE '%'||$3||'%' OR phone ILIKE '%'||$3||'%')
        ORDER BY created_at DESC LIMIT 100`, [hospitalId, status, q]);
      response.json({ data: result.rows });
    } catch (error) { next(error); }
  });

  router.post("/", ...patientWriter, async (request, response, next) => {
    const client = await pool.connect();
    try {
      const input = patientCreate.parse(request.body);
      const context = getAuth(response);
      await client.query("BEGIN");
      const id = randomUUID();
      let patientIdentifier = identifier(hospitalId);
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          const inserted = await client.query(`INSERT INTO patients
            (id,hospital_id,patient_identifier,first_name,last_name,date_of_birth,gender,phone,email,address,blood_group,created_by,updated_by)
            VALUES ($1,$2,$3,$4,$5,$6::date,$7,$8,$9,$10,$11,$12,$12) RETURNING *`,
            [id,hospitalId,patientIdentifier,input.firstName,input.lastName,input.dateOfBirth ?? null,input.gender ?? "unknown",input.phone ?? null,input.email ?? null,input.address ?? null,input.bloodGroup ?? null,context.user.id]);
          await client.query(`INSERT INTO patient_history (id,hospital_id,patient_id,field_name,new_value,changed_by,request_id) VALUES ($1,$2,$3,'registration',NULL,$4,$5)`, [randomUUID(),hospitalId,id,context.user.id,request.id]);
          await writeAudit(client, context, "patient.registered", "patient", id, "success", request.id, { patientIdentifier });
          await enqueueOutboxEvent(client, config, {
            entityType: "patient",
            entityId: id,
            eventType: "patient.registered",
            recordVersion: 1,
            baseVersion: 0,
            payload: {
              patientIdentifier,
              status: "active",
              displayInitials: `${input.firstName[0] ?? ""}${input.lastName[0] ?? ""}`.toUpperCase(),
              birthYear: input.dateOfBirth ? Number(input.dateOfBirth.slice(0, 4)) : null,
              gender: input.gender ?? "unknown",
              matchKey: computePatientMatchKey({ dateOfBirth: input.dateOfBirth, gender: input.gender, phone: input.phone, email: input.email })
            }
          });
          await client.query("COMMIT");
          response.status(201).json({ patient: inserted.rows[0] });
          return;
        } catch (error) {
          const pgError = error as { code?: string };
          if (pgError.code === "23505" && attempt < 4) patientIdentifier = identifier(hospitalId);
          else throw error;
        }
      }
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); next(error); } finally { client.release(); }
  });

  router.get("/:patientId", ...clinicalReader, async (request, response, next) => {
    try {
      const result = await pool.query("SELECT * FROM patients WHERE id=$1 AND hospital_id=$2", [request.params.patientId,hospitalId]);
      if (!result.rowCount) { response.status(404).json({ error: { code:"NOT_FOUND", message:"Patient not found", requestId:request.id } }); return; }
      response.json({ patient: result.rows[0] });
    } catch (error) { next(error); }
  });

  router.put("/:patientId", ...patientWriter, async (request, response, next) => {
    const client = await pool.connect();
    try {
      const input = patientUpdate.parse(request.body);
      const context = getAuth(response);
      await client.query("BEGIN");
      const old = await client.query("SELECT * FROM patients WHERE id=$1 AND hospital_id=$2 FOR UPDATE", [request.params.patientId,hospitalId]);
      if (!old.rowCount) { await client.query("ROLLBACK"); response.status(404).json({ error:{code:"NOT_FOUND",message:"Patient not found",requestId:request.id} }); return; }
      const result = await client.query(`UPDATE patients SET first_name=$1,last_name=$2,date_of_birth=$3::date,gender=$4,phone=$5,email=$6,address=$7,blood_group=$8,updated_by=$9,version=version+1,updated_at=now()
        WHERE id=$10 AND hospital_id=$11 RETURNING *`, [input.firstName,input.lastName,input.dateOfBirth ?? null,input.gender ?? null,input.phone ?? null,input.email ?? null,input.address ?? null,input.bloodGroup ?? null,context.user.id,request.params.patientId,hospitalId]);
      for (const field of ["first_name","last_name","date_of_birth","gender","phone","email","address","blood_group"] as const) {
        const oldValue = old.rows[0][field];
        const newValue = result.rows[0][field];
        if (String(oldValue ?? "") !== String(newValue ?? "")) await client.query("INSERT INTO patient_history (id,hospital_id,patient_id,field_name,old_value,new_value,changed_by,request_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [randomUUID(),hospitalId,request.params.patientId,field,oldValue == null ? null : String(oldValue),newValue == null ? null : String(newValue),context.user.id,request.id]);
      }
      await writeAudit(client, context, "patient.updated", "patient", request.params.patientId, "success", request.id);
      await enqueueOutboxEvent(client, config, {
        entityType: "patient",
        entityId: request.params.patientId,
        eventType: "patient.updated",
        recordVersion: Number(result.rows[0].version),
        baseVersion: Number(old.rows[0].version),
        payload: {
          patientIdentifier: result.rows[0].patient_identifier,
          status: result.rows[0].status,
          version: result.rows[0].version,
          displayInitials: `${input.firstName[0] ?? ""}${input.lastName[0] ?? ""}`.toUpperCase(),
          birthYear: input.dateOfBirth ? Number(input.dateOfBirth.slice(0, 4)) : null,
          gender: input.gender ?? "unknown",
          matchKey: computePatientMatchKey({ dateOfBirth: input.dateOfBirth, gender: input.gender, phone: input.phone, email: input.email })
        }
      });
      await client.query("COMMIT"); response.json({ patient: result.rows[0] });
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); next(error); } finally { client.release(); }
  });

  router.get("/:patientId/history", ...clinicalReader, async (request, response, next) => {
    try {
      const [patient, changes, encounters, prescriptions, reports, summaries] = await Promise.all([
        pool.query("SELECT id,patient_identifier,first_name,last_name,status,created_at FROM patients WHERE id=$1 AND hospital_id=$2", [request.params.patientId,hospitalId]),
        pool.query("SELECT id,field_name,old_value,new_value,changed_at FROM patient_history WHERE hospital_id=$1 AND patient_id=$2 ORDER BY changed_at DESC", [hospitalId,request.params.patientId]),
        pool.query("SELECT id,encounter_type,status,chief_complaint,doctor_notes,diagnosis,started_at,completed_at FROM encounters WHERE hospital_id=$1 AND patient_id=$2 ORDER BY started_at DESC", [hospitalId,request.params.patientId]),
        pool.query("SELECT p.id,p.encounter_id,p.status,p.instructions,p.created_at,json_agg(json_build_object('medicineName',i.medicine_name,'dosage',i.dosage,'frequency',i.frequency,'duration',i.duration,'instructions',i.instructions)) AS items FROM prescriptions p LEFT JOIN prescription_items i ON i.prescription_id=p.id AND i.hospital_id=p.hospital_id WHERE p.hospital_id=$1 AND p.patient_id=$2 GROUP BY p.id ORDER BY p.created_at DESC", [hospitalId,request.params.patientId]),
        pool.query("SELECT id,title,report_type,mime_type,size_bytes,created_at FROM lab_reports WHERE hospital_id=$1 AND patient_id=$2 ORDER BY created_at DESC", [hospitalId,request.params.patientId]),
        pool.query("SELECT id,encounter_id,summary,discharge_instructions,follow_up,discharged_at FROM discharge_summaries WHERE hospital_id=$1 AND patient_id=$2 ORDER BY discharged_at DESC", [hospitalId,request.params.patientId])
      ]);
      if (!patient.rowCount) { response.status(404).json({ error:{code:"NOT_FOUND",message:"Patient not found",requestId:request.id} }); return; }
      response.json({ patient:patient.rows[0], demographicHistory:changes.rows, encounters:encounters.rows, prescriptions:prescriptions.rows, labReports:reports.rows, dischargeSummaries:summaries.rows });
    } catch (error) { next(error); }
  });

  router.post("/:patientId/encounters", ...clinicalWriter, async (request, response, next) => {
    const client = await pool.connect();
    try {
      const input = encounterInput.parse(request.body); const context=getAuth(response); await client.query("BEGIN");
      const patient=await client.query("SELECT id FROM patients WHERE id=$1 AND hospital_id=$2",[request.params.patientId,hospitalId]);
      if(!patient.rowCount){await client.query("ROLLBACK");response.status(404).json({error:{code:"NOT_FOUND",message:"Patient not found",requestId:request.id}});return;}
      const id=randomUUID();
      const result=await client.query(`INSERT INTO encounters (id,hospital_id,patient_id,doctor_id,department_id,encounter_type,chief_complaint,doctor_notes,diagnosis,created_by,updated_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10) RETURNING *`,[id,hospitalId,request.params.patientId,input.doctorId??context.user.id,input.departmentId??null,input.encounterType,input.chiefComplaint??null,input.doctorNotes??null,input.diagnosis??null,context.user.id]);
      await writeAudit(client,context,"encounter.created","encounter",id,"success",request.id,{patientId:request.params.patientId});
      await enqueueOutboxEvent(client, config, { entityType: "encounter", entityId: id, eventType: "encounter.created", payload: { encounterType: input.encounterType, status: "open" } });
      await client.query("COMMIT"); response.status(201).json({encounter:result.rows[0]});
    } catch(error){await client.query("ROLLBACK").catch(()=>undefined);next(error);} finally{client.release();}
  });

  router.post("/:patientId/prescriptions", ...clinicalWriter, async (request,response,next)=>{
    const client=await pool.connect();
    try{const input=prescriptionInput.parse(request.body);const context=getAuth(response);await client.query("BEGIN");
      const patient=await client.query("SELECT id FROM patients WHERE id=$1 AND hospital_id=$2",[request.params.patientId,hospitalId]);
      if(!patient.rowCount){await client.query("ROLLBACK");response.status(404).json({error:{code:"NOT_FOUND",message:"Patient not found",requestId:request.id}});return;}
      if(input.encounterId){const encounter=await client.query("SELECT id FROM encounters WHERE id=$1 AND patient_id=$2 AND hospital_id=$3",[input.encounterId,request.params.patientId,hospitalId]);if(!encounter.rowCount){await client.query("ROLLBACK");response.status(404).json({error:{code:"INVALID_ENCOUNTER",message:"Encounter not found for patient",requestId:request.id}});return;}}
      const id=randomUUID();const result=await client.query(`INSERT INTO prescriptions (id,hospital_id,patient_id,encounter_id,doctor_id,instructions,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,[id,hospitalId,request.params.patientId,input.encounterId??null,context.user.id,input.instructions??null,context.user.id]);
      for(const item of input.items)await client.query("INSERT INTO prescription_items (id,hospital_id,prescription_id,medicine_name,dosage,frequency,duration,instructions) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",[randomUUID(),hospitalId,id,item.medicineName,item.dosage,item.frequency,item.duration,item.instructions??null]);
      await writeAudit(client,context,"prescription.created","prescription",id,"success",request.id,{patientId:request.params.patientId});
      await enqueueOutboxEvent(client, config, { entityType: "prescription", entityId: id, eventType: "prescription.created", payload: { itemCount: input.items.length } });
      await client.query("COMMIT");response.status(201).json({prescription:result.rows[0]});
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);next(error);}finally{client.release();}
  });

  router.post("/:patientId/lab-reports", ...labUploader, async (request,response,next)=>{
    const client=await pool.connect();
    try{const input=labReportInput.parse(request.body);const context=getAuth(response);await client.query("BEGIN");
      const patient=await client.query("SELECT id FROM patients WHERE id=$1 AND hospital_id=$2",[request.params.patientId,hospitalId]);if(!patient.rowCount){await client.query("ROLLBACK");response.status(404).json({error:{code:"NOT_FOUND",message:"Patient not found",requestId:request.id}});return;}
      if(input.encounterId){const encounter=await client.query("SELECT id FROM encounters WHERE id=$1 AND patient_id=$2 AND hospital_id=$3",[input.encounterId,request.params.patientId,hospitalId]);if(!encounter.rowCount){await client.query("ROLLBACK");response.status(404).json({error:{code:"INVALID_ENCOUNTER",message:"Encounter not found for patient",requestId:request.id}});return;}}
      let content:Buffer|null=null;if(input.contentBase64){content=Buffer.from(input.contentBase64,"base64");if(content.length>5*1024*1024){await client.query("ROLLBACK");response.status(413).json({error:{code:"FILE_TOO_LARGE",message:"Lab report exceeds 5 MB",requestId:request.id}});return;}}
      const id=randomUUID();const safeFileName=basename(input.fileName).replace(/[^a-zA-Z0-9_.-]/g,"_");const ext=safeFileName.includes(".")?safeFileName.slice(safeFileName.lastIndexOf(".")).toLowerCase():"";if(!(allowedLabExtensions[input.mimeType]??[]).includes(ext)){await client.query("ROLLBACK");response.status(400).json({error:{code:"INVALID_FILE_EXTENSION",message:"File extension does not match MIME type",requestId:request.id}});return;}const storageKey=`${hospitalId}/${request.params.patientId}/${id}/${safeFileName}`;
      const result=await client.query(`INSERT INTO lab_reports (id,hospital_id,patient_id,encounter_id,title,report_type,mime_type,size_bytes,storage_key,uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id,hospital_id,patient_id,encounter_id,title,report_type,mime_type,size_bytes,created_at`,[id,hospitalId,request.params.patientId,input.encounterId??null,input.title,input.reportType,input.mimeType,content?.length??0,storageKey,context.user.id]);
      if(content){const baseDir=getLabBaseDir();const filePath=safeLabPath(baseDir,hospitalId,request.params.patientId,`${id}-${safeFileName}`);await mkdir(resolve(join(baseDir,hospitalId,request.params.patientId)),{recursive:true,mode:0o700});await writeFile(filePath,content,{mode:0o600});}
      await writeAudit(client,context,"lab_report.uploaded","lab_report",id,"success",request.id,{patientId:request.params.patientId,mimeType:input.mimeType,sizeBytes:content?.length??0});
      await enqueueOutboxEvent(client, config, { entityType: "lab_report", entityId: id, eventType: "lab_report.uploaded", payload: { reportType: input.reportType, mimeType: input.mimeType, sizeBytes: content?.length ?? 0 } });
      await client.query("COMMIT");response.status(201).json({labReport:result.rows[0]});
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);next(error);}finally{client.release();}
  });

  router.get("/lab-reports/:reportId/download", ...labUploader, async (request,response,next)=>{
    try{const report=await pool.query("SELECT * FROM lab_reports WHERE id=$1 AND hospital_id=$2",[request.params.reportId,hospitalId]);if(!report.rowCount){response.status(404).json({error:{code:"NOT_FOUND",message:"Lab report not found",requestId:request.id}});return;}const row=report.rows[0];const fileName=basename(row.storage_key.split("/").pop()||"report");const baseDir=getLabBaseDir();const privateDir=resolve(join(baseDir,hospitalId,row.patient_id));if(!privateDir.startsWith(`${baseDir}${sep}`)){response.status(400).json({error:{code:"INVALID_PATH",message:"Invalid report path",requestId:request.id}});return;}const files=await readdir(privateDir).catch(()=>[] as string[]);const match=files.find((name:string)=>name.startsWith(`${row.id}-`));if(!match){response.status(404).json({error:{code:"FILE_NOT_FOUND",message:"Lab report file unavailable",requestId:request.id}});return;}const buffer=await readFile(safeLabPath(baseDir,hospitalId,row.patient_id,match));const context=getAuth(response);await writeAudit(pool,context,"lab_report.downloaded","lab_report",row.id,"success",request.id,{patientId:row.patient_id});response.setHeader("Content-Type",row.mime_type);response.setHeader("Content-Disposition",`attachment; filename="${fileName.replace(/[^a-zA-Z0-9_.-]/g,"_")}"`);response.setHeader("X-Content-Type-Options","nosniff");response.send(buffer);}catch(error){next(error);}
  });

  router.post("/:patientId/discharge-summaries", ...clinicalWriter, async (request,response,next)=>{
    const client=await pool.connect();try{const input=dischargeInput.parse(request.body);const context=getAuth(response);await client.query("BEGIN");const patient=await client.query("SELECT id FROM patients WHERE id=$1 AND hospital_id=$2",[request.params.patientId,hospitalId]);if(!patient.rowCount){await client.query("ROLLBACK");response.status(404).json({error:{code:"NOT_FOUND",message:"Patient not found",requestId:request.id}});return;}if(input.encounterId){const encounter=await client.query("SELECT id FROM encounters WHERE id=$1 AND patient_id=$2 AND hospital_id=$3",[input.encounterId,request.params.patientId,hospitalId]);if(!encounter.rowCount){await client.query("ROLLBACK");response.status(404).json({error:{code:"INVALID_ENCOUNTER",message:"Encounter not found for patient",requestId:request.id}});return;}}const id=randomUUID();const result=await client.query(`INSERT INTO discharge_summaries (id,hospital_id,patient_id,encounter_id,doctor_id,summary,discharge_instructions,follow_up,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,[id,hospitalId,request.params.patientId,input.encounterId??null,context.user.id,input.summary,input.dischargeInstructions??null,input.followUp??null,context.user.id]);await writeAudit(client,context,"discharge_summary.created","discharge_summary",id,"success",request.id,{patientId:request.params.patientId});await enqueueOutboxEvent(client, config, { entityType: "discharge_summary", entityId: id, eventType: "discharge_summary.created", payload: { discharged: true } });await client.query("COMMIT");response.status(201).json({dischargeSummary:result.rows[0]});}catch(error){await client.query("ROLLBACK").catch(()=>undefined);next(error);}finally{client.release();}
  });

  return router;
}
