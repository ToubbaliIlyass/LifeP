import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyReminderChanges, dueReminders, lead, reminderPrefs, remindersIn, shift, snoozeUntil } from './reminders'
import type { DayEvent, Todo } from './todos'

const todo = (over: Partial<Todo>): Todo => ({
  id: 1, type: 'Task', title: 'Call mom', notes: '', when: '2026-10-18', evening: false, someday: false, deadline: null,
  time: null, timePlanned: false, minutes: null, tags: [], checklist: [], listId: null, headingId: null, done: false,
  doneAt: null, order: 0, repeats: null, repeatDays: null, reminder: null, priority: null, ...over,
})
const event = (over: Partial<DayEvent>): DayEvent => ({
  id: 9, date: '2026-10-18', title: 'Dentist', time: '15:00', endTime: '16:00', location: 'Agdal', minutes: 60,
  frequency: 'once', daysOfWeek: null, firstDate: '2026-10-18', ...over,
})

test('moments move across midnight', () => {
  assert.equal(shift('2026-10-18T00:05', -10), '2026-10-17T23:55')
  assert.equal(shift('2026-10-18T09:00', 24 * 60), '2026-10-19T09:00')
})

test('leads read the way they are said', () => {
  assert.equal(lead(10), '10 minutes')
  assert.equal(lead(60), '1 hour')
  assert.equal(lead(90), '1 hour 30 minutes')
  assert.equal(lead(1440), '1 day')
})

test('a reminder at a time on its day', () => {
  const [r] = remindersIn({ todos: [todo({ reminder: '17:00' })], events: [] })
  assert.equal(r.at, '2026-10-18T17:00')
  assert.equal(r.key, 'todo:1:2026-10-18T17:00')
})

test('minutes before its time, including the day before', () => {
  const rs = remindersIn({ todos: [todo({ time: '09:00', remindBefore: [1440] })], events: [] })
  assert.deepEqual(rs.map((r) => r.at), ['2026-10-17T09:00'])
  assert.match(rs[0].body, /1 day/)
})

test('a moment on any day, and a snooze', () => {
  const rs = remindersIn({ todos: [todo({ when: null, remindAt: '2026-10-23T09:00', snoozedUntil: '2026-10-18T17:10' })], events: [] })
  assert.deepEqual(rs.map((r) => r.at), ['2026-10-18T17:10', '2026-10-23T09:00'])
})

test('done to-dos and prayers never remind', () => {
  assert.equal(remindersIn({ todos: [todo({ reminder: '17:00', done: true }), todo({ id: 2, prayerKey: 'dhuhr', reminder: '13:00' })], events: [] }).length, 0)
})

test('events: before they start, and at a time on their day', () => {
  const rs = remindersIn({ todos: [], events: [event({ remindBefore: 30 }), event({ id: 10, date: '2026-10-20', reminder: '08:00' })] })
  assert.deepEqual(rs.map((r) => r.at), ['2026-10-18T14:30', '2026-10-20T08:00'])
  assert.match(rs[0].body, /30 minutes · 15:00 · Agdal/)
})

test('due now: arrived, recent, and not already sent', () => {
  const all = remindersIn({ todos: [todo({ reminder: '17:00' }), todo({ id: 2, reminder: '16:30' }), todo({ id: 3, reminder: '17:20' })], events: [] })
  assert.deepEqual(dueReminders(all, '2026-10-18T17:01').map((r) => r.id), [1])
  assert.deepEqual(dueReminders(all, '2026-10-18T17:01', new Set(['todo:1:2026-10-18T17:00'])).map((r) => r.id), [])
})

test('snoozes: minutes from now, or tomorrow morning', () => {
  assert.equal(snoozeUntil('2026-10-18T23:55', 10), '2026-10-19T00:05')
  assert.equal(snoozeUntil('2026-10-18T17:00', null), '2026-10-19T09:00')
})

test('an event snoozed comes back once, on the day it was snoozed to', () => {
  const rs = remindersIn({ todos: [], events: [event({ snoozedUntil: '2026-10-18T14:50' }), event({ date: '2026-10-19', snoozedUntil: '2026-10-18T14:50' })] })
  assert.deepEqual(rs.map((r) => r.at), ['2026-10-18T14:50'])
})

const prefs = reminderPrefs({})

test('automatic: a to-do on its do date, at the default time, or when its own time is over', () => {
  const rs = remindersIn({ todos: [todo({}), todo({ id: 2, time: '14:00' })], events: [], prefs })
  assert.deepEqual(rs.map((r) => [r.id, r.at, r.auto]), [[1, '2026-10-18T09:00', true], [2, '2026-10-18T14:30', true]])
})

test('automatic: a timed to-do asks at its end, not its start — across midnight if need be', () => {
  const rs = remindersIn({ todos: [todo({ time: '14:00', minutes: 90 }), todo({ id: 2, time: '23:30', minutes: 60 })], events: [], prefs })
  assert.deepEqual(rs.map((r) => [r.id, r.at, r.body]), [[1, '2026-10-18T15:30', 'Ended · 14:00–15:30'], [2, '2026-10-19T00:30', 'Ended · 23:30–00:30']])
})

test('automatic: ahead of a deadline, and kept off by noAutoRemind', () => {
  const rs = remindersIn({ todos: [todo({ when: null, deadline: '2026-10-20' }), todo({ id: 2, deadline: '2026-10-20', noAutoRemind: true })], events: [], prefs })
  assert.deepEqual(rs.map((r) => [r.id, r.at, r.body]), [[1, '2026-10-19T09:00', 'Deadline tomorrow']])
})

test('automatic ones are off when Settings turns them off, and absent without prefs', () => {
  const off = reminderPrefs({ remindDoDateAt: null, remindDeadlineDays: null, remindSummaryAt: null })
  assert.equal(remindersIn({ todos: [todo({ deadline: '2026-10-20' })], events: [], prefs: off, date: '2026-10-18' }).length, 0)
  assert.equal(remindersIn({ todos: [todo({ deadline: '2026-10-20' })], events: [] }).length, 0)
})

test('several leads before one time', () => {
  const rs = remindersIn({ todos: [todo({ time: '09:00', remindBefore: [1440, 30] })], events: [] })
  assert.deepEqual(rs.map((r) => r.at), ['2026-10-17T09:00', '2026-10-18T08:30'])
})

test('leads are stored as a number when one, a list when several, and old numbers still read', () => {
  const one: Record<string, unknown> = {}
  applyReminderChanges(one, { remindBefore: [30] })
  assert.equal(one.remindBefore, 30)
  const many: Record<string, unknown> = {}
  applyReminderChanges(many, { remindBefore: [30, 1440, 30] })
  assert.deepEqual(many.remindBefore, [1440, 30])
  applyReminderChanges(many, { remindBefore: [] })
  assert.equal('remindBefore' in many, false)
})

test('one morning summary a day, and none on an empty day', () => {
  const rs = remindersIn({ todos: [todo({}), todo({ id: 2, when: '2026-10-17' }), todo({ id: 3, when: null, deadline: '2026-10-18' })], events: [event({})], prefs, date: '2026-10-18' })
  const [sum] = rs.filter((r) => r.kind === 'summary')
  assert.equal(sum.at, '2026-10-18T08:00')
  assert.equal(sum.key, 'summary:2026-10-18')
  assert.equal(sum.body, '3 to-dos · 1 deadline · 1 event')
  assert.equal(remindersIn({ todos: [], events: [], prefs, date: '2026-10-18' }).length, 0)
})

test('settings are checked before they are trusted', () => {
  assert.deepEqual(reminderPrefs({ remindDoDateAt: 'soon', remindDeadlineDays: -3, remindSummaryAt: 7 }), { doDateAt: '09:00', deadlineDays: 1, deadlineAt: '09:00', summaryAt: '08:00' })
})
