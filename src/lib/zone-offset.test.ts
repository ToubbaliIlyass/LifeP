import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dayIn, instantOf, offsetLabel, offsetMinutes, runtimeOffset, shiftedTo, type RawOffset } from './zone-offset'

const CHANGE = Date.UTC(2026, 8, 20, 1)
/** Data from before the law: UTC+1, but UTC+0 around Ramadan 2027. */
const stale: RawOffset = (_z, at) => (at >= Date.UTC(2027, 1, 7, 2) && at < Date.UTC(2027, 2, 14, 2) ? 0 : 60)
/** tz database 2026c and later. */
const fresh: RawOffset = (_z, at) => (at >= CHANGE ? 0 : 60)
const ZONES = ['Africa/Casablanca', 'Africa/El_Aaiun']

test('Morocco is on UTC+0 from the moment of the change, on old data and on new', () => {
  for (const zone of ZONES) for (const raw of [stale, fresh, runtimeOffset]) {
    assert.equal(offsetMinutes(zone, CHANGE - 1, raw), 60, 'the last moment before')
    assert.equal(offsetMinutes(zone, CHANGE, raw), 0, 'the moment itself')
    assert.equal(offsetMinutes(zone, Date.UTC(2026, 11, 23, 14, 29), raw), 0, 'December')
    assert.equal(offsetMinutes(zone, Date.UTC(2027, 1, 20), raw), 0, 'Ramadan, where old data is already right')
    assert.equal(offsetMinutes(zone, Date.UTC(2027, 6, 1), raw), 0, 'next summer')
  }
})

test('dates before the change keep the offset they had', () => {
  assert.equal(offsetMinutes('Africa/Casablanca', Date.UTC(2026, 6, 1)), 60)
  assert.equal(offsetMinutes('Africa/Casablanca', Date.UTC(2026, 2, 1)), 0) // Ramadan 2026
  assert.equal(offsetMinutes('Africa/Casablanca', Date.UTC(2017, 0, 10)), 0)
})

test('a runtime that knows the change is trusted for later ones too', () => {
  const later: RawOffset = (_z, at) => (at >= Date.UTC(2028, 0, 1) ? 60 : at >= CHANGE ? 0 : 60)
  assert.equal(offsetMinutes('Africa/Casablanca', Date.UTC(2028, 5, 1), later), 60)
})

test('every other zone is the runtime\'s own answer, summer and winter', () => {
  assert.equal(offsetMinutes('Europe/Paris', Date.UTC(2026, 6, 1)), 120)
  assert.equal(offsetMinutes('Europe/Paris', Date.UTC(2026, 11, 1)), 60)
  assert.equal(offsetMinutes('America/New_York', Date.UTC(2026, 6, 1)), -240)
  assert.equal(offsetMinutes('Asia/Kolkata', Date.UTC(2026, 11, 1)), 330)
  assert.equal(offsetMinutes('Etc/GMT-1', Date.UTC(2026, 11, 1)), 60)
})

test('the wall clock around the change: 01:59, then 01:00 again', () => {
  const wall = (t: number) => shiftedTo('Africa/Casablanca', t, stale).toISOString().slice(0, 16)
  assert.equal(wall(CHANGE - 60_000), '2026-09-20T01:59')
  assert.equal(wall(CHANGE), '2026-09-20T01:00')
})

test('a stored moment belongs to the right day either side of midnight', () => {
  // 23:30 in Casablanca; old data makes it 00:30 tomorrow.
  assert.equal(dayIn('2026-12-23T23:30:00.000Z', 'Africa/Casablanca'), '2026-12-23')
  assert.equal(dayIn('2026-12-24T00:10:00.000Z', 'Africa/Casablanca'), '2026-12-24')
  assert.equal(dayIn('2026-07-01T23:30:00.000Z', 'Africa/Casablanca'), '2026-07-02')
  assert.equal(dayIn('2026-12-24T03:00:00.000Z', 'America/New_York'), '2026-12-23')
  assert.equal(dayIn('2026-12-24', 'America/New_York'), '2026-12-24')
})

test('a timestamp SQLite wrote is UTC', () => {
  assert.equal(instantOf('2026-12-23 14:29:00').toISOString(), '2026-12-23T14:29:00.000Z')
  assert.equal(instantOf('2026-12-23T14:29:00.000Z').toISOString(), '2026-12-23T14:29:00.000Z')
})

test('offsets are said plainly', () => {
  assert.deepEqual([0, 60, 330, -240].map(offsetLabel), ['UTC+0', 'UTC+1', 'UTC+5:30', 'UTC−4'])
})
