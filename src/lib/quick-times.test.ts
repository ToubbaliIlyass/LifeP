import test from 'node:test'
import assert from 'node:assert/strict'
import { quickTimes } from './quick-times'

const times = (now: number | null) => quickTimes(now).map((q) => q.time)

test('another day offers the four parts of the day', () => {
  assert.deepEqual(times(null), ['09:00', '12:00', '15:00', '19:00'])
})

test('today offers only times still ahead, in order, each once', () => {
  assert.deepEqual(times(7 * 60), ['09:00', '12:00', '15:00', '19:00'])
  assert.deepEqual(times(15 * 60 + 38), ['17:00', '18:00', '19:00', '20:00'])
  assert.deepEqual(quickTimes(15 * 60 + 38).map((q) => q.label), ['In an hour', 'In 2 hours', 'Evening', 'In 4 hours'])
  assert.deepEqual(times(22 * 60 + 40), [])
  for (let now = 0; now < 24 * 60; now++) {
    const all = times(now).map((t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3)))
    assert.ok(all.every((t, i) => t > now && t < 24 * 60 && (i === 0 || t > all[i - 1])), String(now))
    assert.ok(all.length <= 4)
  }
})
