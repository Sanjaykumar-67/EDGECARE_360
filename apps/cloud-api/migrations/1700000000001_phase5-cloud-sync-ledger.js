export const shorthands = undefined;

export async function up(pgm) {
  pgm.sql(`
    CREATE TABLE edge_sync_events (
      event_id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      edge_node_id uuid NOT NULL,
      entity_type varchar(60) NOT NULL,
      entity_id uuid NOT NULL,
      event_type varchar(80) NOT NULL,
      metadata_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
      occurred_at timestamptz NOT NULL,
      received_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX edge_sync_events_hospital_idx ON edge_sync_events(hospital_id, received_at DESC);
    CREATE INDEX edge_sync_events_node_idx ON edge_sync_events(edge_node_id, received_at DESC);
  `);
}

export async function down(pgm) {
  pgm.sql(`
    DROP TABLE IF EXISTS edge_sync_events;
  `);
}
