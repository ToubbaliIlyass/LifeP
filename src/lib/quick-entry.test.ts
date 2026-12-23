import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseEntry } from './quick-entry'

const TODAY = '2026-10-15' // a Thursday

test('reads every kind of piece', () => {
  const e = parseEntry('todo review ML notes do tomorrow due fri at 9am for 45m #school !! every day x3 /AUI', TODAY)!
  assert.equal(e.kind, 'todo')
  assert.equal(e.title, 'review ML notes')
  assert.equal(e.when, '2026-10-16')
  assert.equal(e.time, '09:00')
  assert.equal(e.minutes, 45)
  assert.deepEqual(e.tags, ['school'])
  assert.equal(e.priority, 'high')
  assert.equal(e.repeats, 'daily')
  // Three times from Friday is Friday, Saturday, Sunday — earlier than the deadline, so it wins.
  assert.equal(e.until, '2026-10-18')
  assert.equal(e.deadline, '2026-10-16')
  assert.equal(e.list, 'AUI')
})

test('an event with days, a length in words and a place', () => {
  const e = parseEntry('event: Compilers lecture every tue and thu at 10:00 for an hour @B12', TODAY)!
  assert.equal(e.kind, 'event')
  assert.equal(e.title, 'Compilers lecture')
  assert.equal(e.repeats, 'weekly')
  assert.deepEqual(e.repeatDays, [2, 4])
  assert.equal(e.when, '2026-10-15') // today is a Thursday, so it starts today
  assert.equal(e.time, '10:00')
  assert.equal(e.minutes, 60)
  assert.equal(e.location, 'B12')
})

test('plain sentences still work, and ordinary words are left alone', () => {
  const plain = parseEntry('call the bank tomorrow 3pm', TODAY)!
  assert.equal(plain.title, 'call the bank')
  assert.equal(plain.when, '2026-10-16')
  assert.equal(plain.time, '15:00')

  for (const text of ['buy 2 eggs', 'read for fun', 'meet at the station', 'do the dishes']) {
    assert.equal(parseEntry(text, TODAY)!.title, text, text)
  }
  // A bare first word is read as the kind — the preview says so, and offers to keep the words.
  assert.equal(parseEntry('event planning with Sara', TODAY)!.kind, 'event')
  assert.equal(parseEntry('buy 2 eggs', TODAY)!.minutes, null)
  assert.equal(parseEntry('read for fun', TODAY)!.title, 'read for fun')
  assert.equal(parseEntry('meet at the station', TODAY)!.time, null)
  assert.equal(parseEntry('do the dishes', TODAY)!.title, 'do the dishes')
})

test('until and counts end a repeat', () => {
  assert.equal(parseEntry('stretch every weekday until next week', TODAY)?.repeats, 'weekdays')
  const w = parseEntry('water plants every mon x2', TODAY)!
  assert.equal(w.when, '2026-10-19')
  assert.equal(w.until, '2026-10-26')
})

test('a start, an end and the day a repeat stops', () => {
  const line = 'Machine Learning Class from 11:30am till 12:50pm every mond, wed ending on december 11th'
  for (const head of ['event ', 'todo ', '']) {
    const e = parseEntry(head + line, TODAY)!
    assert.equal(e.title, 'Machine Learning Class')
    assert.equal(e.time, '11:30')
    assert.equal(e.endTime, '12:50')
    assert.equal(e.minutes, 80)
    assert.deepEqual(e.repeatDays, [1, 3])
    assert.equal(e.repeats, 'weekly')
    assert.equal(e.when, '2026-10-19') // the first Monday or Wednesday from a Thursday
    assert.equal(e.until, '2026-12-11')
  }
  assert.equal(parseEntry('todo ' + line, TODAY)!.deadline, '2026-12-11')
  assert.equal(parseEntry('event ' + line, TODAY)!.deadline, null)
})

test('ranges said in other ways', () => {
  const a = parseEntry('Lab 11:30am-12:50pm', TODAY)!
  assert.deepEqual([a.title, a.time, a.endTime, a.minutes], ['Lab', '11:30', '12:50', 80])
  const b = parseEntry('shift from 9 to 5', TODAY)!
  assert.deepEqual([b.title, b.time, b.endTime, b.minutes], ['shift', '09:00', '17:00', 480])
  const c = parseEntry('call at 2pm until 3:30pm tomorrow', TODAY)!
  assert.deepEqual([c.time, c.endTime, c.minutes, c.when], ['14:00', '15:30', 90, '2026-10-16'])
  const d = parseEntry('Seminar 9-10:30am', TODAY)!
  assert.deepEqual([d.time, d.endTime, d.minutes], ['09:00', '10:30', 90])
  assert.equal(parseEntry('yoga every day ends dec 20', TODAY)!.until, '2026-12-20')
})

test('ordinary words around ranges are left alone', () => {
  for (const text of ['work from home', 'drive to the airport', 'wait till spring', 'buy 2-3 eggs', 'read the ending of the book', 'move from 5 apples']) {
    const e = parseEntry(text, TODAY)!
    assert.equal(e.title, text, text)
    assert.equal(e.time, null, text)
    assert.equal(e.until, null, text)
  }
})

test('a bare hour from 1 to 6 is the afternoon; anything that says otherwise is taken at its word', () => {
  const cases: [string, string, string | null, string | null][] = [
    // line, title, day, time
    ['dentist at 3', 'dentist', null, '15:00'],
    ['call mom at 5 tomorrow', 'call mom', '2026-10-16', '17:00'],
    ['call mom tomorrow at 5', 'call mom', '2026-10-16', '17:00'],
    ['dentist on friday at 3', 'dentist', '2026-10-16', '15:00'],
    ['dentist at 3:30', 'dentist', null, '15:30'],
    ['standup at 9', 'standup', null, '09:00'],
    ['lunch at 12', 'lunch', null, '12:00'],
    ['taxi at 3am', 'taxi', null, '03:00'],
    ['taxi at 03:00', 'taxi', null, '03:00'],
    ['taxi at 05:30 tomorrow', 'taxi', '2026-10-16', '05:30'],
    ['run at 5 in the morning', 'run', null, '05:00'],
    ['run 5 in the morning', 'run', TODAY, '05:00'],
    ['call Sara at 8 in the evening', 'call Sara', null, '20:00'],
    ['pray fajr at 5', 'pray fajr', null, '05:00'],
    ['Suhoor at 4 tomorrow', 'Suhoor', '2026-10-16', '04:00'],
    ['wake up at 6', 'wake up', null, '06:00'],
    ['run every morning at 6', 'run', null, '06:00'],
    ['pray asr at 4', 'pray asr', null, '16:00'],
  ]
  for (const [line, title, when, time] of cases) {
    const e = parseEntry(line, TODAY)!
    assert.deepEqual([e.title, e.when, e.time], [title, when, time], line)
  }
  // The preview says the same time that will be saved.
  assert.ok(parseEntry('dentist at 3', TODAY)!.pieces.includes('at 15:00'))
})

test('ranges with bare hours land in the right half of the day', () => {
  const cases: [string, string, string, number][] = [
    ['shift from 9 to 5', '09:00', '17:00', 480],
    ['study from 2 to 4', '14:00', '16:00', 120],
    ['study from 2 to 4pm', '14:00', '16:00', 120],
    ['work from 11 to 1', '11:00', '13:00', 120],
    ['gym from 6 to 8', '18:00', '20:00', 120],
    ['shift from 6 to 2', '06:00', '14:00', 480],
    ['run from 5 to 7am', '05:00', '07:00', 120],
    ['run 5-6am', '05:00', '06:00', 60],
    ['lab 2-4pm', '14:00', '16:00', 120],
    ['lab 2:30-4', '14:30', '16:00', 90],
    ['guard from 03:00 to 5', '03:00', '05:00', 120],
    ['run from 5am to 6', '05:00', '06:00', 60],
    ['call at 3 till 4', '15:00', '16:00', 60],
  ]
  for (const [line, start, end, minutes] of cases) {
    const e = parseEntry(line, TODAY)!
    assert.deepEqual([e.time, e.endTime, e.minutes], [start, end, minutes], line)
  }
})

test('the 1st, this weekend and 27/12 are days; floors, fractions and 24/7 are not', () => {
  const days: [string, string, string | null, string | null][] = [
    // line, title, when, deadline
    ['pay rent on the 1st', 'pay rent', '2026-11-01', null],
    ['pay rent on the 20th at 3', 'pay rent', '2026-10-20', null],
    ['party on the 31st', 'party', '2026-10-31', null],
    ['report due the 5th', 'report', null, '2026-11-05'],
    ['visa by the 1st of january', 'visa', null, '2027-01-01'],
    ['clean the garage this weekend', 'clean the garage', '2026-10-17', null],
    ['flight on 27/12', 'flight', '2026-12-27', null],
    ['flight 27/12', 'flight', '2026-12-27', null],
    ['tax due 3/2', 'tax', null, '2027-02-03'],
  ]
  for (const [line, title, when, deadline] of days) {
    const e = parseEntry(line, TODAY)!
    assert.deepEqual([e.title, e.when, e.deadline], [title, when, deadline], line)
  }
  for (const line of ['meet Omar on the 2nd floor', 'support 24/7', 'add 1/2 cup sugar', 'read chapter 1/2', 'do 1st draft', 'plan the weekend', 'fix 30/2']) {
    const e = parseEntry(line, TODAY)!
    assert.deepEqual([e.title, e.when, e.time], [line, null, null], line)
  }
  assert.equal(parseEntry('party on the 31st', '2026-11-02')!.when, '2026-12-31', 'November has no 31st')
  assert.equal(parseEntry('tidy this weekend', '2026-10-18')!.when, '2026-10-18', 'on Sunday, this weekend is today')
})
