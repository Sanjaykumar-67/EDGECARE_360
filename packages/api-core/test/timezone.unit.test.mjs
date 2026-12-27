import assert from 'node:assert/strict'
import test from 'node:test'
import { fitsSingleLocalDay, getLocalParts, isValidTimeZone } from '../dist/appointments/timezone.js'

test('isValidTimeZone accepts valid IANA zones and rejects invalid names', () => {
  assert.equal(isValidTimeZone('UTC'), true)
  assert.equal(isValidTimeZone('America/New_York'), true)
  assert.equal(isValidTimeZone('Asia/Kolkata'), true)
  assert.equal(isValidTimeZone('Invalid/Nowhere'), false)
})

test('getLocalParts handles UTC, IST (+05:30) midnight boundary, and weekday rollover', () => {
  // 2026-12-26 19:00 UTC is 2026-12-27 00:30 IST (Sunday)
  const instant = new Date('2026-12-26T19:00:00.000Z')
  const utc = getLocalParts(instant, 'UTC')
  const ist = getLocalParts(instant, 'Asia/Kolkata')
  assert.equal(utc.date, '2026-12-26')
  assert.equal(utc.time, '19:00')
  assert.equal(ist.date, '2026-12-27')
  assert.equal(ist.time, '00:30')
  assert.equal(ist.weekday, 0)
})

test('getLocalParts handles America/New_York DST transitions accurately', () => {
  // Winter (EST, UTC-5): 2026-01-15 15:00 UTC -> 10:00 EST
  assert.equal(getLocalParts(new Date('2026-01-15T15:00:00.000Z'), 'America/New_York').time, '10:00')
  // Summer (EDT, UTC-4): 2026-07-15 15:00 UTC -> 11:00 EDT
  assert.equal(getLocalParts(new Date('2026-07-15T15:00:00.000Z'), 'America/New_York').time, '11:00')
})

test('fitsSingleLocalDay detects cross-midnight appointments per hospital timezone', () => {
  // 23:30 UTC -> 00:30 UTC next day crosses midnight in UTC
  assert.equal(
    fitsSingleLocalDay(new Date('2026-12-26T23:30:00.000Z'), new Date('2026-12-27T00:30:00.000Z'), 'UTC'),
    false
  )
  // Same instant in America/New_York is 18:30 EST -> 19:30 EST (same day!)
  assert.equal(
    fitsSingleLocalDay(new Date('2026-12-26T23:30:00.000Z'), new Date('2026-12-27T00:30:00.000Z'), 'America/New_York'),
    true
  )
})
