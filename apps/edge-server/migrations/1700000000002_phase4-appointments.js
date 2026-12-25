export const shorthands = undefined;

export async function up(pgm) {
  pgm.sql(`
    ALTER TABLE doctors ADD CONSTRAINT doctors_user_hospital_unique UNIQUE (user_id,hospital_id);
    CREATE TABLE doctor_availability (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      doctor_id uuid NOT NULL,
      department_id uuid NOT NULL,
      weekday smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
      starts_at time NOT NULL,
      ends_at time NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
      created_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CHECK (ends_at > starts_at),
      FOREIGN KEY (doctor_id,hospital_id) REFERENCES doctors(user_id,hospital_id) ON DELETE CASCADE,
      FOREIGN KEY (department_id,hospital_id) REFERENCES departments(id,hospital_id),
      FOREIGN KEY (created_by,hospital_id) REFERENCES users(id,hospital_id)
    );
    CREATE INDEX doctor_availability_schedule_idx ON doctor_availability(hospital_id,doctor_id,weekday,status,starts_at);

    CREATE TABLE patient_account_links (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      user_id uuid NOT NULL,
      linked_by uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (hospital_id,patient_id),
      UNIQUE (hospital_id,user_id),
      FOREIGN KEY (patient_id,hospital_id) REFERENCES patients(id,hospital_id) ON DELETE CASCADE,
      FOREIGN KEY (user_id,hospital_id) REFERENCES users(id,hospital_id) ON DELETE CASCADE,
      FOREIGN KEY (linked_by,hospital_id) REFERENCES users(id,hospital_id)
    );

    CREATE TABLE appointments (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      doctor_id uuid NOT NULL,
      department_id uuid NOT NULL,
      starts_at timestamptz NOT NULL,
      ends_at timestamptz NOT NULL,
      duration_minutes smallint NOT NULL CHECK (duration_minutes BETWEEN 5 AND 480),
      status varchar(20) NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED','CONFIRMED','CHECKED_IN','IN_PROGRESS','COMPLETED','CANCELLED','NO_SHOW')),
      reason varchar(1000),
      created_by uuid NOT NULL,
      version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (id,hospital_id),
      CHECK (ends_at > starts_at AND ends_at = starts_at + duration_minutes * interval '1 minute'),
      FOREIGN KEY (patient_id,hospital_id) REFERENCES patients(id,hospital_id),
      FOREIGN KEY (doctor_id,hospital_id) REFERENCES doctors(user_id,hospital_id),
      FOREIGN KEY (department_id,hospital_id) REFERENCES departments(id,hospital_id),
      FOREIGN KEY (created_by,hospital_id) REFERENCES users(id,hospital_id)
    );
    CREATE FUNCTION enforce_appointment_doctor_department() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM doctors d
        WHERE d.user_id=NEW.doctor_id AND d.hospital_id=NEW.hospital_id
          AND d.department_id=NEW.department_id
      ) THEN
        RAISE EXCEPTION 'appointment doctor is not assigned to department in hospital' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER appointments_doctor_department_check
      BEFORE INSERT OR UPDATE OF doctor_id,department_id,hospital_id ON appointments
      FOR EACH ROW EXECUTE FUNCTION enforce_appointment_doctor_department();
    CREATE INDEX appointments_schedule_idx ON appointments(hospital_id,doctor_id,starts_at,ends_at) WHERE status NOT IN ('CANCELLED','NO_SHOW','COMPLETED');
    CREATE INDEX appointments_patient_schedule_idx ON appointments(hospital_id,patient_id,starts_at DESC);
    CREATE INDEX appointments_department_schedule_idx ON appointments(hospital_id,department_id,starts_at);

    CREATE TABLE appointment_history (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      appointment_id uuid NOT NULL,
      actor_user_id uuid,
      action varchar(40) NOT NULL,
      previous_status varchar(20),
      new_status varchar(20),
      reason varchar(1000),
      created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (appointment_id,hospital_id) REFERENCES appointments(id,hospital_id) ON DELETE CASCADE
    );
    CREATE INDEX appointment_history_appointment_idx ON appointment_history(hospital_id,appointment_id,created_at);
  `);
}

export async function down(pgm) {
  pgm.sql(`
    DROP TABLE IF EXISTS appointment_history;
    DROP TRIGGER IF EXISTS appointments_doctor_department_check ON appointments;
    DROP TABLE IF EXISTS appointments;
    DROP FUNCTION IF EXISTS enforce_appointment_doctor_department();
    DROP TABLE IF EXISTS patient_account_links;
    DROP TABLE IF EXISTS doctor_availability;
    ALTER TABLE doctors DROP CONSTRAINT IF EXISTS doctors_user_hospital_unique;
  `);
}
