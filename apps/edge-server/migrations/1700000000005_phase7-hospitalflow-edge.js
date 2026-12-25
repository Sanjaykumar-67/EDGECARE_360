export const shorthands = undefined;

export async function up(pgm) {
  pgm.sql(`
    -- Wards
    CREATE TABLE IF NOT EXISTS wards (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      department_id uuid,
      code varchar(40) NOT NULL,
      name varchar(160) NOT NULL,
      ward_type varchar(40) NOT NULL DEFAULT 'GENERAL'
        CHECK (ward_type IN ('GENERAL','ICU','EMERGENCY','PEDIATRIC','MATERNITY','SURGICAL','ISOLATION')),
      capacity integer NOT NULL DEFAULT 1 CHECK (capacity > 0),
      status varchar(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (hospital_id, code),
      UNIQUE (id, hospital_id),
      FOREIGN KEY (hospital_id) REFERENCES hospital_config(hospital_id),
      FOREIGN KEY (department_id, hospital_id) REFERENCES departments(id, hospital_id) ON DELETE SET NULL (department_id)
    );

    -- Beds
    CREATE TABLE IF NOT EXISTS beds (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      ward_id uuid NOT NULL,
      bed_number varchar(40) NOT NULL,
      bed_type varchar(40) NOT NULL DEFAULT 'STANDARD'
        CHECK (bed_type IN ('STANDARD','ICU','EMERGENCY','VENTILATOR','ISOLATION','PEDIATRIC')),
      status varchar(20) NOT NULL DEFAULT 'AVAILABLE'
        CHECK (status IN ('AVAILABLE','OCCUPIED','RESERVED','CLEANING','OUT_OF_SERVICE')),
      version integer NOT NULL DEFAULT 1,
      updated_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (hospital_id, ward_id, bed_number),
      UNIQUE (id, hospital_id),
      FOREIGN KEY (ward_id, hospital_id) REFERENCES wards(id, hospital_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS beds_ward_status_idx ON beds(hospital_id, ward_id, status);

    -- Emergency Cases (staff-assigned urgency; NOT automated diagnosis/triage)
    CREATE TABLE IF NOT EXISTS emergency_cases (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      case_code varchar(40) NOT NULL,
      patient_id uuid,
      is_unidentified boolean NOT NULL DEFAULT false,
      temp_patient_label varchar(160),
      department_id uuid,
      assigned_doctor_id uuid,
      urgency_category varchar(20) NOT NULL DEFAULT 'UNASSIGNED'
        CHECK (urgency_category IN ('UNASSIGNED','CRITICAL','HIGH','MEDIUM','LOW')),
      urgency_assigned_by uuid,
      urgency_assigned_at timestamptz,
      chief_complaint text,
      status varchar(20) NOT NULL DEFAULT 'WAITING'
        CHECK (status IN ('WAITING','ASSIGNED','IN_TREATMENT','ADMITTED','DISCHARGED','TRANSFERRED','CLOSED')),
      arrived_at timestamptz NOT NULL DEFAULT now(),
      first_response_at timestamptz,
      closed_at timestamptz,
      created_by uuid NOT NULL,
      version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (hospital_id, case_code),
      UNIQUE (id, hospital_id),
      FOREIGN KEY (hospital_id) REFERENCES hospital_config(hospital_id),
      FOREIGN KEY (patient_id, hospital_id) REFERENCES patients(id, hospital_id) ON DELETE SET NULL (patient_id),
      FOREIGN KEY (department_id, hospital_id) REFERENCES departments(id, hospital_id) ON DELETE SET NULL (department_id),
      FOREIGN KEY (assigned_doctor_id, hospital_id) REFERENCES users(id, hospital_id) ON DELETE SET NULL (assigned_doctor_id),
      FOREIGN KEY (created_by, hospital_id) REFERENCES users(id, hospital_id)
    );
    CREATE INDEX IF NOT EXISTS emergency_cases_queue_idx ON emergency_cases(hospital_id, status, urgency_category, arrived_at);

    CREATE TABLE IF NOT EXISTS emergency_case_history (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      case_id uuid NOT NULL,
      actor_user_id uuid,
      action varchar(60) NOT NULL,
      previous_status varchar(20),
      new_status varchar(20),
      notes text,
      created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (case_id, hospital_id) REFERENCES emergency_cases(id, hospital_id) ON DELETE CASCADE
    );

    -- Admissions (strict DB-level protection against two ACTIVE admissions on the same bed)
    CREATE TABLE IF NOT EXISTS admissions (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      patient_id uuid,
      emergency_case_id uuid,
      ward_id uuid NOT NULL,
      bed_id uuid NOT NULL,
      admitting_doctor_id uuid,
      status varchar(20) NOT NULL DEFAULT 'ACTIVE'
        CHECK (status IN ('ACTIVE','DISCHARGED','CANCELLED')),
      admission_reason text,
      discharge_notes text,
      admitted_at timestamptz NOT NULL DEFAULT now(),
      discharged_at timestamptz,
      created_by uuid NOT NULL,
      discharged_by uuid,
      version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (id, hospital_id),
      FOREIGN KEY (hospital_id) REFERENCES hospital_config(hospital_id),
      FOREIGN KEY (patient_id, hospital_id) REFERENCES patients(id, hospital_id) ON DELETE SET NULL (patient_id),
      FOREIGN KEY (emergency_case_id, hospital_id) REFERENCES emergency_cases(id, hospital_id) ON DELETE SET NULL (emergency_case_id),
      FOREIGN KEY (ward_id, hospital_id) REFERENCES wards(id, hospital_id),
      FOREIGN KEY (bed_id, hospital_id) REFERENCES beds(id, hospital_id),
      FOREIGN KEY (created_by, hospital_id) REFERENCES users(id, hospital_id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS admissions_active_bed_unique
      ON admissions(hospital_id, bed_id) WHERE status = 'ACTIVE';

    -- Bed Reservations
    CREATE TABLE IF NOT EXISTS bed_reservations (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      bed_id uuid NOT NULL,
      patient_id uuid,
      reserved_by uuid NOT NULL,
      notes text,
      status varchar(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','FULFILLED','CANCELLED')),
      expires_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (bed_id, hospital_id) REFERENCES beds(id, hospital_id) ON DELETE CASCADE,
      FOREIGN KEY (patient_id, hospital_id) REFERENCES patients(id, hospital_id) ON DELETE SET NULL (patient_id),
      FOREIGN KEY (reserved_by, hospital_id) REFERENCES users(id, hospital_id)
    );

    -- Patient Transfer History
    CREATE TABLE IF NOT EXISTS bed_transfers (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      admission_id uuid NOT NULL,
      from_ward_id uuid NOT NULL,
      from_bed_id uuid NOT NULL,
      to_ward_id uuid NOT NULL,
      to_bed_id uuid NOT NULL,
      reason text,
      transferred_by uuid NOT NULL,
      transferred_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (admission_id, hospital_id) REFERENCES admissions(id, hospital_id) ON DELETE CASCADE,
      FOREIGN KEY (transferred_by, hospital_id) REFERENCES users(id, hospital_id)
    );

    -- Staff Shifts
    CREATE TABLE IF NOT EXISTS staff_shifts (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      user_id uuid NOT NULL,
      department_id uuid,
      shift_date date NOT NULL,
      starts_at time NOT NULL,
      ends_at time NOT NULL,
      shift_role varchar(40) NOT NULL DEFAULT 'STAFF',
      status varchar(20) NOT NULL DEFAULT 'SCHEDULED'
        CHECK (status IN ('SCHEDULED','ON_DUTY','COMPLETED','CANCELLED')),
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CHECK (ends_at > starts_at),
      FOREIGN KEY (user_id, hospital_id) REFERENCES users(id, hospital_id) ON DELETE CASCADE,
      FOREIGN KEY (department_id, hospital_id) REFERENCES departments(id, hospital_id) ON DELETE SET NULL (department_id),
      FOREIGN KEY (created_by, hospital_id) REFERENCES users(id, hospital_id)
    );
    CREATE INDEX IF NOT EXISTS staff_shifts_date_idx ON staff_shifts(hospital_id, shift_date, department_id);
  `);
}

export async function down(pgm) {
  pgm.sql(`
    DROP TABLE IF EXISTS staff_shifts;
    DROP TABLE IF EXISTS bed_transfers;
    DROP TABLE IF EXISTS bed_reservations;
    DROP TABLE IF EXISTS admissions;
    DROP TABLE IF EXISTS emergency_case_history;
    DROP TABLE IF EXISTS emergency_cases;
    DROP TABLE IF EXISTS beds;
    DROP TABLE IF EXISTS wards;
  `);
}
