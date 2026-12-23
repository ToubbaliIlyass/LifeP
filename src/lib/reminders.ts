/**
 * When things remind you.
 *
 * A to-do or an event can carry any of three reminders, plus a
 * snooze:
 *
 *   reminder      HH:MM on its own day — each day, for a repeating to-do or a weekly class
 *   remindBefore  minutes before its time — "10 minutes before the dentist"
 *   remindAt      a moment on any day — "remind me on Friday at 9"
 *   snoozedUntil  a moment it was put off to, from a reminder that went off
 *
 * A to-do's `remindBefore` can hold several leads ("a day before and 30
 * minutes before"). On top of what is set by hand, the user's settings
 * (ReminderPrefs) remind of every to-do on its do date, ahead of every
 * deadline, and once each morning with what the day holds — unless a to-do
 * says noAutoRemind.
 *
 * Everything is a wall-clock moment in the user's own zone, written
 * YYYY-MM-DDTHH:MM, so comparing two is comparing two strings. The same
 * function answers the app (the card that slides in while it is open) and
 * the server (the push that arrives while it is closed), so the two can
 * never disagree about what is due.
 *
 * Pure and table-tested (reminders.test.ts).
 */
import { timeDay, type DayEvent, type Todo, type TodoList, type TodosPayload } from './todos'
import { isToday } from './todo-views'
import { DEFAULT_MINUTES } from './timetable'

/** The automatic reminders, from Settings: each null when it is off. */
export interface ReminderPrefs {
  /** HH:MM on a to-do's do date, for one with no time; one with a time reminds when it ends. */
  doDateAt: string | null
  /** Days before a deadline (0 = on the day), at deadlineAt. */
  deadlineDays: number | null
  deadlineAt: string
  /** HH:MM each morning: one line with what the day holds. */
  summaryAt: string | null
}

const HHMM = /^\d{2}:\d{2}$/
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/
const hhmm = (v: unknown, fallback: string | null) => (v === null ? null : typeof v === 'string' && HHMM.test(v) ? v : fallback)

/** Settings, checked: the PATCH that writes them takes anything, so this is where they are trusted. */
export function reminderPrefs(s: Record<string, unknown>): ReminderPrefs {
  const d = s.remindDeadlineDays
  return {
    doDateAt: hhmm(s.remindDoDateAt, '09:00'),
    deadlineDays: d === null ? null : typeof d === 'number' && d >= 0 && d <= 30 ? Math.round(d) : 1,
    deadlineAt: hhmm(s.remindDeadlineAt, '09:00') ?? '09:00',
    summaryAt: hhmm(s.remindSummaryAt, '08:00'),
  }
}

export interface Reminder {
  /** Unique per item and moment: what "already sent" is recorded against. */
  key: string
  id: number
  kind: 'todo' | 'event' | 'summary'
  title: string
  /** YYYY-MM-DDTHH:MM, the user's wall clock. */
  at: string
  /** The line under the title: when it is, and what this reminder is for. */
  body: string
  /** For a to-do: 'Task'. */
  itemType?: string
  /** Made by ReminderPrefs, not set by hand: only rings near its moment, never as "missed" later. */
  auto?: boolean
}

/** A wall-clock moment moved by some minutes — across midnight if need be. */
export function shift(moment: string, minutes: number): string {
  const t = new Date(`${moment}:00Z`).getTime() + minutes * 60_000
  return new Date(t).toISOString().slice(0, 16)
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
/** "10 minutes", "1 hour", "1 hour 30 minutes", "1 day". */
export function lead(minutes: number): string {
  if (minutes % 1440 === 0) return plural(minutes / 1440, 'day')
  const h = Math.floor(minutes / 60), m = minutes % 60
  return [h && plural(h, 'hour'), m && plural(m, 'minute')].filter(Boolean).join(' ')
}

/** When a to-do with a time reminds by itself: at the end of its block on the timetable. */
export const endOf = (when: string, t: Pick<Todo, 'time' | 'minutes'>) => shift(`${when}T${t.time}`, t.minutes && t.minutes > 0 ? t.minutes : DEFAULT_MINUTES)

function forTodo(t: Todo, prefs?: ReminderPrefs): Reminder[] {
  if (t.done || t.prayerKey) return []
  const out: Reminder[] = []
  const add = (at: string, body: string, auto?: boolean) => out.push({ key: `todo:${t.id}:${at}`, id: t.id, kind: 'todo', title: t.title || 'To-do', at, body, itemType: t.type, ...(auto ? { auto } : {}) })
  const on = timeDay(t)
  const timed = on && t.time ? `${on}T${t.time}` : null
  // "At its time" follows the time to today; any other reminder stays on the to-do's own day.
  const day = t.reminder === t.time ? on : t.when
  if (day && t.reminder) add(`${day}T${t.reminder}`, t.time && t.time !== t.reminder ? `Reminder · it’s at ${t.time}` : `Reminder · ${t.reminder}`)
  if (timed) for (const m of t.remindBefore ?? []) add(shift(timed, -m), `In ${lead(m)} · ${t.time}`)
  if (t.remindAt) add(t.remindAt, `Reminder · ${t.remindAt.slice(11)}`)
  if (t.snoozedUntil) add(t.snoozedUntil, 'Snoozed reminder')
  if (prefs && t.type === 'Task' && !t.noAutoRemind) {
    // One with a time asks once it is over — when "Done" can be true — at the end of its block on the timetable.
    if (timed) {
      const end = endOf(on!, t)
      add(end, `Ended · ${t.time}–${end.slice(11)}`, true)
    }
    else if (t.when && prefs.doDateAt) add(`${t.when}T${prefs.doDateAt}`, 'On today’s list', true)
    if (t.deadline && prefs.deadlineDays !== null) {
      const n = prefs.deadlineDays
      add(shift(`${t.deadline}T${prefs.deadlineAt}`, -n * 1440), n === 0 ? 'Deadline today' : n === 1 ? 'Deadline tomorrow' : `Deadline in ${n} days`, true)
    }
  }
  return out
}

/** One line each morning with what the day holds; none on an empty day. */
function summaryFor(date: string, todos: Todo[], events: DayEvent[], at: string, lists: TodoList[]): Reminder[] {
  const open = todos.filter((t) => t.type === 'Task' && !t.done && !t.prayerKey)
  const parts = [
    [open.filter((t) => isToday(t, date, lists)).length, 'to-do'],
    [open.filter((t) => t.deadline === date).length, 'deadline'],
    [events.filter((e) => e.date === date && !e.status).length, 'event'],
  ] as const
  const body = parts.filter(([n]) => n > 0).map(([n, w]) => plural(n, w)).join(' · ')
  return body ? [{ key: `summary:${date}`, id: 0, kind: 'summary', title: 'Today', at: `${date}T${at}`, body, auto: true }] : []
}

function forEvent(e: DayEvent): Reminder[] {
  const out: Reminder[] = []
  // Attended, cancelled or not gone to: nothing left to be reminded of.
  if (e.status) return out
  const where = e.location ? ` · ${e.location}` : ''
  const add = (at: string, body: string) => out.push({ key: `event:${e.id}:${at}`, id: e.id, kind: 'event', title: e.title || 'Event', at, body })
  if (e.reminder) add(`${e.date}T${e.reminder}`, `${e.time ? `At ${e.time}` : 'Today'}${where}`)
  if (e.time && e.remindBefore) add(shift(`${e.date}T${e.time}`, -e.remindBefore), `In ${lead(e.remindBefore)} · ${e.time}${where}`)
  // A repeating event is listed once per day it is on; its snooze is one moment.
  if (e.snoozedUntil && e.snoozedUntil.slice(0, 10) === e.date) add(e.snoozedUntil, `Snoozed reminder${e.time ? ` · ${e.time}` : ''}`)
  return out
}

/** Every reminder the lists hold, soonest first. With prefs (and the day, for its summary), the automatic ones too. */
export function remindersIn(payload: Pick<TodosPayload, 'todos' | 'events'> & { lists?: TodoList[]; date?: string; prefs?: ReminderPrefs }): Reminder[] {
  const { prefs, date } = payload
  const all = [
    ...payload.todos.flatMap((t) => forTodo(t, prefs)),
    ...payload.events.flatMap(forEvent),
    ...(prefs?.summaryAt && date ? summaryFor(date, payload.todos, payload.events, prefs.summaryAt, payload.lists ?? []) : []),
  ]
  // One reminder per item and moment, even when two kinds land on the same minute.
  const seen = new Set<string>()
  return all.filter((r) => (seen.has(r.key) ? false : (seen.add(r.key), true))).sort((a, b) => a.at.localeCompare(b.at))
}

/**
 * The reminders due now: their moment has come, within the last `withinMin`
 * minutes (older than that is a reminder missed, not one to send now), and
 * not already sent.
 */
export function dueReminders(all: Reminder[], now: string, sent: Set<string> = new Set(), withinMin = 15): Reminder[] {
  const from = shift(now, -withinMin)
  return all.filter((r) => r.at <= now && r.at > from && !sent.has(r.key))
}

/** Snooze choices, as minutes from now; "tomorrow" is tomorrow at 9:00. */
export const SNOOZES = [
  { label: '10 min', minutes: 10 },
  { label: '1 hour', minutes: 60 },
  { label: 'Tomorrow', minutes: null },
] as const

/** The moment a snooze chosen at `now` ends. */
export function snoozeUntil(now: string, minutes: number | null): string {
  if (minutes !== null) return shift(now, minutes)
  return `${shift(now, 24 * 60).slice(0, 10)}T09:00`
}

/** One lead or several, as sent: each a number of minutes up to a week. */
export function leadsOf(v: unknown): number[] {
  const all = Array.isArray(v) ? v : [v]
  return [...new Set(all.filter((m): m is number => typeof m === 'number' && m > 0 && m <= 7 * 24 * 60).map(Math.round))].sort((a, b) => b - a)
}

/**
 * Writes whichever reminder fields a request carries onto a node's
 * properties, each checked — null (or anything malformed) clears it. Fields
 * the request does not mention are left alone. Shared by the to-do and the
 * event routes, so both accept exactly the same thing.
 */
export function applyReminderChanges(p: Record<string, unknown>, body: Record<string, unknown>, now?: string) {
  const set = (key: string, value: unknown) => { if (value === null || value === undefined) delete p[key]; else p[key] = value }
  if ('reminder' in body) set('reminder', typeof body.reminder === 'string' && HHMM.test(body.reminder) ? body.reminder : null)
  if ('remindBefore' in body) {
    // One lead is kept as a number, as events and older to-dos have it; several as a list.
    const leads = leadsOf(body.remindBefore)
    set('remindBefore', leads.length === 0 ? null : leads.length === 1 ? leads[0] : leads)
  }
  if ('noAutoRemind' in body) set('noAutoRemind', body.noAutoRemind === true ? true : null)
  if ('remindAt' in body) set('remindAt', typeof body.remindAt === 'string' && MOMENT.test(body.remindAt) ? body.remindAt : null)
  if ('snoozedUntil' in body) set('snoozedUntil', typeof body.snoozedUntil === 'string' && MOMENT.test(body.snoozedUntil) ? body.snoozedUntil : null)
  // From a notification's Snooze button, which knows "10 minutes" but not the
  // user's clock: the route passes `now`, on that clock.
  if (typeof body.snoozeMinutes === 'number' && now && body.snoozeMinutes > 0 && body.snoozeMinutes <= 7 * 24 * 60) {
    set('snoozedUntil', snoozeUntil(now, Math.round(body.snoozeMinutes)))
  }
}

/** How many sent reminders an item remembers, to never send one twice. */
const SENT_KEEP = 20
/** Records reminders as sent on an item's properties. */
export function markSent(p: Record<string, unknown>, keys: string[]) {
  const before = Array.isArray(p.remindersSent) ? (p.remindersSent as unknown[]).filter((k): k is string => typeof k === 'string') : []
  p.remindersSent = [...new Set([...before, ...keys])].slice(-SENT_KEEP)
}
/** The reminders an item has already sent. */
export function sentOn(p: Record<string, unknown>): string[] {
  return Array.isArray(p.remindersSent) ? (p.remindersSent as unknown[]).filter((k): k is string => typeof k === 'string') : []
}
