import assert from 'node:assert/strict'
import test from 'node:test'
import {
  intervalsOverlap,
  isBlockingStatus,
  isValidDateRange,
  transitionsAllowed
} from '../dist/appointments/logic.js'

test('interval overlap rejects overlapping windows and allows adjacent windows', () => {
  assert.equal(intervalsOverlap(10, 20, 15, 25), true)
  assert.equal(intervalsOverlap(10, 20, 10, 20), true)
  assert.equal(intervalsOverlap(10, 20, 12, 18), true)
  assert.equal(intervalsOverlap(10, 20, 20, 30), false)
  assert.equal(intervalsOverlap(20, 30, 10, 20), false)
})

test('terminal appointment statuses do not block new bookings', () => {
  assert.equal(isBlockingStatus('SCHEDULED'), true)
  assert.equal(isBlockingStatus('CONFIRMED'), true)
  assert.equal(isBlockingStatus('CHECKED_IN'), true)
  assert.equal(isBlockingStatus('IN_PROGRESS'), true)
  assert.equal(isBlockingStatus('COMPLETED'), false)
  assert.equal(isBlockingStatus('CANCELLED'), false)
  assert.equal(isBlockingStatus('NO_SHOW'), false)
})

test('date range validation bounds queries to positive <= 31 day windows', () => {
  assert.equal(isValidDateRange('2026-12-25T00:00:00Z', '2026-12-26T00:00:00Z'), true)
  assert.equal(isValidDateRange('2026-12-01T00:00:00Z', '2026-12-31T00:00:00Z'), true)
  assert.equal(isValidDateRange('2026-12-25T00:00:00Z', '2026-12-25T00:00:00Z'), false)
  assert.equal(isValidDateRange('2026-12-26T00:00:00Z', '2026-12-25T00:00:00Z'), false)
  assert.equal(isValidDateRange('2026-11-01T00:00:00Z', '2026-12-25T00:00:00Z'), false)
  assert.equal(isValidDateRange('invalid', '2026-12-25T00:00:00Z'), false)
})

test('status transition matrix enforces all six roles strictly', () => {
  // Super admin never gets clinical transitions
  assert.equal(transitionsAllowed('super_admin', 'SCHEDULED', 'CONFIRMED'), false)
  assert.equal(transitionsAllowed('super_admin', 'SCHEDULED', 'CANCELLED'), false)

  // Hospital admin
  assert.equal(transitionsAllowed('hospital_admin', 'SCHEDULED', 'CONFIRMED'), true)
  assert.equal(transitionsAllowed('hospital_admin', 'SCHEDULED', 'COMPLETED'), false)
  assert.equal(transitionsAllowed('hospital_admin', 'IN_PROGRESS', 'COMPLETED'), true)
  assert.equal(transitionsAllowed('hospital_admin', 'CANCELLED', 'CONFIRMED'), false)

  // Receptionist
  assert.equal(transitionsAllowed('receptionist', 'SCHEDULED', 'CONFIRMED'), true)
  assert.equal(transitionsAllowed('receptionist', 'CONFIRMED', 'CHECKED_IN'), true)
  assert.equal(transitionsAllowed('receptionist', 'CHECKED_IN', 'NO_SHOW'), true)
  assert.equal(transitionsAllowed('receptionist', 'IN_PROGRESS', 'COMPLETED'), false)
  assert.equal(transitionsAllowed('receptionist', 'SCHEDULED', 'CANCELLED'), true)

  // Nurse
  assert.equal(transitionsAllowed('nurse', 'CONFIRMED', 'CHECKED_IN'), true)
  assert.equal(transitionsAllowed('nurse', 'CHECKED_IN', 'IN_PROGRESS'), true)
  assert.equal(transitionsAllowed('nurse', 'SCHEDULED', 'CANCELLED'), false)
  assert.equal(transitionsAllowed('nurse', 'IN_PROGRESS', 'COMPLETED'), false)

  // Doctor
  assert.equal(transitionsAllowed('doctor', 'SCHEDULED', 'CONFIRMED'), true)
  assert.equal(transitionsAllowed('doctor', 'CONFIRMED', 'IN_PROGRESS'), true)
  assert.equal(transitionsAllowed('doctor', 'CHECKED_IN', 'IN_PROGRESS'), true)
  assert.equal(transitionsAllowed('doctor', 'IN_PROGRESS', 'COMPLETED'), true)
  assert.equal(transitionsAllowed('doctor', 'SCHEDULED', 'CANCELLED'), false)
  assert.equal(transitionsAllowed('doctor', 'COMPLETED', 'IN_PROGRESS'), false)

  // Patient
  assert.equal(transitionsAllowed('patient', 'SCHEDULED', 'CANCELLED'), true)
  assert.equal(transitionsAllowed('patient', 'CONFIRMED', 'CANCELLED'), true)
  assert.equal(transitionsAllowed('patient', 'CHECKED_IN', 'CANCELLED'), false)
  assert.equal(transitionsAllowed('patient', 'SCHEDULED', 'CONFIRMED'), false)
})
