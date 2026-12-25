export const shorthands = undefined;

export async function up(pgm) {
  pgm.sql(`
    CREATE TABLE hospital_config (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL UNIQUE,
      hospital_name varchar(180) NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE roles (
      key varchar(40) PRIMARY KEY CHECK (key IN ('hospital_admin','doctor','nurse','receptionist','patient')),
      label varchar(80) NOT NULL,
      scope varchar(20) NOT NULL DEFAULT 'hospital'
    );
    INSERT INTO roles (key,label) VALUES
      ('hospital_admin','Hospital Admin'),('doctor','Doctor'),('nurse','Nurse'),('receptionist','Receptionist'),('patient','Patient');
    CREATE TABLE permissions (
      key varchar(100) PRIMARY KEY,
      description varchar(240) NOT NULL
    );
    INSERT INTO permissions (key,description) VALUES
      ('hospital:read','Read hospital configuration'),('hospital:write','Update hospital configuration'),
      ('departments:read','Read departments'),('departments:write','Manage departments'),
      ('staff:read','Read staff accounts'),('staff:write','Create and update staff accounts'),
      ('staff:assign_role','Assign allowed hospital roles'),('edge:read','Read local edge metadata'),('edge:write','Manage local edge metadata'),
      ('roles:read','Read role and permission matrix'),('roles:write','Manage permitted role grants');
    CREATE TABLE role_permissions (
      role_key varchar(40) NOT NULL REFERENCES roles(key) ON DELETE CASCADE,
      permission_key varchar(100) NOT NULL REFERENCES permissions(key) ON DELETE CASCADE,
      PRIMARY KEY (role_key,permission_key)
    );
    INSERT INTO role_permissions (role_key,permission_key) VALUES
      ('hospital_admin','hospital:read'),('hospital_admin','hospital:write'),
      ('hospital_admin','departments:read'),('hospital_admin','departments:write'),
      ('hospital_admin','staff:read'),('hospital_admin','staff:write'),('hospital_admin','staff:assign_role'),
      ('hospital_admin','edge:read'),('hospital_admin','edge:write'),('hospital_admin','roles:read'),('hospital_admin','roles:write'),
      ('doctor','departments:read'),('nurse','departments:read'),('receptionist','departments:read'),('patient','departments:read');
    CREATE TABLE departments (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      code varchar(40) NOT NULL,
      name varchar(160) NOT NULL,
      description text,
      status varchar(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (hospital_id,code),
      UNIQUE (id,hospital_id),
      FOREIGN KEY (hospital_id) REFERENCES hospital_config(hospital_id)
    );
    CREATE TABLE users (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      email varchar(320) NOT NULL,
      full_name varchar(160) NOT NULL,
      password_hash text NOT NULL,
      role_key varchar(40) NOT NULL REFERENCES roles(key) ON DELETE RESTRICT,
      department_id uuid,
      status varchar(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
      token_version integer NOT NULL DEFAULT 0,
      created_by uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (hospital_id,email),
      UNIQUE (id,hospital_id),
      FOREIGN KEY (hospital_id) REFERENCES hospital_config(hospital_id),
      FOREIGN KEY (department_id,hospital_id) REFERENCES departments(id,hospital_id) ON DELETE SET NULL (department_id)
    );
    CREATE INDEX users_hospital_role_status_idx ON users(hospital_id,role_key,status);
    CREATE TABLE doctors (
      user_id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      department_id uuid,
      specialty varchar(120),
      license_number varchar(120),
      created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (user_id,hospital_id) REFERENCES users(id,hospital_id) ON DELETE CASCADE,
      FOREIGN KEY (department_id,hospital_id) REFERENCES departments(id,hospital_id) ON DELETE SET NULL (department_id)
    );
    CREATE TABLE nurses (
      user_id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      department_id uuid,
      license_number varchar(120),
      created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (user_id,hospital_id) REFERENCES users(id,hospital_id) ON DELETE CASCADE,
      FOREIGN KEY (department_id,hospital_id) REFERENCES departments(id,hospital_id) ON DELETE SET NULL (department_id)
    );
    CREATE TABLE edge_nodes (
      id uuid PRIMARY KEY,
      hospital_id uuid NOT NULL,
      node_code varchar(80) NOT NULL,
      display_name varchar(160) NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
      last_heartbeat_at timestamptz,
      software_version varchar(60),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (hospital_id,node_code),
      FOREIGN KEY (hospital_id) REFERENCES hospital_config(hospital_id)
    );
    CREATE TABLE refresh_sessions (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash char(64) NOT NULL UNIQUE,
      expires_at timestamptz NOT NULL,
      revoked_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      user_agent text,
      ip_address inet
    );
    CREATE INDEX refresh_sessions_user_expiry_idx ON refresh_sessions(user_id,expires_at);
    CREATE TABLE audit_logs (
      id uuid PRIMARY KEY,
      actor_user_id uuid,
      action varchar(100) NOT NULL,
      resource_type varchar(80) NOT NULL,
      resource_id uuid,
      outcome varchar(30) NOT NULL,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
      request_id varchar(80),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX audit_created_idx ON audit_logs(created_at);
    CREATE INDEX audit_actor_created_idx ON audit_logs(actor_user_id,created_at);
    REVOKE UPDATE, DELETE ON audit_logs FROM PUBLIC;
  `);
}

export async function down(pgm) {
  pgm.sql(`DROP TABLE IF EXISTS audit_logs; DROP TABLE IF EXISTS refresh_sessions; DROP TABLE IF EXISTS edge_nodes; DROP TABLE IF EXISTS nurses; DROP TABLE IF EXISTS doctors; DROP TABLE IF EXISTS users; DROP TABLE IF EXISTS departments; DROP TABLE IF EXISTS role_permissions; DROP TABLE IF EXISTS permissions; DROP TABLE IF EXISTS roles; DROP TABLE IF EXISTS hospital_config;`);
}
