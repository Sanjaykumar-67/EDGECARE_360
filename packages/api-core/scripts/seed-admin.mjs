import argon2 from 'argon2'
import { randomUUID } from 'node:crypto'
import pg from 'pg'

const role = process.argv[2]
if (!['cloud', 'edge'].includes(role)) throw new Error('Usage: node packages/api-core/scripts/seed-admin.mjs cloud|edge')
const required = ['PGHOST', 'PGPORT', 'PGDATABASE', 'PGUSER', 'PGPASSWORD', 'BOOTSTRAP_ADMIN_EMAIL', 'BOOTSTRAP_ADMIN_NAME', 'BOOTSTRAP_ADMIN_PASSWORD']
for (const key of required) if (!process.env[key]) throw new Error(`${key} is required`)
if (process.env.BOOTSTRAP_ADMIN_PASSWORD.length < 14) throw new Error('Bootstrap password must contain at least 14 characters')
if (role === 'edge' && (!process.env.HOSPITAL_ID || !process.env.HOSPITAL_NAME)) throw new Error('Edge bootstrap requires HOSPITAL_ID and HOSPITAL_NAME')

const pool = new pg.Pool({
  host: process.env.PGHOST,
  port: Number(process.env.PGPORT),
  database: process.env.PGDATABASE,
  user: process.env.PGUSER,
  password: process.env.PGPASSWORD,
  connectionTimeoutMillis: 5000
})
const client = await pool.connect()
try {
  await client.query('BEGIN')
  const passwordHash = await argon2.hash(process.env.BOOTSTRAP_ADMIN_PASSWORD, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 })
  const email = process.env.BOOTSTRAP_ADMIN_EMAIL.trim().toLowerCase()
  if (role === 'cloud') {
    await client.query(
      `INSERT INTO platform_users (id,email,full_name,password_hash,role)
       VALUES ($1,$2,$3,$4,'super_admin')
       ON CONFLICT (email) DO NOTHING`,
      [randomUUID(), email, process.env.BOOTSTRAP_ADMIN_NAME.trim(), passwordHash]
    )
  } else {
    const hospitalId = process.env.HOSPITAL_ID
    await client.query(
      `INSERT INTO hospital_config (id,hospital_id,hospital_name) VALUES ($1,$2,$3)
       ON CONFLICT (hospital_id) DO NOTHING`,
      [randomUUID(), hospitalId, process.env.HOSPITAL_NAME]
    )
    await client.query(
      `INSERT INTO users (id,hospital_id,email,full_name,password_hash,role_key)
       VALUES ($1,$2,$3,$4,$5,'hospital_admin')
       ON CONFLICT (hospital_id,email) DO NOTHING`,
      [randomUUID(), hospitalId, email, process.env.BOOTSTRAP_ADMIN_NAME.trim(), passwordHash]
    )
  }
  await client.query('COMMIT')
  console.log(`Bootstrap ${role} administrator is present for ${email}. Existing accounts were not modified.`)
} catch (error) {
  await client.query('ROLLBACK').catch(() => undefined)
  throw error
} finally {
  client.release()
  await pool.end()
}
