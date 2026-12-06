import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hoursFor, layout, timeAt, toClock } from './timetable'
import { toMinutes } from './schedule'

const at = (from: string, to: string, id = from) => ({ id, start: toMinutes(from), end: toMinutes(to) })

test('blocks that do not overlap each take the whole width', () => {
  const laid = layout([at('09:00', '10:00'), at('10:00', '11:00'), at('13:00', '13:30')])
  assert.deepEqual(laid.map((b) => [b.lane, b.lanes]), [[0, 1], [0, 1], [0, 1]])
})

test('overlapping blocks sit side by side, and the whole group is as narrow as its lanes', () => {
  // a overlaps b, b overlaps c, but a and c do not meet: c reuses a's lane.
  const laid = layout([at('09:00', '10:00', 'a'), at('09:30', '11:00', 'b'), at('10:00', '10:30', 'c')])
  const by = Object.fromEntries(laid.map((b) => [b.id, [b.lane, b.lanes]]))
  assert.deepEqual(by, { a: [0, 2], b: [1, 2], c: [0, 2] })
})

test('a short block is laid out as tall as it is drawn', () => {
  // Two 5-minute things ten minutes apart would cover each other at a 24-minute minimum height.
  const laid = layout([at('12:00', '12:05', 'x'), at('12:10', '12:15', 'y')], 24)
  assert.deepEqual(laid.map((b) => b.lanes), [2, 2])
  assert.deepEqual(layout([at('12:00', '12:05'), at('12:10', '12:15')]).map((b) => b.lanes), [1, 1])
})

test('the grid is the whole day, whatever is on it', () => {
  assert.deepEqual(hoursFor([]), { from: 0, to: 24 })
  assert.deepEqual(hoursFor([at('05:12', '05:30'), at('22:30', '23:15')]), { from: 0, to: 24 })
  // Past midnight is clipped to the day.
  assert.deepEqual(hoursFor([{ start: toMinutes('23:30'), end: 24 * 60 + 60 }]), { from: 0, to: 24 })
})

test('a point on the grid is a time, snapped to a quarter hour', () => {
  // Grid from 07:00, 60px an hour: 420px down is 14:00, 427px (14:07) still 14:00, 440px 14:15.
  assert.equal(timeAt(420, 60, 7), '14:00')
  assert.equal(timeAt(427, 60, 7), '14:00')
  assert.equal(timeAt(440, 60, 7), '14:15')
  // Above the grid and past its end stay inside the day.
  assert.equal(timeAt(-500, 60, 0), '00:00')
  assert.equal(timeAt(99999, 60, 7), '23:45')
})

test('clock and minutes are each other’s inverse', () => {
  assert.equal(toClock(toMinutes('06:05')), '06:05')
  assert.equal(toClock(0), '00:00')
})
