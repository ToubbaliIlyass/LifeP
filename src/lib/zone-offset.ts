/**
 * How far a time zone is from UTC, right even where the runtime is not.
 *
 * Every browser, phone and server carries its own copy of the time-zone
 * database, and a copy can be older than the law. Morocco went from UTC+1 to
 * UTC+0 for good on 20 September 2026 (tz database 2026c); anything with
 * older data still says UTC+1, under the same zone name, so the same account
 * read an hour differently on two devices. This is the one place that knows,
 * and everything that turns an instant into a wall-clock time, in the browser
 * and on the server, asks it.
 *
 * A correction applies only while the runtime is wrong: it is probed at the
 * moment of the change, and a runtime that already agrees is trusted for
 * everything, later changes in the law included. The offset is stated, not
 * subtracted, because old data already has Morocco at UTC+0 for each Ramadan.
 */
interface Correction {
  /** Lower case. */
  zones: string[]
  /** The first instant the new offset holds. */
  from: number
  /** Minutes east of UTC, from then on. */
  offset: number
}

const CORRECTIONS: Correction[] = [
  // At 02:00 (01:00 UTC) the clock went back to 01:00. Western Sahara keeps the same time.
  { zones: ['africa/casablanca', 'africa/el_aaiun'], from: Date.UTC(2026, 8, 20, 1), offset: 0 },
]

/** What a runtime's own data says: minutes east of UTC for a zone at an instant. */
export type RawOffset = (zone: string, at: number) => number

const formatters = new Map<string, Intl.DateTimeFormat>()

/** This runtime's own answer, right or not. Throws on a zone it does not know. */
export const runtimeOffset: RawOffset = (zone, at) => {
  let f = formatters.get(zone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23',
    })
    formatters.set(zone, f)
  }
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, Number(x.value)]))
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at / 1000) * 1000) / 60_000)
}

export function isTimeZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || !zone) return false
  if (formatters.has(zone)) return true
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return true } catch { return false }
}

/** The zone this runtime is set to: the phone's, the laptop's, or the server's. */
export function systemZone(): string | undefined {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined } catch { return undefined }
}

/** Minutes east of UTC for a zone at an instant. `raw` is the runtime's own answer, replaceable in tests. */
export function offsetMinutes(zone: string, at: Date | number, raw: RawOffset = runtimeOffset): number {
  const t = +at
  const fix = CORRECTIONS.find((c) => c.zones.includes(zone.toLowerCase()))
  if (fix && t >= fix.from && raw(zone, fix.from) !== fix.offset) return fix.offset
  return raw(zone, t)
}

/** An instant as a Date whose UTC fields read the zone's wall clock. */
export function shiftedTo(zone: string, at: Date | number, raw: RawOffset = runtimeOffset): Date {
  return new Date(+at + offsetMinutes(zone, at, raw) * 60_000)
}

/** "UTC+0", "UTC+5:30", "UTC−4". */
export function offsetLabel(minutes: number): string {
  const m = Math.abs(minutes)
  return `UTC${minutes < 0 ? '−' : '+'}${Math.floor(m / 60)}${m % 60 ? `:${String(m % 60).padStart(2, '0')}` : ''}`
}

/** A stored moment as an instant. SQLite's own timestamps are UTC but do not say so, and would be read as local time. */
export function instantOf(stored: string): Date {
  return new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(stored) && !/(Z|[+-]\d{2}:?\d{2})$/.test(stored) ? stored.replace(' ', 'T') + 'Z' : stored)
}

/** The day (YYYY-MM-DD) a stored moment falls on in a zone; UTC when there is none, or the text itself if it is no moment. */
export function dayIn(stored: string, zone: string | null | undefined): string {
  const at = instantOf(stored)
  // A plain date is already a day, not a moment.
  if (/^\d{4}-\d{2}-\d{2}$/.test(stored) || Number.isNaN(+at)) return stored.slice(0, 10)
  return (zone ? shiftedTo(zone, at) : at).toISOString().slice(0, 10)
}
