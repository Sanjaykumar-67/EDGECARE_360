import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import request from 'supertest'
import { createApi } from '../dist/index.js'
import { parseServiceConfig } from '../dist/config.js'

const enabled = process.env.PHASE2_INTEGRATION === '1'
const role = process.env.PHASE2_ROLE

test('Phase 2 database-backed authentication and administration', { skip: !enabled }, async (t) => {
  assert.ok(['cloud', 'edge'].includes(role), 'PHASE2_ROLE must be cloud or edge')
  const email = process.env.BOOTSTRAP_ADMIN_EMAIL
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD
  assert.ok(email && password, 'bootstrap admin credentials must be provided through the environment')
  const config = parseServiceConfig(role, `phase2-${role}-integration`)
  const { app, pool } = createApi(config)
  const agent = request.agent(app)
  let accessToken
  const createdIds = { hospitals: [], edgeNodes: [] }
  const createdStaffIds = []
  const createdDepartmentIds = []

  try {
    await t.test('reject invalid login and authenticate the bootstrap admin', async () => {
      const denied = await agent.post('/api/v1/auth/login').send({ email, password: 'incorrect-password' })
      assert.equal(denied.status, 401)
      const login = await agent.post('/api/v1/auth/login').send({ email, password })
      assert.equal(login.status, 200)
      assert.equal(typeof login.body.accessToken, 'string')
      accessToken = login.body.accessToken
      assert.equal(login.body.user.role, role === 'cloud' ? 'super_admin' : 'hospital_admin')
      const me = await agent.get('/api/v1/auth/me').set('Authorization', `Bearer ${accessToken}`)
      assert.equal(me.status, 200)
      assert.equal(me.body.user.email, email)
    })

    await t.test('deny unauthenticated admin access', async () => {
      const path = role === 'cloud' ? '/api/v1/hospitals' : '/api/v1/admin/departments'
      const response = await request(app).get(path)
      assert.equal(response.status, 401)
    })

    if (role === 'cloud') {
      await t.test('hospital and edge-node CRUD with status transitions', async () => {
        const hospitalId = randomUUID()
        const code = `IT-${hospitalId.slice(0, 8)}`
        const created = await agent.post('/api/v1/hospitals').set('Authorization', `Bearer ${accessToken}`).send({ code, name: 'Integration Hospital', timezone: 'UTC' })
        assert.equal(created.status, 201)
        const registeredHospitalId = created.body.hospital.id
        createdIds.hospitals.push(registeredHospitalId)
        const detail = await agent.get(`/api/v1/hospitals/${registeredHospitalId}`).set('Authorization', `Bearer ${accessToken}`)
        assert.equal(detail.status, 200)
        const updated = await agent.put(`/api/v1/hospitals/${registeredHospitalId}`).set('Authorization', `Bearer ${accessToken}`).send({ code, name: 'Integration Hospital Updated', address: null, phone: null, timezone: 'UTC' })
        assert.equal(updated.status, 200)
        assert.equal(updated.body.hospital.name, 'Integration Hospital Updated')
        const node = await agent.post('/api/v1/edge-nodes').set('Authorization', `Bearer ${accessToken}`).send({ hospitalId: registeredHospitalId, nodeCode: `node-${hospitalId.slice(0, 8)}`, displayName: 'Integration Edge', softwareVersion: 'test' })
        assert.equal(node.status, 201)
        createdIds.edgeNodes.push(node.body.edgeNode.id)
        const suspended = await agent.patch(`/api/v1/edge-nodes/${node.body.edgeNode.id}/status`).set('Authorization', `Bearer ${accessToken}`).send({ status: 'suspended' })
        assert.equal(suspended.status, 200)
        const deactivated = await agent.patch(`/api/v1/hospitals/${registeredHospitalId}/status`).set('Authorization', `Bearer ${accessToken}`).send({ status: 'inactive' })
        assert.equal(deactivated.status, 200)
        assert.equal(deactivated.body.hospital.status, 'inactive')
        const activated = await agent.patch(`/api/v1/hospitals/${registeredHospitalId}/status`).set('Authorization', `Bearer ${accessToken}`).send({ status: 'active' })
        assert.equal(activated.body.hospital.status, 'active')
      })
    } else {
      await t.test('department and staff CRUD, role assignment, and tenant constraints', async () => {
        const base = '/api/v1/admin'
        const created = await agent.post(`${base}/departments`).set('Authorization', `Bearer ${accessToken}`).send({ code: `IT-${randomUUID().slice(0, 8)}`, name: 'Integration Department', description: 'temporary fixture' })
        assert.equal(created.status, 201)
        const departmentId = created.body.department.id
        createdDepartmentIds.push(departmentId)
        const updated = await agent.put(`${base}/departments/${departmentId}`).set('Authorization', `Bearer ${accessToken}`).send({ code: created.body.department.code, name: created.body.department.name, description: null, status: 'active' })
        assert.equal(updated.status, 200)
        assert.equal(updated.body.department.description, null)
        const staff = await agent.post(`${base}/users`).set('Authorization', `Bearer ${accessToken}`).send({ email: `doctor-${randomUUID()}@example.test`, fullName: 'Integration Doctor', temporaryPassword: 'a-long-test-password-2026', role: 'doctor', departmentId, specialty: 'Testing' })
        assert.equal(staff.status, 201)
        const staffId = staff.body.user.id
        createdStaffIds.push(staffId)
        const profile = await pool.query('SELECT hospital_id, department_id FROM doctors WHERE user_id=$1', [staffId])
        assert.equal(profile.rowCount, 1)
        assert.equal(profile.rows[0].hospital_id, config.hospitalId)
        assert.equal(profile.rows[0].department_id, departmentId)
        for (const role of ['doctor', 'nurse', 'receptionist', 'patient']) {
          let account = staff.body.user
          if (role !== 'doctor') {
            const createdAccount = await agent.post(`${base}/users`).set('Authorization', `Bearer ${accessToken}`).send({ email: `${role}-${randomUUID()}@example.test`, fullName: `Integration ${role}`, temporaryPassword: 'a-long-test-password-2026', role, departmentId })
            assert.equal(createdAccount.status, 201, `${role} account creation`)
            account = createdAccount.body.user
            createdStaffIds.push(account.id)
          }
          const roleAgent = request.agent(app)
          const roleLogin = await roleAgent.post('/api/v1/auth/login').send({ email: account.email, password: 'a-long-test-password-2026' })
          assert.equal(roleLogin.status, 200, `${role} login`)
          const roleToken = roleLogin.body.accessToken
          const departmentRead = await roleAgent.get(`${base}/departments`).set('Authorization', `Bearer ${roleToken}`)
          assert.equal(departmentRead.status, 200, `${role} department read`)
          const departmentWrite = await roleAgent.post(`${base}/departments`).set('Authorization', `Bearer ${roleToken}`).send({ code: `NO-${randomUUID().slice(0, 8)}`, name: 'Forbidden Department' })
          assert.equal(departmentWrite.status, 403, `${role} department write denied`)
        }
        const selfRole = await agent.patch(`${base}/users/${(await agent.get('/api/v1/auth/me').set('Authorization', `Bearer ${accessToken}`)).body.user.id}/role`).set('Authorization', `Bearer ${accessToken}`).send({ role: 'doctor' })
        assert.equal(selfRole.status, 403)
        const forbiddenAdmin = await agent.patch(`${base}/users/${staffId}/role`).set('Authorization', `Bearer ${accessToken}`).send({ role: 'hospital_admin' })
        assert.equal(forbiddenAdmin.status, 403)
        const reassigned = await agent.patch(`${base}/users/${staffId}/role`).set('Authorization', `Bearer ${accessToken}`).send({ role: 'receptionist' })
        assert.equal(reassigned.status, 200)
        const deletedProfile = await pool.query('SELECT user_id FROM doctors WHERE user_id=$1', [staffId])
        assert.equal(deletedProfile.rowCount, 0)
        const crossHospital = await pool.query("INSERT INTO departments (id,hospital_id,code,name) VALUES ($1,$2,'BAD','Bad Tenant')", [randomUUID(), '10000000-0000-4000-8000-000000000099']).then(() => false, () => true)
        assert.equal(crossHospital, true)
        for (const id of createdStaffIds) await pool.query('DELETE FROM users WHERE id=$1', [id])
        await pool.query('DELETE FROM departments WHERE id=$1 AND hospital_id=$2', [departmentId, config.hospitalId])
      })
    }

    await t.test('refresh rotation invalidates old access and logout invalidates new access', async () => {
      const previousToken = accessToken
      const refreshed = await agent.post('/api/v1/auth/refresh')
      assert.equal(refreshed.status, 200)
      accessToken = refreshed.body.accessToken
      const oldAccess = await agent.get('/api/v1/auth/me').set('Authorization', `Bearer ${previousToken}`)
      assert.equal(oldAccess.status, 401)
      const newAccess = await agent.get('/api/v1/auth/me').set('Authorization', `Bearer ${accessToken}`)
      assert.equal(newAccess.status, 200)
      const logout = await agent.post('/api/v1/auth/logout').set('Authorization', `Bearer ${accessToken}`)
      assert.equal(logout.status, 204)
      const afterLogout = await agent.get('/api/v1/auth/me').set('Authorization', `Bearer ${accessToken}`)
      assert.equal(afterLogout.status, 401)
    })
  } finally {
    if (role === 'edge') {
      for (const id of createdStaffIds) await pool.query('DELETE FROM users WHERE id=$1', [id]).catch(() => undefined)
      for (const id of createdDepartmentIds) await pool.query('DELETE FROM departments WHERE id=$1 AND hospital_id=$2', [id, config.hospitalId]).catch(() => undefined)
    }
    if (role === 'cloud') {
      for (const id of createdIds.edgeNodes) await pool.query('DELETE FROM edge_nodes WHERE id=$1', [id]).catch(() => undefined)
      for (const id of createdIds.hospitals) await pool.query('DELETE FROM hospitals WHERE id=$1', [id]).catch(() => undefined)
    }
    await pool.end()
  }
})
