import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { DayEvent, Todo } from './todos'
import { inMinutes, nowAndNext } from './now-line'

let id = 1
const todo = (title: string, time: string | null, over: Partial<Todo> = {}) =>
  ({ id: id++, title, time, minutes: null, done: false, tags: [], ...over }) as Todo
const event = (title: string, time: string | null, minutes = 60, over: Partial<DayEvent> = {}) =>
  ({ id: id++, title, time, minutes, status: null, ...over }) as DayEvent
const at = (h: number, m = 0) => h * 60 + m
const names = (todos: Todo[], events: DayEvent[], now: number) => {
  const r = nowAndNext(todos, events, now)
  return [r.current?.name, r.next?.name]
}

test('what is on now, and what comes next', () => {
  const todos = [todo('Asr', '14:59', { prayerKey: 'asr' }), todo('Report', '10:00', { minutes: 90 }), todo('No time', null)]
  const events = [event('Lecture', '14:00', 30)]
  assert.deepEqual(names(todos, events, at(9)), [undefined, 'Report'])
  assert.deepEqual(names(todos, events, at(10)), ['Report', 'Lecture'], 'on from its first minute')
  assert.deepEqual(names(todos, events, at(11, 30)), [undefined, 'Lecture'], 'over at its last')
  assert.deepEqual(names(todos, events, at(14, 32)), [undefined, 'Asr'])
  assert.deepEqual(names(todos, events, at(23)), [undefined, undefined])
})

test('lengths: half an hour for a to-do, a quarter for a prayer, and an event stops at midnight', () => {
  const end = (todos: Todo[], events: DayEvent[], now: number) => nowAndNext(todos, events, now).current?.end
  assert.equal(end([todo('Call', '10:00')], [], at(10)), at(10, 30))
  assert.equal(end([todo('Dhuhr', '13:00', { prayerKey: 'dhuhr' })], [], at(13)), at(13, 15))
  assert.equal(end([], [event('Party', '23:00', 180)], at(23)), at(24))
})

test('done, gone to, cancelled and missed are left out', () => {
  const todos = [todo('Done', '10:00', { done: true }), todo('Later', '16:00')]
  const events = (['attended', 'cancelled', 'missed'] as const).map((status) => event(status, '10:00', 60, { status }))
  assert.deepEqual(names(todos, events, at(10, 5)), [undefined, 'Later'])
  assert.deepEqual(names(todos, events, at(9)), [undefined, 'Later'])
})

test('two at once: the one that ends first is on; of two starting together the longer is next', () => {
  const todos = [todo('Short', '10:00', { minutes: 15 }), todo('Long', '10:00', { minutes: 60 })]
  assert.deepEqual(names(todos, [], at(10, 5)), ['Short', undefined])
  assert.deepEqual(names(todos, [], at(9)), [undefined, 'Long'])
})

test('the thing to show is named by kind and id, and a nameless to-do has a name', () => {
  const e = event('Dentist', '12:00')
  const { current, next } = nowAndNext([todo('', '11:00')], [e], at(11, 5))
  assert.equal(current?.name, 'New to-do')
  assert.deepEqual([next?.kind, next?.id], ['event', e.id])
})

test('how long until it, in words', () => {
  assert.deepEqual([0.2, 27, 60, 125].map(inMinutes), ['1 min', '27 min', '1 h', '2 h 5 min'])
})

test('today’s slot on a to-do of another day counts; a time of another day does not', () => {
  const day = '2026-12-23'
  const slot = todo('Overdue, slotted', '15:00', { when: '2026-12-20', timeOn: day })
  const later = todo('Due today, set for tomorrow', '14:00', { when: '2026-12-24' })
  const old = todo('Missed yesterday', '13:00', { when: '2026-12-22' })
  assert.equal(nowAndNext([later, old, slot], [], at(9), day).next?.name, 'Overdue, slotted')
  assert.deepEqual(nowAndNext([old], [], at(13), day), { current: undefined, next: undefined })
})
