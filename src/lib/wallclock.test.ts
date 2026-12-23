import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { adoptServerTime, clockSkew, clockZone, FIXED_ZONES, instantNow, noteServerTime, setClockZone, startSample, wallNow, wallOf } from './wallclock'
import { dayOf, localDateStr, todayStr } from './date'
import { offsetMinutes } from './zone-offset'

// Each test says what zone the device is in, rather than inheriting this machine's.
const home = process.env.TZ
beforeEach(() => { process.env.TZ = 'Etc/GMT-1' })
afterEach(() => {
  if (home === undefined) delete process.env.TZ
  else process.env.TZ = home
  setClockZone(null)
  adoptServerTime(Date.now(), Date.now())
})

const at = new Date(Date.UTC(2026, 8, 28, 19, 24))

test('unpinned, the wall clock is the plain clock', () => {
  setClockZone(null)
  assert.equal(wallOf(at).getTime(), at.getTime())
})

test('pinned to UTC+0, the wall reads UTC whatever the machine thinks', () => {
  // This is Morocco after going back to UTC+0, on a browser whose own zone
  // data still says UTC+1.
  setClockZone('Etc/UTC')
  const wall = wallOf(at)
  assert.equal(wall.getHours(), 19)
  assert.equal(wall.getMinutes(), 24)
  assert.equal(wall.getDate(), 28)
  assert.equal(clockZone(), 'Etc/UTC')
  setClockZone(null)
})

test('a fixed offset crosses midnight correctly', () => {
  setClockZone('Etc/GMT-5') // UTC+5
  const wall = wallOf(new Date(Date.UTC(2026, 8, 28, 22, 0)))
  assert.equal(wall.getDate(), 29)
  assert.equal(wall.getHours(), 3)
  setClockZone(null)
})

test('nonsense is ignored rather than breaking the clock', () => {
  setClockZone('Not/AZone')
  assert.equal(wallOf(at).getTime(), at.getTime())
})

test('the offsets read the right way round', () => {
  assert.deepEqual(FIXED_ZONES.find((z) => z.label === 'UTC+1'), { zone: 'Etc/GMT-1', label: 'UTC+1' })
  assert.deepEqual(FIXED_ZONES.find((z) => z.label === 'UTC+0'), { zone: 'Etc/UTC', label: 'UTC+0' })
})

test('a phone in Casablanca reads UTC+0 with nothing pinned, whatever its zone data', () => {
  process.env.TZ = 'Africa/Casablanca'
  const wall = wallOf(at)
  assert.equal(`${wall.getHours()}:${wall.getMinutes()}`, '19:24')
  // Late in the evening it is still today.
  assert.equal(localDateStr(wallOf(new Date(Date.UTC(2026, 11, 23, 23, 30)))), '2026-12-23')
  assert.equal(localDateStr(wallOf(new Date(Date.UTC(2026, 11, 24, 0, 0)))), '2026-12-24')
  assert.equal(dayOf('2026-12-23T23:30:00.000Z'), '2026-12-23')
  // Before the change it was an hour ahead.
  assert.equal(wallOf(new Date(Date.UTC(2026, 6, 1, 12, 0))).getHours(), 13)
})

test('summer and winter elsewhere are left alone', () => {
  process.env.TZ = 'Europe/Paris'
  for (const t of [new Date(Date.UTC(2026, 6, 1, 12)), new Date(Date.UTC(2026, 11, 1, 12))]) assert.equal(wallOf(t).getTime(), t.getTime())
})

test('a phone clock an hour out is corrected against the server, once', () => {
  process.env.TZ = 'Africa/Casablanca'
  for (const hour of [-1, 1]) {
    const server = Date.now()
    adoptServerTime(server, server + hour * 3_600_000)
    assert.equal(clockSkew(), -hour * 3_600_000)
    const device = server + hour * 3_600_000
    // Seen again, the same answer: it replaces, it does not add up.
    adoptServerTime(server, device)
    assert.equal(clockSkew(), -hour * 3_600_000)
    const real = Date.now
    Date.now = () => device
    try {
      assert.equal(instantNow().getTime(), server, 'a stored moment is the true one')
      const shown = new Date(server + offsetMinutes('Africa/Casablanca', server) * 60_000)
      assert.equal(wallNow().getHours(), shown.getUTCHours())
      assert.equal(todayStr(), shown.toISOString().slice(0, 10))
      // A moment that was stored is not moved by the device's clock being wrong.
      assert.equal(dayOf('2026-12-23T23:30:00.000Z'), '2026-12-23')
    } finally { Date.now = real }
  }
})

test('small drift is left alone, and a corrected phone clock is noticed', () => {
  adoptServerTime(1_000_000, 1_000_000 + 45_000)
  assert.equal(clockSkew(), 0)
  adoptServerTime(10_000_000, 10_000_000 - 3_600_000)
  assert.equal(clockSkew(), 3_600_000)
  adoptServerTime(20_000_000, 20_000_000)
  assert.equal(clockSkew(), 0)
})

test('the server\'s time is read off a response, unless it was slow, cached or has none', () => {
  const behind = (over: Record<string, string> = {}) => new Response('', { headers: { date: new Date(Date.now() + 3_600_000).toUTCString(), ...over } })
  noteServerTime(behind({ age: '3600' }), startSample())
  assert.equal(clockSkew(), 0)
  noteServerTime(new Response(''), startSample())
  assert.equal(clockSkew(), 0)
  const slow = startSample()
  noteServerTime(behind(), { mono: slow.mono - 30_000, wall: slow.wall - 30_000 })
  assert.equal(clockSkew(), 0)
  // The clock was changed while the answer was on its way.
  noteServerTime(behind(), { mono: slow.mono, wall: slow.wall - 3_600_000 })
  assert.equal(clockSkew(), 0)
  noteServerTime(behind(), startSample())
  assert.ok(Math.abs(clockSkew() - 3_600_000) < 2_000)
})
