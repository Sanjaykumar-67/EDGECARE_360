export const shorthands = undefined;

export async function up(pgm) {
  pgm.sql(`
    ALTER TABLE edge_sync_events
      ADD COLUMN IF NOT EXISTS schema_version smallint NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS record_version integer NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS base_version integer,
      ADD COLUMN IF NOT EXISTS payload_hash char(64),
      ADD COLUMN IF NOT EXISTS ack_status varchar(20) NOT NULL DEFAULT 'ACCEPTED',
      ADD COLUMN IF NOT EXISTS correlation_id varchar(80),
      ADD COLUMN IF NOT EXISTS error_code varchar(60);

    CREATE TABLE IF NOT EXISTS sync_aggregates (
      hospital_id uuid NOT NULL,
      entity_type varchar(60) NOT NULL,
      entity_id uuid NOT NULL,
      current_version integer NOT NULL DEFAULT 0,
      last_event_id uuid NOT NULL,
      projection jsonb NOT NULL DEFAULT '{}'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (hospital_id, entity_type, entity_id)
    );

    CREATE TABLE IF NOT EXISTS sync_conflicts (
      id uuid PRIMARY KEY,
      event_id uuid NOT NULL,
      hospital_id uuid NOT NULL,
      edge_node_id uuid NOT NULL,
      entity_type varchar(60) NOT NULL,
      entity_id uuid NOT NULL,
      current_version integer NOT NULL,
      incoming_version integer NOT NULL,
      base_version integer,
      current_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
      incoming_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
      reason varchar(200) NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','RESOLVED','REJECTED')),
      resolution_note text,
      resolved_by varchar(160),
      resolved_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS sync_conflicts_status_idx ON sync_conflicts(status, hospital_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS global_patient_index (
      global_patient_id uuid NOT NULL,
      hospital_id uuid NOT NULL,
      local_patient_id uuid NOT NULL,
      local_patient_identifier varchar(40) NOT NULL,
      match_key char(64),
      display_initials varchar(20),
      birth_year smallint,
      gender varchar(30),
      identity_status varchar(30) NOT NULL DEFAULT 'UNIQUE'
        CHECK (identity_status IN ('UNIQUE','VERIFIED','REVIEW_REQUIRED')),
      record_version integer NOT NULL DEFAULT 1,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (hospital_id, local_patient_id)
    );
    CREATE INDEX IF NOT EXISTS global_patient_index_match_idx ON global_patient_index(match_key);
    CREATE INDEX IF NOT EXISTS global_patient_index_global_idx ON global_patient_index(global_patient_id);

    CREATE TABLE IF NOT EXISTS patient_identity_links (
      id uuid PRIMARY KEY,
      global_patient_id uuid NOT NULL,
      source_hospital_id uuid NOT NULL,
      source_patient_id uuid NOT NULL,
      candidate_hospital_id uuid NOT NULL,
      candidate_patient_id uuid NOT NULL,
      match_reason varchar(120) NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'PENDING_REVIEW'
        CHECK (status IN ('PENDING_REVIEW','LINKED','NOT_SAME')),
      reviewed_by varchar(160),
      reviewed_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (source_hospital_id, source_patient_id, candidate_hospital_id, candidate_patient_id)
    );

    CREATE TABLE IF NOT EXISTS cloud_consents (
      consent_id uuid PRIMARY KEY,
      source_hospital_id uuid NOT NULL,
      local_patient_id uuid NOT NULL,
      grantee_hospital_id uuid NOT NULL,
      scope jsonb NOT NULL DEFAULT '["demographics"]'::jsonb,
      purpose varchar(120) NOT NULL,
      status varchar(20) NOT NULL CHECK (status IN ('ACTIVE','REVOKED')),
      expires_at timestamptz,
      version integer NOT NULL DEFAULT 1,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS cloud_consents_lookup_idx ON cloud_consents(source_hospital_id, local_patient_id, grantee_hospital_id, status);

    CREATE TABLE IF NOT EXISTS record_exchange_logs (
      id uuid PRIMARY KEY,
      requesting_hospital_id uuid NOT NULL,
      requesting_user_id uuid NOT NULL,
      requesting_user_role varchar(40) NOT NULL,
      source_hospital_id uuid NOT NULL,
      local_patient_id uuid NOT NULL,
      purpose varchar(120) NOT NULL,
      requested_scope jsonb NOT NULL DEFAULT '[]'::jsonb,
      granted_scope jsonb NOT NULL DEFAULT '[]'::jsonb,
      outcome varchar(20) NOT NULL CHECK (outcome IN ('GRANTED','DENIED')),
      denial_reason varchar(200),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS record_exchange_logs_created_idx ON record_exchange_logs(created_at DESC);
  `);
}

export async function down(pgm) {
  pgm.sql(`
    DROP TABLE IF EXISTS record_exchange_logs;
    DROP TABLE IF EXISTS cloud_consents;
    DROP TABLE IF EXISTS patient_identity_links;
    DROP TABLE IF EXISTS global_patient_index;
    DROP TABLE IF EXISTS sync_conflicts;
    DROP TABLE IF EXISTS sync_aggregates;
    ALTER TABLE edge_sync_events
      DROP COLUMN IF EXISTS schema_version,
      DROP COLUMN IF EXISTS record_version,
      DROP COLUMN IF EXISTS base_version,
      DROP COLUMN IF EXISTS payload_hash,
      DROP COLUMN IF EXISTS ack_status,
      DROP COLUMN IF EXISTS correlation_id,
      DROP COLUMN IF EXISTS error_code;
  `);
}
