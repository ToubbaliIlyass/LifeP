/**
 * The geometry of Today's timetable (src/components/todos/DayTimetable.tsx):
 * where each block sits on the hour grid, which blocks share a row side by
 * side, which hours the grid shows, and which time a point on it means.
 *
 * Everything is in minutes from midnight. Pure, so it is tested without a
 * browser (timetable.test.ts).
 */

/** A to-do with a time but no length is drawn this long. */
export const DEFAULT_MINUTES = 30
/** Times snap to this, in minutes. */
export const SNAP = 15
/**
 * The grid is the whole day, midnight to midnight: it opens at now and
 * scrolls, so evening and night are always there to plan into.
 */
export const DAY_START = 0
export const DAY_END = 24

export const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

export const toClock = (minutes: number) => {
  const m = Math.max(0, Math.min(24 * 60 - 1, Math.round(minutes)))
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

export interface Span { start: number; end: number }
export type Laid<T> = T & { lane: number; lanes: number }

/**
 * Side by side where they overlap. Blocks that touch one another, even
 * through a third, form a group; each takes the first lane free at its start,
 * and every block in the group is as narrow as the group has lanes. `minSpan`
 * is the shortest a block is drawn, so two short ones a few minutes apart do
 * not cover each other.
 */
export function layout<T extends Span>(items: T[], minSpan = 0): Laid<T>[] {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end)
  const out: Laid<T>[] = []
  let group: Laid<T>[] = []
  let laneEnds: number[] = []
  let groupEnd = -Infinity
  const close = () => { for (const b of group) b.lanes = laneEnds.length; group = []; laneEnds = [] }

  for (const item of sorted) {
    const end = Math.max(item.end, item.start + minSpan)
    if (item.start >= groupEnd) { close(); groupEnd = -Infinity }
    let lane = laneEnds.findIndex((e) => e <= item.start)
    if (lane < 0) { lane = laneEnds.length; laneEnds.push(end) } else laneEnds[lane] = end
    const laid = { ...item, lane, lanes: 1 }
    group.push(laid)
    out.push(laid)
    groupEnd = Math.max(groupEnd, end)
  }
  close()
  return out
}

/** The hours the grid shows: DAY_START to DAY_END, and never less than what is on it. */
export function hoursFor(spans: Span[]): { from: number; to: number } {
  let from = DAY_START
  let to = DAY_END
  for (const s of spans) {
    from = Math.min(from, Math.floor(s.start / 60))
    to = Math.max(to, Math.ceil(Math.min(s.end, 24 * 60) / 60))
  }
  return { from: Math.max(0, from), to: Math.min(24, Math.max(to, from + 1)) }
}

/**
 * The time at `y` pixels down a grid that starts at hour `from`, `hourPx`
 * high per hour, snapped to SNAP and kept inside the day.
 */
export function timeAt(y: number, hourPx: number, from: number): string {
  const raw = from * 60 + (y / hourPx) * 60
  const snapped = Math.round(raw / SNAP) * SNAP
  return toClock(Math.max(0, Math.min(24 * 60 - SNAP, snapped)))
}
