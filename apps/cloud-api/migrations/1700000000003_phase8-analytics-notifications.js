export const shorthands = undefined;

export async function up(pgm) {
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS notifications (
      id uuid PRIMARY KEY,
      hospital_id uuid,
      edge_node_id uuid,
      category varchar(40) NOT NULL CHECK (category IN (
        'APPOINTMENT_UPDATE',
        'EMERGENCY_UPDATE',
        'SYNC_FAILURE',
        'EDGE_DISCONNECTED',
        'CONFLICT_ALERT',
        'ADMIN_UPDATE'
      )),
      severity varchar(20) NOT NULL DEFAULT 'INFO' CHECK (severity IN ('INFO','WARNING','CRITICAL')),
      title varchar(200) NOT NULL,
      message text NOT NULL,
      resource_type varchar(60),
      resource_id uuid,
      is_read boolean NOT NULL DEFAULT false,
      read_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS notifications_created_idx ON notifications(is_read, created_at DESC);
    CREATE INDEX IF NOT EXISTS notifications_category_idx ON notifications(category, created_at DESC);

    -- Protect cloud audit records from modification/deletion by ordinary database roles
    REVOKE UPDATE, DELETE ON cloud_audit_logs FROM PUBLIC;
  `);
}

export async function down(pgm) {
  pgm.sql(`
    DROP TABLE IF EXISTS notifications;
  `);
}
