import assert from 'node:assert/strict'
import test from 'node:test'
import { SignJWT } from 'jose'
import { requireAuth, requireRoles } from '../dist/auth/middleware.js'
import { hashPassword, login, verifyPassword } from '../dist/auth/service.js'

const secret = 'test-secret-with-more-than-thirty-two-characters'
const hospitalId = '10000000-0000-4000-8000-000000000001'
const userId = '30000000-0000-4000-8000-000000000001'
const sessionId = '40000000-0000-4000-8000-000000000001'

function makeConfig(role, id = hospitalId) {
  return { role, authJwtSecret: secret, hospitalId: role === 'edge' ? id : undefined }
}

async function tokenFor(role, { expired = false } = {}) {
  const builder = new SignJWT({ sid: sessionId, role, ver: 0 })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer('edgecare-360')
    .setAudience(role === 'super_admin' ? 'cloud' : 'edge')
    .setSubject(userId)
  if (expired) builder.setExpirationTime('1 second ago')
  else builder.setExpirationTime('5 minutes')
  return builder.sign(new TextEncoder().encode(secret))
}

function mockResponse() {
  return {
    statusCode: 200,
    body: undefined,
    locals: {},
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this }
  }
}

async function runAuth({ role, token, row, config = makeConfig(role) }) {
  const queries = []
  const pool = {
    async query(sql) {
      queries.push(sql)
      return { rows: sql.includes('JOIN refresh_sessions') && row ? [row] : [] }
    }
  }
  const request = { id: 'auth-test', header: (name) => name === 'authorization' && token ? `Bearer ${token}` : undefined }
  const response = mockResponse()
  let nextCalled = false
  await requireAuth(pool, config)(request, response, () => { nextCalled = true })
  return { response, nextCalled, queries }
}

const roleCases = [
  ['super_admin', 'cloud'], ['hospital_admin', 'edge'], ['doctor', 'edge'],
  ['nurse', 'edge'], ['receptionist', 'edge'], ['patient', 'edge']
]

for (const [role, authority] of roleCases) {
  test(`auth middleware loads the database role for ${role}`, async () => {
    const row = {
      id: userId, email: `${role}@example.test`, full_name: role, role,
      status: 'active', token_version: 0, hospital_id: hospitalId, department_id: null
    }
    const result = await runAuth({ role: authority, token: await tokenFor(authority === 'cloud' ? 'super_admin' : role), row })
    assert.equal(result.nextCalled, true)
    assert.equal(result.response.locals.auth.user.role, role)
  })
}

test('role gate denies unauthorized role and permits assigned role', () => {
  const response = mockResponse()
  response.locals.auth = { user: { role: 'doctor' } }
  let nextCalled = false
  requireRoles('hospital_admin')({}, response, () => { nextCalled = true })
  assert.equal(response.statusCode, 403)
  assert.equal(nextCalled, false)
  response.locals.auth.user.role = 'hospital_admin'
  requireRoles('hospital_admin')({}, response, () => { nextCalled = true })
  assert.equal(nextCalled, true)
})

test('role gates match the six-role access matrix', () => {
  for (const [role] of roleCases) {
    const response = mockResponse()
    response.locals.auth = { user: { role } }
    let hospitalRead = false
    requireRoles('hospital_admin', 'doctor', 'nurse', 'receptionist', 'patient')({}, response, () => { hospitalRead = true })
    assert.equal(hospitalRead, role !== 'super_admin', `${role} hospital read access`)
    let adminWrite = false
    requireRoles('hospital_admin')({}, response, () => { adminWrite = true })
    assert.equal(adminWrite, role === 'hospital_admin', `${role} admin write access`)
    let platformWrite = false
    requireRoles('super_admin')({}, response, () => { platformWrite = true })
    assert.equal(platformWrite, role === 'super_admin', `${role} platform write access`)
  }
})

test('missing bearer token is denied', async () => {
  const result = await runAuth({ role: 'edge' })
  assert.equal(result.response.statusCode, 401)
  assert.equal(result.nextCalled, false)
})

test('invalid and expired access tokens are rejected', async (t) => {
  for (const [label, token] of [['invalid', 'not-a-token'], ['expired', await tokenFor('edge', { expired: true })]]) {
    await t.test(label, async () => {
      const result = await runAuth({ role: 'edge', token })
      assert.equal(result.response.statusCode, 401)
      assert.equal(result.nextCalled, false)
    })
  }
})

test('revoked sessions and cross-hospital identities are rejected', async () => {
  const token = await tokenFor('edge')
  const revoked = await runAuth({ role: 'edge', token, row: undefined })
  assert.equal(revoked.response.statusCode, 401)
  const otherHospital = await runAuth({
    role: 'edge', token,
    row: { id: userId, email: 'other@example.test', full_name: 'Other', role: 'hospital_admin', status: 'active', token_version: 0, hospital_id: '10000000-0000-4000-8000-000000000002', department_id: null }
  })
  assert.equal(otherHospital.response.statusCode, 401)
})

test('password hashes verify only the original password', async () => {
  const hash = await hashPassword('a long test password')
  assert.notEqual(hash, 'a long test password')
  assert.equal(await verifyPassword('a long test password', hash), true)
  assert.equal(await verifyPassword('incorrect password', hash), false)
})

test('invalid cloud login is denied and recorded in cloud audit', async () => {
  const statements = []
  const pool = {
    async query(sql) {
      statements.push(sql)
      return { rows: [] }
    }
  }
  const request = { id: 'login-test', get: () => undefined, ip: '127.0.0.1' }
  const response = { cookie() {} }
  const result = await login(pool, { ...makeConfig('cloud'), role: 'cloud' }, request, response, 'unknown@example.test', 'wrong-password')
  assert.equal(result, undefined)
  assert.ok(statements.some((sql) => sql.includes('INSERT INTO cloud_audit_logs')))
})
