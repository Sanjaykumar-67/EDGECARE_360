export const shorthands = undefined;

export async function up(pgm) {
  pgm.sql(`
    CREATE TABLE patients (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      patient_identifier varchar(40) NOT NULL,
      first_name varchar(80) NOT NULL,
      last_name varchar(80) NOT NULL,
      date_of_birth date,
      gender varchar(30),
      phone varchar(40),
      email varchar(320),
      address text,
      blood_group varchar(10),
      status varchar(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
      registration_source varchar(40) NOT NULL DEFAULT 'edge',
      created_by uuid,
      updated_by uuid,
      version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (hospital_id, patient_identifier),
      UNIQUE (id, hospital_id),
      FOREIGN KEY (hospital_id) REFERENCES hospital_config(hospital_id),
      FOREIGN KEY (created_by,hospital_id) REFERENCES users(id,hospital_id) ON DELETE SET NULL
    );
    CREATE INDEX patients_hospital_search_idx ON patients(hospital_id, status, last_name, first_name);

    CREATE TABLE patient_history (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      field_name varchar(80) NOT NULL,
      old_value text,
      new_value text,
      changed_by uuid,
      request_id varchar(80),
      changed_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (patient_id,hospital_id) REFERENCES patients(id,hospital_id) ON DELETE CASCADE
    );
    CREATE INDEX patient_history_patient_idx ON patient_history(hospital_id, patient_id, changed_at);

    CREATE TABLE encounters (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      doctor_id uuid,
      department_id uuid,
      encounter_type varchar(40) NOT NULL DEFAULT 'consultation',
      status varchar(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open','completed','cancelled')),
      chief_complaint text,
      doctor_notes text,
      diagnosis text,
      started_at timestamptz NOT NULL DEFAULT now(),
      completed_at timestamptz,
      created_by uuid,
      updated_by uuid,
      version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (id,hospital_id),
      FOREIGN KEY (patient_id,hospital_id) REFERENCES patients(id,hospital_id) ON DELETE CASCADE,
      FOREIGN KEY (doctor_id,hospital_id) REFERENCES users(id,hospital_id) ON DELETE SET NULL,
      FOREIGN KEY (department_id,hospital_id) REFERENCES departments(id,hospital_id) ON DELETE SET NULL
    );
    CREATE INDEX encounters_patient_idx ON encounters(hospital_id, patient_id, started_at);

    CREATE TABLE prescriptions (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      encounter_id uuid,
      doctor_id uuid,
      status varchar(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','cancelled')),
      instructions text,
      created_by uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (id,hospital_id),
      FOREIGN KEY (patient_id,hospital_id) REFERENCES patients(id,hospital_id) ON DELETE CASCADE,
      FOREIGN KEY (encounter_id,hospital_id) REFERENCES encounters(id,hospital_id) ON DELETE SET NULL,
      FOREIGN KEY (doctor_id,hospital_id) REFERENCES users(id,hospital_id) ON DELETE SET NULL
    );
    CREATE INDEX prescriptions_patient_idx ON prescriptions(hospital_id, patient_id, created_at);

    CREATE TABLE prescription_items (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      prescription_id uuid NOT NULL,
      medicine_name varchar(160) NOT NULL,
      dosage varchar(120) NOT NULL,
      frequency varchar(120) NOT NULL,
      duration varchar(120) NOT NULL,
      instructions text,
      FOREIGN KEY (prescription_id,hospital_id) REFERENCES prescriptions(id,hospital_id) ON DELETE CASCADE
    );

    CREATE TABLE lab_reports (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      encounter_id uuid,
      title varchar(160) NOT NULL,
      report_type varchar(80) NOT NULL,
      mime_type varchar(120) NOT NULL,
      size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
      storage_key varchar(255) NOT NULL,
      checksum varchar(64),
      uploaded_by uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (patient_id,hospital_id) REFERENCES patients(id,hospital_id) ON DELETE CASCADE,
      FOREIGN KEY (encounter_id,hospital_id) REFERENCES encounters(id,hospital_id) ON DELETE SET NULL,
      UNIQUE (hospital_id, storage_key)
    );
    CREATE INDEX lab_reports_patient_idx ON lab_reports(hospital_id, patient_id, created_at);

    CREATE TABLE discharge_summaries (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      encounter_id uuid,
      doctor_id uuid,
      summary text NOT NULL,
      discharge_instructions text,
      follow_up text,
      discharged_at timestamptz NOT NULL DEFAULT now(),
      created_by uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (patient_id,hospital_id) REFERENCES patients(id,hospital_id) ON DELETE CASCADE,
      FOREIGN KEY (encounter_id,hospital_id) REFERENCES encounters(id,hospital_id) ON DELETE SET NULL,
      FOREIGN KEY (doctor_id,hospital_id) REFERENCES users(id,hospital_id) ON DELETE SET NULL
    );
    CREATE INDEX discharge_summaries_patient_idx ON discharge_summaries(hospital_id, patient_id, discharged_at);

    CREATE TABLE encounter_history (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      encounter_id uuid NOT NULL,
      field_name varchar(80) NOT NULL,
      old_value text,
      new_value text,
      changed_by uuid,
      request_id varchar(80),
      changed_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (encounter_id,hospital_id) REFERENCES encounters(id,hospital_id) ON DELETE CASCADE
    );
    CREATE INDEX encounter_history_idx ON encounter_history(hospital_id, encounter_id, changed_at);
  `);
}

export async function down(pgm) {
  pgm.sql(`
    DROP TABLE IF EXISTS encounter_history;
    DROP TABLE IF EXISTS discharge_summaries;
    DROP TABLE IF EXISTS lab_reports;
    DROP TABLE IF EXISTS prescription_items;
    DROP TABLE IF EXISTS prescriptions;
    DROP TABLE IF EXISTS encounters;
    DROP TABLE IF EXISTS patient_history;
    DROP TABLE IF EXISTS patients;
  `);
}

