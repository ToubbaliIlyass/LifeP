import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_TASK_MINUTES } from './schedule'
import { answersOf, learnedMinutes, lengthChoices, lengthText, MAX_ANSWERS, PLANNED_DEFAULT, settled, worthAsking, worthChanging } from './how-long'

const ans = (...took: number[]) => took.map((t, i) => ({ took: t, planned: 30, at: `2026-12-0${i + 1}` }))
const open = { repeats: true, prayer: false, done: false, minutes: 30 }

test('the default length is the planner’s', () => {
  assert.equal(PLANNED_DEFAULT, DEFAULT_TASK_MINUTES)
})

test('only an open repeating to-do that is not a prayer is asked about', () => {
  assert.equal(worthAsking(open, []), true)
  assert.equal(worthAsking({ ...open, repeats: false }, []), false)
  assert.equal(worthAsking({ ...open, prayer: true }, []), false)
  assert.equal(worthAsking({ ...open, done: true }, []), false)
})

test('two answers that match the plan settle it', () => {
  assert.equal(settled(ans(30), 30), false)
  assert.equal(settled(ans(30, 35), 30), true)
  assert.equal(settled(ans(30, 60), 30), false)
})

test('three answers that agree with one another settle it, even far from the plan', () => {
  assert.equal(settled(ans(60, 55), 30), false)
  assert.equal(settled(ans(60, 55, 65), 30), true)
  assert.equal(settled(ans(20, 60, 90), 30), false)
})

test('it stops after MAX_ANSWERS whatever they said', () => {
  assert.equal(settled(ans(10, 60, 20, 90, 15).slice(0, MAX_ANSWERS - 1), 30), false)
  assert.equal(settled(ans(10, 60, 20, 90, 15), 30), true)
})

test('the learned length is the middle of the last three, to 5 minutes, once there are two', () => {
  assert.equal(learnedMinutes(ans(60)), null)
  assert.equal(learnedMinutes(ans(50, 60)), 55)
  assert.equal(learnedMinutes(ans(10, 45, 60, 50)), 50)
})

test('a learned length replaces the planned one only when they really differ', () => {
  assert.equal(worthChanging(35, 30), false)
  assert.equal(worthChanging(60, 30), true)
  assert.equal(worthChanging(60, null), true)
})

test('the choices sit around the plan', () => {
  assert.deepEqual(lengthChoices(30), [15, 30, 45, 60])
  assert.deepEqual(lengthChoices(null), [15, 30, 45, 60])
  assert.deepEqual(lengthChoices(10), [5, 10, 15, 20])
  assert.deepEqual(lengthChoices(5), [5, 10])
})

test('lengths read the way the app writes them', () => {
  assert.equal(lengthText(45), '45 min')
  assert.equal(lengthText(60), '1 h')
  assert.equal(lengthText(90), '1 h 30')
})

test('answers come off the finished occurrences, oldest first', () => {
  const got = answersOf([
    { properties: { took: 40, estimatedMinutes: 30, tookAt: '2026-12-03' } },
    { properties: { estimatedMinutes: 30 } },
    { properties: { took: 50, tookAt: '2026-12-01' } },
  ])
  assert.deepEqual(got, [{ took: 50, planned: null, at: '2026-12-01' }, { took: 40, planned: 30, at: '2026-12-03' }])
})
