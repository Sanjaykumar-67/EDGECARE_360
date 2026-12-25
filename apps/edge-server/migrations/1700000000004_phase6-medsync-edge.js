export const shorthands = undefined;

export async function up(pgm) {
  pgm.sql(`
    ALTER TABLE sync_outbox
      DROP CONSTRAINT IF EXISTS sync_outbox_status_check;

    ALTER TABLE sync_outbox
      ADD COLUMN IF NOT EXISTS schema_version smallint NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS record_version integer NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS base_version integer,
      ADD COLUMN IF NOT EXISTS payload_hash char(64),
      ADD COLUMN IF NOT EXISTS last_error_code varchar(60),
      ADD COLUMN IF NOT EXISTS lease_until timestamptz,
      ADD COLUMN IF NOT EXISTS ack_status varchar(20),
      ADD COLUMN IF NOT EXISTS acknowledged_at timestamptz;

    ALTER TABLE sync_outbox
      ADD CONSTRAINT sync_outbox_status_check
      CHECK (status IN ('PENDING','PROCESSING','SYNCED','FAILED','CONFLICT'));

    CREATE TABLE IF NOT EXISTS patient_consents (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      patient_id uuid NOT NULL,
      grantee_hospital_id uuid NOT NULL,
      scope jsonb NOT NULL DEFAULT '["demographics"]'::jsonb,
      purpose varchar(120) NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REVOKED')),
      expires_at timestamptz,
      created_by uuid NOT NULL,
      revoked_by uuid,
      revoked_at timestamptz,
      version integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (patient_id, hospital_id) REFERENCES patients(id, hospital_id) ON DELETE CASCADE,
      FOREIGN KEY (created_by, hospital_id) REFERENCES users(id, hospital_id)
    );
    CREATE INDEX IF NOT EXISTS patient_consents_patient_idx ON patient_consents(hospital_id, patient_id, status);
  `);
}

export async function down(pgm) {
  pgm.sql(`
    DROP TABLE IF EXISTS patient_consents;
    ALTER TABLE sync_outbox
      DROP CONSTRAINT IF EXISTS sync_outbox_status_check,
      DROP COLUMN IF EXISTS schema_version,
      DROP COLUMN IF EXISTS record_version,
      DROP COLUMN IF EXISTS base_version,
      DROP COLUMN IF EXISTS payload_hash,
      DROP COLUMN IF EXISTS last_error_code,
      DROP COLUMN IF EXISTS lease_until,
      DROP COLUMN IF EXISTS ack_status,
      DROP COLUMN IF EXISTS acknowledged_at;
    ALTER TABLE sync_outbox
      ADD CONSTRAINT sync_outbox_status_check
      CHECK (status IN ('PENDING','PROCESSING','SYNCED','FAILED'));
  `);
}
