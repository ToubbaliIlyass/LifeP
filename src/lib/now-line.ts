import type { DayEvent, Todo } from '@/lib/todos'
import { toMinutes } from '@/lib/schedule'
import { timeDay } from '@/lib/todos'
import { DEFAULT_MINUTES } from '@/lib/timetable'

/**
 * Where the day is, in words: what is on now and what comes next, from the
 * things on today that have a time. The line above Today's list says it
 * (src/components/todos/NowLine.tsx), choosing and wording it exactly as the
 * timetable does. Pure, so it is tested without a browser (now-line.test.ts).
 */

/** How long a prayer takes up when it has no length of its own. */
export const PRAYER_MINUTES = 15

export interface NowItem {
  kind: 'todo' | 'event'
  id: number
  name: string
  /** Minutes from midnight. */
  start: number
  end: number
}

/** "27 min", "1 h", "2 h 5 min": how long until something, never "0 min". */
export function inMinutes(raw: number): string {
  const m = Math.max(1, Math.ceil(raw))
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
}

/**
 * What is on at `now` (minutes from midnight) and what starts after it.
 * `todos` and `events` are the day's own. Left out: what has no time, a time
 * that belongs to another day than `day` (an overdue to-do's old one, or a
 * later one on the list by its deadline), to-dos already done, and events
 * already settled (gone to, cancelled, or missed).
 * Of two things on at once, the one that ends first; of two starting
 * together, the longer.
 */
export function nowAndNext(todos: Todo[], events: DayEvent[], now: number, day?: string): { current?: NowItem; next?: NowItem } {
  const items: NowItem[] = []
  for (const t of todos) {
    if (!t.time || t.done || (day && timeDay(t) !== day)) continue
    const start = toMinutes(t.time)
    items.push({ kind: 'todo', id: t.id, name: t.title || 'New to-do', start, end: start + (t.minutes ?? (t.prayerKey ? PRAYER_MINUTES : DEFAULT_MINUTES)) })
  }
  for (const e of events) {
    if (!e.time || e.status) continue
    const start = toMinutes(e.time)
    items.push({ kind: 'event', id: e.id, name: e.title, start, end: Math.min(24 * 60, start + e.minutes) })
  }
  // The order the timetable lays its blocks in, so a tie is settled the same way.
  items.sort((a, b) => a.start - b.start || b.end - a.end)
  return {
    current: items.filter((i) => i.start <= now && now < i.end).sort((a, b) => a.end - b.end)[0],
    next: items.find((i) => i.start > now),
  }
}
