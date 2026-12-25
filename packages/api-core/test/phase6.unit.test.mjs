import assert from 'node:assert/strict'
import test from 'node:test'
import { computeBackoffSeconds, computePatientMatchKey, computePayloadHash } from '../dist/sync/outbox.js'

test('computePayloadHash is deterministic regardless of key order', () => {
  const a = computePayloadHash({ status: 'active', patientIdentifier: 'PT-1' })
  const b = computePayloadHash({ patientIdentifier: 'PT-1', status: 'active' })
  assert.equal(a, b)
  assert.equal(a.length, 64)
  assert.notEqual(a, computePayloadHash({ status: 'inactive', patientIdentifier: 'PT-1' }))
})

test('computePatientMatchKey uses DOB+gender+contact and never relies on name alone', () => {
  assert.equal(computePatientMatchKey({ dateOfBirth: '1990-01-01', gender: 'female' }), null)
  const k1 = computePatientMatchKey({ dateOfBirth: '1990-01-01', gender: 'female', email: 'A@EXAMPLE.TEST' })
  const k2 = computePatientMatchKey({ dateOfBirth: '1990-01-01', gender: 'female', email: 'a@example.test' })
  assert.equal(k1, k2)
  assert.equal(k1?.length, 64)
})

test('computeBackoffSeconds grows exponentially and respects max bound', () => {
  const d1 = computeBackoffSeconds(1, 5, 300)
  const d4 = computeBackoffSeconds(4, 5, 300)
  const d10 = computeBackoffSeconds(10, 5, 300)
  assert.ok(d1 >= 5 && d1 <= 6)
  assert.ok(d4 >= 40 && d4 <= 48)
  assert.ok(d10 <= 300)
})
