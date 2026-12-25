export const shorthands = undefined;

export async function up(pgm) {
  pgm.sql(`
    CREATE TABLE sync_outbox (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      edge_node_id uuid NOT NULL,
      entity_type varchar(60) NOT NULL,
      entity_id uuid NOT NULL,
      event_type varchar(80) NOT NULL,
      payload jsonb NOT NULL DEFAULT '{}'::jsonb,
      status varchar(20) NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING','PROCESSING','SYNCED','FAILED')),
      attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      last_error text,
      next_retry_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(),
      synced_at timestamptz,
      FOREIGN KEY (hospital_id) REFERENCES hospital_config(hospital_id)
    );
    CREATE INDEX sync_outbox_pending_idx ON sync_outbox(status, next_retry_at, created_at);
    CREATE INDEX sync_outbox_entity_idx ON sync_outbox(hospital_id, entity_type, entity_id, created_at DESC);

    CREATE TABLE sync_state (
      edge_node_id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      connectivity_status varchar(20) NOT NULL DEFAULT 'UNKNOWN'
        CHECK (connectivity_status IN ('ONLINE','OFFLINE','UNKNOWN')),
      last_checked_at timestamptz,
      last_online_at timestamptz,
      last_offline_at timestamptz,
      last_sync_at timestamptz,
      last_error text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (hospital_id) REFERENCES hospital_config(hospital_id)
    );
  `);
}

export async function down(pgm) {
  pgm.sql(`
    DROP TABLE IF EXISTS sync_state;
    DROP TABLE IF EXISTS sync_outbox;
  `);
}
