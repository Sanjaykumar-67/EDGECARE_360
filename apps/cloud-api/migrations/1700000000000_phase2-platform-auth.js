export const shorthands = undefined;

export async function up(pgm) {
  pgm.sql(`
    CREATE TABLE platform_users (
      id uuid PRIMARY KEY,
      email varchar(320) NOT NULL UNIQUE,
      full_name varchar(160) NOT NULL,
      password_hash text NOT NULL,
      role varchar(40) NOT NULL DEFAULT 'super_admin' CHECK (role = 'super_admin'),
      status varchar(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
      token_version integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE refresh_sessions (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES platform_users(id) ON DELETE CASCADE,
      token_hash char(64) NOT NULL UNIQUE,
      expires_at timestamptz NOT NULL,
      revoked_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      user_agent text,
      ip_address inet
    );
    CREATE INDEX refresh_sessions_user_expiry_idx ON refresh_sessions(user_id, expires_at);
    CREATE TABLE hospitals (
      id uuid PRIMARY KEY,
      code varchar(40) NOT NULL UNIQUE,
      name varchar(180) NOT NULL,
      address text,
      phone varchar(40),
      timezone varchar(80) NOT NULL DEFAULT 'UTC',
      status varchar(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deactivated_at timestamptz
    );
    CREATE TABLE edge_nodes (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL REFERENCES hospitals(id) ON DELETE RESTRICT,
      node_code varchar(80) NOT NULL,
      display_name varchar(160) NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'registered' CHECK (status IN ('registered','active','suspended')),
      software_version varchar(60),
      last_heartbeat_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (hospital_id,node_code)
    );
    CREATE INDEX edge_nodes_hospital_status_idx ON edge_nodes(hospital_id,status);
    CREATE TABLE cloud_audit_logs (
      id uuid PRIMARY KEY,
      actor_user_id uuid REFERENCES platform_users(id) ON DELETE SET NULL,
      action varchar(100) NOT NULL,
      resource_type varchar(80) NOT NULL,
      resource_id uuid,
      outcome varchar(30) NOT NULL,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      request_id varchar(80),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX cloud_audit_created_idx ON cloud_audit_logs(created_at);
    CREATE INDEX cloud_audit_actor_created_idx ON cloud_audit_logs(actor_user_id,created_at);
  `);
}

export async function down(pgm) {
  pgm.sql(`DROP TABLE IF EXISTS cloud_audit_logs; DROP TABLE IF EXISTS edge_nodes; DROP TABLE IF EXISTS hospitals; DROP TABLE IF EXISTS refresh_sessions; DROP TABLE IF EXISTS platform_users;`);
}
