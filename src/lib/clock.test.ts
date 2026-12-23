import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clockIn, momentIn, zoneFor } from './clock'
import { computePrayerTimes, utcOffsetHours } from './prayer-times'

// 23:30 UTC on 27 Sep 2026.
const lateUtc = new Date(Date.UTC(2026, 8, 27, 23, 30))

test('the time is the user\'s, not the server\'s', () => {
  assert.deepEqual(clockIn('UTC', lateUtc), { date: '2026-09-27', minutes: 23 * 60 + 30, zone: 'UTC' })
  // Morocco went to UTC+0 a week earlier: still the 27th there, even on a server with older zone data.
  assert.deepEqual(clockIn('Africa/Casablanca', lateUtc), { date: '2026-09-27', minutes: 23 * 60 + 30, zone: 'Africa/Casablanca' })
  // And in July it was an hour ahead: already tomorrow.
  assert.deepEqual(clockIn('Africa/Casablanca', new Date(Date.UTC(2026, 6, 27, 23, 30))), { date: '2026-07-28', minutes: 30, zone: 'Africa/Casablanca' })
  assert.deepEqual(clockIn('America/New_York', lateUtc), { date: '2026-09-27', minutes: 19 * 60 + 30, zone: 'America/New_York' })
})

test('an unknown zone falls back instead of throwing', () => {
  const r = clockIn('Not/AZone', lateUtc)
  assert.match(r.date, /^\d{4}-\d{2}-\d{2}$/)
  assert.ok(r.minutes >= 0 && r.minutes < 1440)
})

test('the browser\'s zone wins, then the saved one', () => {
  assert.equal(zoneFor('Europe/Paris', 'Africa/Casablanca'), 'Europe/Paris')
  assert.equal(zoneFor('garbage', 'Africa/Casablanca'), 'Africa/Casablanca')
  assert.equal(zoneFor(undefined, null), null)
  // Pinned in Settings beats both: the browser's own zone data can be stale.
  assert.equal(zoneFor('Africa/Casablanca', 'Africa/Casablanca', 'Etc/UTC'), 'Etc/UTC')
  assert.equal(zoneFor('Africa/Casablanca', null, 'nonsense'), 'Africa/Casablanca')
})

test('a reminder\'s "now" in Casablanca is the clock on the wall', () => {
  assert.equal(momentIn('Africa/Casablanca', new Date(Date.UTC(2026, 11, 23, 14, 29))), '2026-12-23T14:29')
})

test('prayers in Casablanca follow the new clock', () => {
  assert.equal(utcOffsetHours('Africa/Casablanca', '2026-09-19'), 1)
  assert.equal(utcOffsetHours('Africa/Casablanca', '2026-09-20'), 0)
  const at = (date: string) => computePrayerTimes({ latitude: 33.5731, longitude: -7.5898, date, utcOffsetHours: utcOffsetHours('Africa/Casablanca', date) })
  const t = at('2026-12-23')
  // Solar noon there is about 12:29 UTC in late December, and the tables add five minutes.
  assert.match(t.dhuhr, /^12:3[3-6]$/)
  assert.match(t.maghrib, /^17:[23]\d$/)
  assert.match(at('2026-07-01').dhuhr, /^13:3[7-9]|13:4[0-2]$/)
})
